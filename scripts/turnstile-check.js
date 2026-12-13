// scripts/turnstile-check.js
// Turnstile 配置自检：验证 .env 里的 Site Key / Secret 是否有效、是否配对。
//
// 原理：用「假 token」调用 Cloudflare siteverify。
//   - 返回 invalid-input-secret  → Secret 无效（抄错/轮换过/不属于该 widget）
//   - 返回 invalid-input-response → Secret 有效（只是这个假 token 无效，属正常）
// 这样无需真的过一次验证就能判断配置是否正确。
//
// 用法: node scripts/turnstile-check.js

require('../utils/env').loadEnv();

const SITE_KEY = String(process.env.TURNSTILE_SITE_KEY || '').trim();
const SECRET_KEY = String(process.env.TURNSTILE_SECRET_KEY || '').trim();
const REGION = String(process.env.TURNSTILE_REGION || 'global').trim().toLowerCase();
const IS_CN = REGION === 'cn' || REGION === 'china';
const VERIFY_URL = `https://${IS_CN ? 'china.' : ''}challenges.cloudflare.com/turnstile/v0/siteverify`;

function mask(s) {
    if (!s) return '(空)';
    return s.length > 14 ? s.slice(0, 10) + '…' + s.slice(-4) : s;
}

(async function main() {
    console.log('=== Turnstile 配置自检 ===\n');
    console.log('Site Key :', SITE_KEY || '(未配置)');
    console.log('Secret   :', mask(SECRET_KEY));
    console.log('区域     :', REGION, IS_CN ? '(中国区)' : '(全球)');
    console.log('校验地址 :', VERIFY_URL);
    console.log('');

    if (!SITE_KEY || !SECRET_KEY) {
        console.log('❌ 未配置：请在 .env 设置 TURNSTILE_SITE_KEY 与 TURNSTILE_SECRET_KEY');
        console.log('   未配置时人机验证整体关闭，登录/页面不会要求验证。');
        process.exitCode = 1;
        return;
    }

    // Site Key 基本格式
    if (!/^0x4A/.test(SITE_KEY)) {
        console.log('⚠️  Site Key 格式可疑（通常以 0x4A 开头），请确认复制的是「站点密钥」');
    }

    try {
        const body = new URLSearchParams({ secret: SECRET_KEY, response: 'dummy-token-for-check' });
        const r = await fetch(VERIFY_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: body.toString()
        });
        const data = await r.json();
        const codes = (data['error-codes'] || []).join(',');
        console.log('Cloudflare 返回:', JSON.stringify(data));
        console.log('');

        if (data.success) {
            console.log('✅ Secret 有效（意外：假 token 竟通过，属于测试密钥场景）');
        } else if (codes.indexOf('invalid-input-secret') !== -1) {
            console.log('❌ Secret 无效（invalid-input-secret）');
            console.log('   常见原因：');
            console.log('   1) 手抄错误（I/l/1、O/0 易混）——请点 Cloudflare 控制台的「单击以复制」');
            console.log('   2) Secret 已被「轮换密钥」更新，.env 里是旧的');
            console.log('   3) Secret 属于另一个 widget（与 Site Key 不是一对）');
            console.log('');
            console.log('   修复后在服务器执行: suixin restart');
            process.exitCode = 1;
        } else if (codes.indexOf('invalid-input-response') !== -1) {
            console.log('✅ Secret 有效（假 token 被正确拒绝，说明密钥已配对成功）');
            console.log('   若页面仍提示失败，请确认服务端已重启、且浏览器缓存已清。');
        } else {
            console.log('⚠️  未预期的返回，请对照 Cloudflare 错误码文档检查。');
            process.exitCode = 1;
        }
    } catch (e) {
        console.log('❌ 请求 Cloudflare 失败:', e.message);
        console.log('   检查服务器能否访问 challenges.cloudflare.com（或被墙/代理拦截）');
        process.exitCode = 1;
    }
})();
