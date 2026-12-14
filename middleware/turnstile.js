// middleware/turnstile.js
// Cloudflare Turnstile 人机验证（防代理下载 / 自动脚本偷文件）
//
// - .env 中 TURNSTILE_SITE_KEY 与 TURNSTILE_SECRET_KEY 都填写才启用，否则完全关闭
// - 支持两种交互模式：无感自动通过（managed）、风险较高时要求点击（interactive），
//   由 Cloudflare 按风险自动决定，前端 widget 原生兼容
// - 验证成功后写入 session，TTL 内不再重复验证

const path = require('path');
const fs = require('fs');
const { isLocalDirect, getClientIp } = require('../utils/ip');

// 本地 127.0.0.1 / localhost 直连可跳过验证（默认开启，便于本地调试）
const SKIP_LOCAL = String(process.env.TURNSTILE_SKIP_LOCAL || '1').trim() !== '0';

const SITE_KEY = String(process.env.TURNSTILE_SITE_KEY || '').trim();
const SECRET_KEY = String(process.env.TURNSTILE_SECRET_KEY || '').trim();
const ENABLED = !!(SITE_KEY && SECRET_KEY);

// 区域：Turnstile 控制台创建组件时需选 China 或 Rest of World，两者端点不同
const REGION = String(process.env.TURNSTILE_REGION || 'global').trim().toLowerCase();
const IS_CN = REGION === 'cn' || REGION === 'china';
const CF_HOST = IS_CN ? 'china.challenges.cloudflare.com' : 'challenges.cloudflare.com';
const VERIFY_URL = `https://${CF_HOST}/turnstile/v0/siteverify`;
const SCRIPT_URL = `https://${CF_HOST}/turnstile/v0/api.js`;
// 页面级验证有效期：30 分钟「闲置」过期（活跃访问自动续期，与 session 30 分钟对齐）
const SESSION_TTL = 30 * 60 * 1000;
const VERIFY_REFRESH_AFTER = 60 * 1000; // 距上次续期超过 60s 才写 session，避免每次请求都写

if (ENABLED) {
    console.log(`🛡️  Cloudflare Turnstile 人机验证已启用 (区域: ${IS_CN ? 'China' : '全球'})`);
} else {
    console.log('ℹ️  Cloudflare Turnstile 未配置密钥，人机验证已关闭');
}

/** 向 Cloudflare 校验 token */
async function verifyToken(token, req) {
    if (!token) return { success: false, error: 'missing-token' };
    try {
        const body = new URLSearchParams({
            secret: SECRET_KEY,
            response: token
        });
        // 可选：把客户端 IP 一并提交，Cloudflare 可据此做风险判断
        const { getClientIp } = require('../utils/ip');
        const ip = getClientIp(req);
        if (ip && ip !== 'unknown') body.append('remoteip', ip);

        // 超时 12s（国内网络抖动时 8s 偏紧），网络异常重试一次
        async function callOnce() {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 12000);
            try {
                const res = await fetch(VERIFY_URL, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    body: body.toString(),
                    signal: controller.signal
                });
                return await res.json();
            } finally {
                clearTimeout(timer);
            }
        }

        let data;
        try {
            data = await callOnce();
        } catch (e1) {
            try {
                data = await callOnce();   // 仅网络异常重试（token 未被消费时才可能成功）
            } catch (e2) {
                console.error('[Turnstile] 校验请求失败:', e2.message);
                return { success: false, error: e2.message };
            }
        }
        return { success: !!(data && data.success), codes: data && data['error-codes'] };
    } catch (e) {
        console.error('[Turnstile] 校验请求失败:', e.message);
        return { success: false, error: e.message };
    }
}

/** 判断当前会话是否已通过验证 */
function isVerified(req) {
    if (!ENABLED) return true;
    const v = req.session && req.session.turnstileVerified;
    if (!v) return false;
    const now = Date.now();
    if (v.expiresAt && now > v.expiresAt) {
        if (req.session) req.session.turnstileVerified = null;
        return false;
    }
    // 滑动续期：30 分钟指「超过 30 分钟没有访问」，有访问就顺延
    if (now - (v.at || 0) > VERIFY_REFRESH_AFTER) {
        v.at = now;
        v.expiresAt = now + SESSION_TTL;
    }
    return true;
}

// ===== 路由：无需鉴权 =====
function configHandler(req, res) {
    res.json({
        success: true,
        enabled: ENABLED,
        siteKey: ENABLED ? SITE_KEY : null,
        scriptUrl: SCRIPT_URL,
        region: IS_CN ? 'cn' : 'global'
    });
}

async function verifyHandler(req, res) {
    if (!ENABLED) return res.json({ success: true, enabled: false });
    const token = (req.body && req.body.token) || (req.query && req.query.token);
    const result = await verifyToken(token, req);
    if (!result.success) {
        if (result.codes) console.warn('[Turnstile] 校验失败:', JSON.stringify(result.codes));
        else if (result.error) console.warn('[Turnstile] 校验异常:', result.error);
        return res.status(400).json({ success: false, message: '人机验证失败，请重试', codes: result.codes || [] });
    }
    if (!req.session) return res.status(500).json({ success: false, message: '会话不可用' });
    req.session.turnstileVerified = { at: Date.now(), expiresAt: Date.now() + SESSION_TTL };
    recordEvent(req, 'page', 'pass');
    return res.json({ success: true });
}

function statusHandler(req, res) {
    res.json({ success: true, enabled: ENABLED, verified: isVerified(req) });
}

// ===== 守卫中间件：首页及下载等接口需要验证 =====

/** 页面守卫：未验证时返回验证页面 */
function pageGuard(req, res, next) {
    if (!ENABLED || isVerified(req)) return next();
    if (SKIP_LOCAL && isLocalDirect(req)) return next();
    // 验证接口与静态资源放行，避免死循环
    const p = req.path;
    if (p === '/turnstile.html' || p.startsWith('/api/turnstile/')) return next();
    res.sendFile(path.join(__dirname, '..', 'public', 'turnstile.html'));
}

/**
 * 接口守卫：用于下载/预览等敏感接口。
 * 未验证返回 403 + needVerify，前端可据此引导用户完成验证。
 */
function apiGuard(req, res, next) {
    if (!ENABLED || isVerified(req)) return next();
    if (SKIP_LOCAL && isLocalDirect(req)) return next();
    return res.status(403).json({
        success: false,
        needVerify: true,
        message: '请先完成人机验证'
    });
}


// ===== 验证事件记录（通过/未通过），供后台统计 =====
const EVENT_DEDUP_MS = 30 * 1000;
const eventDedup = new Map();   // key -> ts

function recordEvent(req, action, result, reason) {
    try {
        const ip = getClientIp(req) || 'unknown';
        const key = `${ip}|${action}|${result}|${reason || ''}`;
        const now = Date.now();
        const last = eventDedup.get(key);
        // 同 IP+动作+结果 30 秒内只记一次，防止攻击时把库写爆
        if (last && now - last < EVENT_DEDUP_MS) return;
        eventDedup.set(key, now);
        if (eventDedup.size > 5000) eventDedup.clear();

        const db = require('../db/connection');
        db.prepare(`INSERT INTO turnstile_events (ip, action, result, path, reason, user_agent, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)`)
            .run(ip, String(action || 'page'), String(result || 'fail'),
                String(req.path || ''), String(reason || '').slice(0, 120),
                String(req.headers['user-agent'] || '').slice(0, 200),
                new Date().toISOString());
    } catch (e) {
        // 统计失败不影响主流程，但要留痕（曾因缺少导入被静默吞掉，导致统计恒为 0）
        console.warn('[Turnstile] 事件记录失败:', e.message);
    }
}

// ===== 动作级授权：针对敏感操作单独验证，有效期 5 分钟 =====
// 场景：附件下载、提取码查询、投稿站查询/提交等，避免页面级授权被复用滥用。
const ACTION_TTL = 5 * 60 * 1000;

function grantAction(req, action) {
    if (!req.session) return false;
    req.session.tsActions = req.session.tsActions || {};
    req.session.tsActions[action] = Date.now() + ACTION_TTL;
    return true;
}

function hasAction(req, action) {
    const m = req.session && req.session.tsActions;
    return !!(m && m[action] && m[action] > Date.now());
}

/** 中间件工厂：要求某动作已验证 */
function requireAction(action) {
    return (req, res, next) => {
        if (!ENABLED) return next();                       // 未配置密钥 → 自动回退放行
        if (SKIP_LOCAL && isLocalDirect(req)) return next(); // 本机调试放行
        if (hasAction(req, action)) return next();
        recordEvent(req, action, 'blocked', 'action');
        return res.status(403).json({
            success: false, needTurnstile: true, action,
            message: '请先完成人机验证'
        });
    };
}

/** 动作授权：前端拿到 token 后调用，校验通过则授予该动作 5 分钟 */
async function grantHandler(req, res) {
    if (!ENABLED) return res.json({ success: true, enabled: false });
    const action = String((req.body && req.body.action) || '').trim();
    const token = (req.body && req.body.token) || (req.query && req.query.token);
    const allowed = ['download', 'code-query', 'submit-code', 'submit-status', 'submit'];
    if (!allowed.includes(action)) {
        return res.status(400).json({ success: false, message: '未知的操作类型' });
    }
    const result = await verifyToken(token, req);
    if (!result.success) {
        recordEvent(req, 'page', 'fail', (result.codes || []).join(',') || result.error || '');
        return res.status(400).json({ success: false, message: '人机验证失败，请重试', codes: result.codes || [] });
    }
    if (!req.session) return res.status(500).json({ success: false, message: '会话不可用' });
    grantAction(req, action);
    return res.json({ success: true, action, ttl: ACTION_TTL });
}

/**
 * 把这些路由标记为需要在同一会话内先通过动作验证。
 * 用法：turnstile.protectApi(app, 'POST', '/api/xxx', 'download')
 */
function protectApi(app, method, pathPattern, action) {
    const mw = requireAction(action);
    app[method.toLowerCase()](pathPattern, mw);
}

/** 查询当前会话已授权的动作（供前端判断是否需要再弹验证） */
function actionsHandler(req, res) {
    const out = {};
    const m = (req.session && req.session.tsActions) || {};
    const now = Date.now();
    for (const k of Object.keys(m)) {
        if (m[k] > now) out[k] = m[k] - now; // 剩余毫秒
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, enabled: ENABLED, actions: out });
}

function registerRoutes(app) {
    app.get('/api/turnstile/config', configHandler);
    app.post('/api/turnstile/verify', verifyHandler);
    app.post('/api/turnstile/grant', grantHandler);
    app.get('/api/turnstile/actions', actionsHandler);
    app.get('/api/turnstile/status', statusHandler);
}

// ===== 全局守卫：统一拦截「页面」与「内容接口」，防止绕过 =====
// 放行：验证页、验证接口、静态资源（css/js/图片等）、上传目录文件
function isWhitelisted(p) {
    if (p === '/turnstile.html') return true;
    // 附件/图片必须验证后才能取（不能被下面的静态扩展名规则放行）
    if (p.startsWith('/uploads/')) return false;
    if (p.startsWith('/api/turnstile/')) return true;
    // 说明：/login 与 /api/login 有意「不放行」——管理员需先过页面级验证，
    // 再在登录表单完成第二次验证（双重验证，更防自动破解）。
    if (/\.(css|js|mjs|png|jpe?g|gif|svg|ico|webp|woff2?|ttf|eot|map)(\?.*)?$/i.test(p)) return true;
    // /uploads/ 不再无条件放行：未验证前不返回任何内容（见 globalGuard）
    if (p === '/favicon.ico' || p === '/robots.txt') return true;
    if (p === '/api/health') return true;   // 重启后轮询用，需免验证
    return false;
}

// 需要拦截的内容接口（防脚本批量偷笔记/附件）
function isProtectedApi(p) {
    return /^\/api\/notes(\/|$)/.test(p) ||
           /^\/api\/folders(\/|$)/.test(p) ||
           /^\/api\/attachments(\/|$)/.test(p) ||
           /^\/api\/codes(\/|$)/.test(p) ||
           /^\/api\/stats(\/|$)/.test(p);
}

function isHtmlPage(p) {
    if (p === '/' || p === '') return true;
    if (/^\/note\//.test(p) || p === '/admin' || p === '/login' || p === '/submit') return true;
    // 直接访问 .html 静态页面
    if (/\.html$/i.test(p)) return true;
    return false;
}

/**
 * 全局守卫（放在静态资源与 API 路由之前）。
 * - 页面请求：未验证返回验证页
 * - 内容 API：未验证返回 403 + needVerify
 */

/** 路径 → 动作 映射：动作授权在 5 分钟内可放行对应接口 */
function actionForPath(p) {
    if (/^\/api\/attachments\/\d+\/download$/.test(p)) return 'download';
    if (p === '/api/codes/query') return 'code-query';
    if (p === '/api/submission/verify-code') return 'submit-code';
    if (p === '/api/submission/query-code') return 'submit-code';
    if (p === '/api/submission/query-status') return 'submit-status';
    if (p === '/api/submission/detail-by-token') return 'submit-status';
    if (p === '/api/submission/submit') return 'submit';
    if (p === '/api/submission/resubmit-by-token') return 'submit';
    return null;
}

function globalGuard(req, res, next) {
    if (!ENABLED || isVerified(req)) return next();
    // 本地直连跳过验证（Nginx 反代的公网请求不会被误判）
    if (SKIP_LOCAL && isLocalDirect(req)) return next();
    const p = req.path;
    if (isWhitelisted(p)) return next();

    // 动作级授权（5 分钟）可直接放行其对应接口，避免与页面级授权耦合
    const act = actionForPath(p);
    if (act && hasAction(req, act)) return next();

    if (isProtectedApi(p) || p.startsWith('/api/')) {
        recordEvent(req, 'api', 'blocked', 'guard');
        return res.status(403).json({
            success: false,
            needVerify: true,
            message: '请先完成人机验证'
        });
    }

    // 附件/图片同样要求先通过验证，未通过不返回任何内容
    if (p.startsWith('/uploads/')) {
        recordEvent(req, 'asset', 'blocked', 'guard');
        return res.status(403).end();
    }

    if (isHtmlPage(p)) {
        recordEvent(req, 'page', 'blocked', 'guard');
        return res.sendFile(path.join(__dirname, '..', 'public', 'turnstile.html'));
    }

    return next();
}

module.exports = {
    ENABLED,
    SITE_KEY,
    SCRIPT_URL,
    IS_CN,
    ACTION_TTL,
    registerRoutes,
    globalGuard,
    pageGuard,
    apiGuard,
    isVerified,
    verifyToken,
    grantAction,
    hasAction,
    requireAction,
    protectApi,
    recordEvent
};
