// middleware/accessLog.js
// 记录每个 IP 的访问次数与流量
// - 访问次数：只统计页面请求 + 30 分钟同路径去重，写入 visit_log 明细
// - 流量：每次请求都累加

const db = require('../db/connection');
const { getClientIp } = require('../utils/ip');

// ===== 内存聚合缓冲区 =====
const pendingStats = new Map();      // ip -> { ...counters }
const pendingVisitLogs = [];          // [{ ip, path, visited_at }]
const FLUSH_INTERVAL_MS = 5000;

// ===== 访问去重：ip -> Map<path, lastVisitTs> =====
const visitDedup = new Map();
const VISIT_DEDUP_WINDOW_MS = 30 * 60 * 1000; // 30 分钟

function shouldCountVisit(ip, path) {
    let pathMap = visitDedup.get(ip);
    if (!pathMap) {
        pathMap = new Map();
        visitDedup.set(ip, pathMap);
    }
    const lastTs = pathMap.get(path) || 0;
    const now = Date.now();
    if (now - lastTs < VISIT_DEDUP_WINDOW_MS) {
        return false;
    }
    pathMap.set(path, now);
    return true;
}

// 定期清理去重缓存
setInterval(() => {
    const now = Date.now();
    for (const [ip, pathMap] of visitDedup) {
        for (const [path, ts] of pathMap) {
            if (now - ts > VISIT_DEDUP_WINDOW_MS) pathMap.delete(path);
        }
        if (pathMap.size === 0) visitDedup.delete(ip);
    }
}, 10 * 60 * 1000).unref();

// ===== IP 获取：统一走 utils/ip（兼容 Nginx 反代与直连） =====

// ===== 请求分类 =====
function classifyPath(path) {
    // 笔记里的图片/视频等附件（含静态直出）也计入流量
    if (/^\/uploads\//.test(path)) return 'attachment';
    if (/^\/api\/attachments\/\d+\/preview/.test(path)) return 'preview';
    if (/^\/api\/attachments\/\d+\/download/.test(path)) return 'download';
    if (path.startsWith('/api/')) return 'api';
    if (path.startsWith('/admin') || path.startsWith('/login')) return 'admin';
    if (path === '/' || /^\/note\/\d+/.test(path)) return 'page';
    return 'other';
}

function isPageVisit(kind) {
    return kind === 'page' || kind === 'admin';
}

// ===== 跳过规则 =====
function shouldSkip(path) {
    if (!path) return true;
    // 附件目录下的图片/视频必须计流量，不能按扩展名跳过
    if (/^\/uploads\//.test(path)) return false;
    if (/\.(css|js|png|jpg|jpeg|gif|svg|ico|webp|woff|woff2|ttf|eot|map)(\?.*)?$/i.test(path)) return true;
    if (path === '/favicon.ico' || path === '/robots.txt') return true;
    if (path === '/api/me') return true;
    if (path === '/api/codes/query') return true;
    if (path === '/api/stats/visits') return true;
    if (path === '/api/attachments/upload') return true;
    return false;
}

// ===== 中间件 =====
function middleware(req, res, next) {
    if (shouldSkip(req.path)) return next();

    const ip = getClientIp(req);
    const path = req.path;
    const kind = classifyPath(path);

    let bytes = 0;
    const originalWrite = res.write.bind(res);
    const originalEnd = res.end.bind(res);

    res.write = function (chunk, encoding, callback) {
        if (chunk != null) {
            if (typeof chunk === 'string') {
                bytes += Buffer.byteLength(chunk, typeof encoding === 'string' ? encoding : 'utf8');
            } else if (Buffer.isBuffer(chunk)) {
                bytes += chunk.length;
            } else if (chunk instanceof Uint8Array) {
                bytes += chunk.byteLength;
            }
        }
        return originalWrite(chunk, encoding, callback);
    };

    res.end = function (chunk, encoding, callback) {
        if (chunk != null && typeof chunk !== 'function') {
            if (typeof chunk === 'string') {
                bytes += Buffer.byteLength(chunk, typeof encoding === 'string' ? encoding : 'utf8');
            } else if (Buffer.isBuffer(chunk)) {
                bytes += chunk.length;
            } else if (chunk instanceof Uint8Array) {
                bytes += chunk.byteLength;
            }
        }
        return originalEnd(chunk, encoding, callback);
    };

    res.on('finish', () => {
        // sendFile / res.download 由流直接写 socket，不经过上面的 write/end 钩子，
        // 用 Content-Length 兜底，保证图片/视频/附件流量不被漏计
        if (bytes === 0) {
            const cl = parseInt(res.getHeader('content-length'), 10);
            if (!isNaN(cl) && cl > 0) bytes = cl;
        }
        const countThisVisit = isPageVisit(kind) && shouldCountVisit(ip, path);

        let entry = pendingStats.get(ip);
        if (!entry) {
            entry = {
                visit_count: 0,
                total_bytes: 0,
                preview_count: 0,
                preview_bytes: 0,
                download_count: 0,
                download_bytes: 0,
                last_path: path,
                last_user_agent: req.headers['user-agent'] || ''
            };
            pendingStats.set(ip, entry);
        }

        if (countThisVisit) {
            entry.visit_count += 1;
            // 写入明细（用于时间段统计）
            pendingVisitLogs.push({
                ip,
                path,
                visited_at: new Date().toISOString()
            });
        }

        // 会话级实时计数（含大图下载中的增量）
        if (req.sessionID) {
            const b = sessionUsage.get(req.sessionID);
            if (b) {
                if (res.statusCode === 304) {
                    b.cached += 1;
                } else if (bytes > 0) {
                    const lb = usageLabel(path);
                    b.bytes += bytes;
                    b.items[lb] = (b.items[lb] || 0) + bytes;
                }
            }
        }

        entry.total_bytes += bytes;
        entry.last_path = path;
        entry.last_user_agent = req.headers['user-agent'] || entry.last_user_agent;

        if (kind === 'preview') {
            entry.preview_count += 1;
            entry.preview_bytes += bytes;
        } else if (kind === 'attachment') {
            // 附件直出（笔记内嵌图片/视频）：计入下载流量
            entry.download_count += 1;
            entry.download_bytes += bytes;
        } else if (kind === 'download') {
            entry.download_count += 1;
            entry.download_bytes += bytes;
        }
    });

    next();
}

// ===== 会话级实时计数（供页面右下角浮层实时显示，含下载中的大图）=====
const sessionUsage = new Map();   // sid -> { at, bytes, cached, items:{} }

function usageLabel(path) {
    if (/^\/uploads\//.test(path)) {
        if (/\.(mp4|webm|mov|m4v)$/i.test(path)) return '视频';
        if (/\.(mp3|wav|ogg|m4a)$/i.test(path)) return '音频';
        if (/\.(png|jpe?g|gif|webp|avif|svg|bmp|ico)$/i.test(path)) return '图片';
        return '附件';
    }
    if (/^\/api\/attachments\/\d+\/(preview|download)$/.test(path)) return '附件';
    if (/^\/api\/notes\/\d+$/.test(path)) return '笔记内容';
    if (/^\/api\/notes/.test(path)) return '笔记列表';
    if (/^\/api\//.test(path)) return '接口请求';
    if (/\.(css|js|mjs|woff2?|ttf)$/i.test(path)) return '页面资源';
    return '页面';
}

function usageReset(sid, path) {
    if (!sid) return;
    sessionUsage.set(sid, { at: Date.now(), bytes: 0, cached: 0, items: {}, path: path || '' });
    if (sessionUsage.size > 2000) {
        const first = sessionUsage.keys().next();
        if (!first.done) sessionUsage.delete(first.value);
    }
}

function usageCurrent(sid) {
    const b = sid && sessionUsage.get(sid);
    if (!b) return { bytes: 0, cached: 0, items: [], age: 0 };
    const items = Object.keys(b.items)
        .map(k => ({ name: k, bytes: b.items[k] }))
        .sort((a, c) => c.bytes - a.bytes);
    return { bytes: b.bytes, cached: b.cached, items, age: Date.now() - b.at };
}

// ===== 批量 flush =====
let flushing = false;
function flush() {
    if (pendingStats.size === 0 && pendingVisitLogs.length === 0) return;
    if (flushing) return;
    flushing = true;

    const statEntries = Array.from(pendingStats.entries());
    const visitLogs = pendingVisitLogs.splice(0, pendingVisitLogs.length);
    pendingStats.clear();

    try {
        db.exec('BEGIN');

        // 写 ip_stats
        if (statEntries.length > 0) {
            const upsert = db.prepare(`
                INSERT INTO ip_stats (
                    ip, visit_count, total_bytes,
                    preview_count, preview_bytes,
                    download_count, download_bytes,
                    first_seen, last_seen,
                    last_path, last_user_agent
                ) VALUES (
                    ?, ?, ?,
                    ?, ?,
                    ?, ?,
                    datetime('now'), datetime('now'),
                    ?, ?
                )
                ON CONFLICT(ip) DO UPDATE SET
                    visit_count = visit_count + excluded.visit_count,
                    total_bytes = total_bytes + excluded.total_bytes,
                    preview_count = preview_count + excluded.preview_count,
                    preview_bytes = preview_bytes + excluded.preview_bytes,
                    download_count = download_count + excluded.download_count,
                    download_bytes = download_bytes + excluded.download_bytes,
                    last_seen = datetime('now'),
                    last_path = excluded.last_path,
                    last_user_agent = excluded.last_user_agent
            `);

            for (const [ip, e] of statEntries) {
                upsert.run(
                    ip, e.visit_count, e.total_bytes,
                    e.preview_count, e.preview_bytes,
                    e.download_count, e.download_bytes,
                    e.last_path, e.last_user_agent
                );
            }
        }

        // 写 visit_log
        if (visitLogs.length > 0) {
            const insert = db.prepare('INSERT INTO visit_log (ip, path, visited_at) VALUES (?, ?, ?)');
            for (const v of visitLogs) {
                insert.run(v.ip, v.path, v.visited_at);
            }
        }

        db.exec('COMMIT');
    } catch (err) {
        try { db.exec('ROLLBACK'); } catch (e) {}
        console.error('[accessLog] 写入失败:', err.message);
    } finally {
        flushing = false;
    }
}

setInterval(flush, FLUSH_INTERVAL_MS).unref();

process.on('SIGINT',  () => { try { flush(); } catch (e) {} });
process.on('SIGTERM', () => { try { flush(); } catch (e) {} });

module.exports = {
    middleware,
    flush,
    getClientIp,
    usageReset,
    usageCurrent
};