// public/editor.js
// 可复用的 Markdown 编辑器
// - 对齐随心聊的粘贴行为：只有文件才拦截，纯文本交给浏览器
// - 隐藏字符（\r\n、BOM、&nbsp;、零宽字符）在 input 事件里清理

(function () {
    'use strict';

    const state = {
        textarea: null,
        preview: null,
        toolbar: null,
        wordCount: null,
        isPreviewMode: false,
        onAddAttachment: null,
        onChange: null,
        uploadUrl: '/api/submission/upload',
    };

    function escapeHtml(text) {
        if (text == null) return '';
        return String(text).replace(/[&<>"']/g, m => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        })[m]);
    }

    function getVideoType(url) {
        const ext = (url || '').split('.').pop().toLowerCase();
        const types = {
            mp4: 'video/mp4', webm: 'video/webm', ogg: 'video/ogg',
            mov: 'video/quicktime', avi: 'video/x-msvideo',
            mkv: 'video/x-matroska', m4v: 'video/mp4'
        };
        return types[ext] || 'video/mp4';
    }

    function drawProtectedImages(root) {
        if (!root) return;
        root.querySelectorAll('.img-protected:not(.img-drawn)').forEach(span => {
            span.classList.add('img-drawn');
            const src = span.dataset.src;
            if (!src) return;
            span.innerHTML = '<span class="img-loading">🖼️ 加载中...</span>';
            const img = new Image();
            img.onload = () => {
                const canvas = document.createElement('canvas');
                const parent = span.parentElement || span;
                const maxW = parent.clientWidth || 800;
                const scale = Math.min(1, maxW / img.naturalWidth);
                const dispW = Math.round(img.naturalWidth * scale);
                const dispH = Math.round(img.naturalHeight * scale);
                const dpr = Math.min(window.devicePixelRatio || 1, 2);
                canvas.width = dispW * dpr;
                canvas.height = dispH * dpr;
                canvas.style.maxWidth = dispW + 'px';
                canvas.className = 'img-protected-canvas';
                const ctx = canvas.getContext('2d');
                ctx.scale(dpr, dpr);
                ctx.drawImage(img, 0, 0, dispW, dispH);
                span.innerHTML = '';
                span.appendChild(canvas);
                span.classList.add('img-ready');
            };
            img.onerror = () => {
                span.innerHTML = '<span class="img-error">🖼️ 图片加载失败</span>';
            };
            img.src = src;
        });
    }

    function renderMarkdown(text) {
        text = typeof text === 'string' ? text : (text != null ? String(text) : '');
        if (!text) return '';
        try {
            if (typeof marked === 'undefined') return '<pre>' + escapeHtml(text) + '</pre>';

            const renderer = new marked.Renderer();

            renderer.link = function (href, title, text) {
                if (href && typeof href === 'object') {
                    const t = href; href = t.href || ''; title = t.title || ''; text = t.text || '';
                    if (!text && t.tokens && this.parser) text = this.parser.parseInline(t.tokens);
                }
                href = String(href || '');
                if (!href) return text || '';
                const titleAttr = title ? ` title="${String(title).replace(/"/g, '&quot;')}"` : '';
                return `<a href="${href.replace(/"/g, '&quot;')}"${titleAttr} target="_blank" rel="noopener noreferrer">${text}</a>`;
            };

            renderer.image = function (href, title, text) {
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
                    return `<video controls controlsList="nodownload noremoteplayback noplaybackrate" disablePictureInPicture oncontextmenu="return false" preload="metadata" playsinline style="max-width:100%;border-radius:8px;margin:12px 0;" src="${href.replace(/"/g, '&quot;')}" type="${getVideoType(href)}"${titleAttr}></video>`;
                }
                return `<span class="img-protected" data-src="${href.replace(/"/g, '&quot;')}" data-alt="${altText.replace(/"/g, '&quot;')}"${titleAttr}></span>`;
            };

            renderer.code = function (code, language) {
                if (code && typeof code === 'object') {
                    const t = code; code = t.text || ''; language = t.lang || '';
                }
                code = String(code || '');
                const lang = language || 'text';
                const id = 'md-code-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
                return `<div class="md-code-block">
                    <div class="md-code-header">
                        <span class="md-code-lang">${escapeHtml(lang)}</span>
                        <button type="button" class="md-code-copy" data-target="${id}">📋 复制</button>
                    </div>
                    <pre><code id="${id}">${escapeHtml(code)}</code></pre>
                </div>`;
            };

            marked.setOptions({ breaks: true, gfm: true, pedantic: false, renderer });
            return marked.parse(text);
        } catch (e) {
            console.error('Markdown 渲染失败:', e);
            return '<pre>' + escapeHtml(text) + '</pre>';
        }
    }

    function updatePreview() {
        if (!state.preview || !state.textarea) return;
        state.preview.innerHTML = renderMarkdown(state.textarea.value);
        drawProtectedImages(state.preview);

        state.preview.querySelectorAll('.md-code-copy').forEach(btn => {
            btn.onclick = () => {
                const id = btn.dataset.target;
                const el = document.getElementById(id);
                if (!el) return;
                const text = el.textContent;
                const done = () => {
                    const orig = btn.textContent;
                    btn.textContent = '✅ 已复制';
                    setTimeout(() => btn.textContent = orig, 1500);
                };
                if (navigator.clipboard && window.isSecureContext) {
                    navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
                } else {
                    fallbackCopy(text, done);
                }
            };
        });
    }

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
            document.execCommand('copy');
            if (done) done();
        } catch (e) {}
        document.body.removeChild(ta);
    }

    function updateWordCount() {
        if (!state.wordCount || !state.textarea) return;
        const text = state.textarea.value;
        const chars = text.replace(/\s/g, '').length;
        const lines = text ? text.split('\n').length : 0;
        state.wordCount.textContent = `${chars} 字 · ${lines} 行`;
    }

    function togglePreview() {
        if (!state.textarea || !state.preview) return;
        state.isPreviewMode = !state.isPreviewMode;
        if (state.isPreviewMode) {
            state.textarea.style.display = 'none';
            state.preview.style.display = 'block';
            updatePreview();
        } else {
            state.textarea.style.display = '';
            state.preview.style.display = 'none';
        }
        const btn = state.toolbar?.querySelector('[data-cmd="preview"]');
        if (btn) {
            btn.innerHTML = state.isPreviewMode ? '✏️ 编辑' : '👁️ 预览';
            btn.classList.toggle('active', state.isPreviewMode);
        }
    }

    function ensureEditMode() {
        if (state.isPreviewMode) togglePreview();
    }

    function insertMarkdown(before, after, placeholder) {
        if (!state.textarea) return;
        ensureEditMode();
        const ta = state.textarea;
        const start = ta.selectionStart;
        const end = ta.selectionEnd;
        const value = ta.value;
        const selected = value.substring(start, end);
        const insert = selected || placeholder || '';
        ta.value = value.substring(0, start) + before + insert + after + value.substring(end);
        const newCursor = start + before.length + insert.length;
        ta.selectionStart = ta.selectionEnd = newCursor;
        ta.focus();
        triggerChange();
    }

    function insertLinePrefix(prefix) {
        if (!state.textarea) return;
        ensureEditMode();
        const ta = state.textarea;
        const start = ta.selectionStart;
        const value = ta.value;
        const lineStart = value.lastIndexOf('\n', start - 1) + 1;
        ta.value = value.substring(0, lineStart) + prefix + value.substring(lineStart);
        ta.selectionStart = ta.selectionEnd = start + prefix.length;
        ta.focus();
        triggerChange();
    }

    function triggerChange() {
        updateWordCount();
        if (state.isPreviewMode) updatePreview();
        if (state.onChange) state.onChange();
    }

    // ============================================================
    //  隐藏字符清理（在 input 事件里做，不影响粘贴流程）
    // ============================================================
    function cleanHiddenChars(text) {
        if (!text || typeof text !== 'string') return text;
        let t = text;
        // BOM（一般只在开头）
        t = t.replace(/^\uFEFF/, '');
        // Windows / 老 Mac 换行 → \n
        t = t.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        // 非断空格 → 普通空格
        t = t.replace(/\u00A0/g, ' ');
        // 零宽字符 → 删除
        t = t.replace(/[\u200B-\u200D\uFEFF]/g, '');
        return t;
    }

    function handleInput() {
        const ta = state.textarea;
        if (!ta) return;

        const original = ta.value;
        const cleaned = cleanHiddenChars(original);

        if (cleaned !== original) {
            const pos = ta.selectionStart;
            const diff = original.length - cleaned.length;
            const newPos = Math.max(0, pos - diff);
            ta.value = cleaned;
            try {
                ta.selectionStart = ta.selectionEnd = newPos;
            } catch (e) {}
        }

        updateWordCount();
        if (state.isPreviewMode) updatePreview();
        if (state.onChange) state.onChange();
    }

    // ============================================================
    //  上传
    // ============================================================
    async function uploadFile(file) {
        const formData = new FormData();
        formData.append('files', file);
        const res = await fetch(state.uploadUrl, {
            method: 'POST',
            credentials: 'include',
            body: formData
        });
        const data = await res.json();
        if (data.success && data.attachments && data.attachments.length) {
            return data.attachments[0];
        }
        throw new Error(data.message || '上传失败');
    }

    // ============================================================
    //  粘贴事件（对齐随心聊）
    //  - 检测到图片/视频文件 → preventDefault → 只处理文件
    //  - 纯文本 → 完全不拦截，浏览器默认
    //  - 隐藏字符交给 input 事件清理
    // ============================================================
    function handlePaste(e) {
        const items = e.clipboardData && e.clipboardData.items;
        if (!items) return;

        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            if (item.kind !== 'file') continue;
            const type = item.type || '';
            if (!type.startsWith('image/') && !type.startsWith('video/')) continue;

            // 只有检测到文件才拦截
            e.preventDefault();

            const file = item.getAsFile();
            if (!file) return;

            const isVideo = type.startsWith('video/');
            const marker = isVideo ? '上传视频中' : '上传图片中';
            const placeholder = `![${file.name || '文件'}](${marker})`;

            const ta = state.textarea;
            const start = ta.selectionStart;
            const value = ta.value;
            ta.value = value.substring(0, start) + placeholder + value.substring(start);
            ta.selectionStart = ta.selectionEnd = start + placeholder.length;
            triggerChange();

            uploadFile(file).then(att => {
                if (state.onAddAttachment) state.onAddAttachment(att);
                ta.value = ta.value.replace(placeholder, `![${att.fileName}](${att.fileUrl})`);
                triggerChange();
            }).catch(err => {
                alert('上传失败: ' + err.message);
                ta.value = ta.value.replace(placeholder, '');
                triggerChange();
            });
            return;
        }

        // 没有文件 → 不拦截，浏览器默认处理
        // input 事件会负责清理隐藏字符
    }

    // ============================================================
    //  拖拽上传
    // ============================================================
    async function handleDrop(e) {
        e.preventDefault();
        const files = e.dataTransfer?.files;
        if (!files || !files.length) return;

        const ta = state.textarea;
        for (const file of Array.from(files)) {
            const type = file.type || '';
            if (!type.startsWith('image/') && !type.startsWith('video/')) {
                try {
                    const att = await uploadFile(file);
                    if (state.onAddAttachment) state.onAddAttachment(att);
                } catch (err) {
                    alert('上传失败: ' + err.message);
                }
                continue;
            }

            const isVideo = type.startsWith('video/');
            const marker = isVideo ? '上传视频中' : '上传图片中';
            const placeholder = `![${file.name}](${marker})`;
            const pos = ta.selectionStart;
            ta.value = ta.value.substring(0, pos) + placeholder + ta.value.substring(pos);
            triggerChange();

            try {
                const att = await uploadFile(file);
                if (state.onAddAttachment) state.onAddAttachment(att);
                ta.value = ta.value.replace(placeholder, `![${att.fileName}](${att.fileUrl})`);
                triggerChange();
            } catch (err) {
                alert('上传失败: ' + err.message);
                ta.value = ta.value.replace(placeholder, '');
                triggerChange();
            }
        }
    }

    // ============================================================
    //  工具栏 / 快捷键
    // ============================================================
    function handleToolbarClick(e) {
        const btn = e.target.closest('button[data-cmd]');
        if (!btn) return;
        e.preventDefault();
        const cmd = btn.dataset.cmd;
        switch (cmd) {
            case 'bold':    insertMarkdown('**', '**', '粗体文字'); break;
            case 'italic':  insertMarkdown('*', '*', '斜体文字'); break;
            case 'strike':  insertMarkdown('~~', '~~', '删除线'); break;
            case 'heading': insertLinePrefix('## '); break;
            case 'link':    insertMarkdown('[', '](https://)', '链接文字'); break;
            case 'image':   insertMarkdown('![', '](url)', '图片描述'); break;
            case 'ul':      insertLinePrefix('- '); break;
            case 'ol':      insertLinePrefix('1. '); break;
            case 'quote':   insertLinePrefix('> '); break;
            case 'code':    insertMarkdown('\n```\n', '\n```\n', '代码内容'); break;
            case 'hr':      insertMarkdown('\n---\n', '', ''); break;
            case 'preview': togglePreview(); break;
        }
    }

    function handleKeydown(e) {
        if (!(e.ctrlKey || e.metaKey)) return;
        const key = e.key.toLowerCase();
        if (key === 'b') { e.preventDefault(); insertMarkdown('**', '**', '粗体文字'); }
        else if (key === 'i') { e.preventDefault(); insertMarkdown('*', '*', '斜体文字'); }
        else if (key === 'k') { e.preventDefault(); insertMarkdown('[', '](https://)', '链接文字'); }
    }

    // ============================================================
    //  对外 API
    // ============================================================
    window.initMarkdownEditor = function (opts) {
        const ta = document.getElementById(opts.textareaId);
        const preview = document.getElementById(opts.previewId);
        const toolbar = document.getElementById(opts.toolbarId);
        const wordCount = document.getElementById(opts.wordCountId);

        state.textarea = ta;
        state.preview = preview;
        state.toolbar = toolbar;
        state.wordCount = wordCount;
        state.isPreviewMode = false;
        state.onAddAttachment = opts.addAttachment || null;
        state.onChange = opts.onChange || null;
        state.uploadUrl = opts.uploadUrl || '/api/submission/upload';

        if (toolbar) toolbar.addEventListener('click', handleToolbarClick);

        if (ta) {
            ta.addEventListener('input', handleInput);
            ta.addEventListener('paste', handlePaste);
            ta.addEventListener('dragover', (e) => { e.preventDefault(); });
            ta.addEventListener('drop', handleDrop);
            ta.addEventListener('keydown', handleKeydown);
        }

        updateWordCount();
    };

    window.resetMarkdownEditor = function (initialContent) {
        if (!state.textarea) return;
        state.textarea.value = initialContent || '';
        state.isPreviewMode = false;
        state.textarea.style.display = '';
        if (state.preview) {
            state.preview.style.display = 'none';
            state.preview.innerHTML = '';
        }
        const btn = state.toolbar?.querySelector('[data-cmd="preview"]');
        if (btn) {
            btn.innerHTML = '👁️ 预览';
            btn.classList.remove('active');
        }
        updateWordCount();
    };

    window.cleanupMarkdownEditor = function () {
        if (state.textarea) state.textarea.value = '';
        if (state.preview) {
            state.preview.innerHTML = '';
            state.preview.style.display = 'none';
        }
        state.isPreviewMode = false;
        updateWordCount();
    };
})();