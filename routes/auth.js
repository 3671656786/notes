// routes/auth.js
const express = require('express');
const router = express.Router();

router.post('/api/login', (req, res) => {
    const { username, password } = req.body || {};
    const ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'admin';
    const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';

    if (!username || !password) {
        return res.status(400).json({ success: false, message: '用户名和密码不能为空' });
    }
    if (username !== ADMIN_USERNAME || password !== ADMIN_PASSWORD) {
        return res.status(401).json({ success: false, message: '用户名或密码错误' });
    }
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