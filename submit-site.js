// submit-site.js
// 投稿专用站点（独立 Express app，与主站同进程共享数据库/会话/中间件）
//
// 端口：SUBMIT_PORT（默认 35530），投稿域名由 Nginx 反代到此端口
// 根路径 / 直达投稿页（无需输入 /submit）
// 仅开放投稿相关路由，主站的笔记/管理/文件夹等接口在此站点一律不暴露
//
// 设计取舍：
//   - 同进程双 app：避免两个 Node 进程同时写 SQLite 造成锁竞争；
//     数据库连接、Session、Turnstile 验证状态天然共享。
//   - Session  cookie 不带端口，两站点同域名主域时可共享登录态；不同域名各自独立，互不影响。

const express = require('express');
const path = require('path');
const fs = require('fs');

/**
 * 构建投稿站 Express app
 * @param {object} deps - 共享依赖
 *   - sessionMiddleware: express-session 中间件（与主站同一 secret）
 *   - accessLogMiddleware, dataUsageMiddleware, maintenanceMiddleware
 *   - turnstile: middleware/turnstile 模块
 */
function createSubmitApp(deps) {
    const app = express();

    // ---- 反向代理信任（关键：投稿站经 Nginx 反代到 35530，必须解析 X-Forwarded-For 取真实 IP）----
    // 与主站保持一致：TRUST_PROXY=1 时启用；同机 Nginx 场景 getClientIp 也会采信转发头
    const TRUST_PROXY = String(process.env.TRUST_PROXY || '').trim().toLowerCase();
    const trustProxy = TRUST_PROXY === '1' || TRUST_PROXY === 'true' || TRUST_PROXY === 'on' || TRUST_PROXY === 'yes';
    if (trustProxy) {
        app.set('trust proxy', 1);
        console.log('🔁 [投稿站] 已启用反向代理模式 (trust proxy = 1)');
    } else {
        // 即使未显式开启，同机 Nginx 的 socket 是回环地址，getClientIp 仍会采信 XFF/X-Real-IP。
        // 这里设置 'loopback'（Express 内建），确保 req.ip 在同机反代时也正确。
        app.set('trust proxy', 'loopback');
    }

    // ---- 基础中间件（与主站一致）----
    app.disable('x-powered-by');
    app.use(express.json({ limit: '20mb' }));
    app.use(express.urlencoded({ limit: '20mb', extended: true }));

    if (deps.accessLogMiddleware) app.use(deps.accessLogMiddleware);
    if (deps.dataUsageMiddleware) app.use(deps.dataUsageMiddleware);
    if (deps.maintenanceMiddleware) app.use(deps.maintenanceMiddleware);
    if (deps.sessionMiddleware) app.use(deps.sessionMiddleware);

    // IP 诊断接口：必须在 Turnstile 守卫之前注册，且仅允许本地直连访问
    const { getClientIp, socketIp, isLocalDirect } = require('./utils/ip');
    app.get('/api/submission/diag-ip', (req, res) => {
        if (!isLocalDirect(req)) {
            return res.status(403).json({ success: false, message: '仅本地可用' });
        }
        res.json({
            success: true,
            clientIp: getClientIp(req),
            socketIp: socketIp(req),
            reqIp: req.ip,
            xForwardedFor: req.headers['x-forwarded-for'] || null,
            xRealIp: req.headers['x-real-ip'] || null,
            trustProxy: app.get('trust proxy')
        });
    });

    // ---- Turnstile 人机验证（须在静态资源之前）----
    const turnstile = deps.turnstile || require('./middleware/turnstile');
    turnstile.registerRoutes(app);
    // 会话级实时流量（投稿页右下角浮层用；与主站共用 accessLog 计数）
    try {
        const usage = require('./middleware/accessLog');
        app.post('/api/usage/reset', (req, res) => {
            if (req.sessionID) usage.usageReset(req.sessionID, (req.body && req.body.path) || '');
            res.setHeader('Cache-Control', 'no-store');
            res.json({ success: true });
        });
        app.get('/api/usage/current', (req, res) => {
            res.setHeader('Cache-Control', 'no-store');
            res.json(Object.assign({ success: true }, usage.usageCurrent(req.sessionID)));
        });
        console.log('📈 投稿站流量浮层接口已启用');
    } catch (e) {
        console.warn('流量浮层接口未启用:', e.message);
    }

    app.use(turnstile.globalGuard);

    // ---- 静态资源（投稿页依赖 css/js/editor.js 等）----
    app.use(require('./utils/asset-version').middleware);
    app.use(express.static(path.join(__dirname, 'public'), {
        index: false,
        etag: true,
        lastModified: true,
        setHeaders: (res, filePath) => {
            if (/\.html$/i.test(filePath)) {
                res.setHeader('Cache-Control', 'no-cache, must-revalidate');
            } else if (/\.(js|css)$/i.test(filePath)) {
                const hasVersion = /[?&]v=/.test((res.req && res.req.url) || '');
                res.setHeader('Cache-Control', hasVersion
                    ? 'public, max-age=31536000, immutable'
                    : 'no-cache, must-revalidate');
            }
        }
    }));

    // ---- 投稿附件目录（上传后的图片/视频需要能被访问）----
    const UPLOADS_SUBMISSIONS_DIR = process.env.UPLOADS_SUBMISSIONS_DIR
        ? path.resolve(process.env.UPLOADS_SUBMISSIONS_DIR)
        : path.join(__dirname, 'uploads/submissions');
    if (!fs.existsSync(UPLOADS_SUBMISSIONS_DIR)) {
        try { fs.mkdirSync(UPLOADS_SUBMISSIONS_DIR, { recursive: true }); } catch (e) {}
    }
    app.use('/uploads/submissions', express.static(UPLOADS_SUBMISSIONS_DIR, {
        setHeaders: (res) => {
            // 投稿附件同样：文件名唯一 → 永久强缓存
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
            res.setHeader('X-Content-Type-Options', 'nosniff');
        },
        etag: true,
        lastModified: true,
        immutable: true
    }));

    // ---- 投稿相关 API（唯一开放的接口面）----
    const submissionsRoutes = require('./routes/submissions');
    app.use(submissionsRoutes);

    // 编号查询/提取码查询属于投稿流程，codes 查询接口开放（其余管理接口需 isAdmin，不放行）
    const codesRoutes = require('./routes/codes');
    app.use(codesRoutes);

    // ---- 页面路由：根路径 / 直达投稿页 ----
    function sendSubmitPage(req, res) {
        res.setHeader('X-Robots-Tag', 'noindex, nofollow');
        res.sendFile(path.join(__dirname, 'public', 'submit.html'));
    }
    app.get('/', sendSubmitPage);
    app.get('/submit', sendSubmitPage); // 兼容旧链接

    // ---- 投稿站兜底：其他页面路径也回到投稿页（避免 404 尴尬）----
    app.get(/^\/(?!api\/|uploads\/|turnstile).*/, (req, res) => {
        res.setHeader('X-Robots-Tag', 'noindex, nofollow');
        res.sendFile(path.join(__dirname, 'public', 'submit.html'));
    });

    // ---- 未匹配 API：明确 404，不泄漏主站能力 ----
    app.use('/api', (req, res) => res.status(404).json({ success: false, message: '接口不存在' }));

    // ---- 错误处理 ----
    app.use((err, req, res, next) => {
        if (err.type === 'entity.too.large' || err.code === 'PAYLOAD_TOO_LARGE') {
            return res.status(413).json({ success: false, message: '请求数据过大' });
        }
        console.error('[投稿站] 错误:', err);
        if (!res.headersSent) {
            res.status(500).json({ success: false, message: '服务器内部错误' });
        }
    });

    return app;
}

module.exports = { createSubmitApp };
