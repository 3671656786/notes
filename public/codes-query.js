// public/codes-query.js
// 提取码状态查询（所有页面共用）

(function () {
    'use strict';

    // ====== 打开查询弹窗 ======
    window.openQueryCodeModal = function (initialCode) {
        const modal = document.getElementById('queryCodeModal');
        const input = document.getElementById('queryCodeInput');
        const result = document.getElementById('queryCodeResult');
        if (!modal) return;
        if (input) input.value = (initialCode || '').trim();
        if (result) result.innerHTML = '';
        modal.classList.add('active');
        document.body.style.overflow = 'hidden';
        setTimeout(() => { if (input) input.focus(); }, 100);
    };

    // ====== 关闭查询弹窗 ======
    window.closeQueryCodeModal = function () {
        const modal = document.getElementById('queryCodeModal');
        if (modal) modal.classList.remove('active');
        document.body.style.overflow = '';
    };

    // ====== 渲染结果 ======
    function renderResult(kind, html) {
        const result = document.getElementById('queryCodeResult');
        if (!result) return;
        result.innerHTML = html;
    }

    function showLoading() {
        renderResult('loading', '<div class="query-loading">⟳ 查询中...</div>');
    }

    function showError(msg) {
        renderResult('error', `<div class="query-error">⚠️ ${escapeHtmlLocal(msg)}</div>`);
    }

    function escapeHtmlLocal(s) {
        if (s == null) return '';
        return String(s).replace(/[&<>"']/g, m => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        })[m]);
    }

    function formatTime(t) {
        if (!t) return '永久';
        try {
            return new Date(t).toLocaleString('zh-CN');
        } catch (e) { return t; }
    }

    function showStatus(data) {
        if (!data.exists) {
            renderResult('not_found', `
                <div class="query-status not-found">
                    <div class="query-status-icon">❌</div>
                    <div class="query-status-title">提取码不存在</div>
                    <div class="query-status-detail">请检查是否输入正确</div>
                </div>
            `);
            return;
        }

        if (data.status === 'valid') {
            renderResult('valid', `
                <div class="query-status valid">
                    <div class="query-status-icon">✅</div>
                    <div class="query-status-title">提取码有效</div>
                    <div class="query-status-detail">剩余可用次数：<strong>${data.remaining}</strong> / ${data.max_uses}</div>
                    <div class="query-status-detail">有效期：${data.expires_at ? formatTime(data.expires_at) : '永久'}</div>
                </div>
            `);
        } else if (data.status === 'exhausted') {
            renderResult('exhausted', `
                <div class="query-status exhausted">
                    <div class="query-status-icon">⚠️</div>
                    <div class="query-status-title">提取码已用完</div>
                    <div class="query-status-detail">使用情况：${data.used_count} / ${data.max_uses}</div>
                    ${data.expires_at ? `<div class="query-status-detail">有效期：${formatTime(data.expires_at)}</div>` : ''}
                </div>
            `);
        } else if (data.status === 'expired') {
            renderResult('expired', `
                <div class="query-status expired">
                    <div class="query-status-icon">⏰</div>
                    <div class="query-status-title">提取码已过期</div>
                    <div class="query-status-detail">过期时间：${formatTime(data.expires_at)}</div>
                    ${data.remaining > 0 ? `<div class="query-status-detail">剩余未使用次数：${data.remaining}</div>` : ''}
                </div>
            `);
        }
    }

    // ====== 提交查询 ======
    window.submitQueryCode = async function () {
        const input = document.getElementById('queryCodeInput');
        if (!input) return;
        const code = input.value.trim();
        if (!code) {
            showError('请输入提取码');
            input.focus();
            return;
        }
        showLoading();
        try {
            if (window.TSAction && !(await TSAction.ensure('code-query'))) {
                showError('已取消验证');
                return;
            }
            const res = await fetch('/api/codes/query', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ code })
            });
            const data = await res.json();
            if (!res.ok || !data.success) {
                showError(data.message || '查询失败');
                return;
            }
            showStatus(data);
        } catch (e) {
            showError('网络错误，请稍后再试');
        }
    };

    // ====== 事件绑定（DOM 就绪后） ======
    function bindEvents() {
        const modal = document.getElementById('queryCodeModal');
        const input = document.getElementById('queryCodeInput');

        // 输入框回车触发查询
        input?.addEventListener('keypress', e => {
            if (e.key === 'Enter') {
                e.preventDefault();
                window.submitQueryCode();
            }
        });

        // 点击遮罩关闭
        modal?.addEventListener('click', e => {
            if (e.target.id === 'queryCodeModal') window.closeQueryCodeModal();
        });

        // ESC 关闭
        document.addEventListener('keydown', e => {
            if (e.key === 'Escape' && modal?.classList.contains('active')) {
                window.closeQueryCodeModal();
            }
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bindEvents);
    } else {
        bindEvents();
    }
})();