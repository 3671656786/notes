// utils/asset-version.js
// 前端静态资源内容版本化（省流量）
//
// 背景：服务器 TCP 丢包率 8%，应尽量避免重复传输 js/css。
// 做法：
//   1. 计算 public/ 下 js/css 的内容哈希（按 mtime+size 缓存，文件变了才重算）
//   2. HTML 响应里把 <script src="/x.js"> / <link href="/x.css"> 改写成 /x.js?v=<hash>
//   3. 静态资源带 ?v= 时返回 Cache-Control: public, max-age=31536000, immutable
//
// 效果：
//   - HTML 未变 → hash 不变 → 浏览器直接用本地缓存，0 请求、0 字节
//   - 服务端更新某个 js/css → hash 变化 → 只下载那个变化的文件
//   - 无需额外的 manifest 轮询请求（高丢包下每少一次 RTT 都有价值）

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const cache = new Map();   // relPath -> { mtime, size, hash }

function hashOf(relPath) {
    const clean = String(relPath || '').replace(/^\/+/, '');
    if (!clean || clean.indexOf('..') !== -1) return null;
    const abs = path.join(PUBLIC_DIR, clean);
    try {
        const st = fs.statSync(abs);
        if (!st.isFile()) return null;
        const hit = cache.get(clean);
        if (hit && hit.mtime === st.mtimeMs && hit.size === st.size) return hit.hash;
        const hash = crypto.createHash('md5').update(fs.readFileSync(abs)).digest('hex').slice(0, 10);
        cache.set(clean, { mtime: st.mtimeMs, size: st.size, hash });
        return hash;
    } catch (e) {
        return null;
    }
}

function rewriteTag(url, ext) {
    const isTarget = ext === 'js'
        ? /^\/[^"'?]+\.js$/i.test(url)
        : /^\/[^"'?]+\.css$/i.test(url);
    if (!isTarget) return null;
    const hash = hashOf(url.slice(1));
    return hash ? url + '?v=' + hash : null;
}

/** 给 HTML 中的本站 js/css 引用注入内容版本 */
function inject(html) {
    if (typeof html !== 'string' || !html) return html;
    return html
        .replace(/(<script\b[^>]*\bsrc=["'])(\/[^"']+\.js)([^"']*)(["'])/gi,
            (full, pre, url, tail, quote) => {
                const v = rewriteTag(url, 'js');
                return v ? pre + v + tail + quote : full;
            })
        .replace(/(<link\b[^>]*\bhref=["'])(\/[^"']+\.css)([^"']*)(["'])/gi,
            (full, pre, url, tail, quote) => {
                const v = rewriteTag(url, 'css');
                return v ? pre + v + tail + quote : full;
            });
}

/** 中间件：对 text/html 响应注入版本参数（兼容 express.static 的流式输出） */
function middleware(req, res, next) {
    const origEnd = res.end.bind(res);
    const origWrite = res.write.bind(res);
    const origSetHeader = res.setHeader.bind(res);
    const origRemoveHeader = res.removeHeader.bind(res);
    let isHtml = false;
    let buf = [];

    res.setHeader = function (name, value) {
        const k = String(name).toLowerCase();
        if (k === 'content-type' && /text\/html/i.test(String(value))) isHtml = true;
        return origSetHeader(name, value);
    };

    res.removeHeader = function (name) {
        const k = String(name).toLowerCase();
        if (isHtml && k === 'content-length') return;
        return origRemoveHeader(name);
    };

    // express.static 用 stream.pipe(res) → 走 write，end 时无 chunk，需缓存后统一改写
    res.write = function (chunk, encoding, cb) {
        if (isHtml && chunk != null && (typeof chunk === 'string' || Buffer.isBuffer(chunk))) {
            buf.push(typeof chunk === 'string'
                ? chunk
                : chunk.toString(typeof encoding === 'string' ? encoding : 'utf8'));
            if (typeof cb === 'function') cb();
            return true;
        }
        return origWrite.apply(res, arguments);
    };

    res.end = function (chunk, encoding, cb) {
        if (isHtml) {
            if (chunk != null && typeof chunk !== 'function') {
                buf.push(typeof chunk === 'string'
                    ? chunk
                    : chunk.toString(typeof encoding === 'string' ? encoding : 'utf8'));
            }
            const out = inject(buf.join(''));
            buf = [];
            origRemoveHeader('content-length');   // 注入后长度变了
            res.setHeader('Content-Length', Buffer.byteLength(out, 'utf8'));
            return origEnd(out, 'utf8', cb);
        }
        return origEnd.apply(res, arguments);
    };

    next();
}

module.exports = { hashOf, inject, middleware };
