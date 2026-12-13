// routes/admin-update.js
// 管理员在线更新 API（需管理员登录）
// 复用 scripts/auto-update.js，所有操作在服务端执行，受 isAdmin 保护

const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { isAdmin } = require('../middleware/auth');

const ROOT = path.resolve(__dirname, '..');
const UPDATE_SCRIPT = path.join(ROOT, 'scripts', 'auto-update.js');
const CONFIG_FILE = path.join(ROOT, 'update-config.json');

// 记录最近一次更新任务的输出（内存，重启即清空）
let lastJob = null;

function runUpdate(action, extraArgs) {
    if (lastJob && lastJob.running) {
        return { running: true, job: publicJob(lastJob) };
    }
    const args = [UPDATE_SCRIPT, action].concat(extraArgs || []);
    lastJob = {
        action,
        running: true,
        startedAt: new Date().toISOString(),
        finishedAt: null,
        exitCode: null,
        output: ''
    };
    const child = spawn(process.execPath, args, {
        cwd: ROOT,
        env: Object.assign({}, process.env),
        windowsHide: true
    });
    const append = (chunk) => {
        const s = chunk.toString('utf8');
        lastJob.output += s;
        // 限制输出长度，避免内存膨胀
        if (lastJob.output.length > 200000) {
            lastJob.output = lastJob.output.slice(-100000);
        }
    };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    child.on('close', (code) => {
        lastJob.running = false;
        lastJob.finishedAt = new Date().toISOString();
        lastJob.exitCode = code;
    });
    return { running: true, job: publicJob(lastJob) };
}

function publicJob(j) {
    if (!j) return null;
    return {
        action: j.action,
        running: j.running,
        startedAt: j.startedAt,
        finishedAt: j.finishedAt,
        exitCode: j.exitCode,
        output: j.output.slice(-12000) // 只回传尾部，避免过长
    };
}

// 读取/保存更新源配置
function readConfig() {
    try {
        return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    } catch (e) {
        return { source: 'ssh' };
    }
}

// ========== 路由（全部需管理员）==========

router.get('/api/admin/update/status', isAdmin, (req, res) => {
    res.json({ success: true, job: publicJob(lastJob), config: readConfig() });
});

router.get('/api/admin/update/check', isAdmin, (req, res) => {
    const r = runUpdate('check');
    res.json({ success: true, ...r });
});

router.post('/api/admin/update/pull', isAdmin, (req, res) => {
    const restart = req.body && req.body.restart ? ['--restart'] : [];
    const r = runUpdate('pull', restart);
    res.json({ success: true, ...r });
});

router.post('/api/admin/update/fill', isAdmin, (req, res) => {
    const r = runUpdate('fill');
    res.json({ success: true, ...r });
});

router.post('/api/admin/update/rollback', isAdmin, (req, res) => {
    const r = runUpdate('rollback');
    res.json({ success: true, ...r });
});

// 切换更新源：ssh / https / proxy
router.post('/api/admin/update/source', isAdmin, (req, res) => {
    const source = String((req.body && req.body.source) || '').toLowerCase();
    if (!['proxy', 'token'].includes(source)) {
        return res.status(400).json({ success: false, message: '无效的更新源' });
    }
    try {
        const cfg = readConfig();
        cfg.source = source;
        fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
        res.json({ success: true, source, message: `更新源已切换为 ${source}` });
    } catch (e) {
        res.status(500).json({ success: false, message: '保存配置失败: ' + e.message });
    }
});

module.exports = router;
