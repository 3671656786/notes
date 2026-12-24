// public/data-usage.js
// 本次访问的数据消耗浮层
//
// 统计口径：
//   「本次流量」= 当前页面真实走网络的字节（fetch 响应 + 图片/视频等资源）
//   「已缓存」  = 命中浏览器缓存、本次没有网络传输的资源体积（解释"为什么流量很小"）
//
// 踩过的坑（都在这里解决）：
//   1. fetch 拦截读 X-Response-Bytes / Content-Length
//   2. <img>/<video> 不走 fetch，只能用 Resource Timing
//   3. Chrome 内存缓存命中时三种 size 可能全为 0 → HEAD 取 Content-Length 记为「已缓存」
//   4. Resource Timing 默认缓冲仅 250 条，多图/长页会丢事件 → 主动扩容
//   5. UI 用 DOM 构建 + 内联样式，避免字符串拼接写坏 CSS（历史 bug）

(function () {
    'use strict';

    try {
        if (window.performance && performance.setResourceTimingBufferSize) {
            performance.setResourceTimingBufferSize(2000);
        }
    } catch (e) { /* ignore */ }

    var state = { target: 0, display: 0, cached: 0, cachedCount: 0, items: [], serverMode: null };
    window.__dataUsageState = state;

    var panelEl = null;
    var els = {};
    var lastDetailKey = '';
    var tickTimer = null;
    var MIN_STEP = 512;

    function formatSize(bytes) {
        if (bytes == null || isNaN(bytes)) return '0 B';
        bytes = Math.max(0, bytes);
        if (bytes < 1024) return Math.round(bytes) + ' B';
        if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
        return (bytes / 1024 / 1024).toFixed(2) + ' MB';
    }

    function escapeHtml(s) {
        return String(s).replace(/[&<>"']/g, function (m) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m];
        });
    }

    // ==================== 面板 ====================
    function buildPanel() {
        var panel = document.createElement('div');
        panel.id = 'dataUsagePanel';
        panel.style.cssText = [
            'position:fixed', 'right:16px', 'bottom:16px', 'z-index:9999',
            'min-width:170px', 'max-width:270px',
            'background:var(--surface-raised,#faf8f3)', 'color:var(--text-body,#2b2925)',
            'border:1px solid var(--line,#e5e0d6)', 'border-radius:12px',
            'box-shadow:0 6px 20px -6px rgba(43,41,37,.18)',
            'font:12px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif',
            'overflow:hidden'
        ].join(';');

        var head = document.createElement('button');
        head.type = 'button';
        head.setAttribute('aria-expanded', 'true');
        head.style.cssText = 'display:flex;align-items:center;gap:7px;width:100%;' +
            'padding:8px 11px;background:none;border:0;cursor:pointer;color:inherit;font:inherit;text-align:left;';

        var dot = document.createElement('span');
        dot.style.cssText = 'width:6px;height:6px;border-radius:50%;background:var(--action,#2f7a5f);flex:0 0 auto;';

        var title = document.createElement('span');
        title.textContent = '本次流量';
        title.style.cssText = 'font-size:11px;color:var(--text-subtle,#6b665d);white-space:nowrap;';

        var total = document.createElement('span');
        total.textContent = '0 B';
        total.style.cssText = 'margin-left:auto;font-size:13px;font-weight:700;' +
            'letter-spacing:.2px;font-variant-numeric:tabular-nums;';

        var hint = document.createElement('span');
        hint.textContent = '明细';
        hint.style.cssText = 'font-size:10px;color:var(--text-subtle,#9a938a);white-space:nowrap;';

        var chevron = document.createElement('span');
        chevron.style.cssText = 'width:6px;height:6px;border-right:1.5px solid var(--text-subtle,#6b665d);' +
            'border-bottom:1.5px solid var(--text-subtle,#6b665d);transform:rotate(225deg);' +
            'transition:transform .2s;flex:0 0 auto;';

        head.appendChild(dot);
        head.appendChild(title);
        head.appendChild(total);
        head.appendChild(hint);
        head.appendChild(chevron);

        var body = document.createElement('div');
        body.style.cssText = 'border-top:1px solid var(--line,#eee8dc);padding:8px 11px 10px;';

        var bar = document.createElement('div');
        bar.style.cssText = 'height:3px;background:var(--line-strong,#e5e0d6);border-radius:2px;margin:0 0 8px;overflow:hidden;';
        var barInner = document.createElement('div');
        barInner.style.cssText = 'height:100%;width:0;background:var(--action,#2f7a5f);border-radius:2px;transition:width .6s linear;';
        bar.appendChild(barInner);

        var detail = document.createElement('div');
        detail.style.cssText = 'display:flex;flex-direction:column;gap:4px;';

        body.appendChild(bar);
        body.appendChild(detail);
        panel.appendChild(head);
        panel.appendChild(body);
        (document.body || document.documentElement).appendChild(panel);

        els = { head: head, total: total, chevron: chevron, body: body, barInner: barInner, detail: detail };

        var open = true;
        try {
            var pref = localStorage.getItem('duOpen');
            if (pref !== null) open = pref === '1';
        } catch (e) { /* ignore */ }

        function applyOpen(v) {
            body.hidden = !v;
            chevron.style.transform = v ? 'rotate(225deg)' : 'rotate(45deg)';
            head.setAttribute('aria-expanded', String(v));
        }
        applyOpen(open);

        head.addEventListener('click', function () {
            var next = body.hidden;
            applyOpen(next);
            try { localStorage.setItem('duOpen', next ? '1' : '0'); } catch (e) {}
        });

        return panel;
    }

    function ensurePanel() {
        if (!panelEl) panelEl = buildPanel();
        return panelEl;
    }

    function render(immediate) {
        ensurePanel();
        els.total.textContent = formatSize(state.display);
        var pct = state.target > 0 ? Math.min(100, state.display / state.target * 100) : 0;
        els.barInner.style.width = pct + '%';

        var key = state.items.length + '|' + state.target + '|' + state.cached;
        if (key !== lastDetailKey) {
            lastDetailKey = key;
            var rows = state.items.slice(-4).reverse();
            var html = rows.map(function (it) {
                return '<div style="display:flex;justify-content:space-between;gap:10px;">' +
                    '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text-subtle,#6b665d);">' +
                    escapeHtml(it.name) + '</span>' +
                    '<span style="font-variant-numeric:tabular-nums;color:var(--text-body,#2b2925);flex:0 0 auto;">' +
                    formatSize(it.bytes) + '</span></div>';
            }).join('');

            if (state.cached > 0 || state.cachedCount > 0) {
                var cachedText = state.cached > 0 ? formatSize(state.cached) : (state.cachedCount + ' 项');
                html += '<div style="display:flex;justify-content:space-between;gap:10px;margin-top:2px;' +
                    'padding-top:5px;border-top:1px dashed var(--line,#e5e0d6);color:var(--accent-fg,#9a5c14);">' +
                    '<span>已缓存（无网络消耗）</span>' +
                    '<span style="font-variant-numeric:tabular-nums;">' + cachedText + '</span></div>';
            }
            els.detail.innerHTML = html || '<div style="color:var(--text-subtle,#9a938a);">暂无请求</div>';
        }
        if (immediate) els.total.style.opacity = '1';
    }

    function addBytes(bytes, name) {
        if (state.serverMode === true) return;   // 服务端已计数，避免重复
        if (!bytes || bytes <= 0) return;
        state.target += bytes;
        state.items.push({ name: name || '资源', bytes: bytes });
        render();
    }

    function startTicker() {
        if (tickTimer) return;
        tickTimer = setInterval(function () {
            var diff = state.target - state.display;
            if (Math.abs(diff) < 1) {
                if (state.display !== state.target) { state.display = state.target; render(); }
                return;
            }
            if (Math.abs(diff) <= MIN_STEP) { state.display = state.target; render(); return; }
            var step = diff * 0.4;
            if (Math.abs(step) < MIN_STEP) step = diff > 0 ? MIN_STEP : -MIN_STEP;
            state.display += step;
            render();
        }, 1000);
    }

    // ==================== Resource Timing（图片/视频/音频）====================
    var seen = Object.create(null);
    var headCache = Object.create(null);
    var headPending = Object.create(null);
    var headQueue = [];
    var HEAD_CONCURRENCY = 3;
    var headRunning = 0;

    var MEDIA_RE = /\.(png|jpe?g|gif|webp|avif|svg|bmp|ico|mp4|webm|mov|m4v|mp3|wav|ogg|m4a)(\?|#|$)/i;

    function isMediaUrl(u) {
        if (!u) return false;
        if (u.indexOf('/uploads/') > -1) return true;
        return MEDIA_RE.test(u);
    }

    function labelOf(u) {
        if (!u) return '资源';
        if (/\.(mp4|webm|mov|m4v)(\?|#|$)/i.test(u)) return '视频';
        if (/\.(mp3|wav|ogg|m4a)(\?|#|$)/i.test(u)) return '音频';
        if (/\.(png|jpe?g|gif|webp|avif|svg|bmp|ico)(\?|#|$)/i.test(u)) return '图片';
        if (u.indexOf('/uploads/') > -1) return '附件';
        return '资源';
    }

    function pumpHead() {
        while (headRunning < HEAD_CONCURRENCY && headQueue.length) {
            var url = headQueue.shift();
            if (headCache[url] !== undefined || headPending[url]) continue;
            headPending[url] = 1;
            headRunning++;
            fetch(url, { method: 'HEAD', cache: 'force-cache', credentials: 'same-origin' })
                .then(function (r) {
                    var n = parseInt(r.headers.get('content-length') || '0', 10) || 0;
                    headCache[url] = n;
                    if (n > 0) { state.cached += n; render(); }
                })
                .catch(function () { headCache[url] = 0; })
                .then(function () {
                    delete headPending[url];
                    headRunning--;
                    pumpHead();
                });
        }
    }

    function queueHead(url) {
        if (headCache[url] !== undefined || headPending[url]) return;
        if (headQueue.length > 80) return;
        headQueue.push(url);
        pumpHead();
    }

    function ingest(entries) {
        if (!entries || !entries.length) return;
        var groups = {};
        var cachedSum = 0;

        for (var i = 0; i < entries.length; i++) {
            var e = entries[i];
            var u = e.name || '';
            if (!u) continue;

            var key = u + '@' + (e.startTime || 0);
            if (seen[key]) continue;
            seen[key] = 1;

            if (u.indexOf('/api/') > -1) continue;   // 已由 fetch 拦截统计

            var sameOrigin = u.indexOf(location.origin) === 0;
            var transfer = e.transferSize || 0;

            if (transfer > 0) {
                if (!sameOrigin && !isMediaUrl(u)) continue;
                var lb = sameOrigin ? labelOf(u) : '外部资源';
                groups[lb] = (groups[lb] || 0) + transfer;
                continue;
            }

            if (!sameOrigin || !isMediaUrl(u)) continue;

            var cachedSize = e.encodedBodySize || e.decodedBodySize || 0;
            if (cachedSize > 0) cachedSum += cachedSize;
            else queueHead(u);
        }

        Object.keys(groups).forEach(function (k) { addBytes(groups[k], k); });
        if (cachedSum > 0) { state.cached += cachedSum; render(); }
    }

    function collect() {
        try { ingest(performance.getEntriesByType('resource') || []); } catch (e) {}
    }

    try {
        if (window.PerformanceObserver) {
            var po = new PerformanceObserver(function (list) {
                try { ingest(list.getEntries() || []); } catch (e) {}
            });
            po.observe({ type: 'resource', buffered: true });
        }
    } catch (e) { /* 降级轮询 */ }
    setInterval(collect, 2000);

    // ==================== fetch 拦截（接口体积 + 验证跳转）====================
    var nativeFetch = window.fetch;
    if (typeof nativeFetch === 'function') {
        window.fetch = function () {
            var args = arguments;
            var url = (typeof args[0] === 'string') ? args[0] : (args[0] && args[0].url) || '';
            return nativeFetch.apply(window, args).then(function (res) {
                if (res.status === 403 && res.headers && res.headers.get &&
                    (res.headers.get('Content-Type') || '').indexOf('application/json') > -1) {
                    res.clone().json().then(function (d) {
                        if (d && d.needVerify && location.pathname !== '/turnstile.html') {
                            location.href = '/turnstile.html?redirect=' +
                                encodeURIComponent(location.pathname + location.search);
                        }
                    }).catch(function () {});
                }

                var header = res.headers && res.headers.get ? res.headers.get('X-Response-Bytes') : null;
                var bytes = header ? parseInt(header, 10) : 0;
                if (!bytes) {
                    var cl = res.headers && res.headers.get ? res.headers.get('Content-Length') : null;
                    bytes = cl ? parseInt(cl, 10) : 0;
                }
                if (bytes > 0) addBytes(bytes, apiLabel(url));
                return res;
            });
        };
    }

    function apiLabel(url) {
        try {
            var p = new URL(url, location.href).pathname;
            if (/^\/api\/notes\/\d+$/.test(p)) return '笔记内容';
            if (p.indexOf('/preview') > -1) return '媒体预览';
            if (p.indexOf('/download') > -1) return '附件下载';
            if (p.indexOf('/api/notes') === 0) return '笔记列表';
            if (p.indexOf('/api/') === 0) return '接口请求';
            return '页面资源';
        } catch (e) { return '资源'; }
    }

    window.resetDataUsage = function () {
        state.target = 0;
        state.display = 0;
        state.cached = 0;
        state.items = [];
        seen = Object.create(null);
        render(true);
    };

    // ===== 服务端实时计数（主用）：复用后台流量统计，含图片/视频下载中的增量 =====
    var serverTimer = null;
    function startServerMode() {
        try { fetch('/api/usage/reset', { method: 'POST', credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: location.pathname }) }); } catch (e) {}

        var fails = 0;
        function tick() {
            fetch('/api/usage/current', { credentials: 'include', cache: 'no-store' })
                .then(function (r) { return r.json(); })
                .then(function (d) {
                    if (!d || !d.success) { fails++; if (fails >= 3) stopServerMode(); return; }
                    fails = 0;
                    state.serverMode = true;
                    state.target = Number(d.bytes) || 0;
                    state.cachedCount = Number(d.cached) || 0;
                    if (Array.isArray(d.items)) {
                        state.items = d.items.map(function (it) { return { name: it.name, bytes: it.bytes }; });
                    }
                    render();
                })
                .catch(function () { fails++; if (fails >= 3) stopServerMode(); });
        }
        tick();
        serverTimer = setInterval(tick, 1000);
    }

    function stopServerMode() {
        if (serverTimer) { clearInterval(serverTimer); serverTimer = null; }
        state.serverMode = false;   // 回退到客户端统计
    }

    function init() {
        ensurePanel();
        state.target = 0;
        state.display = 0;
        state.cached = 0;
        state.items = [];
        seen = Object.create(null);
        render(true);
        startTicker();
        state.serverMode = null;
        startServerMode();
        collect();
        setTimeout(collect, 600);
        setTimeout(collect, 1500);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
