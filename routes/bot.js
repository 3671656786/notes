// routes/bot.js
// 供 QQ 机器人调用的管理接口（API Key 鉴权）
// 所有路径都带 /api/bot 前缀

const express = require('express');
const router = express.Router();
const db = require('../db/connection');
const subDb = require('../db/submissions-connection');

// ==================== 常量 ====================
const BOT_API_KEY = String(process.env.BOT_API_KEY || '').trim();
const DEFAULT_MAX_USES = 10;       // 机器人创建的码默认使用次数
const HARD_MAX_USES = 999999;      // 硬上限

// ==================== 鉴权 ====================
function botAuth(req, res, next) {
    if (!BOT_API_KEY) {
        return res.status(503).json({ success: false, message: 'BOT_API_KEY 未在 .env 中配置' });
    }
    const key = String(
        req.headers['x-bot-key'] ||
        (req.body && req.body.botKey) ||
        req.query.botKey ||
        ''
    ).trim();
    if (!key || key !== BOT_API_KEY) {
        return res.status(401).json({ success: false, message: 'Bot API Key 无效' });
    }
    next();
}

router.use('/api/bot', botAuth);

// ==================== 工具 ====================
function genRandomCode(len = 8) {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let s = '';
    for (let i = 0; i < len; i++) s += chars[Math.floor(Math.random() * chars.length)];
    return s;
}

// ==================== 提取码 ====================

// 列出所有提取码（分页）
router.post('/api/bot/codes/list', (req, res) => {
    const page = Math.max(1, parseInt(req.body && req.body.page) || 1);
    const pageSize = Math.min(50, Math.max(1, parseInt(req.body && req.body.pageSize) || 10));
    const offset = (page - 1) * pageSize;
    try {
        const total = db.prepare('SELECT COUNT(*) AS c FROM download_codes').get().c;
        const rows = db.prepare(`
            SELECT id, code, max_uses, used_count, expires_at, created_at
            FROM download_codes
            ORDER BY created_at DESC
            LIMIT ? OFFSET ?
        `).all(pageSize, offset);
        const totalPages = Math.max(1, Math.ceil(total / pageSize));
        res.json({ success: true, total, page, pageSize, totalPages, codes: rows });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

// 创建提取码（支持指定次数，默认 10 次，有效期永久）
router.post('/api/bot/codes/create', (req, res) => {
    let code = req.body && req.body.code;
    let maxUses = parseInt(req.body && req.body.maxUses);
    if (isNaN(maxUses) || maxUses < 1) maxUses = DEFAULT_MAX_USES;
    if (maxUses > HARD_MAX_USES) maxUses = HARD_MAX_USES;

    if (!code || !String(code).trim()) code = genRandomCode(8);
    const trimmed = String(code).trim();
    if (trimmed.length > 64) {
        return res.status(400).json({ success: false, message: '提取码过长（最多 64 字符）' });
    }

    try {
        const exists = db.prepare('SELECT id FROM download_codes WHERE code = ?').get(trimmed);
        if (exists) return res.status(400).json({ success: false, message: '该提取码已存在' });

        const result = db.prepare(`
            INSERT INTO download_codes (code, max_uses, used_count, note_id, created_at, expires_at)
            VALUES (?, ?, 0, NULL, datetime('now'), NULL)
        `).run(trimmed, maxUses);

        res.json({
            success: true,
            id: result.lastInsertRowid,
            code: trimmed,
            maxUses,
            expiresAt: null
        });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

// 删除提取码
router.post('/api/bot/codes/delete', (req, res) => {
    const code = req.body && req.body.code;
    const id = req.body && req.body.id;
    try {
        let row;
        if (id) {
            row = db.prepare('SELECT id, code FROM download_codes WHERE id = ?').get(parseInt(id));
        } else if (code) {
            row = db.prepare('SELECT id, code FROM download_codes WHERE code = ?').get(String(code).trim());
        } else {
            return res.status(400).json({ success: false, message: '缺少 code 或 id 参数' });
        }
        if (!row) return res.json({ success: true, deleted: false, message: '提取码不存在' });
        db.prepare('DELETE FROM download_codes WHERE id = ?').run(row.id);
        res.json({ success: true, deleted: true, code: row.code });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

// ==================== 投稿码 ====================

// 列出所有投稿码（分页）
router.post('/api/bot/submission-codes/list', (req, res) => {
    const page = Math.max(1, parseInt(req.body && req.body.page) || 1);
    const pageSize = Math.min(50, Math.max(1, parseInt(req.body && req.body.pageSize) || 10));
    const offset = (page - 1) * pageSize;
    try {
        const total = subDb.prepare('SELECT COUNT(*) AS c FROM submission_codes').get().c;
        const rows = subDb.prepare(`
            SELECT id, code, note, max_uses, used_count, expires_at, enabled, created_at
            FROM submission_codes
            ORDER BY created_at DESC
            LIMIT ? OFFSET ?
        `).all(pageSize, offset);
        const totalPages = Math.max(1, Math.ceil(total / pageSize));
        res.json({ success: true, total, page, pageSize, totalPages, codes: rows });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

// 创建投稿码（支持指定次数，默认 10 次，有效期永久）
router.post('/api/bot/submission-codes/create', (req, res) => {
    let code = req.body && req.body.code;
    let note = req.body && req.body.note;
    let maxUses = parseInt(req.body && req.body.maxUses);
    if (isNaN(maxUses) || maxUses < 1) maxUses = DEFAULT_MAX_USES;
    if (maxUses > HARD_MAX_USES) maxUses = HARD_MAX_USES;

    if (!code || !String(code).trim()) code = genRandomCode(8);
    const trimmed = String(code).trim();
    if (trimmed.length > 64) {
        return res.status(400).json({ success: false, message: '投稿码过长（最多 64 字符）' });
    }

    try {
        const exists = subDb.prepare('SELECT id FROM submission_codes WHERE code = ?').get(trimmed);
        if (exists) return res.status(400).json({ success: false, message: '该投稿码已存在' });

        const result = subDb.prepare(`
            INSERT INTO submission_codes (code, note, max_uses, used_count, expires_at, enabled, created_at)
            VALUES (?, ?, ?, 0, NULL, 1, datetime('now'))
        `).run(trimmed, String(note || '').slice(0, 200), maxUses);

        res.json({
            success: true,
            id: result.lastInsertRowid,
            code: trimmed,
            maxUses,
            expiresAt: null
        });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

// 删除投稿码
router.post('/api/bot/submission-codes/delete', (req, res) => {
    const code = req.body && req.body.code;
    const id = req.body && req.body.id;
    try {
        let row;
        if (id) {
            row = subDb.prepare('SELECT id, code FROM submission_codes WHERE id = ?').get(parseInt(id));
        } else if (code) {
            row = subDb.prepare('SELECT id, code FROM submission_codes WHERE code = ?').get(String(code).trim());
        } else {
            return res.status(400).json({ success: false, message: '缺少 code 或 id 参数' });
        }
        if (!row) return res.json({ success: true, deleted: false, message: '投稿码不存在' });
        subDb.prepare('DELETE FROM submission_codes WHERE id = ?').run(row.id);
        res.json({ success: true, deleted: true, code: row.code });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

// ==================== 待审投稿（仅查看） ====================

// 列出待审投稿（分页）
router.post('/api/bot/submissions/pending', (req, res) => {
    const page = Math.max(1, parseInt(req.body && req.body.page) || 1);
    const pageSize = Math.min(50, Math.max(1, parseInt(req.body && req.body.pageSize) || 10));
    const offset = (page - 1) * pageSize;
    try {
        const total = subDb.prepare("SELECT COUNT(*) AS c FROM submissions WHERE status = 'pending'").get().c;
        const rows = subDb.prepare(`
            SELECT id, title, submitter_name, submitter_ip, created_at, updated_at,
                   (SELECT COUNT(*) FROM submission_attachments WHERE submission_id = submissions.id) AS attachCount
            FROM submissions
            WHERE status = 'pending'
            ORDER BY created_at DESC
            LIMIT ? OFFSET ?
        `).all(pageSize, offset);
        const totalPages = Math.max(1, Math.ceil(total / pageSize));
        res.json({ success: true, total, page, pageSize, totalPages, submissions: rows });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

// 查看单条待审投稿详情（仅文本，不含附件内容）
router.post('/api/bot/submissions/detail', (req, res) => {
    const id = parseInt(req.body && req.body.id);
    if (!id) return res.status(400).json({ success: false, message: '缺少 id 参数' });
    try {
        const sub = subDb.prepare(`
            SELECT id, title, content, submitter_name, submitter_contact,
                   submitter_ip, status, created_at, updated_at, reject_reason, approved_note_id,
                   (SELECT COUNT(*) FROM submission_attachments WHERE submission_id = submissions.id) AS attachCount
            FROM submissions
            WHERE id = ?
        `).get(id);
        if (!sub) return res.status(404).json({ success: false, message: '投稿不存在' });
        if (sub.status !== 'pending') {
            return res.status(400).json({ success: false, message: '该投稿不是待审状态' });
        }
        res.json({ success: true, submission: sub });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

module.exports = router;