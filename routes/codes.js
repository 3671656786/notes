// routes/codes.js
const express = require('express');
const router = express.Router();
const db = require('../db/connection');
const turnstile = require('../middleware/turnstile');
const { isAdmin } = require('../middleware/auth');
const { isExpired } = require('../utils/time');
const { getClientIp } = require('../utils/ip');

// ========== 简单内存限流（针对公开查询接口） ==========
const queryRateLimit = new Map(); // ip -> { count, resetAt }
const QUERY_WINDOW_MS = 60 * 1000;   // 1 分钟
const QUERY_MAX_PER_WINDOW = 20;     // 每分钟最多 20 次

function checkQueryRateLimit(ip) {
    const now = Date.now();
    let entry = queryRateLimit.get(ip);
    if (!entry || entry.resetAt < now) {
        entry = { count: 0, resetAt: now + QUERY_WINDOW_MS };
        queryRateLimit.set(ip, entry);
    }
    entry.count++;
    return entry.count <= QUERY_MAX_PER_WINDOW;
}

// 定期清理过期条目
setInterval(() => {
    const now = Date.now();
    for (const [ip, entry] of queryRateLimit) {
        if (entry.resetAt < now) queryRateLimit.delete(ip);
    }
}, 5 * 60 * 1000).unref();

// ========== 公开：查询提取码状态（无需登录） ==========
router.post('/api/codes/query', turnstile.requireAction('code-query'), (req, res) => {
    const ip = getClientIp(req);
    if (!checkQueryRateLimit(ip)) {
        return res.status(429).json({ success: false, message: '查询过于频繁，请稍后再试' });
    }

    const { code } = req.body || {};
    if (!code || typeof code !== 'string' || !code.trim()) {
        return res.status(400).json({ success: false, message: '请输入提取码' });
    }
    const trimmed = code.trim();

    if (trimmed.length > 32) {
        return res.status(400).json({ success: false, message: '提取码格式无效' });
    }

    try {
        const record = db.prepare(
            'SELECT code, max_uses, used_count, expires_at FROM download_codes WHERE code = ?'
        ).get(trimmed);

        if (!record) {
            return res.json({
                success: true,
                exists: false,
                code: trimmed,
                status: 'not_found'
            });
        }

        const used = record.used_count || 0;
        const max = record.max_uses || 1;
        const remaining = Math.max(0, max - used);
        const expired = isExpired(record.expires_at);
        const isExhausted = remaining <= 0;

        let status = 'valid';
        if (expired) status = 'expired';
        else if (isExhausted) status = 'exhausted';

        res.json({
            success: true,
            exists: true,
            code: trimmed,
            status,
            used_count: used,
            max_uses: max,
            remaining,
            expires_at: record.expires_at || null,
            is_expired: expired,
            is_exhausted: isExhausted
        });
    } catch (err) {
        console.error('查询提取码失败:', err);
        res.status(500).json({ success: false, message: err.message });
    }
});

// ========== 管理员：列出所有提取码 ==========
router.get('/api/codes', isAdmin, (req, res) => {
    try {
        const codes = db.prepare('SELECT * FROM download_codes ORDER BY created_at DESC').all();
        res.json({ success: true, codes });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ========== 管理员：创建提取码 ==========
router.post('/api/codes', isAdmin, (req, res) => {
    const { code, maxUses = 1, expiresAt = null, noteId = null } = req.body || {};
    if (!code || !code.trim()) return res.status(400).json({ success: false, message: '提取码不能为空' });
    const maxUsesInt = parseInt(maxUses);
    if (isNaN(maxUsesInt) || maxUsesInt < 1) return res.status(400).json({ success: false, message: '使用次数必须大于0' });
    try {
        const existing = db.prepare('SELECT id FROM download_codes WHERE code = ?').get(code.trim());
        if (existing) return res.status(400).json({ success: false, message: '该提取码已存在' });
        const result = db.prepare(`
            INSERT INTO download_codes (code, max_uses, used_count, note_id, created_at, expires_at)
            VALUES (?, ?, 0, ?, datetime('now'), ?)
        `).run(code.trim(), maxUsesInt, noteId, expiresAt || null);
        res.json({ success: true, id: result.lastInsertRowid });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ========== 管理员：更新提取码 ==========
router.put('/api/codes/:id', isAdmin, (req, res) => {
    const id = parseInt(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: '无效ID' });
    const { maxUses, expiresAt } = req.body || {};
    try {
        const code = db.prepare('SELECT * FROM download_codes WHERE id = ?').get(id);
        if (!code) return res.status(404).json({ success: false, message: '提取码不存在' });
        const updates = [];
        const params = [];
        if (maxUses !== undefined) {
            const maxUsesInt = parseInt(maxUses);
            if (isNaN(maxUsesInt) || maxUsesInt < 1) return res.status(400).json({ success: false, message: '使用次数必须大于0' });
            updates.push('max_uses = ?');
            params.push(maxUsesInt);
        }
        if (expiresAt !== undefined) {
            updates.push('expires_at = ?');
            params.push(expiresAt || null);
        }
        if (!updates.length) return res.status(400).json({ success: false, message: '没有更新字段' });
        params.push(id);
        db.prepare(`UPDATE download_codes SET ${updates.join(', ')} WHERE id = ?`).run(...params);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ========== 管理员：重置使用次数 ==========
router.post('/api/codes/:id/reset', isAdmin, (req, res) => {
    const id = parseInt(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: '无效ID' });
    try {
        db.prepare('UPDATE download_codes SET used_count = 0 WHERE id = ?').run(id);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ========== 管理员：删除提取码 ==========
router.delete('/api/codes/:id', isAdmin, (req, res) => {
    const id = parseInt(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: '无效ID' });
    try {
        db.prepare('DELETE FROM download_codes WHERE id = ?').run(id);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = router;