// routes/stats.js
const express = require('express');
const router = express.Router();
const db = require('../db/connection');
const { isAdmin } = require('../middleware/auth');
const { flush } = require('../middleware/accessLog');

// ===== 公开：访问统计（今日 / 7 天 / 14 天 / 30 天 / 总）=====
let statsCache = { data: null, ts: 0 };
const STATS_CACHE_MS = 5000; // 5 秒缓存，防高频请求


// ===== 会话级实时流量（页面右下角浮层用）=====
// 复用 accessLog 的字节统计，天然包含图片/视频（含下载中的增量）
router.post('/api/usage/reset', (req, res) => {
    try {
        const { usageReset } = require('../middleware/accessLog');
        if (req.sessionID) usageReset(req.sessionID, (req.body && req.body.path) || '');
        res.setHeader('Cache-Control', 'no-store');
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

router.get('/api/usage/current', (req, res) => {
    try {
        const { usageCurrent } = require('../middleware/accessLog');
        res.setHeader('Cache-Control', 'no-store');
        res.json(Object.assign({ success: true }, usageCurrent(req.sessionID)));
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

router.get('/api/stats/visits', (req, res) => {
    const now = Date.now();
    if (statsCache.data && now - statsCache.ts < STATS_CACHE_MS) {
        return res.json(statsCache.data);
    }

    try {
        // 先 flush 内存中还未落库的数据，保证统计实时
        try { flush(); } catch (e) {}

        const nowDate = new Date();
        const todayStart = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate(), 0, 0, 0);
        const weekAgo      = new Date(nowDate.getTime() -  7 * 86400000);
        const fortnightAgo = new Date(nowDate.getTime() - 14 * 86400000);
        const monthAgo     = new Date(nowDate.getTime() - 30 * 86400000);

        // 存的是 UTC ISO 字符串，用 ISO 边界比较
        const toIso = (d) => d.toISOString();

        const countStmt = db.prepare('SELECT COUNT(*) AS c FROM visit_log WHERE visited_at >= ?');

        const today     = countStmt.get(toIso(todayStart)).c     || 0;
        const week      = countStmt.get(toIso(weekAgo)).c        || 0;
        const fortnight = countStmt.get(toIso(fortnightAgo)).c   || 0;
        const month     = countStmt.get(toIso(monthAgo)).c       || 0;
        const total     = db.prepare('SELECT COUNT(*) AS c FROM visit_log').get().c || 0;

        const result = {
            success: true,
            today,
            week,
            fortnight,
            month,
            total
        };
        statsCache = { data: result, ts: now };
        res.json(result);
    } catch (err) {
        console.error('获取访问统计失败:', err);
        res.status(500).json({ success: false, message: err.message });
    }
});

// ===== 管理员：获取 IP 统计列表 =====
router.get('/api/admin/ip-stats', isAdmin, (req, res) => {
    try {
        try { flush(); } catch (e) {}

        const limit = Math.min(parseInt(req.query.limit) || 200, 1000);
        const sort = String(req.query.sort || 'last_seen');
        const ipFilter = String(req.query.ip || '').trim();
        const from = String(req.query.from || '').trim();   // YYYY-MM-DD
        const to = String(req.query.to || '').trim();

        const allowedSort = {
            last_seen: 'last_seen DESC',
            total_bytes: 'total_bytes DESC',
            visit_count: 'visit_count DESC',
            preview_bytes: 'preview_bytes DESC',
            download_bytes: 'download_bytes DESC',
            first_seen: 'first_seen DESC'
        };
        const orderBy = allowedSort[sort] || 'last_seen DESC';

        // ---- 时间范围：用 visit_log 圈定"该时间段内有访问"的 IP，并附带区间访问次数 ----
        let rangeMap = null;
        if (from || to) {
            const w = [];
            const p = [];
            // 按「本地日期」比较（visited_at 存的是 UTC ISO，直接比字符串会差 8 小时）
            if (from) { w.push("date(visited_at,'localtime') >= ?"); p.push(from); }
            if (to) { w.push("date(visited_at,'localtime') <= ?"); p.push(to); }
            const rows = db.prepare(`
                SELECT ip, COUNT(*) AS c, MAX(visited_at) AS last_at
                FROM visit_log
                WHERE ${w.join(' AND ')}
                GROUP BY ip
            `).all(...p);
            rangeMap = new Map(rows.map(r => [r.ip, r]));
        }

        let rows = db.prepare(`
            SELECT ip, visit_count, total_bytes,
                   preview_count, preview_bytes,
                   download_count, download_bytes,
                   first_seen, last_seen, last_path, last_user_agent
            FROM ip_stats
            WHERE (? = '' OR ip LIKE '%' || ? || '%')
            ORDER BY ${orderBy}
            LIMIT ?
        `).all(ipFilter, ipFilter, limit);

        // 有日期范围时：只保留区间内活跃的 IP，并附加区间访问数
        if (rangeMap) {
            rows = rows
                .filter(r => rangeMap.has(r.ip))
                .map(r => Object.assign({}, r, {
                    range_visits: (rangeMap.get(r.ip) || {}).c || 0,
                    range_last_at: (rangeMap.get(r.ip) || {}).last_at || null
                }))
                .sort((a, b) => (b.range_visits || 0) - (a.range_visits || 0));
        }

        const summary = db.prepare(`
            SELECT
                COUNT(*) AS total_ips,
                COALESCE(SUM(visit_count), 0) AS total_visits,
                COALESCE(SUM(total_bytes), 0) AS total_bytes,
                COALESCE(SUM(preview_bytes), 0) AS preview_bytes,
                COALESCE(SUM(download_bytes), 0) AS download_bytes
            FROM ip_stats
        `).get();

        res.json({ success: true, stats: rows, summary, filtered: !!rangeMap || !!ipFilter });
    } catch (err) {
        console.error('获取 IP 统计失败:', err);
        res.status(500).json({ success: false, message: err.message });
    }
});

// ===== 管理员：删除单个 IP 记录 =====
router.delete('/api/admin/ip-stats/:ip', isAdmin, (req, res) => {
    const ip = String(req.params.ip || '').trim();
    if (!ip) return res.status(400).json({ success: false, message: '无效 IP' });
    try {
        db.prepare('DELETE FROM ip_stats WHERE ip = ?').run(ip);
        db.prepare('DELETE FROM visit_log WHERE ip = ?').run(ip);
        statsCache = { data: null, ts: 0 };
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ===== 管理员：清空所有统计 =====
router.delete('/api/admin/ip-stats', isAdmin, (req, res) => {
    try {
        db.prepare('DELETE FROM ip_stats').run();
        db.prepare('DELETE FROM visit_log').run();
        statsCache = { data: null, ts: 0 };
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = router;