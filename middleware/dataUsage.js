// middleware/dataUsage.js
// 在响应头中返回本次响应实际传输的字节数（X-Response-Bytes）
// 供前端统计「查看笔记消耗的数据量」
//
// 说明：
//   - JSON 响应（如 /api/notes/:id）：hook res.send，在 Express 发送前写入该头，准确可靠
//   - 流式响应（文件下载）：header 往往已发出，前端改用 Content-Length

function bodyBytes(body) {
    if (body == null) return 0;
    if (Buffer.isBuffer(body)) return body.length;
    if (typeof body === 'string') return Buffer.byteLength(body, 'utf8');
    if (typeof body === 'object') {
        try { return Buffer.byteLength(JSON.stringify(body), 'utf8'); } catch (e) { return 0; }
    }
    return 0;
}

function middleware(req, res, next) {
    // Express 的 res.json() 内部最终调用 res.send(body)，此时 header 尚未 flush
    const originalSend = res.send.bind(res);
    res.send = function (body) {
        if (!res.headersSent) {
            const bytes = bodyBytes(body);
            if (bytes > 0) {
                try {
                    res.setHeader('X-Response-Bytes', String(bytes));
                    res.setHeader('Access-Control-Expose-Headers', 'X-Response-Bytes, ETag');
                } catch (e) {}
            }
        }
        return originalSend(body);
    };

    next();
}

module.exports = { middleware };
