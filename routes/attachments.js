// routes/attachments.js
const express = require('express');
const router = express.Router();
const turnstile = require('../middleware/turnstile');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const db = require('../db/connection');
const { isAdmin, optionalAdmin } = require('../middleware/auth');
const { cleanupOrphans } = require('../services/cleanup');
const { isExpired } = require('../utils/time');

const UPLOADS_DIR = process.env.UPLOADS_NOTES_DIR
    ? path.resolve(process.env.UPLOADS_NOTES_DIR)
    : path.join(__dirname, '../uploads/notes_files');

if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOADS_DIR),
    filename: (req, file, cb) => {
        const unique = Date.now() + '-' + Math.round(Math.random() * 1E9);
        const ext = path.extname(file.originalname);
        cb(null, unique + ext);
    }
});
const upload = multer({ storage, limits: { fileSize: 50 * 1024 * 1024 } });

function getSafeFilePath(fileUrl) {
    if (!fileUrl || typeof fileUrl !== 'string') return null;
    let relative = fileUrl.replace(/^\/+/, '').replace(/\\/g, '/');
    if (relative.startsWith('uploads/notes_files/')) relative = relative.substring('uploads/notes_files/'.length);
    else if (relative.startsWith('notes_files/')) relative = relative.substring('notes_files/'.length);
    if (relative.includes('..') || !relative) return null;
    const fullPath = path.join(UPLOADS_DIR, relative);
    const rel = path.relative(UPLOADS_DIR, fullPath);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
    return fullPath;
}

function inferMime(att) {
    let mime = att.fileType;
    if (mime) return mime;
    const ext = path.extname(att.fileName || att.fileUrl || '').toLowerCase().replace('.', '');
    const mimeMap = {
        jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
        webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp',
        mp4: 'video/mp4', webm: 'video/webm', ogg: 'video/ogg',
        mov: 'video/quicktime', avi: 'video/x-msvideo', mkv: 'video/x-matroska'
    };
    return mimeMap[ext] || null;
}

// 管理员：上传附件
router.post('/api/attachments/upload', isAdmin, upload.array('files', 20), (req, res) => {
    if (!req.files || !req.files.length) return res.status(400).json({ success: false, message: '未上传文件' });
    const attachments = req.files.map(f => ({
        fileUrl: `/uploads/notes_files/${f.filename}`,
        fileName: f.originalname,
        fileType: f.mimetype,
        fileSize: f.size
    }));
    res.json({ success: true, attachments });
});

// 公开：下载（必须提取码）
router.post('/api/attachments/:id/download', turnstile.requireAction('download'), optionalAdmin, (req, res) => {
    const id = parseInt(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: '无效ID' });

    try {
        const att = db.prepare('SELECT * FROM note_attachments WHERE id = ?').get(id);
        if (!att) return res.status(404).json({ success: false, message: '附件不存在' });

        const isAdminUser = req.isAdmin;

        if (!isAdminUser) {
            const code = (req.body && req.body.code) || req.query.code;
            if (!code) {
                return res.status(403).json({ success: false, message: '需要提取码才能下载', needCode: true });
            }
            // 先按时间戳判断过期，避免 ISO/本地时间字符串直接比较导致 8 小时偏差
            const record = db.prepare('SELECT * FROM download_codes WHERE code = ?').get(code);
            if (!record) return res.status(403).json({ success: false, message: '提取码无效', needCode: true });
            if (isExpired(record.expires_at)) return res.status(403).json({ success: false, message: '提取码已过期', needCode: true });
            if (record.used_count >= record.max_uses) return res.status(403).json({ success: false, message: '提取码已用完', needCode: true });

            // 原子递增并再次校验次数，防止并发超额使用
            const result = db.prepare(`
                UPDATE download_codes
                SET used_count = used_count + 1
                WHERE id = ? AND used_count < max_uses
            `).run(record.id);
            if (result.changes === 0) {
                return res.status(403).json({ success: false, message: '提取码已用完', needCode: true });
            }
        }

        const filePath = getSafeFilePath(att.fileUrl);
        if (!filePath || !fs.existsSync(filePath)) {
            return res.status(404).json({ success: false, message: '文件不存在' });
        }

        const stat = fs.statSync(filePath);
        const safeName = att.fileName.replace(/[\x00-\x1f\x7f\\/:*?"<>|]/g, '_');
        const encodedName = encodeURIComponent(att.fileName);
        res.setHeader('Content-Disposition', `attachment; filename="${safeName}"; filename*=UTF-8''${encodedName}`);
        res.setHeader('Content-Type', att.fileType || 'application/octet-stream');
        res.setHeader('Content-Length', stat.size);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, no-store');

        fs.createReadStream(filePath).pipe(res);
    } catch (err) {
        console.error('下载失败:', err);
        res.status(500).json({ success: false, message: err.message });
    }
});

// 公开：预览（图片/视频）—— ETag + 长缓存 30 天
router.get('/api/attachments/:id/preview', (req, res) => {
    const id = parseInt(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: '无效ID' });

    try {
        const att = db.prepare('SELECT * FROM note_attachments WHERE id = ?').get(id);
        if (!att) return res.status(404).json({ success: false, message: '附件不存在' });

        const mime = inferMime(att);
        if (!mime || (!mime.startsWith('image/') && !mime.startsWith('video/'))) {
            return res.status(403).json({ success: false, message: '此类型不支持预览' });
        }

        const filePath = getSafeFilePath(att.fileUrl);
        if (!filePath || !fs.existsSync(filePath)) {
            return res.status(404).json({ success: false, message: '文件不存在' });
        }

        const stat = fs.statSync(filePath);

        // ETag：大小 + 修改时间（附件改名也会变，更准确）
        const etag = 'W/"' + stat.size.toString(16) + '-' + Math.floor(stat.mtimeMs).toString(16) + '"';

        // ✅ 长缓存：30 天。命中 304 走这条路
        const CACHE_MAX_AGE = 2592000;

        // 命中 304，浏览器直接用本地缓存
        const clientEtag = req.headers['if-none-match'];
        if (clientEtag && clientEtag === etag) {
            res.setHeader('ETag', etag);
            res.setHeader('Cache-Control', `private, max-age=${CACHE_MAX_AGE}, immutable`);
            return res.status(304).end();
        }

        res.setHeader('Content-Type', mime);
        res.setHeader('Content-Length', stat.size);
        res.setHeader('Content-Disposition', 'inline');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', `private, max-age=${CACHE_MAX_AGE}, immutable`);
        res.setHeader('ETag', etag);
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        res.setHeader('X-Frame-Options', 'SAMEORIGIN');
        res.setHeader('Referrer-Policy', 'no-referrer');

        fs.createReadStream(filePath).pipe(res);
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// 公开：按 fileUrl 反查
router.get('/api/attachments/lookup', (req, res) => {
    const { url } = req.query;
    if (!url) return res.status(400).json({ success: false, message: '缺少 url 参数' });
    try {
        const att = db.prepare('SELECT id, fileName, fileType, fileSize FROM note_attachments WHERE fileUrl = ?').get(url);
        if (att) return res.json({ success: true, attachment: att });

        const filename = String(url).split('?')[0].split('#')[0].split('/').pop();
        if (filename) {
            const list = db.prepare('SELECT id, fileName, fileType, fileSize, fileUrl FROM note_attachments WHERE fileUrl LIKE ?').all('%' + filename);
            if (list.length > 0) return res.json({ success: true, attachment: list[0] });
        }
        res.json({ success: false, message: '未找到匹配的附件' });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// 管理员：删除附件
router.delete('/api/attachments/:id', isAdmin, (req, res) => {
    const id = parseInt(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: '无效ID' });
    try {
        const att = db.prepare('SELECT * FROM note_attachments WHERE id = ?').get(id);
        if (!att) return res.status(404).json({ success: false, message: '附件不存在' });
        db.prepare('DELETE FROM note_attachments WHERE id = ?').run(id);
        const filePath = getSafeFilePath(att.fileUrl);
        if (filePath && fs.existsSync(filePath)) fs.unlink(filePath, () => {});
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// 管理员：手动触发孤儿附件清理
router.post('/api/admin/cleanup-orphans', isAdmin, async (req, res) => {
    try {
        const r = await cleanupOrphans();
        res.json({ success: true, checked: r.checked, deleted: r.deleted, skipped: r.skipped, errors: r.errors });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

module.exports = router;