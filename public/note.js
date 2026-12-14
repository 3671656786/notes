// public/note.js

// ============================================================
//  1. 返回按钮：保持来源文件夹
// ============================================================
(function initBackButton() {
    const backBtn = document.querySelector('.nav .actions .btn-back');
    if (!backBtn) return;
    let fid = 0;
    try {
        const saved = sessionStorage.getItem('lastFolderId');
        if (saved !== null) {
            const parsed = parseInt(saved);
            if (!isNaN(parsed) && parsed > 0) fid = parsed;
        }
    } catch (e) {}
    backBtn.href = fid > 0 ? `/?folderId=${fid}` : '/';
})();

// ============================================================
//  2. 全局防右键/防拖拽
// ============================================================
(function protectMedia() {
    document.addEventListener('contextmenu', function(e) {
        const t = e.target;
        if (t && (t.tagName === 'IMG' || t.tagName === 'VIDEO' || t.tagName === 'CANVAS')) {
            e.preventDefault();
            return false;
        }
    }, true);

    document.addEventListener('dragstart', function(e) {
        const t = e.target;
        if (t && (t.tagName === 'IMG' || t.tagName === 'VIDEO' || t.tagName === 'CANVAS')) {
            e.preventDefault();
            return false;
        }
    }, true);
})();

// ============================================================
//  3. escapeHtml 兜底
// ============================================================
(function ensureGlobals() {
    if (typeof window.escapeHtml !== 'function') {
        window.escapeHtml = function(text) {
            if (text == null) return '';
            return String(text).replace(/[&<>"']/g, m => ({
                '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
            })[m]);
        };
    }
})();

const noteId = parseInt(location.pathname.split('/').pop());
let currentAttachmentId = null;
let currentAttachments = [];
let attachmentUrlMap = {};

// ============================================================
//  4. localStorage 缓存（7 天）
// ============================================================
const CACHE_PREFIX = 'suixin-note:';
const CACHE_TTL = 7 * 24 * 60 * 60 * 1000;
const CACHE_MAX_SIZE = 500 * 1024;

function readNoteCache(id) {
    try {
        const raw = localStorage.getItem(CACHE_PREFIX + id);
        if (!raw) return null;
        const obj = JSON.parse(raw);
        if (!obj || !obj.data || !obj.ts) return null;
        if (Date.now() - obj.ts > CACHE_TTL) {
            localStorage.removeItem(CACHE_PREFIX + id);
            return null;
        }
        return obj;
    } catch (e) { return null; }
}

function writeNoteCache(id, data, etag) {
    try {
        const payload = JSON.stringify({ data, etag: etag || '', ts: Date.now() });
        if (payload.length > CACHE_MAX_SIZE) return;
        localStorage.setItem(CACHE_PREFIX + id, payload);
    } catch (e) {
        try {
            for (let i = localStorage.length - 1; i >= 0; i--) {
                const k = localStorage.key(i);
                if (k && k.startsWith(CACHE_PREFIX)) localStorage.removeItem(k);
            }
            localStorage.setItem(CACHE_PREFIX + id, JSON.stringify({ data, etag: etag || '', ts: Date.now() }));
        } catch (e2) {}
    }
}

function clearNoteCache(id) {
    try { localStorage.removeItem(CACHE_PREFIX + id); } catch (e) {}
}

// ============================================================
//  5. 附件 URL 映射
// ============================================================
function extractFilename(url) {
    if (!url || typeof url !== 'string') return null;
    let u = url.split('?')[0].split('#')[0];
    u = u.replace(/\\/g, '/');
    const parts = u.split('/').filter(Boolean);
    return parts.length ? parts[parts.length - 1] : null;
}

function normalizeFileUrl(url) {
    if (!url || typeof url !== 'string') return '';
    return url.split('?')[0].split('#')[0].replace(/^\/+/, '').replace(/\\/g, '/');
}

function buildAttachmentUrlMap(attachments) {
    const map = {};
    for (const att of attachments || []) {
        if (!att || !att.fileUrl || !att.id) continue;
        const normalized = normalizeFileUrl(att.fileUrl);
        map[normalized] = att;
        const filename = extractFilename(att.fileUrl);
        if (filename) map['__filename__:' + filename] = att;
    }
    return map;
}

function resolveAttachmentUrl(href) {
    if (!href || typeof href !== 'string') return { url: href, isAttachment: false };
    if (/^\/api\//.test(href)) return { url: href, isAttachment: true };
    if (/^https?:\/\//i.test(href)) return { url: href, isAttachment: false };

    const normalized = normalizeFileUrl(href);
    if (attachmentUrlMap[normalized]) {
        const att = attachmentUrlMap[normalized];
        return { url: `/api/attachments/${att.id}/preview`, isAttachment: true };
    }
    const filename = extractFilename(href);
    if (filename && attachmentUrlMap['__filename__:' + filename]) {
        const att = attachmentUrlMap['__filename__:' + filename];
        return { url: `/api/attachments/${att.id}/preview`, isAttachment: true };
    }
    return { url: href, isAttachment: false };
}

// ============================================================
//  6. 视频类型
// ============================================================
function getVideoType(url) {
    const ext = (url || '').split('.').pop().toLowerCase();
    const types = {
        mp4: 'video/mp4', webm: 'video/webm', ogg: 'video/ogg',
        mov: 'video/quicktime', avi: 'video/x-msvideo',
        mkv: 'video/x-matroska', m4v: 'video/mp4'
    };
    return types[ext] || 'video/mp4';
}

// ============================================================
//  7. 图片防下载：用 canvas 绘制
// ============================================================
function drawProtectedImages(root) {
    if (!root) return;

    root.querySelectorAll('.img-protected:not(.img-drawn)').forEach(span => {
        span.classList.add('img-drawn');
        const src = span.dataset.src;
        if (!src) return;

        span.innerHTML = '<span class="img-loading">🖼️ 加载中...</span>';

        const img = new Image();
        // 同源图片：允许 canvas 绘制（跨源会污染画布）
        img.decoding = 'async';

        // 按「当前容器实际宽度」绘制；容器宽度变化则重绘，避免 CSS 拉伸导致模糊
        function paint() {
            if (!img.naturalWidth) return;
            const containerW = (span.clientWidth || span.parentElement && span.parentElement.clientWidth || 0) || 800;
            // 不放大超过原图宽度，保持清晰
            const dispW = Math.max(1, Math.min(img.naturalWidth, Math.round(containerW)));
            const dispH = Math.max(1, Math.round(img.naturalHeight * dispW / img.naturalWidth));

            // 物理像素：按 DPR 提升清晰度，但限制上限避免移动端内存爆掉
            let dpr = Math.min(window.devicePixelRatio || 1, 2);
            const MAX_SIDE = 4096;
            if (dispW * dpr > MAX_SIDE) dpr = MAX_SIDE / dispW;

            const canvas = span.querySelector('canvas') || document.createElement('canvas');
            canvas.className = 'img-protected-canvas';
            // 关键：同时设置「像素缓冲」与「CSS 尺寸」，两者按 DPR 对应，不做二次拉伸
            canvas.width = Math.max(1, Math.round(dispW * dpr));
            canvas.height = Math.max(1, Math.round(dispH * dpr));
            canvas.style.width = dispW + 'px';
            canvas.style.height = dispH + 'px';
            canvas.style.maxWidth = '100%';
            canvas.style.height = 'auto';

            const ctx = canvas.getContext('2d');
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.scale(dpr, dpr);
            ctx.drawImage(img, 0, 0, dispW, dispH);

            if (!canvas.parentNode) {
                span.innerHTML = '';
                span.appendChild(canvas);
            }
            span.classList.add('img-ready');
            span.__lastW = dispW;
        }

        img.onload = () => {
            span.__img = img;
            paint();
            // 容器宽度变化（窗口缩放 / 侧栏折叠 / 旋转屏幕）→ 重绘到正确尺寸
            if (window.ResizeObserver && !span.__ro) {
                let timer = null;
                span.__ro = new ResizeObserver(() => {
                    clearTimeout(timer);
                    timer = setTimeout(() => {
                        const w = Math.round(span.clientWidth || 0);
                        if (!w) return;
                        const target = Math.min(img.naturalWidth, w);
                        if (Math.abs((span.__lastW || 0) - target) >= 16) paint();
                    }, 160);
                });
                span.__ro.observe(span);
            }
        };
        img.onerror = () => {
            span.innerHTML = '<span class="img-error">🖼️ 图片加载失败</span>';
        };
        img.src = src;
    });
}

// ============================================================
//  8. Markdown 渲染
// ============================================================
function renderMarkdown(text) {
    text = typeof text === 'string' ? text : (text != null ? String(text) : '');
    if (!text) return '';
    try {
        if (typeof marked === 'undefined') return '<pre>' + window.escapeHtml(text) + '</pre>';

        const renderer = new marked.Renderer();

        renderer.link = function(href, title, text) {
            if (href && typeof href === 'object') {
                const t = href; href = t.href || ''; title = t.title || ''; text = t.text || '';
                if (!text && t.tokens && this.parser) text = this.parser.parseInline(t.tokens);
            }
            href = String(href || '');
            if (!href) return text || '';
            const resolved = resolveAttachmentUrl(href);
            const titleAttr = title ? ` title="${String(title).replace(/"/g, '&quot;')}"` : '';
            return `<a href="${resolved.url.replace(/"/g, '&quot;')}"${titleAttr} target="_blank" rel="noopener noreferrer">${text}</a>`;
        };

        renderer.image = function(href, title, text) {
            if (href && typeof href === 'object') {
                const t = href; href = t.href || ''; title = t.title || ''; text = t.text || '';
            }
            href = String(href || '');
            if (!href) return '';

            const resolved = resolveAttachmentUrl(href);
            const finalUrl = resolved.url;
            const titleAttr = title ? ` title="${String(title).replace(/"/g, '&quot;')}"` : '';
            const altText = String(text || '');

            const videoExts = ['mp4', 'webm', 'ogg', 'mov', 'avi', 'mkv', 'm4v'];
            const ext = href.split('.').pop().toLowerCase();

            if (videoExts.includes(ext)) {
                return `<video controls controlsList="nodownload noremoteplayback noplaybackrate" disablePictureInPicture oncontextmenu="return false" preload="metadata" playsinline style="max-width:100%;border-radius:8px;margin:12px 0;" src="${finalUrl.replace(/"/g, '&quot;')}" type="${getVideoType(href)}"${titleAttr}></video>`;
            }

            return `<span class="img-protected" data-src="${finalUrl.replace(/"/g, '&quot;')}" data-alt="${altText.replace(/"/g, '&quot;')}"${titleAttr}></span>`;
        };

        renderer.code = function(code, language) {
            if (code && typeof code === 'object') {
                const t = code; code = t.text || ''; language = t.lang || '';
            }
            code = String(code || '');
            const lang = language || 'text';
            const id = 'code-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
            return `<div style="margin:16px 0;border-radius:8px;overflow:hidden;background:#1e293b;">
                <div style="display:flex;justify-content:space-between;padding:6px 14px;background:#0f172a;color:#94a3b8;font-size:12px;font-family:monospace;">
                    <span>${lang}</span>
                    <button onclick="copyCode('${id}', this)" style="background:transparent;border:1px solid #475569;color:#cbd5e1;padding:2px 10px;border-radius:4px;cursor:pointer;font-size:12px;">📋 复制</button>
                </div>
                <pre style="margin:0;padding:14px 18px;overflow-x:auto;color:#e2e8f0;font-family:'Consolas','Monaco',monospace;font-size:13px;line-height:1.7;"><code id="${id}">${window.escapeHtml(code)}</code></pre>
            </div>`;
        };

        marked.setOptions({ breaks: true, gfm: true, pedantic: false, renderer });
        return marked.parse(text);
    } catch (e) {
        console.error('Markdown 渲染失败:', e);
        return '<pre>' + window.escapeHtml(text) + '</pre>';
    }
}

// ============================================================
//  9. 复制代码
// ============================================================
function fallbackCopy(text, done) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.setAttribute('readonly', '');
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    try {
        const ok = document.execCommand('copy');
        if (ok && typeof done === 'function') done();
    } catch (e) {}
    document.body.removeChild(ta);
}

window.copyCode = function(id, btn) {
    const el = document.getElementById(id);
    if (!el) return;
    const text = el.textContent;
    const orig = btn ? btn.textContent : '📋 复制';
    const done = () => {
        if (!btn) return;
        btn.textContent = '✅ 已复制';
        setTimeout(() => { if (btn) btn.textContent = orig; }, 2000);
    };
    if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
    } else {
        fallbackCopy(text, done);
    }
};

// ============================================================
// 10. 工具
// ============================================================
function formatSize(bytes) {
    if (!bytes) return '0 B';
    const k = 1024, sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return (bytes / Math.pow(k, i)).toFixed(2) + ' ' + sizes[i];
}

// ============================================================
// 11. 渲染笔记
// ============================================================
function renderNote(note) {
    const container = document.getElementById('noteContainer');
    document.title = note.title + ' - 随心云笔记';

    currentAttachments = note.attachments || [];
    attachmentUrlMap = buildAttachmentUrlMap(currentAttachments);

    let attachHtml = '';
    if (currentAttachments.length) {
        attachHtml = `
            <div class="attachments-section">
                <h3>📎 附件（${currentAttachments.length}）</h3>
                <div class="attachment-list">
                    ${currentAttachments.map(att => {
                        const isImg = (att.fileType || '').startsWith('image/');
                        const isVid = (att.fileType || '').startsWith('video/');
                        const icon = isVid ? '🎬' : (isImg ? '🖼️' : '📄');
                        const canPreview = isImg || isVid;
                        return `
                            <div class="attachment-item">
                                <span class="icon">${icon}</span>
                                <div class="info">
                                    <div class="name">${window.escapeHtml(att.fileName)}</div>
                                    <div class="size">${formatSize(att.fileSize)}</div>
                                </div>
                                <div class="actions">
                                    ${canPreview ? `<button class="btn-sm btn-secondary" onclick="previewAttachment(${att.id})">预览</button>` : ''}
                                    <button class="btn-sm btn-primary" onclick="requestDownload(${att.id})">下载</button>
                                </div>
                            </div>
                        `;
                    }).join('')}
                </div>
            </div>
        `;
    }

    container.innerHTML = `
        <div class="note-header">
            <h1 class="note-title">${window.escapeHtml(note.title)}</h1>
            <div class="note-meta">
                <span>📅 ${new Date(note.updatedAt || note.createdAt).toLocaleString('zh-CN')}</span>
                ${note.folder ? `<span>📁 ${window.escapeHtml(note.folder.name)}</span>` : ''}
            </div>
        </div>
        <div class="note-body">${renderMarkdown(note.content)}</div>
        ${attachHtml}
    `;

    drawProtectedImages(container);
}

// ============================================================
// 12. 加载笔记
// ============================================================
async function loadNote() {
    const container = document.getElementById('noteContainer');

    const cached = readNoteCache(noteId);

    if (cached && cached.data) {
        renderNote(cached.data);

        fetch('/api/notes/' + noteId, {
            headers: cached.etag ? { 'If-None-Match': cached.etag } : {},
            credentials: 'include'
        }).then(async res => {
            if (res.status === 304) return;
            const data = await res.json();
            if (data.success) {
                const etag = res.headers.get('ETag') || '';
                writeNoteCache(noteId, data.note, etag);
                renderNote(data.note);
            } else {
                clearNoteCache(noteId);
            }
        }).catch(() => {});

        return;
    }

    container.innerHTML = '<div class="empty-state">加载中...</div>';
    try {
        const res = await fetch('/api/notes/' + noteId, { credentials: 'include' });
        const data = await res.json();
        if (!data.success) {
            container.innerHTML = '<div class="empty-state">❌ 笔记不存在或已被删除</div>';
            return;
        }
        const etag = res.headers.get('ETag') || '';
        writeNoteCache(noteId, data.note, etag);
        renderNote(data.note);
    } catch (e) {
        console.error('加载笔记失败:', e);
        container.innerHTML = '<div class="empty-state">❌ 加载失败</div>';
    }
}

// ============================================================
// 13. 预览弹窗
// ============================================================
let previewTouchStartY = 0;

window.previewAttachment = function(id) {
    const att = currentAttachments.find(a => a.id === id);
    if (!att) return;

    const url = '/api/attachments/' + id + '/preview';
    const isVideo = (att.fileType || '').startsWith('video/');
    const isImage = (att.fileType || '').startsWith('image/');

    let mediaHtml = '';
    if (isVideo) {
        mediaHtml = `<video src="${url}" controls autoplay controlsList="nodownload noremoteplayback noplaybackrate" disablePictureInPicture oncontextmenu="return false" playsinline></video>`;
    } else if (isImage) {
        mediaHtml = `<span class="img-protected preview-img-protected" data-src="${url}"></span>`;
    } else {
        mediaHtml = `<div style="color:#aaa;padding:40px;">此类型不支持预览</div>`;
    }

    const modal = document.getElementById('previewModal');
    const body = document.getElementById('previewModalBody');
    const title = document.getElementById('previewModalTitle');
    if (!modal || !body) return;

    title.textContent = att.fileName || '预览';
    body.innerHTML = mediaHtml;
    drawProtectedImages(body);
    body.querySelectorAll('.img-protected-canvas').forEach(c => {
        c.style.maxHeight = 'calc(92vh - 160px)';
        c.style.width = 'auto';
        c.style.maxWidth = '100%';
    });

    modal.classList.add('active');
    document.body.style.overflow = 'hidden';

    body.ondblclick = function() { closePreviewModal(); };
    body.oncontextmenu = function(e) {
        const t = e.target;
        if (t && (t.tagName === 'IMG' || t.tagName === 'VIDEO' || t.tagName === 'CANVAS')) {
            e.preventDefault();
            return false;
        }
    };
    body.ontouchstart = function(e) {
        previewTouchStartY = e.touches[0].clientY;
    };
    body.ontouchmove = function(e) {
        const dy = e.touches[0].clientY - previewTouchStartY;
        if (dy > 0 && Math.abs(dy) > 10) {
            const content = document.getElementById('previewModalContent');
            if (content) {
                content.style.transform = `translateY(${Math.min(dy, 200)}px)`;
                content.style.opacity = String(1 - Math.min(dy / 500, 0.5));
            }
        }
    };
    body.ontouchend = function(e) {
        const dy = e.changedTouches[0].clientY - previewTouchStartY;
        const content = document.getElementById('previewModalContent');
        if (content) {
            content.style.transform = '';
            content.style.opacity = '';
        }
        if (dy > 100) closePreviewModal();
    };
};

window.closePreviewModal = function() {
    const modal = document.getElementById('previewModal');
    const body = document.getElementById('previewModalBody');
    const content = document.getElementById('previewModalContent');
    if (content) {
        content.style.transform = '';
        content.style.opacity = '';
    }
    if (modal) modal.classList.remove('active');
    if (body) body.innerHTML = '';
    document.body.style.overflow = '';
};

document.getElementById('previewModal')?.addEventListener('click', function(e) {
    const t = e.target;
    if (t && (t.tagName === 'IMG' || t.tagName === 'VIDEO' || t.tagName === 'CANVAS' || t.tagName === 'BUTTON')) return;
    if (t && t.closest && t.closest('button')) return;
    closePreviewModal();
});

document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape') {
        const modal = document.getElementById('previewModal');
        if (modal && modal.classList.contains('active')) closePreviewModal();
    }
});

let resizeTimer = null;
window.addEventListener('resize', function() {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
        const container = document.getElementById('noteContainer');
        if (!container) return;
        container.querySelectorAll('.img-protected').forEach(span => {
            span.classList.remove('img-drawn', 'img-ready');
        });
        drawProtectedImages(container);
    }, 250);
});

// ============================================================
// 14. 下载
// ============================================================
window.requestDownload = async function(id) {
    try {
        const res = await fetch('/api/me');
        const data = await res.json();
        if (data.isAdmin) {
            triggerDownload(id, null);
            return;
        }
    } catch (e) {}

    currentAttachmentId = id;
    document.getElementById('codeInput').value = '';
    document.getElementById('codeError').innerText = '';
    document.getElementById('codeModal').classList.add('active');
    setTimeout(() => document.getElementById('codeInput').focus(), 100);
};

async function triggerDownload(id, code) {
    if (window.TSAction && !(await TSAction.ensure('download'))) return;
    const form = document.createElement('form');
    form.method = 'POST';
    form.action = '/api/attachments/' + id + '/download';
    form.target = '_blank';
    form.style.display = 'none';
    if (code) {
        const input = document.createElement('input');
        input.type = 'hidden';
        input.name = 'code';
        input.value = code;
        form.appendChild(input);
    }
    document.body.appendChild(form);
    form.submit();
    setTimeout(() => document.body.removeChild(form), 1000);
}

window.closeCodeModal = function() {
    document.getElementById('codeModal').classList.remove('active');
    currentAttachmentId = null;
};

window.submitCode = async function() {
    const code = document.getElementById('codeInput').value.trim();
    if (!code) {
        document.getElementById('codeError').innerText = '请输入提取码';
        return;
    }
    // 先完成人机验证，再发起下载请求（避免"请求已返回后才弹验证"）
    if (window.TSAction && !(await TSAction.ensure('download'))) {
        document.getElementById('codeError').innerText = '已取消验证';
        return;
    }
    try {
        const res = await fetch('/api/attachments/' + currentAttachmentId + '/download', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code })
        });
        if (res.ok) {
            const blob = await res.blob();
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            const cd = res.headers.get('Content-Disposition') || '';
            const m = cd.match(/filename\*=UTF-8''([^;]+)/);
            a.download = m ? decodeURIComponent(m[1]) : 'file';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
            closeCodeModal();
        } else {
            const data = await res.json();
            document.getElementById('codeError').innerText = data.message || '下载失败';
        }
    } catch (e) {
        document.getElementById('codeError').innerText = '网络错误';
    }
};

// ============================================================
// 15. 事件绑定
// ============================================================
document.getElementById('codeInput')?.addEventListener('keypress', e => {
    if (e.key === 'Enter') submitCode();
});

document.getElementById('codeModal')?.addEventListener('click', e => {
    if (e.target.id === 'codeModal') closeCodeModal();
});

// ============================================================
// 16. 入口
// ============================================================
loadNote();