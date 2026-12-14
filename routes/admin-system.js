// routes/admin-system.js
// 管理员系统操作：重启服务
// 说明：
//   - 仅管理员可调用（isAdmin）
//   - 优先交给 pm2：直接 process.exit(0)，由 pm2 autorestart 拉起（最稳，不会双开抢端口）
//   - 非 pm2 环境：延迟 1.5s 由独立进程重新拉起 server.js，再退出当前进程
//   - 会话已持久化到 sessions.db，重启不会导致管理员登录态 / 验证状态丢失

const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { isAdmin } = require('../middleware/auth');

const ROOT = path.resolve(__dirname, '..');
const SERVER_ENTRY = path.join(ROOT, 'server.js');
const RESPAWN_SCRIPT = path.join(ROOT, 'scripts', 'respawn.js');
const RESTART_LOG = path.join(ROOT, 'logs', 'restart.log');
const PORT = parseInt(process.env.PORT, 10) || 35525;
try { fs.mkdirSync(path.join(ROOT, 'logs'), { recursive: true }); } catch (e) {}

let restartingAt = 0;

function isUnderPm2() {
    return process.env.pm_id !== undefined && process.env.pm_id !== '';
}

/** 重启自身：先响应请求，再延迟执行，避免把返回掐断 */
function restartSelf() {
    try {
        if (isUnderPm2()) {
            // pm2: 退出即可，autorestart 会立即拉起（最稳，不会双开）
            process.exit(0);
        }

        // 非 pm2：交给独立守护脚本——轮询端口释放后再拉起，日志写 logs/restart.log
        const out = fs.openSync(RESTART_LOG, 'a');
        const helper = spawn(process.execPath, [RESPAWN_SCRIPT, '--port', String(PORT)], {
            cwd: ROOT,
            detached: true,
            stdio: ['ignore', out, out],
            env: process.env
        });
        helper.unref();
        process.exit(0);
    } catch (e) {
        process.exit(1);
    }
}

router.post('/api/admin/restart', isAdmin, async (req, res) => {
    const now = Date.now();
    if (now - restartingAt < 10000) {
        return res.status(429).json({ success: false, message: '重启过于频繁，请稍候' });
    }

    // ① pm2 托管：退出即可，pm2 autorestart 立即拉起（服务器标准路径）
    if (isUnderPm2()) {
        restartingAt = now;
        res.json({ success: true, mode: 'pm2', message: '服务正在重启，约 3 秒后自动恢复' });
        setTimeout(() => process.exit(0), 400);
        return;
    }

    // ② 非 pm2：不冒险退出（脱离父进程在部分环境会被回收，导致站点直接停掉）
    return res.status(501).json({
        success: false,
        mode: 'manual',
        message: '当前进程未由 pm2 托管，自动重启已禁用（避免站点停掉）。请执行：suixin restart'
    });
});


// ===== 人机验证统计（管理员）=====
// 支持：按天/时间范围、IP 模糊查询、结果过滤
router.get('/api/admin/turnstile-stats', isAdmin, (req, res) => {
    try {
        const db = require('../db/connection');
        const from = String(req.query.from || '').trim();   // YYYY-MM-DD
        const to = String(req.query.to || '').trim();       // YYYY-MM-DD
        const ip = String(req.query.ip || '').trim();
        const result = String(req.query.result || '').trim(); // pass|fail|blocked

        const where = [];
        const params = [];
        // 按本地日期比较（created_at 为 UTC ISO）
        if (from) { where.push("date(created_at,'localtime') >= ?"); params.push(from); }
        if (to) { where.push("date(created_at,'localtime') <= ?"); params.push(to); }
        if (ip) { where.push('ip LIKE ?'); params.push('%' + ip + '%'); }
        if (result) { where.push('result = ?'); params.push(result); }
        const whereSql = where.length ? ('WHERE ' + where.join(' AND ')) : '';

        const byIp = db.prepare(`
            SELECT ip,
                   SUM(CASE WHEN result='pass' THEN 1 ELSE 0 END) AS pass_count,
                   SUM(CASE WHEN result='fail' THEN 1 ELSE 0 END) AS fail_count,
                   SUM(CASE WHEN result='blocked' THEN 1 ELSE 0 END) AS blocked_count,
                   COUNT(*) AS total,
                   MAX(created_at) AS last_at,
                   MIN(created_at) AS first_at
            FROM turnstile_events
            ${whereSql}
            GROUP BY ip
            ORDER BY total DESC
            LIMIT 300
        `).all(...params);

        const summary = db.prepare(`
            SELECT COUNT(*) AS total,
                   SUM(CASE WHEN result='pass' THEN 1 ELSE 0 END) AS pass_count,
                   SUM(CASE WHEN result='fail' THEN 1 ELSE 0 END) AS fail_count,
                   SUM(CASE WHEN result='blocked' THEN 1 ELSE 0 END) AS blocked_count,
                   COUNT(DISTINCT ip) AS ips
            FROM turnstile_events ${whereSql}
        `).get(...params);

        // 每条明细（最近 200 条，便于核对时间）
        const events = db.prepare(`
            SELECT ip, action, result, path, reason, created_at
            FROM turnstile_events ${whereSql}
            ORDER BY id DESC LIMIT 200
        `).all(...params);

        res.json({ success: true, summary: summary || {}, byIp, events });
    } catch (err) {
        console.error('获取验证统计失败:', err);
        res.status(500).json({ success: false, message: err.message });
    }
});

/** 轻量健康检查：前端重启后轮询用 */
router.get('/api/health', (req, res) => {
    res.json({ success: true, ok: true, uptime: Math.round(process.uptime()), pid: process.pid });
});

module.exports = router;
