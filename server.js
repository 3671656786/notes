// server.js
require('./utils/bootstrap'); // 统一时区与工作目录（跨平台）
// 零依赖加载 .env：dotenv 缺失时自动兜底（避免依赖残缺导致启动失败）
require('./utils/env').loadEnv();
const express = require('express');
const http = require('http');
const session = require('express-session');
const path = require('path');
const fs = require('fs');

const app = express();
const server = http.createServer(app);

const PORT = parseInt(process.env.PORT) || 35525;
const SUBMIT_PORT = parseInt(process.env.SUBMIT_PORT) || 35530; // 投稿专用站端口
const SESSION_SECRET = process.env.SESSION_SECRET || 'suixin-notes-secret-' + Date.now();

// ==================== 反向代理信任 ====================
// 直连场景无需配置；Nginx 反代时可设置 TRUST_PROXY=1
// 让 Express 正确解析 req.ip / req.protocol（X-Forwarded-For / X-Forwarded-Proto）
const TRUST_PROXY = String(process.env.TRUST_PROXY || '').trim().toLowerCase();
if (TRUST_PROXY === '1' || TRUST_PROXY === 'true') {
    app.set('trust proxy', 1);
    console.log('🔁 已启用反向代理模式 (trust proxy = 1)');
}

// ==================== Session 安全提醒 ====================
if (SESSION_SECRET.startsWith('suixin-notes-secret-')) {
    console.warn('⚠️  未设置 SESSION_SECRET，正在使用随机密钥。重启后所有 session 将失效。');
    console.warn('   请在 .env 中设置 SESSION_SECRET=一个足够长的随机字符串');
}
// 注：会话已使用 SQLite 持久化存储（sessions.db），此处不再提示 MemoryStore

// ==================== Bot API Key 提醒 ====================
const BOT_API_KEY = String(process.env.BOT_API_KEY || '').trim();
if (!BOT_API_KEY) {
    console.warn('⚠️  未设置 BOT_API_KEY，QQ 机器人的管理接口将不可用。');
    console.warn('   如需使用，请在 .env 中设置 BOT_API_KEY=一个足够长的随机字符串');
    console.warn('   生成命令：node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"');
}

// ==================== 中间件 ====================
app.use(express.json({ limit: '20mb' }));
app.use(express.urlencoded({ limit: '20mb', extended: true }));

// 访问统计
const { middleware: accessLogMiddleware } = require('./middleware/accessLog');
const accessLogMw = accessLogMiddleware;
app.use(accessLogMw);

// 响应传输字节数统计（供前端显示查看笔记消耗的数据量）
const { middleware: dataUsageMiddleware } = require('./middleware/dataUsage');
const dataUsageMw = dataUsageMiddleware;
app.use(dataUsageMw);

// 维护模式
const { middleware: maintenanceMiddleware } = require('./middleware/maintenance');
const maintenanceMw = maintenanceMiddleware;
app.use(maintenanceMw);

// Session（主站与投稿站共用同一中间件实例与 secret）
// 持久化存储：独立 SQLite 文件 sessions.db
// —— 管理员登录态 / 人机验证通过状态不随服务重启丢失
const SQLiteSessionStore = require('./db/session-store');
const sessionStore = new SQLiteSessionStore({
    dbPath: process.env.SESSION_DB_PATH || path.join(__dirname, 'sessions.db'),
    ttlMs: 30 * 60 * 1000
});
console.log('💾 Session 持久化: SQLite (sessions.db)，重启不会丢失登录态');

const sessionMiddleware = session({
    secret: SESSION_SECRET,
    store: sessionStore,
    resave: false,
    saveUninitialized: true,
    rolling: true,
    cookie: {
        secure: false,
        httpOnly: true,
        sameSite: 'lax',
        // 会话有效期 30 分钟（rolling=true 表示「30 分钟无访问」才过期，活跃时自动续期）
        maxAge: 30 * 60 * 1000
    }
});
app.use(sessionMiddleware);

// ==================== Turnstile 全局守卫（须在静态资源之前）====================
const turnstile = require('./middleware/turnstile');
turnstile.registerRoutes(app);
app.use(turnstile.globalGuard);

// 静态资源版本化：HTML 中注入内容哈希，未变更的 js/css 走浏览器永久缓存
app.use(require('./utils/asset-version').middleware);
app.use(express.static('public', {
    index: false,
    etag: true,
    lastModified: true,
    setHeaders: (res, filePath) => {
        if (/\.html$/i.test(filePath)) {
            // HTML 必须每次校验，以便拿到最新的资源哈希（仅回 304，体积很小）
            res.setHeader('Cache-Control', 'no-cache, must-revalidate');
        } else if (/\.(js|css)$/i.test(filePath)) {
            // 带 ?v=<hash> 的资源可永久强缓存；无版本的旧引用仍每次校验
            const hasVersion = /[?&]v=/.test((res.req && res.req.url) || '');
            res.setHeader('Cache-Control', hasVersion
                ? 'public, max-age=31536000, immutable'
                : 'no-cache, must-revalidate');
        }
    }
}));

// ===== 主库上传目录静态服务 =====
const UPLOADS_NOTES_DIR_SERVER = process.env.UPLOADS_NOTES_DIR
    ? path.resolve(process.env.UPLOADS_NOTES_DIR)
    : path.join(__dirname, 'uploads/notes_files');
if (!fs.existsSync(UPLOADS_NOTES_DIR_SERVER)) {
    try { fs.mkdirSync(UPLOADS_NOTES_DIR_SERVER, { recursive: true }); } catch (e) {}
}
app.use('/uploads/notes_files', express.static(UPLOADS_NOTES_DIR_SERVER, {
    setHeaders: (res) => {
        // 附件文件名含时间戳+随机串，同 URL 内容永不变化 → 永久强缓存，回访不再耗流量
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        res.setHeader('X-Content-Type-Options', 'nosniff');
    },
    etag: true,
    lastModified: true,
    immutable: true
}));

// ==================== 路由 ====================
const authRoutes = require('./routes/auth');
const notesRoutes = require('./routes/notes');
const foldersRoutes = require('./routes/folders');
const attachmentsRoutes = require('./routes/attachments');
const codesRoutes = require('./routes/codes');
const statsRoutes = require('./routes/stats');
const submissionsRoutes = require('./routes/submissions');
const adminSubmissionsRoutes = require('./routes/admin-submissions');
const botRoutes = require('./routes/bot');                     // ✅ 新增
const adminUpdateRoutes = require('./routes/admin-update');    // 在线更新（管理员）
const adminSystemRoutes = require('./routes/admin-system');    // 重启服务 / 健康检查

app.use(authRoutes);
app.use(notesRoutes);
app.use(foldersRoutes);
app.use(attachmentsRoutes);
app.use(codesRoutes);
app.use(statsRoutes);
app.use(submissionsRoutes);
app.use(adminSubmissionsRoutes);
app.use(botRoutes);                                            // ✅ 新增
app.use(adminUpdateRoutes);                                    // 在线更新（管理员）
app.use(adminSystemRoutes);                                    // 重启 / 健康检查

// ==================== 页面路由 ====================
app.get('/',         (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.get('/note/:id', (req, res) => res.sendFile(path.join(__dirname, 'public', 'note.html')));
app.get('/admin',    (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));
app.get('/login',    (req, res) => res.sendFile(path.join(__dirname, 'public', 'login.html')));
app.get('/submit',   (req, res) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.sendFile(path.join(__dirname, 'public', 'submit.html'));
});

// ==================== 投稿专用站（独立 app，同进程共享数据库）====================
// 端口 35530，由 Nginx 反代投稿域名到此端口
// 根路径 / 直达投稿页；仅开放投稿相关接口，不暴露笔记/管理等主站能力
const { createSubmitApp } = require('./submit-site');
const submitApp = createSubmitApp({
    sessionMiddleware,
    accessLogMiddleware: accessLogMw,
    dataUsageMiddleware: dataUsageMw,
    maintenanceMiddleware: maintenanceMw,
    turnstile
});
const submitServer = http.createServer(submitApp);

// ==================== 错误处理 ====================
app.use((err, req, res, next) => {
    if (err.type === 'entity.too.large' || err.code === 'PAYLOAD_TOO_LARGE') {
        return res.status(413).json({ success: false, message: '请求数据过大' });
    }
    console.error('❌ 服务器错误:', err);
    if (!res.headersSent) {
        res.status(500).json({ success: false, message: '服务器内部错误' });
    }
});

// ==================== 启动 ====================
async function start() {
    const { initDatabase } = require('./db/init');
    await initDatabase();

    const { initSubmissionsDatabase } = require('./db/submissions-init');
    await initSubmissionsDatabase();

    let mainListening = false;
    let submitListening = false;
    function printReady() {
        if (!mainListening || !submitListening) return;
        console.log('');
        console.log('═══════════════════════════════════════');
        console.log('  📝  随心云笔记 - 独立版');
        console.log('═══════════════════════════════════════');
        console.log(`  🚀 主站:   http://localhost:${PORT}`);
        console.log(`  📬 投稿站: http://localhost:${SUBMIT_PORT}`);
        console.log(`  👤 管理员: ${process.env.ADMIN_USERNAME || 'admin'}`);
        console.log(`  🔐 密码已从 .env 读取`);
        console.log(`  📊 访问统计: 开启`);
        console.log(`  📬 投稿系统: 开启`);
        console.log(`  🤖 Bot API: ${BOT_API_KEY ? '已开启' : '未配置（BOT_API_KEY 为空）'}`);
        console.log(`  🔧 维护模式: 可用 (node maintenance.js on/off)`);
        console.log('═══════════════════════════════════════');
        console.log('');

        // 提示当前维护状态
        try {
            const { isEnabled } = require('./middleware/maintenance');
            if (isEnabled()) {
                console.log('  ⚠️  当前处于维护模式！执行 "node maintenance.js off" 恢复');
                console.log('');
            }
        } catch (e) {}
    }

    server.listen(PORT, () => { mainListening = true; printReady(); });
    submitServer.listen(SUBMIT_PORT, () => { submitListening = true; printReady(); });

    // 定时任务
    const { startCleanupTask, stopCleanupTask } = require('./services/cleanup');
    startCleanupTask();

    const { startSubmissionCleanup, stopSubmissionCleanup } = require('./services/submissionCleanup');
    startSubmissionCleanup();

    // 优雅关闭
    let shuttingDown = false;
    const shutdown = (signal) => {
        if (shuttingDown) return;
        shuttingDown = true;
        console.log(`\n🛑 收到 ${signal}，正在关闭服务...`);

        try {
            const { flush } = require('./middleware/accessLog');
            flush();
            console.log('💾 访问统计已写入');
        } catch (e) {}

        stopCleanupTask();
        stopSubmissionCleanup();

        let remaining = 2;
        const onClosed = () => {
            if (--remaining === 0) {
                console.log('✅ HTTP 服务已关闭（主站 + 投稿站）');
                try { require('./db/connection').close(); } catch (e) {}
                try { require('./db/submissions-connection').close(); } catch (e) {}
                process.exit(0);
            }
        };
        server.close(onClosed);
        submitServer.close(onClosed);

        setTimeout(() => {
            console.warn('⚠️  关闭超时，强制退出');
            try { require('./db/connection').close(); } catch (e) {}
            try { require('./db/submissions-connection').close(); } catch (e) {}
            process.exit(1);
        }, 5000).unref();
    };
    process.on('SIGINT',  () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
}

start().catch(err => {
    console.error('❌ 启动失败:', err);
    process.exit(1);
});