// public/turnstile-action.js
// 动作级人机验证弹层（下载、提取码查询、投稿查询/提交等）
//
// 用法：
//   await TSAction.ensure('download')          // 需要时弹验证，已授权直接返回 true
//   if (!ok) return;                           // 用户取消或失败
//
// 设计：
//   - 服务端按 session 记录「动作授权」，有效期 5 分钟
//   - 未配置密钥时后端 ENABLED=false，本组件直接放行（自动回退）
//   - 同一动作在有效期内不再重复弹窗
(function () {
    'use strict';

    var pending = {};       // action -> Promise（同一动作并发去重）
    var grants = {};        // action -> 到期时间戳（本地缓存，与服务端 5 分钟对齐）
    var GRANT_TTL = 5 * 60 * 1000;
    var overlay = null;
    var widgetId = null;
    var current = null;     // { action, resolve }
    var cfgCache = null;

    function loadCfg() {
        if (cfgCache) return Promise.resolve(cfgCache);
        return fetch('/api/turnstile/config', { credentials: 'include' })
            .then(function (r) { return r.json(); })
            .then(function (c) { cfgCache = c; return c; })
            .catch(function () { return { enabled: false }; });
    }

    function loadScript(url) {
        return new Promise(function (resolve, reject) {
            if (window.turnstile) return resolve();
            var s = document.createElement('script');
            s.src = url + (url.indexOf('?') === -1 ? '?' : '&') + 'render=explicit';
            s.async = true; s.defer = true;
            s.onload = function () { resolve(); };
            s.onerror = function () { reject(new Error('脚本加载失败')); };
            document.head.appendChild(s);
        });
    }

    function buildUI() {
        if (overlay) return overlay;
        overlay = document.createElement('div');
        overlay.id = 'ts-action-overlay';
        overlay.style.cssText = [
            'position:fixed', 'inset:0', 'z-index:99999', 'display:none',
            'align-items:center', 'justify-content:center', 'padding:20px',
            'background:rgba(24,20,16,.45)', 'backdrop-filter:blur(3px)'
        ].join(';');
        overlay.innerHTML =
            '<div style="background:var(--surface-raised,#fffdfa);border:1px solid var(--line,#e6dfd2);border-radius:16px;' +
            'max-width:400px;width:100%;padding:26px 24px;text-align:center;color:var(--text-body,#2f2b25);' +
            'font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',\'Microsoft YaHei\',sans-serif;' +
            'box-shadow:0 18px 48px -12px rgba(31,27,22,.35)">' +
            '<div style="font-size:15px;font-weight:600;margin-bottom:6px" id="ts-title">安全验证</div>' +
            '<div style="font-size:13px;color:var(--text-subtle,#6b6355);line-height:1.7;margin-bottom:14px" id="ts-desc">' +
            '该操作需要验证，通过后 5 分钟内无需重复验证。</div>' +
            '<div id="ts-widget" style="display:flex;justify-content:center;min-height:65px"></div>' +
            '<div id="ts-msg" style="font-size:12px;color:var(--danger,#b3261e);min-height:18px;margin-top:6px"></div>' +
            '<button type="button" id="ts-cancel" style="margin-top:10px;padding:7px 16px;' +
            'border:1px solid var(--line-strong,#d9d2c5);background:var(--surface-card,#fff);color:var(--text-body,#2b2925);border-radius:8px;font-size:13px;cursor:pointer">取消</button>' +
            '</div>';
        document.body.appendChild(overlay);
        overlay.querySelector('#ts-cancel').addEventListener('click', function () { close(false); });
        return overlay;
    }

    function close(ok) {
        if (!current) return;
        var c = current;
        current = null;
        if (overlay) overlay.style.display = 'none';
        if (widgetId && window.turnstile) { try { window.turnstile.reset(widgetId); } catch (e) {} }
        widgetId = null;
        var box = overlay && overlay.querySelector('#ts-widget');
        if (box) box.innerHTML = '';
        var msg = overlay && overlay.querySelector('#ts-msg');
        if (msg) msg.textContent = '';
        c.resolve(!!ok);
    }

    var TITLES = {
        'download': ['下载验证', '为避免脚本批量下载附件，请先完成人机验证。通过后 5 分钟内有效。'],
        'code-query': ['查询验证', '查询提取码需要先完成人机验证，通过后 5 分钟内有效。'],
        'submit-code': ['投稿码验证', '查询投稿码需要先完成人机验证，通过后 5 分钟内有效。'],
        'submit-status': ['状态查询验证', '查询投稿状态需要先完成人机验证，通过后 5 分钟内有效。'],
        'submit': ['提交验证', '确定投稿前需要完成人机验证，通过后 5 分钟内有效。']
    };

    function open(action) {
        return new Promise(function (resolve) {
            var ui = null;
            loadCfg().then(function (cfg) {
                if (!cfg || !cfg.enabled || !cfg.siteKey) return resolve(true); // 未配置 → 自动放行

                ui = buildUI();
                var t = TITLES[action] || ['安全验证', '该操作需要验证，通过后 5 分钟内有效。'];
                ui.querySelector('#ts-title').textContent = t[0];
                ui.querySelector('#ts-desc').textContent = t[1];
                ui.querySelector('#ts-msg').textContent = '';
                ui.style.display = 'flex';
                current = { action: action, resolve: resolve };

                loadScript(cfg.scriptUrl || 'https://challenges.cloudflare.com/turnstile/v0/api.js')
                    .then(function () {
                        var tries = 0;
                        (function ready() {
                            if (!current) return;                     // 已取消
                            if (!window.turnstile) {
                                if (++tries > 100) { close(false); return; }
                                return setTimeout(ready, 150);
                            }
                            var box = ui.querySelector('#ts-widget');
                            box.innerHTML = '<div id="ts-cf"></div>';
                            try {
                                widgetId = window.turnstile.render('#ts-cf', {
                                    sitekey: cfg.siteKey,
                                    appearance: 'always',
                                    callback: function (token) { grant(action, token); },
                                    'error-callback': function (code) {
                                        var m = ui.querySelector('#ts-msg');
                                        m.textContent = '验证组件出错' + (code ? '（' + code + '）' : '') + '，请重试';
                                    },
                                    'expired-callback': function () {
                                        var m = ui.querySelector('#ts-msg');
                                        m.textContent = '验证已过期，请重新验证';
                                    }
                                });
                            } catch (e) {
                                ui.querySelector('#ts-msg').textContent = '验证组件初始化失败';
                                close(false);
                            }
                        })();
                    })
                    .catch(function () {
                        ui.querySelector('#ts-msg').textContent = '验证脚本加载失败，请检查网络';
                        setTimeout(function () { close(false); }, 1200);
                    });
            });
        });
    }

    var serverState = null;      // { at, actions }
    function fetchServerActions(force) {
        if (!force && serverState && Date.now() - serverState.at < 5000) {
            return Promise.resolve(serverState.actions);
        }
        return fetch('/api/turnstile/actions', { credentials: 'include' })
            .then(function (r) { return r.json(); })
            .then(function (d) {
                var acts = (d && d.actions) || {};
                serverState = { at: Date.now(), actions: acts };
                return acts;
            })
            .catch(function () { return {}; });
    }

    function markGranted(action) {
        grants[action] = Date.now() + GRANT_TTL;
        serverState = null;   // 授权有变化，作废服务端状态缓存，避免后续动作读到旧值
    }

    function isGranted(action) {
        var t = grants[action];
        if (t && t > Date.now()) return true;
        if (t) delete grants[action];
        return false;
    }

    function grant(action, token) {
        var ui = overlay;
        if (ui) ui.querySelector('#ts-msg').textContent = '验证中...';
        fetch('/api/turnstile/grant', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ action: action, token: token })
        })
            .then(function (r) { return r.json(); })
            .then(function (d) {
                if (d && d.success) { markGranted(action); return close(true); }
                var ui2 = overlay;
                if (ui2) ui2.querySelector('#ts-msg').textContent = (d && d.message) || '验证失败，请重试';
                if (window.turnstile && widgetId) { try { window.turnstile.reset(widgetId); } catch (e) {} }
            })
            .catch(function () {
                var ui2 = overlay;
                if (ui2) ui2.querySelector('#ts-msg').textContent = '网络错误，请重试';
            });
    }

    /** 确保某动作已通过验证（必要时弹窗） */
    function ensure(action) {
        if (isGranted(action)) return Promise.resolve(true);   // 本页已授权
        if (pending[action]) return pending[action];
        pending[action] = fetchServerActions(false)
            .then(function (acts) {
                var left = acts && acts[action];
                if (left && left > 0) {                 // 服务端仍有效（刷新页面后也认）
                    grants[action] = Date.now() + left;
                    pending[action] = null;
                    return true;
                }
                return open(action).then(function (ok) {
                    pending[action] = null;
                    return ok;
                });
            })
            .catch(function () {
                pending[action] = null;
                return open(action);
            });
        return pending[action];
    }

    window.TSAction = { ensure: ensure };
})();
