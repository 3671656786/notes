// public/admin-update.js
// 管理后台「在线更新」面板逻辑（独立文件，不改动 admin.js 核心）

(function () {
    'use strict';

    function $(id) { return document.getElementById(id); }
    var pollTimer = null;

    async function api(url, method, body) {
        var opt = { method: method || 'GET', credentials: 'include', headers: {} };
        if (body) {
            opt.headers['Content-Type'] = 'application/json';
            opt.body = JSON.stringify(body);
        }
        var res = await fetch(url, opt);
        return res.json();
    }

    function setStatus(text, spinning) {
        var el = $('updateStatusText');
        if (el) el.textContent = text;
        var sp = $('updateSpinner');
        if (sp) sp.style.display = spinning ? '' : 'none';
    }

    function appendLog(text) {
        var log = $('updateLog');
        if (!log) return;
        log.textContent = text || '(无输出)';
        log.scrollTop = log.scrollHeight;
    }

    function buttonsDisabled(disabled) {
        ['updateCheckBtn', 'updatePullBtn', 'updateRestartBtn', 'updateFillBtn', 'updateRollbackBtn'].forEach(function (id) {
            var b = $(id);
            if (b) b.disabled = disabled;
        });
    }

    function markSource(source) {
        document.querySelectorAll('.update-source-btn').forEach(function (b) {
            b.classList.toggle('active', b.dataset.source === source);
        });
        var badge = $('updateSourceBadge');
        if (badge) badge.textContent = source;
    }

    // 轮询任务状态
    function startPolling() {
        if (pollTimer) clearInterval(pollTimer);
        pollTimer = setInterval(async function () {
            try {
                var d = await api('/api/admin/update/status');
                if (!d.success) return;
                var job = d.job;
                if (job) {
                    appendLog(job.output);
                    if (job.running) {
                        setStatus('正在执行 ' + job.action + ' …', true);
                    } else {
                        clearInterval(pollTimer); pollTimer = null;
                        buttonsDisabled(false);
                        var ok = job.exitCode === 0;
                        setStatus((ok ? '✅ ' : '❌ ') + job.action + ' 完成' + (ok ? '' : '（退出码 ' + job.exitCode + '）'), false);
                    }
                }
            } catch (e) {
                clearInterval(pollTimer); pollTimer = null;
                buttonsDisabled(false);
                setStatus('查询状态失败: ' + e.message, false);
            }
        }, 1000);
    }

    async function runAction(action, body) {
        buttonsDisabled(true);
        setStatus('正在提交 ' + action + ' …', true);
        appendLog('');
        try {
            var d = await api('/api/admin/update/' + action, 'POST', body || {});
            if (!d.success) throw new Error(d.message || '请求失败');
            setStatus('任务已启动，等待结果…', true);
            startPolling();
        } catch (e) {
            buttonsDisabled(false);
            setStatus('❌ ' + e.message, false);
            appendLog(e.message);
        }
    }

    // 绑定按钮
    $('updateCheckBtn')?.addEventListener('click', async function () {
        buttonsDisabled(true);
        setStatus('正在检查更新…', true);
        appendLog('');
        try {
            var d = await api('/api/admin/update/check');
            if (!d.success) throw new Error(d.message || '检查失败');
            startPolling();
        } catch (e) {
            buttonsDisabled(false);
            setStatus('❌ ' + e.message, false);
        }
    });

    $('updatePullBtn')?.addEventListener('click', function () {
        if (!confirm('确定拉取并更新代码？\n\n数据文件（.env / 数据库 / 上传文件）不会被覆盖，更新前会自动备份。')) return;
        runAction('pull', { restart: false });
    });

    $('updateRestartBtn')?.addEventListener('click', function () {
        if (!confirm('确定更新代码并重启服务？\n\n重启期间服务会短暂中断。')) return;
        runAction('pull', { restart: true });
    });

    $('updateFillBtn')?.addEventListener('click', function () {
        if (!confirm('补全缺失的代码文件？\n\n只新增本地没有的文件，不覆盖任何已有文件，不动数据。')) return;
        runAction('fill');
    });

    $('updateRollbackBtn')?.addEventListener('click', function () {
        if (!confirm('确定回滚到上次更新前的代码？')) return;
        runAction('rollback');
    });

    // 切换更新源
    document.querySelectorAll('.update-source-btn').forEach(function (btn) {
        btn.addEventListener('click', async function () {
            var source = btn.dataset.source;
            try {
                var d = await api('/api/admin/update/source', 'POST', { source: source });
                if (!d.success) throw new Error(d.message || '切换失败');
                markSource(source);
                setStatus('✅ 更新源已切换为 ' + source, false);
            } catch (e) {
                setStatus('❌ ' + e.message, false);
            }
        });
    });

    // 进入 tab 时加载状态
    function loadUpdateStatus() {
        api('/api/admin/update/status').then(function (d) {
            if (!d.success) return;
            if (d.config && d.config.source) markSource(d.config.source);
            if (d.job) {
                appendLog(d.job.output);
                if (d.job.running) {
                    buttonsDisabled(true);
                    setStatus('任务进行中: ' + d.job.action, true);
                    startPolling();
                } else {
                    setStatus('上次任务: ' + d.job.action + '（退出码 ' + d.job.exitCode + '）', false);
                }
            }
        }).catch(function () {});
    }

    // 暴露给 admin.js 的 tab 切换调用
    window.loadUpdatePanel = loadUpdateStatus;

    // 若页面加载时已在 update tab（刷新保持），初始化
    var activeTab = document.querySelector('.admin-tab.active');
    if (activeTab && activeTab.dataset.tab === 'update') loadUpdateStatus();
})();
