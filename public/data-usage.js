// public/data-usage.js
// 普通用户查看笔记时，显示本次操作消耗的数据量
// - 后端在响应头 X-Response-Bytes 返回本次响应实际字节数
// - 前端拦截 fetch，统计「当前这一次进入界面」的流量（不跨界面累计）
// - 数字以流式动画平滑增长，每 1 秒刷新一次，避免跳变卡顿

(function () {
    'use strict';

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

    // ===== 每次进入界面都重建状态：目标值 / 显示值分离，用于流式动画 =====
    var state = { target: 0, display: 0, cached: 0, items: [] };
    window.__dataUsageState = state; // 暴露给外部：进入新界面时可调用 reset()

    /** 重置统计（供单页内部切换视图时手动调用） */
    window.resetDataUsage = function () {
        state.target = 0;
        state.display = 0;
        state.cached = 0;
        state.items = [];
        render(true);
    };

    function ensurePanel() {
        var panel = document.getElementById('dataUsagePanel');
        if (panel) return panel;
        panel = document.createElement('div');
        panel.id = 'dataUsagePanel';
        panel.className = 'data-usage-panel';
        panel.innerHTML =
            '<button class="du-head" id="duHead" type="button" aria-expanded="false" aria-label="查看流量明细">' +
            '<span class="du-dot"></span>' +
            '<span class="du-title">本次流量</span>' +
            '<span class="du-total" id="duTotal">0 B</span>' +
            '<span class="du-cached" id="duCached" style="display:none;"></span>' +
            '<span class="du-hint">明细</span>' +
            '<span class="du-chevron"></span>' +
            '</button>' +
            '<div class="du-body" id="duBody">' +
            '<div class="du-bar"><div class="du-bar-inner" id="duBar"></div></div>' +
            '<div class="du-detail" id="duDetail"></div>' +
            '</div>';
        (document.body || document.documentElement).appendChild(panel);

        // 明细默认收起，点击标题展开/收起（低干扰）
        var head = panel.querySelector('#duHead');
        var body = panel.querySelector('#duBody');

        function readOpenPref() {
            try {
                var v = localStorage.getItem('duOpen');
                return v === null ? true : v === '1';   // 首次访问默认展开（与旧版一致）
            } catch (e) { return true; }
        }
        function applyOpen(open) {
            if (body) body.hidden = !open;
            panel.classList.toggle('du-open', open);
            if (head) head.setAttribute('aria-expanded', String(open));
        }
        applyOpen(readOpenPref());

        if (head) {
            head.addEventListener('click', function () {
                var open = !panel.classList.contains('du-open');
                applyOpen(open);
                try { localStorage.setItem('duOpen', open ? '1' : '0'); } catch (e) {}
            });
        }

        var style = document.createElement('style');
        style.id = 'duStyle';
        style.textContent =
            /* 暖纸张 + 森林青绿，与主界面设计 token 一致 */
            '.data-usage-panel{position:fixed;right:16px;bottom:16px;z-index:9999;' +
            'background:var(--paper-0,#faf8f3);color:var(--text,#2b2925);' +
            'border:1px solid var(--border,#e5e0d6);border-radius:10px;' +
            'font:12px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;' +
            'box-shadow:0 2px 10px rgba(43,41,37,.10);max-width:240px;' +
            'backdrop-filter:blur(4px);overflow:hidden;opacity:.86;transition:opacity .2s,box-shadow .2s;}' +
            '.data-usage-panel:hover,.data-usage-panel.du-open{opacity:1;box-shadow:0 4px 16px rgba(43,41,37,.16);}' +
            '.du-head{display:flex;align-items:center;gap:7px;width:100%;' +
            'padding:7px 11px;background:none;border:0;cursor:pointer;color:inherit;font:inherit;text-align:left;}' +
            '.du-head:focus-visible{outline:2px solid var(--primary,#2f7a5f);outline-offset:-2px;}' +
            '.du-dot{width:6px;height:6px;border-radius:50%;background:var(--primary,#2f7a5f);flex-shrink:0;}' +
            '.du-title{font-size:11px;color:var(--text-secondary,#6b665d);white-space:nowrap;}' +
            '.du-total{margin-left:auto;font-size:13px;font-weight:700;letter-spacing:.2px;' +
            '.du-cached{font-size:10px;font-weight:500;color:var(--text-secondary,#8a8378);' +
            'background:rgba(107,102,93,.08);padding:1px 5px;border-radius:4px;white-space:nowrap;}' + +
            'font-variant-numeric:tabular-nums;color:var(--primary,#2f7a5f);white-space:nowrap;}' +
            '.du-hint{font-size:10px;color:var(--text-secondary,#8a8378);margin-left:2px;}' +
            '.du-chevron{width:6px;height:6px;border-right:1.5px solid var(--text-secondary,#6b665d);' +
            'border-bottom:1.5px solid var(--text-secondary,#6b665d);transform:rotate(45deg);' +
            'margin-left:2px;transition:transform .2s;flex-shrink:0;}' +
            '.data-usage-panel.du-open .du-chevron{transform:rotate(225deg);}' +
            '.du-body{padding:0 11px 9px;}' +
            '.du-body[hidden]{display:none !important;}' +
            '.du-bar{height:3px;background:var(--paper-200,#e5e0d6);border-radius:2px;margin:0 0 7px;overflow:hidden;}' +
            '.du-bar-inner{height:100%;width:0;background:var(--primary,#2f7a5f);' +
            'border-radius:2px;transition:width 1s linear;}' +
            '.du-detail{font-size:11px;color:var(--text-secondary,#6b665d);}' +
            '.du-detail div{display:flex;justify-content:space-between;gap:12px;white-space:nowrap;padding:2px 0;}' +
            '.du-detail .du-cached-row{color:#9a5c14;border-top:1px dashed var(--paper-200,#e5e0d6);margin-top:3px;padding-top:4px;}' +
            '.du-head:hover .du-title{color:var(--text,#2b2925);}' +
            '.du-detail .du-num{font-variant-numeric:tabular-nums;color:var(--text,#2b2925);}';
        document.head.appendChild(style);
        return panel;
    }

    var lastDetailKey = '';
    function render(immediate) {
        var panel = ensurePanel();
        var totalEl = panel.querySelector('#duTotal');
        var detailEl = panel.querySelector('#duDetail');
        var barEl = panel.querySelector('#duBar');

        if (totalEl) totalEl.textContent = formatSize(state.display);
        var cachedEl = panel.querySelector('#duCached');
        if (cachedEl) {
            if (state.cached > 0) {
                cachedEl.style.display = '';
                cachedEl.textContent = '已缓存 ' + formatSize(state.cached);
                cachedEl.title = '这些资源命中浏览器缓存，未产生实际流量';
            } else {
                cachedEl.style.display = 'none';
            }
        }
        if (barEl) {
            var pct = state.target > 0 ? Math.min(100, state.display / state.target * 100) : 0;
            barEl.style.width = pct + '%';
        }
        if (detailEl) {
            var key = state.items.length + '|' + state.target + '|' + state.cached;
            if (key !== lastDetailKey) {
                lastDetailKey = key;
                var recent = state.items.slice(-4).reverse();
                var rows = recent.map(function (it) {
                    return '<div><span>' + escapeHtml(it.name) + '</span>' +
                        '<span class="du-num">' + formatSize(it.bytes) + '</span></div>';
                });
                if (state.cached > 0) {
                    rows.push('<div class="du-cached-row"><span>已缓存（无网络消耗）</span>' +
                        '<span class="du-num">' + formatSize(state.cached) + '</span></div>');
                }
                detailEl.innerHTML = rows.join('');
            }
        }
        if (immediate && totalEl) totalEl.style.opacity = '1';
    }

    function labelOf(url) {
        try {
            var path = new URL(url, location.href).pathname;
            if (/^\/api\/notes\/\d+$/.test(path)) return '笔记内容';
            if (path.indexOf('/preview') > -1) return '媒体预览';
            if (path.indexOf('/download') > -1) return '附件下载';
            if (path.indexOf('/api/notes') === 0) return '笔记列表';
            if (path.indexOf('/api/') === 0) return '接口请求';
            return '页面资源';
        } catch (e) { return '操作'; }
    }

    // ===== 流式刷新：每 1 秒把显示值向目标值平滑推进一格 =====
    var tickTimer = null;
    var MIN_STEP = 512; // 最小步进字节数
    function startTicker() {
        if (tickTimer) return;
        tickTimer = setInterval(function () {
            var diff = state.target - state.display;
            if (Math.abs(diff) < 1) {
                if (state.display !== state.target) {
                    state.display = state.target;
                    render();
                }
                return;
            }
            // 关键修复：剩余差值已小于最小步进时，直接归位，避免 ±512 反复跨越目标导致数字来回跳动
            if (Math.abs(diff) <= MIN_STEP) {
                state.display = state.target;
                render();
                return;
            }
            // 按剩余差值的 40% 逼近，形成平滑的流式增长
            var step = diff * 0.4;
            if (Math.abs(step) < MIN_STEP) step = diff > 0 ? MIN_STEP : -MIN_STEP;
            state.display += step;
            render();
        }, 1000); // 1s 刷新一次
    }

    function addBytes(bytes, name) {
        if (!bytes || bytes <= 0) return;
        state.target += bytes;
        state.items.push({ name: name, bytes: bytes });
        render();
    }

    // ===== 拦截 fetch，读取 X-Response-Bytes =====
    var nativeFetch = window.fetch;
    if (typeof nativeFetch === 'function') {
        window.fetch = function (input, init) {
            var url = (typeof input === 'string') ? input : (input && input.url) || '';
            return nativeFetch.apply(window, arguments).then(function (res) {
                // 人机验证未通过：跳转到验证页，验证后回到当前界面
                if (res.status === 403 && res.headers && res.headers.get &&
                    res.headers.get('Content-Type', '').indexOf('application/json') > -1) {
                    // 用克隆读取 body，避免消费原始响应
                    res.clone().json().then(function (d) {
                        if (d && d.needVerify) {
                            location.href = '/turnstile.html?redirect=' + encodeURIComponent(location.pathname + location.search);
                        }
                    }).catch(function () {});
                }

                var header = res.headers && res.headers.get ? res.headers.get('X-Response-Bytes') : null;
                var bytes = header ? parseInt(header, 10) : 0;
                if (!bytes || bytes <= 0) {
                    var cl = res.headers && res.headers.get ? res.headers.get('Content-Length') : null;
                    bytes = cl ? parseInt(cl, 10) : 0;
                }
                addBytes(bytes, labelOf(url));
                return res;
            });
        };
    }

    // ===== 图片/视频等浏览器直连资源（<img>/<video> 不走 fetch）=====
    // 用 Resource Timing 统计真实网络字节，缓存命中(transferSize=0)不计入，符合"实际消耗"语义
    var seenPerf = Object.create(null);

    // 缓存命中时 Resource Timing 各 size 可能全为 0（Chrome 内存缓存），
    // 用一次极轻量的 HEAD 请求取 Content-Length 作为「已缓存」体积（不含响应体）
    var headCache = Object.create(null);
    var headPending = Object.create(null);
    var headLimit = 3, headRunning = 0;
    var headQueue = [];

    function pumpHead() {
        while (headRunning < headLimit && headQueue.length) {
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
        if (headQueue.length > 60) return;   // 防止极端页面无限堆积
        headQueue.push(url);
        pumpHead();
    }

    function mediaLabel(url) {
        if (/\/uploads\//i.test(url)) {
            if (/\.(mp4|webm|mov|m4v)(\?|$)/i.test(url)) return '视频';
            if (/\.(mp3|wav|ogg|m4a)(\?|$)/i.test(url)) return '音频';
            if (/\.(png|jpe?g|gif|webp|avif|svg|bmp)(\?|$)/i.test(url)) return '图片';
            return '附件';
        }
        return '页面资源';
    }

    function perfEntryBytes(e) {
        var u = e.name || '';
        if (!u) return 0;
        if (u.indexOf(location.origin) !== 0) return 0;        // 只算本站
        if (u.indexOf('/api/') > -1) return 0;                  // fetch 已统计，避免重复
        if (!/\/uploads\//i.test(u) &&
            !/\.(png|jpe?g|gif|webp|avif|svg|bmp|mp4|webm|mov|m4v|mp3|wav|ogg|m4a)(\?|$)/i.test(u)) return 0;
        // transferSize 为 0 表示命中缓存/304，本次没有实际下载字节
        return e.transferSize || 0;
    }

    /** 缓存命中：本次没有网络传输，但资源确实存在（用于展示"已缓存"） */
    function perfEntryCachedBytes(e) {
        if (!e) return 0;
        if ((e.transferSize || 0) > 0) return 0;       // 有实际传输，不算缓存命中
        var u = e.name || '';
        if (!u || u.indexOf(location.origin) !== 0) return 0;
        if (!/\/uploads\//i.test(u) &&
            !/\.(png|jpe?g|gif|webp|avif|svg|bmp|mp4|webm|mov|m4v|mp3|wav|ogg|m4a)(\?|$)/i.test(u)) return 0;
        return e.encodedBodySize || e.decodedBodySize || 0;
    }

    function ingestPerfEntries(entries) {
        var groups = {};
        var cachedTotal = 0;
        for (var i = 0; i < entries.length; i++) {
            var e = entries[i];
            var key = (e.name || '') + '@' + (e.startTime || 0);
            if (seenPerf[key]) continue;
            seenPerf[key] = 1;
            var size = perfEntryBytes(e);
            if (size > 0) {
                var lb = mediaLabel(e.name);
                groups[lb] = (groups[lb] || 0) + size;
            } else {
                var cachedSize = perfEntryCachedBytes(e);
                if (cachedSize > 0) {
                    cachedTotal += cachedSize;
                } else if (e && /\/uploads\//i.test(e.name || '')) {
                    // 三种 size 都是 0：多半是内存缓存命中，HEAD 取真实体积标为「已缓存」
                    queueHead(e.name);
                }
            }
        }
        Object.keys(groups).forEach(function (k) { addBytes(groups[k], k); });
        if (cachedTotal > 0) {
            state.cached += cachedTotal;
            render();
        }
    }

    /** 全量扫一遍（用于初始化时补上「组件加载完成前已下载」的图片/视频） */
    function collectPerformance() {
        try {
            ingestPerfEntries(performance.getEntriesByType('resource') || []);
        } catch (e) { /* 不支持则忽略 */ }
    }

    // 实时观察：图片/视频陆续加载时立刻计入（buffered 补历史）
    try {
        if (window.PerformanceObserver) {
            var po = new PerformanceObserver(function (list) {
                try { ingestPerfEntries(list.getEntries() || []); } catch (e) {}
            });
            po.observe({ type: 'resource', buffered: true });
        }
    } catch (e) { /* 老浏览器降级为轮询 */ }

    // 兜底轮询（部分浏览器 observer 对 video range 请求上报不全）
    setInterval(collectPerformance, 2000);

    // ===== 页面初始化：重置并开始流式刷新 =====
    function init() {
        ensurePanel();
        state.target = 0;
        state.display = 0;
        state.cached = 0;
        state.items = [];
        seenPerf = Object.create(null);
        render(true);
        startTicker();
        // 立即补扫：把初始化前已下载的图片/视频补进来
        collectPerformance();
        setTimeout(collectPerformance, 800);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
