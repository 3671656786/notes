// routes/stats.js
const express = require('express');
const router = express.Router();
const db = require('../db/connection');
const { isAdmin } = require('../middleware/auth');
const { flush } = require('../middleware/accessLog');

// ===== 公开：访问统计（今日 / 7 天 / 14 天 / 30 天 / 总）=====
let statsCache = { data: null, ts: 0 };
const STATS_CACHE_MS = 5000; // 5 秒缓存，防高频请求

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
        const allowedSort = {
            last_seen: 'last_seen DESC',
            total_bytes: 'total_bytes DESC',
            visit_count: 'visit_count DESC',
            preview_bytes: 'preview_bytes DESC',
            download_bytes: 'download_bytes DESC',
            first_seen: 'first_seen DESC'
        };
        const orderBy = allowedSort[sort] || 'last_seen DESC';

        const rows = db.prepare(`
            SELECT ip, visit_count, total_bytes,
                   preview_count, preview_bytes,
                   download_count, download_bytes,
                   first_seen, last_seen, last_path, last_user_agent
            FROM ip_stats
            ORDER BY ${orderBy}
            LIMIT ?
        `).all(limit);

        const summary = db.prepare(`
            SELECT
                COUNT(*) AS total_ips,
                COALESCE(SUM(visit_count), 0) AS total_visits,
                COALESCE(SUM(total_bytes), 0) AS total_bytes,
                COALESCE(SUM(preview_bytes), 0) AS preview_bytes,
                COALESCE(SUM(download_bytes), 0) AS download_bytes
            FROM ip_stats
        `).get();

        res.json({ success: true, stats: rows, summary });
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