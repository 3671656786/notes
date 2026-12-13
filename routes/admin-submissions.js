// routes/admin-submissions.js
// 管理员投稿管理接口

const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const subDb = require('../db/submissions-connection');
const mainDb = require('../db/connection');
const { isAdmin } = require('../middleware/auth');
const { moveSubmissionToMain } = require('../services/submissionMover');

const UPLOADS_SUBMISSIONS_DIR = process.env.UPLOADS_SUBMISSIONS_DIR
    ? path.resolve(process.env.UPLOADS_SUBMISSIONS_DIR)
    : path.join(__dirname, '../uploads/submissions');

// ==================== 投稿列表 ====================
router.get('/api/admin/submissions', isAdmin, (req, res) => {
    try {
        const status = String(req.query.status || 'pending');
        const limit = Math.min(parseInt(req.query.limit) || 200, 500);

        const validStatuses = ['pending', 'approved', 'rejected', 'all'];
        const where = validStatuses.includes(status) && status !== 'all' ? 'WHERE status = ?' : '';
        const params = where ? [status] : [];

        const rows = subDb.prepare(`
            SELECT s.id, s.title, s.submitter_name, s.submitter_ip, s.status,
                   s.reject_reason, s.target_folder_id, s.approved_note_id,
                   s.reviewed_at, s.reviewer, s.created_at, s.updated_at,
                   s.query_token,
                   (SELECT COUNT(*) FROM submission_attachments WHERE submission_id = s.id) AS attachCount
            FROM submissions s
            ${where}
            ORDER BY s.updated_at DESC
            LIMIT ?
        `).all(...params, limit);

        const counts = {
            pending: subDb.prepare("SELECT COUNT(*) AS c FROM submissions WHERE status = 'pending'").get().c,
            approved: subDb.prepare("SELECT COUNT(*) AS c FROM submissions WHERE status = 'approved'").get().c,
            rejected: subDb.prepare("SELECT COUNT(*) AS c FROM submissions WHERE status = 'rejected'").get().c
        };

        res.json({ success: true, submissions: rows, counts });
    } catch (err) {
        console.error('获取投稿列表失败:', err);
        res.status(500).json({ success: false, message: err.message });
    }
});

// ==================== 投稿详情 ====================
router.get('/api/admin/submissions/:id', isAdmin, (req, res) => {
    const id = parseInt(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: '无效ID' });
    try {
        const sub = subDb.prepare('SELECT * FROM submissions WHERE id = ?').get(id);
        if (!sub) return res.status(404).json({ success: false, message: '投稿不存在' });

        const attachments = subDb.prepare(
            'SELECT id, fileUrl, fileName, fileType, fileSize FROM submission_attachments WHERE submission_id = ?'
        ).all(id);

        sub.attachments = attachments;
        res.json({ success: true, submission: sub });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ==================== 预览待审附件 ====================
router.get('/api/admin/submissions/attachment/:id/preview', isAdmin, (req, res) => {
    const id = parseInt(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: '无效ID' });
    try {
        const att = subDb.prepare('SELECT * FROM submission_attachments WHERE id = ?').get(id);
        if (!att) return res.status(404).json({ success: false, message: '附件不存在' });

        let rel = att.fileUrl.replace(/^\/+/, '');
        if (rel.startsWith('uploads/submissions/')) rel = rel.substring('uploads/submissions/'.length);
        if (rel.includes('..')) return res.status(400).json({ success: false, message: '非法路径' });

        const fullPath = path.join(UPLOADS_SUBMISSIONS_DIR, rel);
        const pathRel = path.relative(UPLOADS_SUBMISSIONS_DIR, fullPath);
        if (pathRel.startsWith('..') || path.isAbsolute(pathRel)) {
            return res.status(400).json({ success: false, message: '非法路径' });
        }
        if (!fs.existsSync(fullPath)) return res.status(404).json({ success: false, message: '文件不存在' });

        const mime = att.fileType || 'application/octet-stream';
        if (!mime.startsWith('image/') && !mime.startsWith('video/')) {
            return res.status(403).json({ success: false, message: '此类型不支持预览' });
        }

        res.setHeader('Content-Type', mime);
        res.setHeader('Content-Length', fs.statSync(fullPath).size);
        res.setHeader('Cache-Control', 'private, no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        fs.createReadStream(fullPath).pipe(res);
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ==================== 下载待审附件 ====================
router.get('/api/admin/submissions/attachment/:id/download', isAdmin, (req, res) => {
    const id = parseInt(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: '无效ID' });
    try {
        const att = subDb.prepare('SELECT * FROM submission_attachments WHERE id = ?').get(id);
        if (!att) return res.status(404).json({ success: false, message: '附件不存在' });

        let rel = att.fileUrl.replace(/^\/+/, '');
        if (rel.startsWith('uploads/submissions/')) rel = rel.substring('uploads/submissions/'.length);
        if (rel.includes('..')) return res.status(400).json({ success: false, message: '非法路径' });

        const fullPath = path.join(UPLOADS_SUBMISSIONS_DIR, rel);
        const pathRel = path.relative(UPLOADS_SUBMISSIONS_DIR, fullPath);
        if (pathRel.startsWith('..') || path.isAbsolute(pathRel)) {
            return res.status(400).json({ success: false, message: '非法路径' });
        }
        if (!fs.existsSync(fullPath)) return res.status(404).json({ success: false, message: '文件不存在' });

        const safeName = att.fileName.replace(/[\x00-\x1f\x7f\\/:*?"<>|]/g, '_');
        const encodedName = encodeURIComponent(att.fileName);
        res.setHeader('Content-Disposition', `attachment; filename="${safeName}"; filename*=UTF-8''${encodedName}`);
        res.setHeader('Content-Type', att.fileType || 'application/octet-stream');
        res.setHeader('Content-Length', fs.statSync(fullPath).size);
        res.setHeader('Cache-Control', 'private, no-store');
        fs.createReadStream(fullPath).pipe(res);
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ==================== 通过审核 ====================
router.post('/api/admin/submissions/:id/approve', isAdmin, async (req, res) => {
    const id = parseInt(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: '无效ID' });

    const { folderId = 0 } = req.body || {};
    const targetFolderId = parseInt(folderId) || 0;

    if (targetFolderId !== 0) {
        const folder = mainDb.prepare('SELECT id FROM note_folders WHERE id = ?').get(targetFolderId);
        if (!folder) return res.status(400).json({ success: false, message: '目标文件夹不存在' });
    }

    try {
        const sub = subDb.prepare('SELECT * FROM submissions WHERE id = ?').get(id);
        if (!sub) return res.status(404).json({ success: false, message: '投稿不存在' });
        if (sub.status === 'approved') return res.status(400).json({ success: false, message: '该投稿已通过' });

        const attachments = subDb.prepare(
            'SELECT * FROM submission_attachments WHERE submission_id = ?'
        ).all(id);

        const result = await moveSubmissionToMain({
            submission: sub,
            attachments,
            targetFolderId,
            reviewer: req.session?.username || 'admin'
        });

        if (!result.success) return res.status(500).json({ success: false, message: result.error });

        res.json({ success: true, noteId: result.noteId, message: '已通过，笔记已加入主库' });
    } catch (err) {
        console.error('通过投稿失败:', err);
        res.status(500).json({ success: false, message: err.message });
    }
});

// ==================== 拒绝投稿 ====================
router.post('/api/admin/submissions/:id/reject', isAdmin, (req, res) => {
    const id = parseInt(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: '无效ID' });

    const { reason = '' } = req.body || {};

    try {
        const sub = subDb.prepare('SELECT * FROM submissions WHERE id = ?').get(id);
        if (!sub) return res.status(404).json({ success: false, message: '投稿不存在' });
        if (sub.status === 'approved') return res.status(400).json({ success: false, message: '该投稿已通过，无法拒绝' });

        subDb.prepare(`
            UPDATE submissions
            SET status = 'rejected',
                reject_reason = ?,
                reviewed_at = datetime('now'),
                updated_at = datetime('now'),
                reviewer = ?
            WHERE id = ?
        `).run(String(reason).slice(0, 500), req.session?.username || 'admin', id);

        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ==================== 删除投稿 ====================
router.delete('/api/admin/submissions/:id', isAdmin, (req, res) => {
    const id = parseInt(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: '无效ID' });

    try {
        const sub = subDb.prepare('SELECT * FROM submissions WHERE id = ?').get(id);
        if (!sub) return res.status(404).json({ success: false, message: '投稿不存在' });
        if (sub.status === 'approved') {
            return res.status(400).json({ success: false, message: '该投稿已通过并进入主库，请到笔记管理中删除' });
        }

        subDb.exec('BEGIN');
        subDb.prepare('DELETE FROM submission_attachments WHERE submission_id = ?').run(id);
        subDb.prepare('DELETE FROM submissions WHERE id = ?').run(id);
        subDb.exec('COMMIT');

        const dir = path.join(UPLOADS_SUBMISSIONS_DIR, String(id));
        if (fs.existsSync(dir)) {
            try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
        }

        res.json({ success: true });
    } catch (err) {
        try { subDb.exec('ROLLBACK'); } catch (e) {}
        res.status(500).json({ success: false, message: err.message });
    }
});

// ==================== 投稿码管理 ====================
router.get('/api/admin/submission-codes', isAdmin, (req, res) => {
    try {
        const codes = subDb.prepare('SELECT * FROM submission_codes ORDER BY created_at DESC').all();
        res.json({ success: true, codes });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post('/api/admin/submission-codes', isAdmin, (req, res) => {
    const { code, note = '', maxUses = 0, expiresAt = null, enabled = 1 } = req.body || {};
    if (!code || !String(code).trim()) return res.status(400).json({ success: false, message: '投稿码不能为空' });
    const trimmed = String(code).trim();
    if (trimmed.length > 64) return res.status(400).json({ success: false, message: '投稿码不能超过 64 字符' });
    const maxUsesInt = parseInt(maxUses);
    if (isNaN(maxUsesInt) || maxUsesInt < 0) return res.status(400).json({ success: false, message: '使用次数必须 ≥ 0（0 表示无限）' });

    try {
        const existing = subDb.prepare('SELECT id FROM submission_codes WHERE code = ?').get(trimmed);
        if (existing) return res.status(400).json({ success: false, message: '该投稿码已存在' });

        const result = subDb.prepare(`
            INSERT INTO submission_codes (code, note, max_uses, used_count, expires_at, enabled, created_at)
            VALUES (?, ?, ?, 0, ?, ?, datetime('now'))
        `).run(trimmed, String(note || '').slice(0, 200), maxUsesInt, expiresAt || null, enabled ? 1 : 0);

        res.json({ success: true, id: result.lastInsertRowid });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.put('/api/admin/submission-codes/:id', isAdmin, (req, res) => {
    const id = parseInt(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: '无效ID' });
    const { note, maxUses, expiresAt, enabled } = req.body || {};

    try {
        const record = subDb.prepare('SELECT * FROM submission_codes WHERE id = ?').get(id);
        if (!record) return res.status(404).json({ success: false, message: '投稿码不存在' });

        const updates = [];
        const params = [];
        if (note !== undefined) { updates.push('note = ?'); params.push(String(note || '').slice(0, 200)); }
        if (maxUses !== undefined) {
            const maxUsesInt = parseInt(maxUses);
            if (isNaN(maxUsesInt) || maxUsesInt < 0) return res.status(400).json({ success: false, message: '使用次数必须 ≥ 0' });
            updates.push('max_uses = ?');
            params.push(maxUsesInt);
        }
        if (expiresAt !== undefined) { updates.push('expires_at = ?'); params.push(expiresAt || null); }
        if (enabled !== undefined) { updates.push('enabled = ?'); params.push(enabled ? 1 : 0); }

        if (!updates.length) return res.status(400).json({ success: false, message: '没有更新字段' });
        params.push(id);
        subDb.prepare(`UPDATE submission_codes SET ${updates.join(', ')} WHERE id = ?`).run(...params);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post('/api/admin/submission-codes/:id/reset', isAdmin, (req, res) => {
    const id = parseInt(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: '无效ID' });
    try {
        subDb.prepare('UPDATE submission_codes SET used_count = 0 WHERE id = ?').run(id);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.delete('/api/admin/submission-codes/:id', isAdmin, (req, res) => {
    const id = parseInt(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: '无效ID' });
    try {
        subDb.prepare('DELETE FROM submission_codes WHERE id = ?').run(id);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = router;