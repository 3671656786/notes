// routes/auth.js
const express = require('express');
const router = express.Router();
const turnstile = require('../middleware/turnstile');
const { getClientIp, isLocalDirect } = require('../utils/ip');

// 本地直连且配置了 TURNSTILE_SKIP_LOCAL 时跳过登录人机验证（避免本机调试被锁）
function skipTurnstileForLocal(req) {
    const v = String(process.env.TURNSTILE_SKIP_LOCAL || '').trim().toLowerCase();
    const on = v === '1' || v === 'true' || v === 'yes';
    return on && isLocalDirect(req);
}

// ===== 登录失败限流：同一 IP 10 分钟内最多 10 次失败 =====
const FAIL_WINDOW_MS = 10 * 60 * 1000;
const FAIL_MAX = 10;
const failMap = new Map(); // ip -> { count, firstAt }

function isLocked(ip) {
    const rec = failMap.get(ip);
    if (!rec) return false;
    if (Date.now() - rec.firstAt > FAIL_WINDOW_MS) { failMap.delete(ip); return false; }
    return rec.count >= FAIL_MAX;
}
function recordFail(ip) {
    const now = Date.now();
    const rec = failMap.get(ip);
    if (!rec || now - rec.firstAt > FAIL_WINDOW_MS) {
        failMap.set(ip, { count: 1, firstAt: now });
    } else {
        rec.count++;
    }
}
function clearFail(ip) { failMap.delete(ip); }

router.post('/api/login', async (req, res) => {
    const { username, password, turnstileToken } = req.body || {};
    const ip = getClientIp(req) || 'unknown';

    if (isLocked(ip)) {
        return res.status(429).json({ success: false, message: '尝试过于频繁，请 10 分钟后再试' });
    }

    // 人机验证：启用时必须携带并在服务端校验通过，防止自动破解
    const needTurnstile = turnstile.ENABLED && !skipTurnstileForLocal(req);
    if (needTurnstile) {
        if (!turnstileToken) {
            return res.status(400).json({ success: false, message: '请先完成人机验证', needTurnstile: true });
        }
        const vr = await turnstile.verifyToken(turnstileToken, req);
        if (!vr.success) {
            recordFail(ip);
            return res.status(400).json({
                success: false, message: '人机验证失败，请重新验证', needTurnstile: true, codes: vr.codes || []
            });
        }
    }

    const ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'admin';
    const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';

    if (!username || !password) {
        return res.status(400).json({ success: false, message: '用户名和密码不能为空' });
    }
    if (username !== ADMIN_USERNAME || password !== ADMIN_PASSWORD) {
        recordFail(ip);
        return res.status(401).json({ success: false, message: '用户名或密码错误' });
    }
    clearFail(ip);
    req.session.isAdmin = true;
    req.session.username = username;
    res.json({ success: true, message: '登录成功', username });
});

router.post('/api/logout', (req, res) => {
    req.session.destroy(() => {
        res.json({ success: true });
    });
});

router.get('/api/me', (req, res) => {
    if (req.session && req.session.isAdmin) {
        res.json({ success: true, isAdmin: true, username: req.session.username });
    } else {
        res.json({ success: true, isAdmin: false });
    }
});

module.exports = router;