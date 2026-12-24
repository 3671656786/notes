// public/admin.js

let currentUser = null;
let allFolders = [];
let allNotes = [];
let editingNoteId = null;
let currentNoteAttachments = [];
let editingFolderId = null;
let isNewNoteDraft = false;
let isNoteFullscreen = false;
let notesView = 'card';
let adminCurrentFolderId = 0;
let autoSaveTimer = null;
let isSaving = false;
let pendingSave = false;
const AUTO_SAVE_DELAY = 1500;

// 投稿相关
let currentSubStatus = 'pending';
let currentSubDetailId = null;
let editingSubmissionCodeId = null;

// ========== 工具 ==========
function escapeHtml(text) {
    if (text == null) return '';
    return String(text).replace(/[&<>"']/g, m => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[m]);
}

async function api(url, method = 'GET', body = null) {
    const opts = { method, credentials: 'include' };
    if (body !== null && body !== undefined) {
        opts.headers = { 'Content-Type': 'application/json' };
        opts.body = JSON.stringify(body);
    }
    const res = await fetch(url, opts);
    if (res.status === 401) { location.href = '/login'; throw new Error('未登录'); }
    return res.json();
}

function formatTime(t) {
    if (!t) return '-';
    const d = new Date(String(t).replace(' ', 'T') + (String(t).includes('Z') ? '' : 'Z'));
    if (isNaN(d.getTime())) return t;
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return '0 B';
    const k = 1024, sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1);
    return (bytes / Math.pow(k, i)).toFixed(2) + ' ' + sizes[i];
}
function formatSize(bytes) { return formatBytes(bytes); }

function parseDbDate(s) {
    if (!s) return new Date(NaN);
    if (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}/.test(s)) {
        return new Date(s.replace(' ', 'T') + 'Z');
    }
    return new Date(s);
}

function formatRelativeTime(date) {
    if (!(date instanceof Date) || isNaN(date.getTime())) return '';
    const diff = Date.now() - date.getTime();
    const sec = Math.floor(diff / 1000);
    if (sec < 60) return '刚刚';
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min} 分钟前`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr} 小时前`;
    const day = Math.floor(hr / 24);
    if (day < 30) return `${day} 天前`;
    return date.toLocaleDateString('zh-CN');
}

function toDatetimeLocal(isoStr) {
    if (!isoStr) return '';
    try {
        const d = new Date(String(isoStr).replace(' ', 'T') + (String(isoStr).includes('Z') ? '' : 'Z'));
        if (isNaN(d.getTime())) return '';
        const pad = n => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    } catch (e) { return ''; }
}

function generateRandomCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let s = '';
    for (let i = 0; i < 8; i++) s += chars[Math.floor(Math.random() * chars.length)];
    return s;
}

function shortenUA(ua) {
    if (!ua) return '-';
    return ua.length <= 60 ? ua : ua.slice(0, 60) + '…';
}

// ========== Tab 切换 ==========
document.querySelectorAll('.admin-tab').forEach(tab => {
    tab.addEventListener('click', () => {
        const name = tab.dataset.tab;
        document.querySelectorAll('.admin-tab').forEach(t => t.classList.remove('active'));
        document.querySelectorAll('.admin-panel').forEach(p => p.classList.remove('active'));
        tab.classList.add('active');
        document.getElementById('panel-' + name).classList.add('active');
        if (name === 'notes') loadNotes();
        if (name === 'folders') loadFolders();
        if (name === 'codes') loadCodes();
        if (name === 'submissions') loadSubmissions();
        if (name === 'submission-codes') loadSubmissionCodes();
        if (name === 'stats') loadStats();
        if (name === 'security') loadSecurityStats();
        if (name === 'update' && typeof window.loadUpdatePanel === 'function') window.loadUpdatePanel();
    });
});

// ========== 视图切换 ==========
document.querySelectorAll('#notesViewToggle .view-btn').forEach(btn => {
    btn.addEventListener('click', () => {
        const view = btn.dataset.view;
        if (view === notesView) return;
        notesView = view;
        document.querySelectorAll('#notesViewToggle .view-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        if (view === 'card') {
            document.getElementById('notesCardView').style.display = 'flex';
            document.getElementById('notesListView').style.display = 'none';
        } else {
            document.getElementById('notesCardView').style.display = 'none';
            document.getElementById('notesListView').style.display = 'block';
        }
        renderNotesCurrentView();
    });
});

// ========== 笔记管理 ==========
async function loadNotes() {
    if (!allFolders.length) await loadFolders(false);
    if (notesView === 'card') {
        document.getElementById('adminNotesGrid').innerHTML = '<div class="empty-state">加载中...</div>';
    } else {
        document.getElementById('notesList').innerHTML = '<div class="empty-state">加载中...</div>';
    }
    try {
        const data = await api('/api/notes?limit=500');
        if (!data.success) {
            if (notesView === 'card') {
                document.getElementById('adminNotesGrid').innerHTML = '<div class="empty-state">加载失败</div>';
            } else {
                document.getElementById('notesList').innerHTML = '<div class="empty-state">加载失败</div>';
            }
            return;
        }
        allNotes = data.notes || [];
        renderNotesCurrentView();
    } catch (e) {
        if (notesView === 'card') {
            document.getElementById('adminNotesGrid').innerHTML = '<div class="empty-state">加载失败</div>';
        } else {
            document.getElementById('notesList').innerHTML = '<div class="empty-state">加载失败</div>';
        }
    }
}

function renderNotesCurrentView() {
    if (notesView === 'card') {
        renderAdminFolderTree();
        renderNotesCards();
    } else {
        renderNotesTable();
    }
}

function getFilteredNotes() {
    const keyword = (document.getElementById('notesSearch')?.value || '').trim().toLowerCase();
    let list = allNotes;
    if (notesView === 'card') {
        list = list.filter(n => adminCurrentFolderId === 0 || n.folderId === adminCurrentFolderId);
    }
    if (keyword) {
        list = list.filter(n => (n.title || '').toLowerCase().includes(keyword));
    }
    return list;
}

function renderNotesCards() {
    const grid = document.getElementById('adminNotesGrid');
    const list = getFilteredNotes();
    document.getElementById('notesCount').textContent =
        `共 ${allNotes.length} 篇${adminCurrentFolderId !== 0 ? ` · 当前文件夹 ${list.length} 篇` : ''}`;
    if (!list.length) {
        grid.innerHTML = `<div class="empty-state">${allNotes.length === 0 ? '📝 暂无笔记，点右上角"新建笔记"开始吧' : '📭 此文件夹下暂无笔记'}</div>`;
        return;
    }
    const now = Date.now();
    const threeDaysMs = 3 * 24 * 60 * 60 * 1000;
    grid.innerHTML = list.map(n => {
        const dt = parseDbDate(n.updatedAt);
        const isRecent = !isNaN(dt.getTime()) && (now - dt.getTime() <= threeDaysMs);
        const isPinned = !!n.pinned_at;
        const rel = formatRelativeTime(dt);
        const abs = dt.toLocaleDateString('zh-CN');
        const timeText = isRecent ? rel : abs;
        const folder = allFolders.find(f => f.id === n.folderId);

        let badgeHtml = '';
        if (isPinned) badgeHtml = '<div class="recent-badge pinned-badge">📌 置顶</div>';
        else if (isRecent) badgeHtml = '<div class="recent-badge">🆕 最近更新</div>';

        return `
            <div class="note-card note-card-managed ${isRecent && !isPinned ? 'note-card-recent' : ''} ${isPinned ? 'note-card-pinned' : ''}" data-id="${n.id}">
                <div class="note-card-actions">
                    <button class="nc-btn pin ${isPinned ? 'active' : ''}"
                            title="${isPinned ? '取消置顶' : '置顶'}"
                            onclick="event.stopPropagation();togglePin(${n.id}, ${isPinned ? 'false' : 'true'})">📌</button>
                    <button class="nc-btn edit" title="编辑" onclick="event.stopPropagation();editNote(${n.id})">✏️</button>
                    <button class="nc-btn danger" title="删除" onclick="event.stopPropagation();deleteNote(${n.id})">🗑️</button>
                </div>
                ${badgeHtml}
                <div class="title">${escapeHtml(n.title)}</div>
                <div class="meta">
                    <span class="meta-time" title="${dt.toLocaleString('zh-CN')}">🕐 ${timeText}</span>
                    ${folder ? `<span class="folder-tag">📁 ${escapeHtml(folder.name)}</span>` : ''}
                    ${n.attachCount > 0 ? `<span class="attach-badge" title="上传附件">📎 ${n.attachCount}</span>` : ''}
                    ${n.inlineMedia > 0 ? `<span class="attach-badge img-badge" title="正文内嵌图片/媒体">🖼 ${n.inlineMedia}</span>` : ''}
                </div>
            </div>
        `;
    }).join('');
    grid.querySelectorAll('.note-card').forEach(card => {
        card.addEventListener('click', (e) => {
            if (e.target.closest('.note-card-actions')) return;
            const id = parseInt(card.dataset.id);
            window.open('/note/' + id, '_blank');
        });
    });
}

function renderAdminFolderTree() {
    const list = document.getElementById('adminFolderList');
    if (!list) return;
    function buildTree(parentId) { return allFolders.filter(f => f.parentId === parentId); }
    function renderTreeItems(children, level) {
        let html = '';
        for (const f of children) {
            const sub = buildTree(f.id);
            html += `<li data-folder-id="${f.id}" style="padding-left:${level * 16 + 12}px;">
                ${sub.length ? '📂' : '📁'} ${escapeHtml(f.name)}
            </li>`;
            if (sub.length) html += renderTreeItems(sub, level + 1);
        }
        return html;
    }
    let html = '<li data-folder-id="0"><span>📁 全部笔记</span></li>';
    html += renderTreeItems(buildTree(0), 0);
    list.innerHTML = html;
    list.querySelectorAll('li').forEach(li => {
        const fid = parseInt(li.dataset.folderId);
        if (fid === adminCurrentFolderId) li.classList.add('active');
        li.addEventListener('click', () => {
            if (fid === adminCurrentFolderId) return;
            adminCurrentFolderId = fid;
            list.querySelectorAll('li').forEach(el => el.classList.remove('active'));
            li.classList.add('active');
            renderNotesCards();
        });
    });
}

function renderNotesTable() {
    const list = document.getElementById('notesList');
    const keyword = (document.getElementById('notesSearch')?.value || '').trim().toLowerCase();
    const filtered = keyword
        ? allNotes.filter(n => (n.title || '').toLowerCase().includes(keyword))
        : allNotes;
    document.getElementById('notesCount').textContent =
        `共 ${allNotes.length} 篇${keyword ? ` · 匹配 ${filtered.length}` : ''}`;
    if (!filtered.length) {
        list.innerHTML = `<div class="empty-state">${keyword ? '🔍 没有匹配的笔记' : '📝 暂无笔记，点右上角"新建笔记"开始吧'}</div>`;
        return;
    }
    list.innerHTML = `<div class="table-wrap"><table class="admin-table">
        <thead><tr>
            <th style="width:50px;">置顶</th>
            <th style="width:64px;">ID</th>
            <th>标题</th>
            <th style="width:150px;">文件夹</th>
            <th style="width:76px;">附件</th>
            <th style="width:150px;">更新时间</th>
            <th style="width:180px;">操作</th>
        </tr></thead>
        <tbody>
            ${filtered.map(n => {
                const folder = allFolders.find(f => f.id === n.folderId);
                const isPinned = !!n.pinned_at;
                return `<tr>
                    <td style="text-align:center;">
                        <button class="pin-toggle ${isPinned ? 'active' : ''}"
                                title="${isPinned ? '取消置顶' : '置顶'}"
                                onclick="togglePin(${n.id}, ${isPinned ? 'false' : 'true'})">📌</button>
                    </td>
                    <td class="cell-id">#${n.id}</td>
                    <td><a class="note-link" href="/note/${n.id}" target="_blank">${escapeHtml(n.title)}</a></td>
                    <td>${folder ? `<span class="folder-tag">📁 ${escapeHtml(folder.name)}</span>` : '<span class="muted">—</span>'}</td>
                    <td>${(n.attachCount || n.inlineMedia) ? `
                        <span class="media-badges">
                            ${n.attachCount > 0 ? `<span class="media-badge file" title="上传附件 ${n.attachCount} 个">📎 ${n.attachCount}</span>` : ''}
                            ${n.inlineMedia > 0 ? `<span class="media-badge img" title="正文内嵌图片/媒体 ${n.inlineMedia} 个">🖼 ${n.inlineMedia}</span>` : ''}
                        </span>` : '<span class="muted">0</span>'}</td>
                    <td class="cell-time">${formatTime(n.updatedAt)}</td>
                    <td class="actions">
                        <button class="btn-tiny" onclick="editNote(${n.id})">✏️ 编辑</button>
                        <button class="btn-tiny danger" onclick="deleteNote(${n.id})">🗑️ 删除</button>
                    </td>
                </tr>`;
            }).join('')}
        </tbody>
    </table></div>`;
}

document.getElementById('notesSearch')?.addEventListener('input', () => {
    if (notesView === 'card') renderNotesCards();
    else renderNotesTable();
});

// ========== 置顶/取消置顶 ==========
window.togglePin = async function(id, pinned) {
    try {
        const data = await api('/api/notes/' + id + '/pin', 'PUT', { pinned: !!pinned });
        if (data.success) {
            // 更新内存数据
            const idx = allNotes.findIndex(n => n.id === id);
            if (idx !== -1) {
                allNotes[idx].pinned_at = pinned ? new Date().toISOString() : null;
            }
            renderNotesCurrentView();
        } else {
            alert('操作失败: ' + (data.message || '未知错误'));
        }
    } catch (e) {
        alert('操作失败: ' + e.message);
    }
};

// ========== 笔记编辑 ==========
window.showNoteEditor = function() {
    editingNoteId = null;
    isNewNoteDraft = true;
    currentNoteAttachments = [];
    document.getElementById('noteModalTitle').innerText = '📝 新建笔记';
    document.getElementById('noteTitle').value = '';
    document.getElementById('noteFolder').value = adminCurrentFolderId || 0;
    if (window.resetMarkdownEditor) window.resetMarkdownEditor('');
    renderAttachmentPreview();
    setSaveStatus('idle');
    document.getElementById('noteModal').classList.add('active');
    document.body.style.overflow = 'hidden';
    setTimeout(() => document.getElementById('noteTitle').focus(), 100);
};

window.editNote = async function(id) {
    try {
        const data = await api('/api/notes/' + id);
        if (!data.success) { alert('加载失败'); return; }
        const note = data.note;
        editingNoteId = id;
        isNewNoteDraft = false;
        document.getElementById('noteModalTitle').innerText = '✏️ 编辑笔记';
        document.getElementById('noteTitle').value = note.title || '';
        document.getElementById('noteFolder').value = note.folderId || 0;
        currentNoteAttachments = (note.attachments || []).map(a => ({
            id: a.id, fileUrl: a.fileUrl, fileName: a.fileName, fileType: a.fileType, fileSize: a.fileSize
        }));
        if (window.resetMarkdownEditor) window.resetMarkdownEditor(note.content || '');
        renderAttachmentPreview();
        setSaveStatus('idle');
        document.getElementById('noteModal').classList.add('active');
        document.body.style.overflow = 'hidden';
    } catch (e) { alert('加载失败'); }
};

window.closeNoteModal = async function() {
    if (autoSaveTimer) {
        clearTimeout(autoSaveTimer);
        autoSaveTimer = null;
        const title = document.getElementById('noteTitle').value.trim();
        if (title) await doAutoSave();
    }
    while (isSaving) await new Promise(r => setTimeout(r, 100));
    if (isNewNoteDraft && editingNoteId) {
        const keep = confirm('这篇笔记已自动保存。\n\n点"确定"保留，点"取消"删除这篇笔记。');
        if (!keep) {
            try { await api('/api/notes/' + editingNoteId, 'DELETE'); } catch (e) {}
        }
    }
    document.getElementById('noteModal').classList.remove('active');
    document.getElementById('noteModalContent').classList.remove('fullscreen');
    isNoteFullscreen = false;
    document.body.style.overflow = '';
    editingNoteId = null;
    isNewNoteDraft = false;
    currentNoteAttachments = [];
    if (window.cleanupMarkdownEditor) window.cleanupMarkdownEditor();
    loadNotes();
    loadFolders(false);
};

window.toggleNoteFullscreen = function() {
    isNoteFullscreen = !isNoteFullscreen;
    const content = document.getElementById('noteModalContent');
    const btn = document.getElementById('noteFullscreenBtn');
    if (isNoteFullscreen) {
        content.classList.add('fullscreen');
        btn.textContent = '⤢';
        btn.title = '退出全屏';
    } else {
        content.classList.remove('fullscreen');
        btn.textContent = '⛶';
        btn.title = '全屏';
    }
};

function setSaveStatus(status, message) {
    const el = document.getElementById('autoSaveStatus');
    if (!el) return;
    el.className = 'save-status';
    if (status === 'idle') el.textContent = '';
    else if (status === 'pending') { el.textContent = '● 未保存'; el.classList.add('pending'); }
    else if (status === 'saving')  { el.textContent = '⟳ 保存中'; el.classList.add('saving'); }
    else if (status === 'saved')   {
        const t = new Date();
        const pad = n => String(n).padStart(2, '0');
        el.textContent = `✓ 已保存 ${pad(t.getHours())}:${pad(t.getMinutes())}`;
        el.classList.add('saved');
    }
    else if (status === 'error')   { el.textContent = '✗ 保存失败'; el.classList.add('error'); el.title = message || ''; }
}

function scheduleAutoSave() {
    if (autoSaveTimer) clearTimeout(autoSaveTimer);
    setSaveStatus('pending');
    autoSaveTimer = setTimeout(() => {
        autoSaveTimer = null;
        doAutoSave();
    }, AUTO_SAVE_DELAY);
}

function saveWithAttachments() {
    if (autoSaveTimer) { clearTimeout(autoSaveTimer); autoSaveTimer = null; }
    doAutoSave(true);
}

async function doAutoSave(includeAttachments = false) {
    if (isSaving) { pendingSave = true; return; }
    const title = document.getElementById('noteTitle').value.trim();
    const content = document.getElementById('noteContent').value;
    if (!title) { setSaveStatus('idle'); return; }
    isSaving = true;
    setSaveStatus('saving');
    try {
        const folderId = parseInt(document.getElementById('noteFolder').value) || 0;
        let url, method, payload;
        if (editingNoteId) {
            url = '/api/notes/' + editingNoteId;
            method = 'PUT';
            payload = includeAttachments
                ? { title, content, folderId, attachments: currentNoteAttachments }
                : { title, content, folderId };
        } else {
            url = '/api/notes';
            method = 'POST';
            payload = { title, content, folderId, attachments: currentNoteAttachments };
        }
        const data = await api(url, method, payload);
        if (data.success) {
            if (!editingNoteId && data.id) {
                editingNoteId = data.id;
                document.getElementById('noteModalTitle').innerText = '✏️ 编辑笔记';
            }
            setSaveStatus('saved');
        } else setSaveStatus('error', data.message);
    } catch (e) { setSaveStatus('error', e.message); }
    finally {
        isSaving = false;
        if (pendingSave) { pendingSave = false; doAutoSave(); }
    }
}

window.saveNoteNow = async function() {
    if (autoSaveTimer) { clearTimeout(autoSaveTimer); autoSaveTimer = null; }
    await doAutoSave(true);
    const btn = document.querySelector('.modal-footer .btn-confirm');
    if (btn) {
        const orig = btn.textContent;
        btn.textContent = '✓ 已保存';
        setTimeout(() => { btn.textContent = orig; }, 1500);
    }
};

function renderAttachmentPreview() {
    const div = document.getElementById('attachmentPreview');
    if (!currentNoteAttachments.length) { div.innerHTML = ''; return; }
    div.innerHTML = currentNoteAttachments.map((a, i) => `
        <div class="attachment-preview-item">
            <span class="att-name">📎 ${escapeHtml(a.fileName)}</span>
            <span class="att-size">${formatSize(a.fileSize)}</span>
            <button class="btn-tiny danger" onclick="removeAttachment(${i})">删除</button>
        </div>
    `).join('');
}

window.removeAttachment = function(i) {
    currentNoteAttachments.splice(i, 1);
    renderAttachmentPreview();
    if (editingNoteId || document.getElementById('noteTitle').value.trim()) saveWithAttachments();
};

async function uploadFilesToAttachments(files) {
    if (!files.length) return;
    const formData = new FormData();
    files.forEach(f => formData.append('files', f));
    try {
        const res = await fetch('/api/attachments/upload', { method: 'POST', credentials: 'include', body: formData });
        const data = await res.json();
        if (data.success) {
            data.attachments.forEach(a => currentNoteAttachments.push(a));
            renderAttachmentPreview();
            if (document.getElementById('noteTitle').value.trim()) saveWithAttachments();
        } else alert('上传失败: ' + data.message);
    } catch (err) { alert('上传失败: ' + err.message); }
}

document.getElementById('attachmentInput')?.addEventListener('change', async (e) => {
    const files = Array.from(e.target.files);
    await uploadFilesToAttachments(files);
    e.target.value = '';
});

(function bindAttachmentDropZone() {
    const zone = document.getElementById('attachmentDropZone');
    if (!zone) return;
    ['dragenter', 'dragover'].forEach(evt => {
        zone.addEventListener(evt, (e) => { e.preventDefault(); e.stopPropagation(); zone.classList.add('dragover'); });
    });
    ['dragleave', 'drop'].forEach(evt => {
        zone.addEventListener(evt, (e) => { e.preventDefault(); e.stopPropagation(); zone.classList.remove('dragover'); });
    });
    zone.addEventListener('drop', async (e) => {
        const files = Array.from(e.dataTransfer?.files || []);
        if (files.length) await uploadFilesToAttachments(files);
    });
})();

// ✅ 关键：管理面板编辑器使用主库上传接口
if (window.initMarkdownEditor) {
    window.initMarkdownEditor({
        textareaId: 'noteContent',
        previewId: 'notePreview',
        toolbarId: 'mdToolbar',
        wordCountId: 'wordCount',
        uploadUrl: '/api/attachments/upload',
        addAttachment: (att) => {
            const exists = currentNoteAttachments.some(a => a.fileUrl === att.fileUrl);
            if (!exists) { currentNoteAttachments.push(att); renderAttachmentPreview(); }
        },
        onChange: () => scheduleAutoSave()
    });
}

document.getElementById('noteTitle')?.addEventListener('input', scheduleAutoSave);
document.getElementById('noteFolder')?.addEventListener('change', () => {
    if (document.getElementById('noteTitle').value.trim()) doAutoSave();
});

window.deleteNote = async function(id) {
    if (!confirm('确定删除此笔记？此操作不可恢复。')) return;
    const data = await api('/api/notes/' + id, 'DELETE');
    if (data.success) loadNotes();
    else alert('删除失败');
};

// ========== 文件夹管理 ==========
async function loadFolders(renderList = true) {
    const data = await api('/api/folders');
    if (!data.success) {
        if (renderList) document.getElementById('foldersList').innerHTML = '<div class="empty-state">加载失败</div>';
        return;
    }
    allFolders = data.folders;
    document.getElementById('foldersCount').textContent = `共 ${allFolders.length} 个`;
    updateFolderSelects();
    if (!renderList) return;
    const list = document.getElementById('foldersList');
    if (!allFolders.length) { list.innerHTML = '<div class="empty-state">📂 暂无文件夹</div>'; return; }
    list.innerHTML = `<div class="table-wrap"><table class="admin-table">
        <thead><tr>
            <th style="width:64px;">ID</th><th>名称</th>
            <th style="width:200px;">父文件夹</th><th style="width:180px;">操作</th>
        </tr></thead>
        <tbody>
            ${allFolders.map(f => {
                const parent = f.parentId ? allFolders.find(p => p.id === f.parentId) : null;
                return `<tr>
                    <td class="cell-id">#${f.id}</td>
                    <td>📁 ${escapeHtml(f.name)}</td>
                    <td>${parent ? escapeHtml(parent.name) : '<span class="muted">根目录</span>'}</td>
                    <td class="actions">
                        <button class="btn-tiny" onclick="editFolder(${f.id})">✏️ 重命名</button>
                        <button class="btn-tiny danger" onclick="deleteFolder(${f.id})">🗑️ 删除</button>
                    </td>
                </tr>`;
            }).join('')}
        </tbody>
    </table></div>`;
}

function updateFolderSelects() {
    const opts = allFolders.map(f => `<option value="${f.id}">${escapeHtml(f.name)}</option>`).join('');
    const noteSel = document.getElementById('noteFolder');
    if (noteSel) noteSel.innerHTML = `<option value="0">根目录</option>${opts}`;
    const parentSel = document.getElementById('folderParent');
    if (parentSel) parentSel.innerHTML = `<option value="0">根目录</option>${opts}`;
    const pickerSel = document.getElementById('folderPickerSelect');
    if (pickerSel) pickerSel.innerHTML = `<option value="0">根目录</option>${opts}`;
}

window.showFolderCreator = function() {
    editingFolderId = null;
    document.getElementById('folderModalTitle').innerText = '📂 新建文件夹';
    document.getElementById('folderName').value = '';
    document.getElementById('folderParent').value = 0;
    document.getElementById('folderParent').disabled = false;
    document.getElementById('folderModal').classList.add('active');
    setTimeout(() => document.getElementById('folderName').focus(), 100);
};

window.editFolder = function(id) {
    const f = allFolders.find(x => x.id === id);
    if (!f) return;
    editingFolderId = id;
    document.getElementById('folderModalTitle').innerText = '✏️ 重命名文件夹';
    document.getElementById('folderName').value = f.name;
    document.getElementById('folderParent').value = f.parentId || 0;
    document.getElementById('folderParent').disabled = true;
    document.getElementById('folderModal').classList.add('active');
};

window.closeFolderModal = function() {
    document.getElementById('folderModal').classList.remove('active');
    document.getElementById('folderParent').disabled = false;
};

window.saveFolder = async function() {
    const name = document.getElementById('folderName').value.trim();
    const parentId = parseInt(document.getElementById('folderParent').value) || 0;
    if (!name) { document.getElementById('folderError').innerText = '名称不能为空'; return; }
    const url = editingFolderId ? '/api/folders/' + editingFolderId : '/api/folders';
    const method = editingFolderId ? 'PUT' : 'POST';
    const payload = editingFolderId ? { name } : { name, parentId };
    const data = await api(url, method, payload);
    if (data.success) { closeFolderModal(); loadFolders(); }
    else document.getElementById('folderError').innerText = data.message || '保存失败';
};

window.deleteFolder = async function(id) {
    if (!confirm('确定删除此文件夹？\n子文件夹和笔记也会一并删除，不可恢复！')) return;
    const data = await api('/api/folders/' + id, 'DELETE');
    if (data.success) loadFolders();
    else alert('删除失败: ' + data.message);
};

// ========== 提取码管理 ==========
async function loadCodes() {
    const list = document.getElementById('codesList');
    const data = await api('/api/codes');
    if (!data.success) { list.innerHTML = '<div class="empty-state">加载失败</div>'; return; }
    document.getElementById('codesCount').textContent = `共 ${data.codes.length} 个`;
    if (!data.codes.length) { list.innerHTML = '<div class="empty-state">🔐 暂无提取码</div>'; return; }
    list.innerHTML = `<div class="table-wrap"><table class="admin-table">
        <thead><tr>
            <th>提取码</th><th style="width:160px;">使用情况</th>
            <th style="width:180px;">过期时间</th><th style="width:150px;">创建时间</th>
            <th style="width:220px;">操作</th>
        </tr></thead>
        <tbody>
            ${data.codes.map(c => {
                const used = c.used_count || 0;
                const max = c.max_uses || 1;
                let badgeClass = 'success';
                let badgeText = `${used} / ${max}`;
                if (used >= max) { badgeClass = 'danger'; badgeText = `已用完 (${used}/${max})`; }
                else if (used > 0) { badgeClass = 'warning'; }
                const expired = c.expires_at && new Date(c.expires_at) < new Date();
                return `<tr>
                    <td><span class="code-badge">${escapeHtml(c.code)}</span></td>
                    <td><span class="code-badge ${badgeClass}">${badgeText}</span></td>
                    <td>${c.expires_at ? formatTime(c.expires_at) + (expired ? ' <span class="muted">(已过期)</span>' : '') : '<span class="muted">永久</span>'}</td>
                    <td class="cell-time">${formatTime(c.created_at)}</td>
                    <td class="actions">
                        <button class="btn-tiny" onclick="editCode(${c.id}, ${c.max_uses})">修改次数</button>
                        <button class="btn-tiny" onclick="resetCode(${c.id})">重置</button>
                        <button class="btn-tiny danger" onclick="deleteCode(${c.id})">删除</button>
                    </td>
                </tr>`;
            }).join('')}
        </tbody>
    </table></div>`;
}

window.showCodeCreator = function() {
    document.getElementById('codeModalTitle').innerText = '🔐 新建提取码';
    document.getElementById('codeValue').value = generateRandomCode();
    document.getElementById('codeValue').disabled = false;
    document.getElementById('codeMaxUses').value = 10;
    document.getElementById('codeExpires').value = '';
    document.getElementById('codeModal').dataset.editId = '';
    document.getElementById('codeModal').classList.add('active');
};

window.closeCodeModal = function() { document.getElementById('codeModal').classList.remove('active'); };

window.saveCode = async function() {
    const id = document.getElementById('codeModal').dataset.editId;
    const code = document.getElementById('codeValue').value.trim();
    const maxUses = parseInt(document.getElementById('codeMaxUses').value);
    const expiresAt = document.getElementById('codeExpires').value || null;
    if (!maxUses || maxUses < 1) { document.getElementById('codeError').innerText = '使用次数必须大于0'; return; }
    if (id) {
        const data = await api('/api/codes/' + id, 'PUT', { maxUses, expiresAt });
        if (data.success) { closeCodeModal(); loadCodes(); }
        else document.getElementById('codeError').innerText = data.message;
        return;
    }
    if (!code) { document.getElementById('codeError').innerText = '提取码不能为空'; return; }
    const data = await api('/api/codes', 'POST', { code, maxUses, expiresAt });
    if (data.success) { closeCodeModal(); loadCodes(); }
    else document.getElementById('codeError').innerText = data.message;
};

window.editCode = function(id, maxUses) {
    document.getElementById('codeModalTitle').innerText = '✏️ 修改使用次数';
    const row = document.querySelector(`button[onclick*="editCode(${id}"]`)?.closest('tr');
    const codeText = row?.querySelector('.code-badge')?.innerText || '';
    document.getElementById('codeValue').value = codeText;
    document.getElementById('codeValue').disabled = true;
    document.getElementById('codeMaxUses').value = maxUses;
    document.getElementById('codeExpires').value = '';
    document.getElementById('codeModal').dataset.editId = id;
    document.getElementById('codeModal').classList.add('active');
};

window.resetCode = async function(id) {
    if (!confirm('确定重置使用次数为 0 ？')) return;
    const data = await api('/api/codes/' + id + '/reset', 'POST');
    if (data.success) loadCodes();
    else alert('操作失败');
};

window.deleteCode = async function(id) {
    if (!confirm('确定删除此提取码？')) return;
    const data = await api('/api/codes/' + id, 'DELETE');
    if (data.success) loadCodes();
    else alert('删除失败');
};

// ========== 投稿审核 ==========
document.querySelectorAll('#subStatusTabs .sub-status-tab').forEach(tab => {
    tab.addEventListener('click', () => {
        const status = tab.dataset.status;
        if (status === currentSubStatus) return;
        currentSubStatus = status;
        document.querySelectorAll('#subStatusTabs .sub-status-tab').forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        loadSubmissions();
    });
});

async function loadSubmissions() {
    const list = document.getElementById('submissionsList');
    list.innerHTML = '<div class="empty-state">加载中...</div>';
    try {
        const data = await api('/api/admin/submissions?status=' + currentSubStatus);
        if (!data.success) { list.innerHTML = '<div class="empty-state">加载失败</div>'; return; }

        const counts = data.counts || {};
        document.getElementById('submissionsCount').textContent =
            `待审 ${counts.pending || 0} · 已通过 ${counts.approved || 0} · 已拒绝 ${counts.rejected || 0}`;

        if (!data.submissions.length) {
            const emptyText = currentSubStatus === 'pending' ? '📭 暂无待审投稿' :
                              currentSubStatus === 'approved' ? '✅ 暂无已通过的投稿' : '❌ 暂无已拒绝的投稿';
            list.innerHTML = `<div class="empty-state">${emptyText}</div>`;
            return;
        }

        list.innerHTML = `<div class="table-wrap"><table class="admin-table">
            <thead><tr>
                <th style="width:70px;">ID</th>
                <th>标题</th>
                <th style="width:130px;">投稿人</th>
                <th style="width:130px;">来源 IP</th>
                <th style="width:70px;">附件</th>
                <th style="width:150px;">时间</th>
                <th style="width:200px;">操作</th>
            </tr></thead>
            <tbody>
                ${data.submissions.map(s => `
                    <tr>
                        <td class="cell-id">#${s.id}</td>
                        <td>${escapeHtml(s.title)}</td>
                        <td>${s.submitter_name ? escapeHtml(s.submitter_name) : '<span class="muted">—</span>'}</td>
                        <td>${escapeHtml(s.submitter_ip || '')}</td>
                        <td>${s.attachCount > 0 ? `<span class="attach-count">📎 ${s.attachCount}</span>` : '<span class="muted">0</span>'}</td>
                        <td class="cell-time">${formatTime(s.updated_at || s.created_at)}</td>
                        <td class="actions">
                            <button class="btn-tiny" onclick="viewSubmission(${s.id})">👁️ 查看</button>
                            ${currentSubStatus === 'pending' ? `
                                <button class="btn-tiny" onclick="quickApprove(${s.id})" style="color:var(--success,#10b981);">✅ 通过</button>
                                <button class="btn-tiny danger" onclick="quickReject(${s.id})">❌ 拒绝</button>
                            ` : ''}
                            ${currentSubStatus !== 'approved' ? `
                                <button class="btn-tiny danger" onclick="deleteSubmission(${s.id})">🗑️</button>
                            ` : ''}
                        </td>
                    </tr>
                `).join('')}
            </tbody>
        </table></div>`;
    } catch (e) {
        list.innerHTML = '<div class="empty-state">加载失败</div>';
    }
}

window.viewSubmission = async function(id) {
    try {
        const data = await api('/api/admin/submissions/' + id);
        if (!data.success) { alert('加载失败'); return; }
        const sub = data.submission;
        currentSubDetailId = id;

        document.getElementById('submissionDetailTitle').textContent = `投稿详情 #${id}`;

        const attachmentsHtml = (sub.attachments || []).length > 0 ? `
            <div class="sub-detail-attachments">
                <h4>📎 附件（${sub.attachments.length}）</h4>
                <div class="sub-detail-att-list">
                    ${sub.attachments.map(a => {
                        const isImg = (a.fileType || '').startsWith('image/');
                        const isVid = (a.fileType || '').startsWith('video/');
                        const icon = isVid ? '🎬' : (isImg ? '🖼️' : '📄');
                        const canPreview = isImg || isVid;
                        return `<div class="sub-detail-att-item">
                            <span class="att-icon">${icon}</span>
                            <div class="att-info">
                                <div class="att-name">${escapeHtml(a.fileName)}</div>
                                <div class="att-size">${formatBytes(a.fileSize)}</div>
                            </div>
                            <div class="att-actions">
                                ${canPreview ? `<button onclick="previewSubAtt(${a.id})">预览</button>` : ''}
                                <button onclick="downloadSubAtt(${a.id})">下载</button>
                            </div>
                        </div>`;
                    }).join('')}
                </div>
            </div>
        ` : '<p style="color:var(--text-subtle,#6b7280);font-size:13px;text-align:center;padding:12px;">无附件</p>';

        const statusText = sub.status === 'pending' ? '待审核' : (sub.status === 'approved' ? '已通过' : '已拒绝');
        const statusColor = sub.status === 'pending' ? '#f59e0b' : (sub.status === 'approved' ? '#10b981' : '#ef4444');

        document.getElementById('submissionDetailBody').innerHTML = `
            <div class="sub-detail-meta">
                <div>投稿编号：<strong>#${sub.id}</strong></div>
                <div>投稿人：<strong>${sub.submitter_name ? escapeHtml(sub.submitter_name) : '匿名'}</strong></div>
                ${sub.submitter_contact ? `<div>联系方式：<strong>${escapeHtml(sub.submitter_contact)}</strong></div>` : ''}
                <div>来源 IP：${escapeHtml(sub.submitter_ip || '')}</div>
                <div>投稿时间：${formatTime(sub.created_at)}</div>
                <div>当前状态：<strong style="color:${statusColor};">${statusText}</strong></div>
                ${sub.query_token ? `<div>查询码：<strong style="font-family:monospace;">${escapeHtml(sub.query_token)}</strong></div>` : ''}
                ${sub.reject_reason ? `<div>拒绝理由：<span style="color:var(--danger,#ef4444);">${escapeHtml(sub.reject_reason)}</span></div>` : ''}
                ${sub.approved_note_id ? `<div>已生成笔记：<a href="/note/${sub.approved_note_id}" target="_blank" style="color:var(--primary);">#${sub.approved_note_id}</a></div>` : ''}
            </div>
            <div class="sub-detail-title">${escapeHtml(sub.title)}</div>
            <div class="sub-detail-content" id="subDetailContent"></div>
            ${attachmentsHtml}
        `;

        const contentEl = document.getElementById('subDetailContent');
        if (typeof marked !== 'undefined') {
            try {
                const renderer = new marked.Renderer();
                renderer.html = function(html) {
                    if (html && typeof html === 'object' && html.text !== undefined) html = html.text || '';
                    return escapeHtml(String(html));
                };
                renderer.image = function(href, title, text) {
                    if (href && typeof href === 'object') {
                        const t = href; href = t.href || ''; title = t.title || ''; text = t.text || '';
                    }
                    href = String(href || '');
                    if (!href) return '';
                    const titleAttr = title ? ` title="${String(title).replace(/"/g, '&quot;')}"` : '';
                    const altText = String(text || '');
                    const videoExts = ['mp4', 'webm', 'ogg', 'mov', 'avi', 'mkv', 'm4v'];
                    const ext = href.split('.').pop().toLowerCase();
                    if (videoExts.includes(ext)) {
                        return `<video controls style="max-width:100%;border-radius:8px;" src="${href.replace(/"/g, '&quot;')}"></video>`;
                    }
                    return `<img src="${href.replace(/"/g, '&quot;')}" alt="${altText.replace(/"/g, '&quot;')}"${titleAttr} style="max-width:100%;border-radius:8px;">`;
                };
                marked.setOptions({ breaks: true, gfm: true, pedantic: false, renderer });
                contentEl.innerHTML = marked.parse(sub.content || '');
            } catch (e) {
                contentEl.innerHTML = '<pre style="white-space:pre-wrap;font-family:inherit;">' + escapeHtml(sub.content || '') + '</pre>';
            }
        } else {
            contentEl.innerHTML = '<pre style="white-space:pre-wrap;font-family:inherit;">' + escapeHtml(sub.content || '') + '</pre>';
        }

        const approveBtn = document.getElementById('approveSubmissionBtn');
        const rejectBtn = document.getElementById('rejectSubmissionBtn');
        if (sub.status === 'pending') {
            approveBtn.style.display = '';
            rejectBtn.style.display = '';
            approveBtn.onclick = () => { closeSubmissionDetail(); quickApprove(id); };
            rejectBtn.onclick = () => { closeSubmissionDetail(); quickReject(id); };
        } else {
            approveBtn.style.display = 'none';
            rejectBtn.style.display = 'none';
        }

        document.getElementById('submissionDetailModal').classList.add('active');
        document.body.style.overflow = 'hidden';
    } catch (e) {
        alert('加载失败: ' + e.message);
    }
};

window.closeSubmissionDetail = function() {
    document.getElementById('submissionDetailModal').classList.remove('active');
    document.body.style.overflow = '';
    currentSubDetailId = null;
};

window.previewSubAtt = function(id) {
    window.open('/api/admin/submissions/attachment/' + id + '/preview', '_blank');
};

window.downloadSubAtt = function(id) {
    window.open('/api/admin/submissions/attachment/' + id + '/download', '_blank');
};

window.quickApprove = function(id) {
    currentSubDetailId = id;
    updateFolderSelects();
    document.getElementById('folderPickerSelect').value = 0;
    document.getElementById('folderPickerModal').classList.add('active');
};

window.closeFolderPicker = function() {
    document.getElementById('folderPickerModal').classList.remove('active');
    currentSubDetailId = null;
};

document.getElementById('folderPickerConfirm')?.addEventListener('click', async () => {
    if (!currentSubDetailId) return;
    const folderId = parseInt(document.getElementById('folderPickerSelect').value) || 0;
    const btn = document.getElementById('folderPickerConfirm');
    btn.disabled = true;
    btn.textContent = '处理中...';

    try {
        const data = await api('/api/admin/submissions/' + currentSubDetailId + '/approve', 'POST', { folderId });
        if (data.success) {
            closeFolderPicker();
            alert('✅ 已通过，笔记 #' + data.noteId + ' 已加入主库');
            loadSubmissions();
            loadNotes();
            loadFolders(false);
        } else {
            alert('操作失败: ' + (data.message || '未知错误'));
        }
    } catch (e) {
        alert('操作失败: ' + e.message);
    } finally {
        btn.disabled = false;
        btn.textContent = '✅ 确认通过';
    }
});

window.quickReject = function(id) {
    currentSubDetailId = id;
    document.getElementById('rejectReason').value = '';
    document.getElementById('rejectModal').classList.add('active');
};

window.closeRejectModal = function() {
    document.getElementById('rejectModal').classList.remove('active');
    currentSubDetailId = null;
};

document.getElementById('rejectConfirmBtn')?.addEventListener('click', async () => {
    if (!currentSubDetailId) return;
    const reason = document.getElementById('rejectReason').value.trim();
    const btn = document.getElementById('rejectConfirmBtn');
    btn.disabled = true;
    btn.textContent = '处理中...';

    try {
        const data = await api('/api/admin/submissions/' + currentSubDetailId + '/reject', 'POST', { reason });
        if (data.success) {
            closeRejectModal();
            loadSubmissions();
        } else {
            alert('操作失败: ' + (data.message || '未知错误'));
        }
    } catch (e) {
        alert('操作失败: ' + e.message);
    } finally {
        btn.disabled = false;
        btn.textContent = '确认拒绝';
    }
});

window.deleteSubmission = async function(id) {
    if (!confirm('确定删除此投稿？附件也会一并删除，不可恢复！')) return;
    const data = await api('/api/admin/submissions/' + id, 'DELETE');
    if (data.success) loadSubmissions();
    else alert('删除失败: ' + (data.message || ''));
};

// ========== 投稿码管理 ==========
async function loadSubmissionCodes() {
    const list = document.getElementById('submissionCodesList');
    list.innerHTML = '<div class="empty-state">加载中...</div>';
    try {
        const data = await api('/api/admin/submission-codes');
        if (!data.success) { list.innerHTML = '<div class="empty-state">加载失败</div>'; return; }
        document.getElementById('submissionCodesCount').textContent = `共 ${data.codes.length} 个`;
        if (!data.codes.length) {
            list.innerHTML = '<div class="empty-state">🎫 暂无投稿码，点右上角"新建投稿码"创建</div>';
            return;
        }

        list.innerHTML = `<div class="table-wrap"><table class="admin-table">
            <thead><tr>
                <th>投稿码</th>
                <th style="width:150px;">备注</th>
                <th style="width:160px;">使用情况</th>
                <th style="width:170px;">过期时间</th>
                <th style="width:90px;">状态</th>
                <th style="width:150px;">创建时间</th>
                <th style="width:220px;">操作</th>
            </tr></thead>
            <tbody>
                ${data.codes.map(c => {
                    const used = c.used_count || 0;
                    const max = c.max_uses || 0;
                    let badgeClass = 'success';
                    let badgeText = '';
                    if (max === 0) badgeText = `${used} / 无限`;
                    else if (used >= max) { badgeClass = 'danger'; badgeText = `已用完 (${used}/${max})`; }
                    else if (used > 0) { badgeClass = 'warning'; badgeText = `${used} / ${max}`; }
                    else badgeText = `${used} / ${max}`;

                    const expired = c.expires_at && new Date(c.expires_at) < new Date();
                    const enabledBadge = c.enabled ? '<span class="code-badge enabled">启用</span>' : '<span class="code-badge disabled">禁用</span>';

                    return `<tr>
                        <td><span class="code-badge">${escapeHtml(c.code)}</span></td>
                        <td>${c.note ? escapeHtml(c.note) : '<span class="muted">—</span>'}</td>
                        <td><span class="code-badge ${badgeClass}">${badgeText}</span></td>
                        <td>${c.expires_at ? formatTime(c.expires_at) + (expired ? ' <span class="muted">(已过期)</span>' : '') : '<span class="muted">永久</span>'}</td>
                        <td>${enabledBadge}</td>
                        <td class="cell-time">${formatTime(c.created_at)}</td>
                        <td class="actions">
                            <button class="btn-tiny" onclick="editSubmissionCode(${c.id})">✏️ 编辑</button>
                            <button class="btn-tiny" onclick="resetSubmissionCode(${c.id})">重置</button>
                            <button class="btn-tiny danger" onclick="deleteSubmissionCode(${c.id})">删除</button>
                        </td>
                    </tr>`;
                }).join('')}
            </tbody>
        </table></div>`;
    } catch (e) {
        list.innerHTML = '<div class="empty-state">加载失败</div>';
    }
}

window.showSubmissionCodeCreator = function() {
    editingSubmissionCodeId = null;
    document.getElementById('submissionCodeModalTitle').textContent = '🎫 新建投稿码';
    document.getElementById('subCodeValue').value = generateRandomCode();
    document.getElementById('subCodeValue').disabled = false;
    document.getElementById('subCodeNote').value = '';
    document.getElementById('subCodeMaxUses').value = 0;
    document.getElementById('subCodeExpires').value = '';
    document.getElementById('subCodeEnabled').value = '1';
    document.getElementById('submissionCodeError').textContent = '';
    document.getElementById('submissionCodeModal').classList.add('active');
};

window.closeSubmissionCodeModal = function() {
    document.getElementById('submissionCodeModal').classList.remove('active');
    editingSubmissionCodeId = null;
};

window.editSubmissionCode = async function(id) {
    try {
        const data = await api('/api/admin/submission-codes');
        if (!data.success) return;
        const c = data.codes.find(x => x.id === id);
        if (!c) return;

        editingSubmissionCodeId = id;
        document.getElementById('submissionCodeModalTitle').textContent = '✏️ 编辑投稿码';
        document.getElementById('subCodeValue').value = c.code;
        document.getElementById('subCodeValue').disabled = true;
        document.getElementById('subCodeNote').value = c.note || '';
        document.getElementById('subCodeMaxUses').value = c.max_uses || 0;
        document.getElementById('subCodeExpires').value = c.expires_at ? toDatetimeLocal(c.expires_at) : '';
        document.getElementById('subCodeEnabled').value = c.enabled ? '1' : '0';
        document.getElementById('submissionCodeError').textContent = '';
        document.getElementById('submissionCodeModal').classList.add('active');
    } catch (e) {
        alert('加载失败');
    }
};

window.saveSubmissionCode = async function() {
    const code = document.getElementById('subCodeValue').value.trim();
    const note = document.getElementById('subCodeNote').value.trim();
    const maxUses = parseInt(document.getElementById('subCodeMaxUses').value) || 0;
    const expiresAt = document.getElementById('subCodeExpires').value || null;
    const enabled = parseInt(document.getElementById('subCodeEnabled').value) || 0;

    const errEl = document.getElementById('submissionCodeError');
    errEl.textContent = '';

    if (editingSubmissionCodeId) {
        const data = await api('/api/admin/submission-codes/' + editingSubmissionCodeId, 'PUT', {
            note, maxUses, expiresAt, enabled
        });
        if (data.success) { closeSubmissionCodeModal(); loadSubmissionCodes(); }
        else errEl.textContent = data.message || '保存失败';
    } else {
        if (!code) { errEl.textContent = '投稿码不能为空'; return; }
        const data = await api('/api/admin/submission-codes', 'POST', {
            code, note, maxUses, expiresAt, enabled
        });
        if (data.success) { closeSubmissionCodeModal(); loadSubmissionCodes(); }
        else errEl.textContent = data.message || '保存失败';
    }
};

window.resetSubmissionCode = async function(id) {
    if (!confirm('确定重置使用次数为 0 ？')) return;
    const data = await api('/api/admin/submission-codes/' + id + '/reset', 'POST');
    if (data.success) loadSubmissionCodes();
    else alert('操作失败');
};

window.deleteSubmissionCode = async function(id) {
    if (!confirm('确定删除此投稿码？')) return;
    const data = await api('/api/admin/submission-codes/' + id, 'DELETE');
    if (data.success) loadSubmissionCodes();
    else alert('删除失败');
};

// ========== 访问统计 ==========
window.loadStats = async function() {
    const list = document.getElementById('statsList');
    const summary = document.getElementById('statsSummary');
    list.innerHTML = '<div class="empty-state">加载中...</div>';
    const sort = document.getElementById('statsSort')?.value || 'last_seen';
    try {
        const from = (document.getElementById('statsFrom')?.value || '').trim();
        const to = (document.getElementById('statsTo')?.value || '').trim();
        const ip = (document.getElementById('statsIp')?.value || '').trim();
        let qs = '/api/admin/ip-stats?limit=300&sort=' + encodeURIComponent(sort);
        if (from) qs += '&from=' + encodeURIComponent(from);
        if (to) qs += '&to=' + encodeURIComponent(to);
        if (ip) qs += '&ip=' + encodeURIComponent(ip);
        const data = await api(qs);
        if (!data.success) { list.innerHTML = '<div class="empty-state">加载失败</div>'; return; }
        const s = data.summary || {};
        document.getElementById('statsCount').textContent = `共 ${s.total_ips || 0} 个 IP`;
        summary.innerHTML = `
            <div class="stat-card"><div class="stat-icon">🌐</div><div class="stat-info"><div class="stat-label">独立 IP</div><div class="stat-value">${s.total_ips || 0}</div></div></div>
            <div class="stat-card"><div class="stat-icon">👁️</div><div class="stat-info"><div class="stat-label">总访问次数</div><div class="stat-value">${s.total_visits || 0}</div></div></div>
            <div class="stat-card"><div class="stat-icon">📶</div><div class="stat-info"><div class="stat-label">总流量</div><div class="stat-value">${formatBytes(s.total_bytes || 0)}</div></div></div>
            <div class="stat-card"><div class="stat-icon">🖼️</div><div class="stat-info"><div class="stat-label">预览流量</div><div class="stat-value">${formatBytes(s.preview_bytes || 0)}</div></div></div>
            <div class="stat-card"><div class="stat-icon">⬇️</div><div class="stat-info"><div class="stat-label">下载流量</div><div class="stat-value">${formatBytes(s.download_bytes || 0)}</div></div></div>
        `;
        if (!data.stats || !data.stats.length) {
            list.innerHTML = '<div class="empty-state">📊 暂无访问记录</div>';
            return;
        }
        list.innerHTML = `<div class="table-wrap"><table class="admin-table">
            <thead><tr>
                <th style="width:160px;">IP 地址</th>
                <th style="width:90px;">访问次数</th>
                <th style="width:110px;">总流量</th>
                <th style="width:110px;">预览流量</th>
                <th style="width:110px;">下载流量</th>
                <th style="width:150px;">首次访问</th>
                <th style="width:150px;">最后访问</th>
                <th>最后路径 / UA</th>
                <th style="width:70px;">操作</th>
            </tr></thead>
            <tbody>
                ${data.stats.map(r => `
                    <tr>
                        <td><span class="ip-badge">${escapeHtml(r.ip)}</span></td>
                        <td><strong>${r.visit_count || 0}</strong></td>
                        <td>${formatBytes(r.total_bytes || 0)}</td>
                        <td>${formatBytes(r.preview_bytes || 0)}${r.preview_count ? `<div class="stat-sub">${r.preview_count} 次</div>` : ''}</td>
                        <td>${formatBytes(r.download_bytes || 0)}${r.download_count ? `<div class="stat-sub">${r.download_count} 次</div>` : ''}</td>
                        <td class="cell-time">${formatTime(r.first_seen)}</td>
                        <td class="cell-time">${formatTime(r.last_seen)}</td>
                        <td class="cell-path">
                            <div class="path-line">${escapeHtml(r.last_path || '-')}</div>
                            <div class="ua-line" title="${escapeHtml(r.last_user_agent || '')}">${escapeHtml(shortenUA(r.last_user_agent || ''))}</div>
                        </td>
                        <td class="actions"><button class="btn-tiny danger" onclick="deleteStatsIp('${escapeHtml(r.ip)}')">删除</button></td>
                    </tr>
                `).join('')}
            </tbody>
        </table></div>`;
    } catch (e) {
        list.innerHTML = '<div class="empty-state">加载失败</div>';
    }
};

window.deleteStatsIp = async function(ip) {
    if (!confirm(`确定删除 IP ${ip} 的统计记录？`)) return;
    const data = await api('/api/admin/ip-stats/' + encodeURIComponent(ip), 'DELETE');
    if (data.success) loadStats();
    else alert('删除失败');
};

window.clearAllStats = async function() {
    if (!confirm('确定清空所有访问统计？此操作不可恢复！')) return;
    const data = await api('/api/admin/ip-stats', 'DELETE');
    if (data.success) loadStats();
    else alert('清空失败');
};

document.getElementById('statsSort')?.addEventListener('change', () => loadStats());

// ========== 初始化 ==========
(async function init() {
    try {
        const me = await api('/api/me');
        if (!me.isAdmin) { location.href = '/login'; return; }
        currentUser = me;
        document.getElementById('adminName').innerText = me.username;

        await loadFolders(false);
        await loadNotes();

        document.getElementById('logoutBtn').addEventListener('click', async () => {
            await api('/api/logout', 'POST');
            location.href = '/';
        });
    } catch (e) {
        location.href = '/login';
    }
})();
// ========== 重启服务（v1.3.0）==========
// 会话已持久化到 sessions.db，重启不会丢失登录态与验证状态
document.getElementById('restartServerBtn')?.addEventListener('click', async () => {
    if (!confirm('确定重启 Node 服务？\n\n· 约 3 秒内无法访问\n· 管理员登录与已验证状态会保留（会话持久化）\n· 正在进行的上传/下载会中断')) return;

    const btn = document.getElementById('restartServerBtn');
    const original = btn ? btn.innerHTML : '';
    if (btn) { btn.disabled = true; btn.innerHTML = '⏳ 重启中…'; }

    let resp = null;
    try {
        resp = await api('/api/admin/restart', 'POST');
    } catch (e) {
        // 服务可能在响应前就退出（pm2 场景常见），忽略网络错误，进入轮询
        resp = { success: true };
    }

    if (resp && resp.success === false) {
        // 例如未用 pm2 托管：后端明确拒绝，不要轮询、不要退出
        if (btn) { btn.disabled = false; btn.innerHTML = original || '🔄 重启服务'; }
        alert(resp.message || '当前环境不支持自动重启，请在服务器执行 suixin restart');
        return;
    }

    let tries = 0;
    const maxTries = 40; // 约 32 秒
    const timer = setInterval(async () => {
        tries++;
        try {
            const r = await fetch('/api/health', { cache: 'no-store' });
            if (r.ok) {
                const d = await r.json().catch(() => ({}));
                clearInterval(timer);
                if (btn) btn.innerHTML = '✅ 已重启';
                // 稍等一秒让状态稳定再刷新
                setTimeout(() => location.reload(), 600);
                return;
            }
        } catch (e) { /* 服务尚未就绪 */ }

        if (tries >= maxTries) {
            clearInterval(timer);
            if (btn) { btn.disabled = false; btn.innerHTML = original || '🔄 重启服务'; }
            alert('重启超时（服务未在 30 秒内恢复）。\n请在服务器执行：suixin status 查看状态，或 suixin restart 手动重启。');
        }
    }, 800);
});


// ========== 安全验证统计（v1.2.2）==========
function fmtTs(t) {
    if (!t) return '-';
    try {
        return new Date(t).toLocaleString('zh-CN', { hour12: false });
    } catch (e) { return t; }
}

window.loadSecurityStats = async function () {
    const byIpEl = document.getElementById('secByIp');
    const evEl = document.getElementById('secEvents');
    const sumEl = document.getElementById('secSummary');
    const cntEl = document.getElementById('secCount');
    if (!byIpEl) return;

    const from = (document.getElementById('secFrom')?.value || '').trim();
    const to = (document.getElementById('secTo')?.value || '').trim();
    const ip = (document.getElementById('secIp')?.value || '').trim();
    const result = (document.getElementById('secResult')?.value || '').trim();

    byIpEl.innerHTML = '<div class="empty-state">加载中...</div>';

    let qs = '/api/admin/turnstile-stats?';
    if (from) qs += 'from=' + encodeURIComponent(from) + '&';
    if (to) qs += 'to=' + encodeURIComponent(to) + '&';
    if (ip) qs += 'ip=' + encodeURIComponent(ip) + '&';
    if (result) qs += 'result=' + encodeURIComponent(result) + '&';

    try {
        const d = await api(qs);
        if (!d.success) { byIpEl.innerHTML = '<div class="empty-state">加载失败</div>'; return; }

        const s = d.summary || {};
        if (sumEl) {
            sumEl.innerHTML =
                `<div class="stat-card"><div class="stat-icon">✅</div><div class="stat-info"><div class="stat-label">通过</div><div class="stat-value">${s.pass_count || 0}</div></div></div>` +
                `<div class="stat-card"><div class="stat-icon">⛔</div><div class="stat-info"><div class="stat-label">未通过</div><div class="stat-value" style="color:var(--danger,#b3261e)">${s.fail_count || 0}</div></div></div>` +
                `<div class="stat-card"><div class="stat-icon">🚫</div><div class="stat-info"><div class="stat-label">被拦截</div><div class="stat-value" style="color:var(--accent-fg,#9a5c14)">${s.blocked_count || 0}</div></div></div>` +
                `<div class="stat-card"><div class="stat-icon">🌐</div><div class="stat-info"><div class="stat-label">IP 数</div><div class="stat-value">${s.ips || 0}</div></div></div>`;
        }
        if (cntEl) cntEl.textContent = `共 ${s.total || 0} 条事件`;

        if (!d.byIp || !d.byIp.length) {
            byIpEl.innerHTML = '<div class="empty-state">该条件下暂无验证记录</div>';
            evEl.innerHTML = '';
            return;
        }

        byIpEl.innerHTML = `<div class="table-wrap"><table class="admin-table">
            <thead><tr>
                <th>IP</th>
                <th style="width:80px;">通过</th>
                <th style="width:90px;">未通过</th>
                <th style="width:90px;">被拦截</th>
                <th style="width:150px;">最近时间</th>
                <th style="width:150px;">首次时间</th>
            </tr></thead>
            <tbody>
            ${d.byIp.map(r => `<tr>
                <td style="font-family:ui-monospace,monospace;">${escapeHtml(r.ip)}</td>
                <td><span class="media-badge file">${r.pass_count || 0}</span></td>
                <td><span class="media-badge img">${r.fail_count || 0}</span></td>
                <td>${r.blocked_count || 0}</td>
                <td class="cell-time">${fmtTs(r.last_at)}</td>
                <td class="cell-time">${fmtTs(r.first_at)}</td>
            </tr>`).join('')}
            </tbody></table></div>`;

        evEl.innerHTML = `<div class="table-wrap"><table class="admin-table">
            <thead><tr>
                <th style="width:150px;">时间</th>
                <th style="width:140px;">IP</th>
                <th style="width:110px;">动作</th>
                <th style="width:90px;">结果</th>
                <th>原因 / 路径</th>
            </tr></thead>
            <tbody>
            ${(d.events || []).map(e => {
                const color = e.result === 'pass' ? '#2f6b52' : (e.result === 'fail' ? '#b3261e' : '#9a5c14');
                const label = e.result === 'pass' ? '通过' : (e.result === 'fail' ? '未通过' : '拦截');
                return `<tr>
                    <td class="cell-time">${fmtTs(e.created_at)}</td>
                    <td style="font-family:ui-monospace,monospace;">${escapeHtml(e.ip)}</td>
                    <td>${escapeHtml(e.action || '-')}</td>
                    <td><span style="color:${color};font-weight:600;">${label}</span></td>
                    <td class="cell-time">${escapeHtml(e.reason || '')} ${e.path ? '<span style="opacity:.6">' + escapeHtml(e.path) + '</span>' : ''}</td>
                </tr>`;
            }).join('')}
            </tbody></table></div>`;
    } catch (e) {
        byIpEl.innerHTML = '<div class="empty-state">加载失败：' + escapeHtml(e.message || '') + '</div>';
    }
};

document.getElementById('secResult')?.addEventListener('change', () => loadSecurityStats());
