// public/submit.js

(function () {
    'use strict';

    function escapeHtml(text) {
        if (text == null) return '';
        return String(text).replace(/[&<>"']/g, m => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        })[m]);
    }

    function formatSize(bytes) {
        if (!bytes) return '0 B';
        const k = 1024, sizes = ['B', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return (bytes / Math.pow(k, i)).toFixed(2) + ' ' + sizes[i];
    }

    function formatTime(t) {
        if (!t) return '-';
        const d = new Date(String(t).replace(' ', 'T') + (String(t).includes('Z') ? '' : 'Z'));
        if (isNaN(d.getTime())) return t;
        const pad = n => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    function show(el) { if (el) el.style.display = ''; }
    function hide(el) { if (el) el.style.display = 'none'; }

    // ==================== 状态 ====================
    let currentAttachments = [];
    let editingSubmissionId = null;
    let editingByToken = null;   // 非空时：通过查询码修改（无 session）
    let lastQueryToken = '';
    let codeExhausted = false;

    // ==================== DOM ====================
    const stepVerify = document.getElementById('stepVerify');
    const stepForm = document.getElementById('stepForm');
    const stepSuccess = document.getElementById('stepSuccess');
    const verifyCodeInput = document.getElementById('verifyCodeInput');
    const verifyBtn = document.getElementById('verifyBtn');
    const verifyError = document.getElementById('verifyError');
    const logoutBtn = document.getElementById('logoutBtn');
    const subTitle = document.getElementById('subTitle');
    const subContent = document.getElementById('subContent');
    const subName = document.getElementById('subName');
    const subContact = document.getElementById('subContact');
    const subAttachmentInput = document.getElementById('subAttachmentInput');
    const attachmentDropZone = document.getElementById('attachmentDropZone');
    const attachmentPreview = document.getElementById('attachmentPreview');
    const submitBtn = document.getElementById('submitBtn');
    const submitError = document.getElementById('submitError');
    const successId = document.getElementById('successId');
    const successTitle = document.getElementById('successTitle');
    const successDesc = document.getElementById('successDesc');
    const successQueryToken = document.getElementById('successQueryToken');
    const copyTokenBtn = document.getElementById('copyTokenBtn');
    const continueBtn = document.getElementById('continueBtn');
    const viewMyBtn = document.getElementById('viewMyBtn');
    const mySubmissionsCard = document.getElementById('mySubmissionsCard');
    const mySubmissionsList = document.getElementById('mySubmissionsList');
    const editingBanner = document.getElementById('editingBanner');
    const editingId = document.getElementById('editingId');
    const cancelEditBtn = document.getElementById('cancelEditBtn');
    const formTitle = document.getElementById('formTitle');

    const queryModal = document.getElementById('queryModal');
    const openQueryCodeBtn = document.getElementById('openQueryCodeBtn');
    const closeQueryBtn = document.getElementById('closeQueryBtn');
    const submitQueryBtn = document.getElementById('submitQueryBtn');
    const queryCodeInput = document.getElementById('queryCodeInput');
    const queryResult = document.getElementById('queryResult');

    const queryStatusModal = document.getElementById('queryStatusModal');
    const openQueryStatusBtn = document.getElementById('openQueryStatusBtn');
    const closeQueryStatusBtn = document.getElementById('closeQueryStatusBtn');
    const submitQueryStatusBtn = document.getElementById('submitQueryStatusBtn');
    const queryStatusInput = document.getElementById('queryStatusInput');
    const queryStatusResult = document.getElementById('queryStatusResult');

    // ==================== 投稿码已用完提示条 ====================
    function ensureExhaustedBanner() {
        let banner = document.getElementById('exhaustedBanner');
        if (!banner) {
            banner = document.createElement('div');
            banner.id = 'exhaustedBanner';
            banner.className = 'exhausted-banner';
            banner.style.display = 'none';
            banner.innerHTML = `
                <span class="exhausted-icon">⚠️</span>
                <span class="exhausted-text">
                    当前投稿码已用完，<strong>无法提交新投稿</strong>。
                    你可以点"查看我的投稿"修改已提交的投稿。
                </span>
            `;
            const formCard = document.querySelector('.form-card');
            if (formCard && formCard.parentNode) {
                formCard.parentNode.insertBefore(banner, formCard);
            }
        }
        return banner;
    }

    function setExhaustedUI(exhausted) {
        codeExhausted = !!exhausted;
        const banner = ensureExhaustedBanner();
        if (codeExhausted) {
            banner.style.display = 'flex';
            submitBtn.disabled = true;
            submitBtn.textContent = '📤 提交投稿（投稿码已用完）';
        } else {
            banner.style.display = 'none';
            if (!editingSubmissionId) {
                submitBtn.disabled = false;
                submitBtn.textContent = '📤 提交投稿';
            }
        }
    }

    // ==================== 页面切换 ====================
    function showVerify() { show(stepVerify); hide(stepForm); hide(stepSuccess); }
    function showForm() { hide(stepVerify); show(stepForm); hide(stepSuccess); }
    function showSuccess(id, isEdit, queryToken) {
        hide(stepVerify);
        hide(stepForm);
        show(stepSuccess);
        successId.textContent = '#' + id;
        if (isEdit) {
            successTitle.textContent = '修改成功！';
            successDesc.textContent = '您的修改已保存，重新进入待审核队列。';
        } else {
            successTitle.textContent = '投稿成功！';
            successDesc.textContent = '您的投稿已提交，等待管理员审核。';
        }
        if (queryToken) {
            lastQueryToken = queryToken;
            successQueryToken.textContent = queryToken;
            show(document.getElementById('queryTokenBox'));
        } else {
            hide(document.getElementById('queryTokenBox'));
        }
    }

    function ensureEditorInited() {
        if (window.initMarkdownEditor && !window.__mdInited) {
            window.__mdInited = true;
            window.initMarkdownEditor({
                textareaId: 'subContent',
                previewId: 'mdPreview',
                toolbarId: 'mdToolbar',
                wordCountId: 'wordCount',
                addAttachment: (att) => {
                    const exists = currentAttachments.some(a => a.fileUrl === att.fileUrl);
                    if (!exists) {
                        currentAttachments.push(att);
                        renderAttachments();
                    }
                }
            });
        }
    }

    // ==================== 验证投稿码 ====================
    async function verifyCode() {
        const code = verifyCodeInput.value.trim();
        if (!code) { verifyError.textContent = '请输入投稿码'; return; }
        verifyBtn.disabled = true;
        verifyBtn.textContent = '验证中...';
        verifyError.textContent = '';
        try {
            if (window.TSAction && !(await TSAction.ensure('submit-code'))) {
                verifyError.textContent = '已取消验证';
                return;
            }
            const res = await fetch('/api/submission/verify-code', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ code })
            });
            const data = await res.json();
            if (data.success) {
                showForm();
                ensureEditorInited();
                setExhaustedUI(!!data.exhausted);
                // ✅ 进入后总是加载该投稿码下的所有投稿
                await loadMySubmissions();
            } else {
                verifyError.textContent = data.message || '验证失败';
            }
        } catch (e) {
            verifyError.textContent = '网络错误，请稍后再试';
        } finally {
            verifyBtn.disabled = false;
            verifyBtn.textContent = '验证并进入';
        }
    }
    verifyBtn.addEventListener('click', verifyCode);
    verifyCodeInput.addEventListener('keypress', (e) => { if (e.key === 'Enter') verifyCode(); });

    // ==================== 退出 ====================
    logoutBtn.addEventListener('click', async () => {
        if (!confirm('确定退出投稿？未提交的内容将丢失。')) return;
        try {
            await fetch('/api/submission/logout', { method: 'POST', credentials: 'include' });
        } catch (e) {}
        resetForm();
        hide(mySubmissionsCard);
        showVerify();
        verifyCodeInput.value = '';
    });

    // ==================== 重置表单 ====================
    function resetForm() {
        currentAttachments = [];
        editingSubmissionId = null;
        editingByToken = null;
        subTitle.value = '';
        subName.value = '';
        subContact.value = '';
        if (window.resetMarkdownEditor) window.resetMarkdownEditor('');
        renderAttachments();
        submitError.textContent = '';
        hide(editingBanner);
        formTitle.textContent = '✍️ 撰写投稿';
        submitBtn.textContent = codeExhausted ? '📤 提交投稿（投稿码已用完）' : '📤 提交投稿';
        submitBtn.disabled = codeExhausted;
    }

    // ==================== 附件上传 ====================
    async function uploadFiles(files) {
        if (!files || !files.length) return;
        const formData = new FormData();
        for (const f of files) formData.append('files', f);

        submitError.textContent = '上传中...';
        try {
            const res = await fetch('/api/submission/upload', {
                method: 'POST',
                credentials: 'include',
                body: formData
            });
            const data = await res.json();
            if (data.success) {
                data.attachments.forEach(a => {
                    if (!currentAttachments.some(x => x.fileUrl === a.fileUrl)) {
                        currentAttachments.push(a);
                    }
                });
                renderAttachments();
                submitError.textContent = '';
            } else {
                submitError.textContent = '上传失败: ' + (data.message || '未知错误');
            }
        } catch (e) {
            submitError.textContent = '上传失败: ' + e.message;
        }
    }

    subAttachmentInput.addEventListener('change', (e) => {
        const files = Array.from(e.target.files);
        if (files.length) uploadFiles(files);
        e.target.value = '';
    });

    ['dragenter', 'dragover'].forEach(evt => {
        attachmentDropZone.addEventListener(evt, (e) => {
            e.preventDefault(); e.stopPropagation();
            attachmentDropZone.classList.add('dragover');
        });
    });
    ['dragleave', 'drop'].forEach(evt => {
        attachmentDropZone.addEventListener(evt, (e) => {
            e.preventDefault(); e.stopPropagation();
            attachmentDropZone.classList.remove('dragover');
        });
    });
    attachmentDropZone.addEventListener('drop', (e) => {
        const files = Array.from(e.dataTransfer?.files || []);
        if (files.length) uploadFiles(files);
    });

    function renderAttachments() {
        if (!currentAttachments.length) { attachmentPreview.innerHTML = ''; return; }
        attachmentPreview.innerHTML = currentAttachments.map((a, i) => `
            <div class="attachment-preview-item">
                <span class="att-name">📎 ${escapeHtml(a.fileName)}</span>
                <span class="att-size">${formatSize(a.fileSize)}</span>
                <button type="button" class="att-remove" onclick="removeSubmitAttachment(${i})">删除</button>
            </div>
        `).join('');
    }

    window.removeSubmitAttachment = function (i) {
        currentAttachments.splice(i, 1);
        renderAttachments();
    };

    // ==================== 提交/重新提交 ====================
    submitBtn.addEventListener('click', async () => {
        if (codeExhausted && !editingSubmissionId) {
            submitError.textContent = '投稿码已用完，无法提交新投稿。请修改已有投稿或联系管理员。';
            return;
        }

        const title = subTitle.value.trim();
        if (!title) { submitError.textContent = '请输入标题'; return; }
        const content = subContent.value;
        if (!content.trim() && !currentAttachments.length) {
            submitError.textContent = '内容或附件至少填写一样';
            return;
        }

        const isEdit = !!editingSubmissionId;
        const useTokenMode = !!editingByToken;

        submitBtn.disabled = true;
        submitBtn.textContent = isEdit ? '重新提交中...' : '提交中...';
        submitError.textContent = '';

        let url, payload;
        if (isEdit) {
            if (useTokenMode) {
                url = '/api/submission/resubmit-by-token';
                payload = {
                    queryToken: editingByToken,
                    id: editingSubmissionId,
                    title,
                    content,
                    submitter_name: subName.value.trim(),
                    submitter_contact: subContact.value.trim(),
                    attachments: currentAttachments
                };
            } else {
                url = `/api/submission/resubmit/${editingSubmissionId}`;
                payload = {
                    title,
                    content,
                    submitter_name: subName.value.trim(),
                    submitter_contact: subContact.value.trim(),
                    attachments: currentAttachments
                };
            }
        } else {
            url = '/api/submission/submit';
            payload = {
                title,
                content,
                submitter_name: subName.value.trim(),
                submitter_contact: subContact.value.trim(),
                attachments: currentAttachments
            };
        }

        try {
            if (window.TSAction && !(await TSAction.ensure('submit'))) return;
            const res = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify(payload)
            });
            const data = await res.json();
            if (data.success) {
                const sid = data.submissionId;
                const token = data.queryToken || null;
                resetForm();
                showSuccess(sid, isEdit, token);
            } else {
                submitError.textContent = data.message || '提交失败';
            }
        } catch (e) {
            submitError.textContent = '网络错误：' + e.message;
        } finally {
            submitBtn.disabled = codeExhausted && !editingSubmissionId;
            submitBtn.textContent = isEdit ? '📤 重新提交审核' : (codeExhausted ? '📤 提交投稿（投稿码已用完）' : '📤 提交投稿');
        }
    });

    // ==================== 复制查询码 ====================
    copyTokenBtn.addEventListener('click', () => {
        const token = successQueryToken.textContent;
        const done = () => {
            const orig = copyTokenBtn.textContent;
            copyTokenBtn.textContent = '✅ 已复制';
            setTimeout(() => copyTokenBtn.textContent = orig, 1500);
        };
        if (navigator.clipboard && window.isSecureContext) {
            navigator.clipboard.writeText(token).then(done).catch(() => fallbackCopy(token, done));
        } else {
            fallbackCopy(token, done);
        }
    });

    function fallbackCopy(text, done) {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); if (done) done(); } catch (e) {}
        document.body.removeChild(ta);
    }

    // ==================== 成功后操作 ====================
    continueBtn.addEventListener('click', () => {
        resetForm();
        showForm();
    });

    viewMyBtn.addEventListener('click', async () => {
        resetForm();
        showForm();
        await loadMySubmissions();
    });

    // ==================== 我的投稿记录（页面内区块） ====================
    async function loadMySubmissions() {
        try {
            const res = await fetch('/api/submission/my-submissions', { credentials: 'include' });
            const data = await res.json();
            if (!data.success) return;
            show(mySubmissionsCard);
            if (!data.submissions || !data.submissions.length) {
                mySubmissionsList.innerHTML = '<div style="color:var(--text-subtle,#6b7280);font-size:13px;padding:12px;text-align:center;">暂无投稿记录，去上面填写提交吧～</div>';
                return;
            }

            mySubmissionsList.innerHTML = data.submissions.map(s => {
                const statusText = s.status === 'pending' ? '待审核' :
                                   (s.status === 'approved' ? '已通过' : '已拒绝');
                const isApproved = s.status === 'approved';
                const showReason = s.status === 'rejected' && s.reject_reason;

                const actionsHtml = isApproved ? `
                    <div class="my-sub-actions">
                        <button type="button" class="my-sub-action-btn primary"
                                onclick="event.stopPropagation();goToApprovedNote(${s.approved_note_id || 0})">
                            👁️ 查看笔记
                        </button>
                    </div>
                ` : (s.status === 'pending' || s.status === 'rejected') ? `
                    <div class="my-sub-actions">
                        <button type="button" class="my-sub-action-btn primary"
                                onclick="event.stopPropagation();editSubmission(${s.id})">
                            ✏️ ${s.status === 'rejected' ? '修改后重提' : '修改'}
                        </button>
                    </div>
                ` : '';

                const itemClass = isApproved ? 'my-sub-item approved-item' : 'my-sub-item';
                const itemOnclick = isApproved ? `onclick="goToApprovedNote(${s.approved_note_id || 0})"` : '';

                return `
                    <div class="${itemClass}" ${itemOnclick}>
                        <div class="my-sub-main">
                            <span class="my-sub-title">#${s.id} ${escapeHtml(s.title)}</span>
                            <span class="my-sub-meta">
                                <span>📅 ${formatTime(s.updated_at || s.created_at)}</span>
                                ${s.attachCount > 0 ? `<span>📎 ${s.attachCount}</span>` : ''}
                                ${s.query_token ? `<span>🔑 ${escapeHtml(s.query_token)}</span>` : ''}
                            </span>
                            ${showReason ? `<div class="my-sub-reason">拒绝理由：${escapeHtml(s.reject_reason)}</div>` : ''}
                        </div>
                        <span class="my-sub-badge ${s.status}">${statusText}</span>
                        ${actionsHtml}
                    </div>
                `;
            }).join('');
        } catch (e) {}
    }

    // ==================== 跳转到已通过的笔记 ====================
    window.goToApprovedNote = function (noteId) {
        if (!noteId || noteId <= 0) {
            alert('笔记不存在');
            return;
        }
        window.location.replace('/note/' + noteId);
    };

    // ==================== 从"我的投稿"编辑 ====================
    window.editSubmission = async function (id) {
        try {
            const res = await fetch('/api/submission/detail/' + id, { credentials: 'include' });
            const data = await res.json();
            if (!data.success) {
                alert(data.message || '加载失败');
                return;
            }
            applyEditData(data.submission, null);
        } catch (e) {
            alert('加载失败: ' + e.message);
        }
    };

    // ✅ 从"查询码结果列表"编辑（token 模式）
    window.editFromQueryModal = async function (id, queryToken) {
        try {
            const res = await fetch('/api/submission/detail-by-token', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id, queryToken })
            });
            const data = await res.json();
            if (!data.success) {
                alert(data.message || '加载失败');
                return;
            }
            closeQueryStatusModal();
            applyEditData(data.submission, queryToken);
        } catch (e) {
            alert('加载失败: ' + e.message);
        }
    };

    // 公共：把投稿数据填入编辑表单
    function applyEditData(sub, token) {
        editingSubmissionId = sub.id;
        editingByToken = token || null;
        subTitle.value = sub.title || '';
        subName.value = sub.submitter_name || '';
        subContact.value = sub.submitter_contact || '';
        if (window.resetMarkdownEditor) window.resetMarkdownEditor(sub.content || '');
        currentAttachments = (sub.attachments || []).map(a => ({
            fileUrl: a.fileUrl,
            fileName: a.fileName,
            fileType: a.fileType,
            fileSize: a.fileSize
        }));
        renderAttachments();

        editingId.textContent = '#' + sub.id;
        show(editingBanner);
        formTitle.textContent = '✏️ 修改投稿';
        submitBtn.disabled = false;
        submitBtn.textContent = '📤 重新提交审核';
        submitError.textContent = '';

        // 如果当前在成功页，切到表单页
        if (stepSuccess.style.display !== 'none') {
            showForm();
        }

        window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    cancelEditBtn.addEventListener('click', () => {
        if (!confirm('确定取消修改？未保存的内容将丢失。')) return;
        resetForm();
    });

    // ==================== 查询投稿码 ====================
    function openQueryModal() {
        queryCodeInput.value = '';
        queryResult.innerHTML = '';
        queryModal.classList.add('active');
        setTimeout(() => queryCodeInput.focus(), 100);
    }
    function closeQueryModal() { queryModal.classList.remove('active'); }

    async function submitQuery() {
        const code = queryCodeInput.value.trim();
        if (!code) {
            queryResult.innerHTML = '<div class="query-status not-found"><div class="query-status-title">请输入投稿码</div></div>';
            return;
        }
        // 先完成人机验证再查询，避免被批量刷爆
        if (window.TSAction && !(await TSAction.ensure('submit-code'))) {
            queryResult.innerHTML = '<div class="query-status not-found"><div class="query-status-title">已取消验证</div></div>';
            return;
        }
        queryResult.innerHTML = '<div style="text-align:center;padding:16px;color:var(--text-subtle,#6b7280);">⟳ 查询中...</div>';
        try {
            const res = await fetch('/api/submission/query-code', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ code })
            });
            const data = await res.json();
            if (!data.success) {
                queryResult.innerHTML = `<div class="query-status not-found"><div class="query-status-title">⚠️ ${escapeHtml(data.message || '查询失败')}</div></div>`;
                return;
            }
            if (!data.exists) {
                queryResult.innerHTML = `<div class="query-status not-found"><div class="query-status-icon">❌</div><div class="query-status-title">投稿码不存在</div></div>`;
                return;
            }
            if (data.status === 'valid') {
                const remainingText = data.max_uses === 0 ? '无限' : `${data.remaining} / ${data.max_uses}`;
                queryResult.innerHTML = `<div class="query-status valid">
                    <div class="query-status-icon">✅</div>
                    <div class="query-status-title">投稿码有效</div>
                    <div class="query-status-detail">剩余可用次数：<strong>${remainingText}</strong></div>
                    <div class="query-status-detail">有效期：${data.expires_at ? new Date(data.expires_at).toLocaleString('zh-CN') : '永久'}</div>
                </div>`;
            } else if (data.status === 'exhausted') {
                queryResult.innerHTML = `<div class="query-status exhausted">
                    <div class="query-status-icon">⚠️</div>
                    <div class="query-status-title">投稿码已用完</div>
                    <div class="query-status-detail">使用情况：${data.used_count} / ${data.max_uses}</div>
                    <div class="query-status-detail" style="margin-top:6px;font-size:12px;">仍可修改已提交的投稿</div>
                </div>`;
            } else if (data.status === 'expired') {
                queryResult.innerHTML = `<div class="query-status expired">
                    <div class="query-status-icon">⏰</div>
                    <div class="query-status-title">投稿码已过期</div>
                    <div class="query-status-detail">过期时间：${new Date(data.expires_at).toLocaleString('zh-CN')}</div>
                </div>`;
            } else if (data.status === 'disabled') {
                queryResult.innerHTML = `<div class="query-status disabled">
                    <div class="query-status-icon">🚫</div>
                    <div class="query-status-title">投稿码已被禁用</div>
                </div>`;
            }
        } catch (e) {
            queryResult.innerHTML = `<div class="query-status not-found"><div class="query-status-title">网络错误</div></div>`;
        }
    }

    openQueryCodeBtn.addEventListener('click', openQueryModal);
    closeQueryBtn.addEventListener('click', closeQueryModal);
    submitQueryBtn.addEventListener('click', submitQuery);
    queryCodeInput.addEventListener('keypress', (e) => { if (e.key === 'Enter') submitQuery(); });
    queryModal.addEventListener('click', (e) => { if (e.target.id === 'queryModal') closeQueryModal(); });

    // ==================== 查询审核状态 ====================
    function openQueryStatusModal() {
        queryStatusInput.value = '';
        queryStatusResult.innerHTML = '';
        if (lastQueryToken) queryStatusInput.value = lastQueryToken;
        queryStatusModal.classList.add('active');
        setTimeout(() => queryStatusInput.focus(), 100);
    }
    function closeQueryStatusModal() { queryStatusModal.classList.remove('active'); }

    function renderStatusCard(sub) {
        const statusMap = {
            pending: { icon: '⏳', title: '待审核', cls: 'pending' },
            approved: { icon: '✅', title: '已通过', cls: 'approved' },
            rejected: { icon: '❌', title: '已拒绝', cls: 'rejected' }
        };
        const info = statusMap[sub.status] || statusMap.pending;

        let actionBtn = '';
        if (sub.status === 'approved' && sub.approved_note_id) {
            actionBtn = `<div class="sub-status-actions">
                <button class="btn-view-note" onclick="closeQueryStatusModal();goToApprovedNote(${sub.approved_note_id})">
                    👁️ 查看已发布的笔记
                </button>
            </div>`;
        } else if (sub.status === 'pending' || sub.status === 'rejected') {
            actionBtn = `<div class="sub-status-actions">
                <button class="btn-view-note" style="background:var(--primary);"
                        onclick="editFromQueryModal(${sub.id}, '${escapeHtml(sub.query_token || '')}')">
                    ✏️ ${sub.status === 'rejected' ? '修改后重提' : '修改'}
                </button>
            </div>`;
        }

        const reasonHtml = (sub.status === 'rejected' && sub.reject_reason)
            ? `<div class="sub-status-reason"><strong>拒绝理由：</strong>${escapeHtml(sub.reject_reason)}</div>`
            : '';

        return `
            <div class="sub-status-card ${info.cls}">
                <div class="sub-status-icon">${info.icon}</div>
                <div class="sub-status-title">${info.title}</div>
                <div class="sub-status-info">
                    <div class="sub-status-info-row">
                        <span class="label">投稿编号：</span>
                        <span class="value">#${sub.id}</span>
                    </div>
                    <div class="sub-status-info-row">
                        <span class="label">标题：</span>
                        <span class="value">${escapeHtml(sub.title)}</span>
                    </div>
                    ${sub.submitter_name ? `<div class="sub-status-info-row">
                        <span class="label">投稿人：</span>
                        <span class="value">${escapeHtml(sub.submitter_name)}</span>
                    </div>` : ''}
                    <div class="sub-status-info-row">
                        <span class="label">提交时间：</span>
                        <span class="value">${formatTime(sub.created_at)}</span>
                    </div>
                    ${sub.updated_at && sub.updated_at !== sub.created_at ? `<div class="sub-status-info-row">
                        <span class="label">更新时间：</span>
                        <span class="value">${formatTime(sub.updated_at)}</span>
                    </div>` : ''}
                    ${sub.reviewed_at ? `<div class="sub-status-info-row">
                        <span class="label">审核时间：</span>
                        <span class="value">${formatTime(sub.reviewed_at)}</span>
                    </div>` : ''}
                    <div class="sub-status-info-row">
                        <span class="label">附件数：</span>
                        <span class="value">${sub.attachCount || 0}</span>
                    </div>
                </div>
                ${reasonHtml}
                ${actionBtn}
            </div>
        `;
    }

    // ✅ 相关投稿列表（含每条的操作按钮）
    function renderRelatedSubmissions(list, currentId) {
        if (!list || list.length <= 1) return '';

        const statusMap = {
            pending: { text: '待审核', cls: 'pending' },
            approved: { text: '已通过', cls: 'approved' },
            rejected: { text: '已拒绝', cls: 'rejected' }
        };

        return `
            <div class="related-submissions">
                <div class="related-title">
                    📋 该投稿码下的所有投稿（${list.length}）
                </div>
                <div class="related-list">
                    ${list.map(s => {
                        const st = statusMap[s.status] || { text: s.status, cls: '' };
                        const isCurrent = s.id === currentId;
                        const canEdit = s.status === 'pending' || s.status === 'rejected';
                        const canView = s.status === 'approved' && s.approved_note_id;

                        return `
                            <div class="related-item ${isCurrent ? 'current' : ''} ${s.status}">
                                <div class="related-item-main"
                                     ${isCurrent ? '' : `onclick="queryAnotherToken('${escapeHtml(s.query_token)}')"`}>
                                    <span class="related-item-id">#${s.id}</span>
                                    <span class="related-item-title">${escapeHtml(s.title)}</span>
                                </div>
                                <div class="related-item-right">
                                    <span class="related-item-badge ${st.cls}">${st.text}</span>
                                    ${canView ? `<button class="related-item-btn view"
                                        onclick="event.stopPropagation();closeQueryStatusModal();goToApprovedNote(${s.approved_note_id})">👁️ 查看</button>` : ''}
                                    ${canEdit ? `<button class="related-item-btn edit"
                                        onclick="event.stopPropagation();editFromQueryModal(${s.id}, '${escapeHtml(s.query_token || '')}')">✏️ 修改</button>` : ''}
                                    ${isCurrent ? '<span class="related-item-now">当前</span>' : '<span class="related-item-arrow">›</span>'}
                                </div>
                            </div>
                        `;
                    }).join('')}
                </div>
                <div class="related-hint">
                    💡 点击标题查看其他投稿 · 点击 ✏️ 直接修改
                </div>
            </div>
        `;
    }

    window.queryAnotherToken = async function (token) {
        if (!token) return;
        queryStatusInput.value = token;
        await submitQueryStatus();
    };

    async function submitQueryStatus() {
        const token = queryStatusInput.value.trim().toUpperCase();
        if (!token) {
            queryStatusResult.innerHTML = '<div class="query-status not-found"><div class="query-status-title">请输入查询码</div></div>';
            return;
        }
        queryStatusResult.innerHTML = '<div style="text-align:center;padding:16px;color:var(--text-subtle,#6b7280);">⟳ 查询中...</div>';

        try {
            if (window.TSAction && !(await TSAction.ensure('submit-status'))) {
                queryStatusResult.innerHTML = '<div class="query-status not-found"><div class="query-status-title">已取消验证</div></div>';
                return;
            }
            const res = await fetch('/api/submission/query-status', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ queryToken: token })
            });
            const data = await res.json();

            if (!data.success) {
                queryStatusResult.innerHTML = `<div class="query-status not-found"><div class="query-status-title">⚠️ ${escapeHtml(data.message || '查询失败')}</div></div>`;
                return;
            }
            if (!data.exists) {
                queryStatusResult.innerHTML = `<div class="query-status not-found"><div class="query-status-icon">❌</div><div class="query-status-title">查询码不存在</div></div>`;
                return;
            }

            const mainCard = renderStatusCard(data.submission);
            const relatedHtml = renderRelatedSubmissions(data.relatedSubmissions, data.submission.id);
            queryStatusResult.innerHTML = mainCard + relatedHtml;
        } catch (e) {
            queryStatusResult.innerHTML = `<div class="query-status not-found"><div class="query-status-title">网络错误</div></div>`;
        }
    }

    openQueryStatusBtn.addEventListener('click', openQueryStatusModal);
    closeQueryStatusBtn.addEventListener('click', closeQueryStatusModal);
    submitQueryStatusBtn.addEventListener('click', submitQueryStatus);
    queryStatusInput.addEventListener('keypress', (e) => { if (e.key === 'Enter') submitQueryStatus(); });
    queryStatusModal.addEventListener('click', (e) => { if (e.target.id === 'queryStatusModal') closeQueryStatusModal(); });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            if (queryModal.classList.contains('active')) closeQueryModal();
            if (queryStatusModal.classList.contains('active')) closeQueryStatusModal();
        }
    });

    // ==================== 初始化 ====================
    (async function init() {
        try {
            const res = await fetch('/api/submission/session', { credentials: 'include' });
            const data = await res.json();
            if (data.success && data.hasAccess) {
                showForm();
                ensureEditorInited();
                setExhaustedUI(!!data.exhausted);
                // ✅ 进入后总是加载所有投稿
                await loadMySubmissions();
            } else {
                showVerify();
            }
        } catch (e) {
            showVerify();
        }
    })();
})();