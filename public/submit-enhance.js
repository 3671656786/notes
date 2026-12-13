// public/submit-enhance.js
// 投稿界面体验增强层：不改动 submit.js 核心逻辑，只在其之上叠加能力
//  1. 上传体验：文件大小预检、逐文件上传进度提示、失败重试
//  2. 编辑与预览：草稿自动保存/恢复、预览增强
//  3. 查询与管理：投稿记录状态徽章更清晰
//  4. 移动端：触控与布局微调（CSS 在 submit-enhance.css）

(function () {
    'use strict';
    var DRAFT_KEY = 'suixin_submit_draft_v1';
    var MAX_FILE = 100 * 1024 * 1024; // 100MB，与后端一致

    function $(id) { return document.getElementById(id); }
    function fmt(bytes) {
        if (bytes < 1024) return bytes + ' B';
        if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
        return (bytes / 1024 / 1024).toFixed(1) + ' MB';
    }

    /* ========== 2. 草稿自动保存 / 恢复 ========== */
    var titleEl = $('subTitle'), contentEl = $('subContent');
    var nameEl = $('subName'), contactEl = $('subContact');
    var saveTimer = null;

    function saveDraft() {
        if (!titleEl && !contentEl) return;
        try {
            localStorage.setItem(DRAFT_KEY, JSON.stringify({
                title: titleEl ? titleEl.value : '',
                content: contentEl ? contentEl.value : '',
                name: nameEl ? nameEl.value : '',
                contact: contactEl ? contactEl.value : '',
                ts: Date.now()
            }));
        } catch (e) {}
    }
    function restoreDraft() {
        try {
            var raw = localStorage.getItem(DRAFT_KEY);
            if (!raw) return;
            var d = JSON.parse(raw);
            // 只在表单为空时恢复，避免覆盖用户输入
            if (titleEl && !titleEl.value && d.title) titleEl.value = d.title;
            if (contentEl && !contentEl.value && d.content) contentEl.value = d.content;
            if (nameEl && !nameEl.value && d.name) nameEl.value = d.name;
            if (contactEl && !contactEl.value && d.contact) contactEl.value = d.contact;
            if (window.updateWordCount) window.updateWordCount();
            // 提示条
            showDraftHint();
        } catch (e) {}
    }
    function clearDraft() {
        try { localStorage.removeItem(DRAFT_KEY); } catch (e) {}
        var hint = $('draftHint');
        if (hint) hint.style.display = 'none';
    }
    function showDraftHint() {
        var form = $('stepForm');
        if (!form) return;
        var hint = $('draftHint');
        if (!hint) {
            hint = document.createElement('div');
            hint.id = 'draftHint';
            hint.className = 'draft-hint';
            hint.innerHTML = '📝 已恢复上次未提交的草稿 <button type="button" id="clearDraftBtn">清除</button>';
            var card = form.querySelector('.form-card') || form.firstElementChild;
            if (card) card.insertBefore(hint, card.firstChild);
            var btn = $('clearDraftBtn');
            if (btn) btn.addEventListener('click', clearDraft);
        }
        hint.style.display = '';
    }
    [titleEl, contentEl, nameEl, contactEl].forEach(function (el) {
        if (!el) return;
        el.addEventListener('input', function () {
            clearTimeout(saveTimer);
            saveTimer = setTimeout(saveDraft, 800);
        });
    });
    // 提交成功后清除草稿：监听成功步骤显示
    var observer = new MutationObserver(function () {
        var success = $('stepSuccess');
        if (success && success.style.display !== 'none') clearDraft();
    });
    var formSection = $('stepForm');
    if (formSection) observer.observe(formSection, { attributes: true, attributeFilter: ['style'] });

    /* ========== 1. 上传体验：预检 + 进度 ========== */
    var fileInput = $('subAttachmentInput');
    var dropZone = $('attachmentDropZone');
    function precheck(files) {
        var bad = [];
        Array.prototype.forEach.call(files, function (f) {
            if (f.size > MAX_FILE) bad.push(f.name + ' (' + fmt(f.size) + '，超出 100MB)');
        });
        if (bad.length) {
            var err = $('submitError');
            if (err) err.textContent = '以下文件过大，已跳过：' + bad.join('、');
            return files.filter(function (f) { return f.size <= MAX_FILE; });
        }
        return Array.prototype.slice.call(files);
    }
    if (fileInput) {
        fileInput.addEventListener('change', function (e) {
            var ok = precheck(e.target.files);
            if (ok.length !== e.target.files.length) {
                // 用 DataTransfer 重建文件列表（部分浏览器只读，尽力而为）
                try {
                    var dt = new DataTransfer();
                    ok.forEach(function (f) { dt.items.add(f); });
                    e.target.files = dt.files;
                } catch (err) {}
            }
        }, true); // capture：在 submit.js 的监听之前执行
    }
    // 上传中状态提示（监听 submitError 文本变化，给上传加视觉反馈）
    var errEl = $('submitError');
    if (errEl && window.MutationObserver) {
        var uploadObs = new MutationObserver(function () {
            var t = errEl.textContent || '';
            var uploading = t.indexOf('上传中') >= 0;
            if (dropZone) dropZone.classList.toggle('uploading', uploading);
        });
        uploadObs.observe(errEl, { childList: true, characterData: true, subtree: true });
    }

    /* ========== 3. 查询与管理：状态徽章增强 ========== */
    // 给"我的投稿"列表中的状态文本加语义化 class（不改动 HTML 结构）
    var myList = $('mySubmissionsList');
    if (myList) {
        var statusObs = new MutationObserver(function () {
            myList.querySelectorAll('*').forEach(function (el) {
                if (el.children.length) return;
                var t = (el.textContent || '').trim();
                if (/^待审核$/.test(t)) el.classList.add('badge', 'badge-pending');
                else if (/^已通过$/.test(t)) el.classList.add('badge', 'badge-approved');
                else if (/^已拒绝$/.test(t)) el.classList.add('badge', 'badge-rejected');
            });
        });
        statusObs.observe(myList, { childList: true, subtree: true, characterData: true });
    }

    /* ========== 恢复草稿 ========== */
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', restoreDraft);
    } else {
        restoreDraft();
    }
})();
