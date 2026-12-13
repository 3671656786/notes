// public/app.js
// 首页：访问统计 + 置顶（紧凑胶囊）+ 最近更新（横滑）+ 文件夹树 + 全部笔记

var currentFolderId = 0;
var folders = [];

// ========== 工具 ==========
function escapeHtml(text) {
    if (text == null) return '';
    return String(text).replace(/[&<>"']/g, m => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[m]);
}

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

// ========== 文件夹状态保持 ==========
function getInitialFolderId() {
    try {
        const params = new URLSearchParams(location.search);
        if (params.has('folderId')) {
            const fid = parseInt(params.get('folderId'));
            if (!isNaN(fid) && fid >= 0) return fid;
        }
    } catch (e) {}
    try {
        const saved = sessionStorage.getItem('lastFolderId');
        if (saved !== null) {
            const fid = parseInt(saved);
            if (!isNaN(fid) && fid >= 0) return fid;
        }
    } catch (e) {}
    return 0;
}

function rememberFolderId(fid) {
    try { sessionStorage.setItem('lastFolderId', String(fid)); } catch (e) {}
    try {
        const url = new URL(location.href);
        if (fid === 0) url.searchParams.delete('folderId');
        else url.searchParams.set('folderId', String(fid));
        history.replaceState(null, '', url.toString());
    } catch (e) {}
}

// ========== 访问统计 ==========
async function loadStats() {
    const items = document.getElementById('statsBarItems');
    if (!items) return;
    const keys = ['today', 'week', 'fortnight', 'month', 'total'];
    try {
        const res = await fetch('/api/stats/visits', { credentials: 'include' });
        const data = await res.json();
        if (!data.success) throw new Error(data.message || '加载失败');

        const values = {
            today: data.today || 0,
            week: data.week || 0,
            fortnight: data.fortnight || 0,
            month: data.month || 0,
            total: data.total || 0
        };
        const labels = { today: '今日', week: '7 天', fortnight: '14 天', month: '30 天', total: '总计' };

        items.innerHTML = keys.map(k => `
            <div class="stats-bar-item ${k === 'total' ? 'stats-bar-item-total' : ''}">
                <div class="stats-bar-label">${labels[k]}</div>
                <div class="stats-bar-value">${values[k]}</div>
            </div>
        `).join('');

        // 折叠态摘要：只显示今日与总计，节省手机空间
        const summary = document.getElementById('statsSummary');
        if (summary) {
            summary.textContent = `今日 ${values.today} · 总计 ${values.total}`;
        }
    } catch (e) {
        items.innerHTML = '<div class="stats-bar-error">📊 统计加载失败</div>';
    }
}

// ========== 访问统计：展开 / 折叠（手机端） ==========
function toggleStats() {
    const bar = document.getElementById('statsBar');
    const toggle = document.getElementById('statsToggle');
    if (!bar || !toggle) return;
    const expanded = bar.classList.toggle('stats-bar-expanded');
    toggle.setAttribute('aria-expanded', String(expanded));
}

// ========== 置顶（紧凑胶囊） ==========
async function loadPinnedNotes() {
    const section = document.getElementById('pinnedSection');
    const grid = document.getElementById('pinnedGrid');
    if (!section || !grid) return;

    try {
        const res = await fetch('/api/notes/pinned', { credentials: 'include' });
        const data = await res.json();
        if (!data.success) throw new Error(data.message || '加载失败');

        const notes = data.notes || [];
        if (!notes.length) {
            section.style.display = 'none';
            return;
        }

        section.style.display = 'block';
        const countEl = document.getElementById('pinnedCount');
        if (countEl) countEl.textContent = `${notes.length} 条`;

        grid.innerHTML = notes.map(n => `
            <a class="pinned-chip" href="/note/${n.id}" title="${escapeHtml(n.title)}">
                <span class="pinned-chip-icon">📌</span>
                <span class="pinned-chip-title">${escapeHtml(n.title)}</span>
            </a>
        `).join('');

        const wrap = document.getElementById('pinnedScrollWrap');
        if (wrap) wrap.scrollLeft = 0;
    } catch (e) {
        console.error('加载置顶失败:', e);
        section.style.display = 'none';
    }
}

// ========== 最近更新 ==========
async function loadRecentNotes() {
    const section = document.getElementById('recentSection');
    const grid = document.getElementById('recentGrid');
    if (!section || !grid) return;

    try {
        const res = await fetch('/api/notes/recent?days=3&limit=20', { credentials: 'include' });
        const data = await res.json();
        if (!data.success) throw new Error(data.message || '加载失败');

        const notes = data.notes || [];
        if (!notes.length) {
            section.style.display = 'none';
            return;
        }

        section.style.display = 'block';
        const countEl = document.getElementById('recentCount');
        if (countEl) countEl.textContent = `${notes.length} 篇`;

        grid.innerHTML = notes.map(n => renderNoteCard(n, true)).join('');

        const wrap = document.getElementById('recentScrollWrap');
        if (wrap) wrap.scrollLeft = 0;

        requestAnimationFrame(() => updateScrollBtns());
    } catch (e) {
        console.error('加载最近更新失败:', e);
        section.style.display = 'none';
    }
}

// ========== 横滑控制 ==========
window.scrollRecent = function (dir) {
    const wrap = document.getElementById('recentScrollWrap');
    if (!wrap) return;
    const card = wrap.querySelector('.note-card');
    const step = card ? (card.offsetWidth + 14) * 2 : 400;
    wrap.scrollBy({ left: dir * step, behavior: 'smooth' });
};

function updateScrollBtns() {
    const wrap = document.getElementById('recentScrollWrap');
    const btns = document.getElementById('recentScrollBtns');
    if (!wrap || !btns) return;

    const canScroll = wrap.scrollWidth > wrap.clientWidth + 4;
    if (!canScroll) {
        btns.style.display = 'none';
        return;
    }
    btns.style.display = 'inline-flex';

    const atLeft = wrap.scrollLeft <= 2;
    const atRight = wrap.scrollLeft + wrap.clientWidth >= wrap.scrollWidth - 2;
    const leftBtn = btns.querySelector('.scroll-btn:first-child');
    const rightBtn = btns.querySelector('.scroll-btn:last-child');
    if (leftBtn) leftBtn.disabled = atLeft;
    if (rightBtn) rightBtn.disabled = atRight;
}

// ========== 文件夹树（对齐管理面板：扁平紧凑列表 + 固定框滚动） ==========
async function loadFolders() {
    try {
        const res = await fetch('/api/folders');
        const data = await res.json();
        if (data.success) folders = data.folders;
    } catch (e) {
        console.error('加载文件夹失败:', e);
    }
}

function buildTree(parentId) {
    return folders.filter(f => f.parentId === parentId);
}

function renderTreeItemsFlat(children, level) {
    let html = '';
    for (const f of children) {
        const sub = buildTree(f.id);
        const icon = sub.length ? '📂' : '📁';
        const isActive = currentFolderId === f.id;
        html += `<li class="folder-item ${isActive ? 'active' : ''}"
                     data-folder-id="${f.id}"
                     style="padding-left:${level * 16 + 12}px;">
            <span class="folder-icon">${icon}</span>
            <span class="folder-name">${escapeHtml(f.name)}</span>
        </li>`;
        if (sub.length) html += renderTreeItemsFlat(sub, level + 1);
    }
    return html;
}

function renderFolderTree() {
    const list = document.getElementById('folderList');
    if (!list) return;

    let html = `<li class="folder-item ${currentFolderId === 0 ? 'active' : ''}"
                     data-folder-id="0" style="padding-left:12px;">
        <span class="folder-icon">📁</span>
        <span class="folder-name">全部笔记</span>
    </li>`;

    html += renderTreeItemsFlat(buildTree(0), 0);
    list.innerHTML = html;

    list.querySelectorAll('.folder-item').forEach(li => {
        li.addEventListener('click', () => {
            const fid = parseInt(li.dataset.folderId);
            if (fid === currentFolderId) return;
            currentFolderId = fid;
            rememberFolderId(fid);

            list.querySelectorAll('.folder-item').forEach(el => el.classList.remove('active'));
            li.classList.add('active');

            updateTitle();
            loadNotes();
        });
    });
}

function updateTitle() {
    const title = document.getElementById('currentFolderTitle');
    if (currentFolderId === 0) {
        title.innerHTML = '<span class="section-icon">📚</span> 全部笔记';
    } else {
        const f = folders.find(f => f.id === currentFolderId);
        title.innerHTML = `<span class="section-icon">📁</span> ${f ? escapeHtml(f.name) : '文件夹'}`;
    }
}

// ========== 全部笔记 ==========
async function loadNotes() {
    const grid = document.getElementById('notesGrid');
    grid.innerHTML = '<div class="empty-state">加载中...</div>';

    try {
        const res = await fetch(`/api/notes?folderId=${currentFolderId}&limit=500`);
        const data = await res.json();
        if (!data.success) {
            grid.innerHTML = '<div class="empty-state">加载失败</div>';
            return;
        }
        const notes = data.notes || [];

        const countEl = document.getElementById('allCount');
        if (countEl) countEl.textContent = `共 ${notes.length} 篇`;

        if (!notes.length) {
            grid.innerHTML = '<div class="empty-state">📝 暂无笔记</div>';
            return;
        }

        const now = Date.now();
        const threeDaysMs = 3 * 24 * 60 * 60 * 1000;
        grid.innerHTML = notes.map(n => {
            const ts = parseDbDate(n.updatedAt).getTime();
            const isRecent = !isNaN(ts) && now - ts <= threeDaysMs;
            const isPinned = !!n.pinned_at;
            return renderNoteCard(n, isRecent, isPinned);
        }).join('');
    } catch (e) {
        grid.innerHTML = '<div class="empty-state">加载失败</div>';
    }
}

function renderNoteCard(n, isRecent, isPinned) {
    const dt = parseDbDate(n.updatedAt);
    const rel = formatRelativeTime(dt);
    const abs = dt.toLocaleDateString('zh-CN');
    const timeText = isRecent ? rel : abs;

    let badges = '';
    if (isPinned) badges += '<div class="recent-badge pinned-badge">📌 置顶</div>';
    else if (isRecent) badges += '<div class="recent-badge">🆕 最近更新</div>';

    return `
        <a class="note-card ${isRecent && !isPinned ? 'note-card-recent' : ''} ${isPinned ? 'note-card-pinned' : ''}" href="/note/${n.id}">
            ${badges}
            <div class="title">${escapeHtml(n.title)}</div>
            <div class="meta">
                <span class="meta-time" title="${dt.toLocaleString('zh-CN')}">🕐 ${timeText}</span>
                ${n.folderName ? `<span class="folder-tag">📁 ${escapeHtml(n.folderName)}</span>` : ''}
                ${n.attachCount > 0 ? `<span class="attach-badge">📎 ${n.attachCount}</span>` : ''}
            </div>
        </a>
    `;
}

// ========== 横滑交互 ==========
(function bindScrollInteractions() {
    // 主区域（最近更新 + 置顶）横滑共用逻辑
    function bindHorizontalScroll(wrap) {
        if (!wrap) return;

        wrap.addEventListener('wheel', (e) => {
            if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
                e.preventDefault();
                wrap.scrollLeft += e.deltaY;
            }
        }, { passive: false });

        let scrollTimer = null;
        wrap.addEventListener('scroll', () => {
            if (scrollTimer) return;
            scrollTimer = setTimeout(() => {
                scrollTimer = null;
                updateScrollBtns();
            }, 80);
        }, { passive: true });

        let isDown = false;
        let startX = 0;
        let startScrollLeft = 0;
        let moved = false;

        wrap.addEventListener('mousedown', (e) => {
            if (e.target.closest('a')) return;
            isDown = true;
            moved = false;
            startX = e.pageX;
            startScrollLeft = wrap.scrollLeft;
            wrap.classList.add('grabbing');
        });

        document.addEventListener('mousemove', (e) => {
            if (!isDown) return;
            const dx = e.pageX - startX;
            if (Math.abs(dx) > 4) moved = true;
            if (moved) e.preventDefault();
            wrap.scrollLeft = startScrollLeft - dx;
        });

        document.addEventListener('mouseup', () => {
            if (!isDown) return;
            isDown = false;
            wrap.classList.remove('grabbing');
        });
    }

    bindHorizontalScroll(document.getElementById('recentScrollWrap'));
    bindHorizontalScroll(document.getElementById('pinnedScrollWrap'));

    let resizeTimer = null;
    window.addEventListener('resize', () => {
        if (resizeTimer) clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
            resizeTimer = null;
            updateScrollBtns();
        }, 200);
    });
})();

// ========== 初始化 ==========
(function init() {
    currentFolderId = getInitialFolderId();
    loadStats();
    loadPinnedNotes();   // 置顶
    loadRecentNotes();   // 最近更新
    loadFolders().then(() => {
        renderFolderTree();
        updateTitle();
        loadNotes();
    });
})();