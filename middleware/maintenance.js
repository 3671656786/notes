// middleware/maintenance.js
// 维护模式中间件
// - 监听 maintenance.json 状态文件
// - 启用时拦截所有请求（除维护页面本身）
// - API 请求返回 503 JSON，页面请求返回维护页面

const fs = require('fs');
const path = require('path');

const STATE_FILE = process.env.MAINTENANCE_FILE
    ? path.resolve(process.env.MAINTENANCE_FILE)
    : path.join(__dirname, '..', 'maintenance.json');

const MAINTENANCE_PAGE = path.join(__dirname, '..', 'public', 'maintenance.html');

console.log(`🔧 维护状态文件: ${STATE_FILE}`);

// ==================== 状态缓存 ====================
let state = { enabled: false, message: '', startedAt: null };

function loadState() {
    try {
        if (!fs.existsSync(STATE_FILE)) {
            if (state.enabled) {
                console.log('🔧 维护状态文件不存在，自动切换到正常模式');
            }
            state = { enabled: false, message: '', startedAt: null };
            return;
        }
        const raw = fs.readFileSync(STATE_FILE, 'utf8');
        if (!raw.trim()) {
            state = { enabled: false, message: '', startedAt: null };
            return;
        }
        const obj = JSON.parse(raw);
        const wasEnabled = state.enabled;
        state = {
            enabled: !!obj.enabled,
            message: obj.message || '',
            startedAt: obj.startedAt || null
        };
        if (wasEnabled !== state.enabled) {
            if (state.enabled) {
                console.log(`🔴 维护模式已开启${state.message ? '（' + state.message + '）' : ''}`);
            } else {
                console.log('🟢 维护模式已关闭，网站恢复正常');
            }
        }
    } catch (e) {
        // 解析失败，视为关闭
        state = { enabled: false, message: '', startedAt: null };
    }
}

// 启动时加载
loadState();

// 监听文件变化（1 秒轮询，能感知文件创建/删除/修改）
try {
    fs.watchFile(STATE_FILE, { interval: 1000 }, () => {
        loadState();
    });
} catch (e) {
    console.error('⚠️  监听维护状态文件失败:', e.message);
}

// 兜底：每 10 秒强制重新加载
setInterval(loadState, 10000).unref();

// ==================== 页面缓存 ====================
let pageCache = null;
let pageCacheMtime = 0;

function loadMaintenancePage() {
    try {
        const stat = fs.statSync(MAINTENANCE_PAGE);
        if (pageCache && pageCacheMtime === stat.mtimeMs) {
            return pageCache;
        }
        const html = fs.readFileSync(MAINTENANCE_PAGE, 'utf8');
        pageCache = html;
        pageCacheMtime = stat.mtimeMs;
        return html;
    } catch (e) {
        // 页面文件不存在时使用内联兜底页面
        return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>网站维护中</title>
<style>
* { margin: 0; padding: 0; box-sizing: border-box; }
body {
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'PingFang SC', 'Microsoft YaHei', sans-serif;
    background: linear-gradient(135deg, #16382f 0%, #0e241e 100%);
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
    color: #fff;
    text-align: center;
}
.box {
    max-width: 480px;
    background: rgba(255, 255, 255, 0.12);
    backdrop-filter: blur(10px);
    border-radius: 20px;
    padding: 48px 32px;
    box-shadow: 0 20px 60px rgba(0, 0, 0, 0.25);
}
.icon { font-size: 64px; margin-bottom: 16px; }
h1 { font-size: 24px; margin-bottom: 12px; }
p { font-size: 15px; opacity: 0.9; line-height: 1.7; }
</style>
</head>
<body>
<div class="box">
    <div class="icon">🔧</div>
    <h1>网站正在维护中</h1>
    <p>{{MESSAGE}}</p>
    <p style="margin-top:16px;font-size:13px;opacity:0.7;">请稍后再试，感谢您的理解</p>
</div>
</body>
</html>`;
    }
}

function renderPage(message) {
    let html = loadMaintenancePage();
    // 转义消息，防止 XSS
    const safeMsg = String(message || '网站正在维护中，请稍后再试')
        .replace(/[&<>"']/g, m => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        })[m]);
    // 替换占位符（页面里用 {{MESSAGE}} 标记）
    html = html.replace(/\{\{MESSAGE\}\}/g, safeMsg);
    // 注入开启时间（可选）
    const startedAt = state.startedAt
        ? String(state.startedAt).replace(/[&<>"']/g, m => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        })[m])
        : '';
    html = html.replace(/\{\{STARTED_AT\}\}/g, startedAt);
    return html;
}

// ==================== 中间件 ====================
function middleware(req, res, next) {
    if (!state.enabled) return next();

    const p = req.path;

    // 放行维护页面本身及其静态资源（如果有独立的 css）
    if (p === '/maintenance.html' || p === '/maintenance.css') {
        return next();
    }

    // ===== API 请求：返回 JSON =====
    if (p.startsWith('/api/')) {
        res.status(503);
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.setHeader('Retry-After', '300');
        return res.json({
            success: false,
            maintenance: true,
            message: state.message || '网站正在维护中，请稍后再试',
            startedAt: state.startedAt || null
        });
    }

    // ===== 其他所有请求：返回维护页面 =====
    try {
        const html = renderPage(state.message);
        res.status(503);
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.setHeader('Retry-After', '300');
        res.setHeader('X-Robots-Tag', 'noindex, nofollow');
        res.send(html);
    } catch (e) {
        console.error('❌ 渲染维护页面失败:', e.message);
        res.status(503).send('网站正在维护中，请稍后再试');
    }
}

// ==================== 对外接口 ====================
function isEnabled() {
    return state.enabled;
}

function getState() {
    return { ...state };
}

module.exports = {
    middleware,
    isEnabled,
    getState
};