// routes/notes.js
const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const db = require('../db/connection');
const { isAdmin, optionalAdmin } = require('../middleware/auth');

// ==================== 公开：获取置顶笔记（必须在 /api/notes/:id 之前） ====================
router.get('/api/notes/pinned', optionalAdmin, (req, res) => {
    try {
        const rows = db.prepare(`
            SELECT id, title, createdBy, folderId, createdAt, updatedAt, pinned_at
            FROM notes
            WHERE pinned_at IS NOT NULL
            ORDER BY pinned_at DESC
            LIMIT 50
        `).all();

        // 批量附件数
        const noteIds = rows.map(n => n.id);
        const attachMap = {};
        if (noteIds.length > 0) {
            const ph = noteIds.map(() => '?').join(',');
            const atts = db.prepare(
                `SELECT noteId, COUNT(*) as cnt FROM note_attachments WHERE noteId IN (${ph}) GROUP BY noteId`
            ).all(...noteIds);
            for (const a of atts) attachMap[a.noteId] = a.cnt;
        }

        // 文件夹名
        const folderIds = [...new Set(rows.map(n => n.folderId).filter(f => f > 0))];
        const folderMap = {};
        if (folderIds.length > 0) {
            const ph = folderIds.map(() => '?').join(',');
            const fRows = db.prepare(`SELECT id, name FROM note_folders WHERE id IN (${ph})`).all(...folderIds);
            for (const f of fRows) folderMap[f.id] = f.name;
        }

        for (const n of rows) {
            n.attachCount = attachMap[n.id] || 0;
            n.folderName = n.folderId ? (folderMap[n.folderId] || null) : null;
        }

        res.setHeader('Cache-Control', 'private, max-age=30');
        res.json({ success: true, notes: rows, count: rows.length });
    } catch (err) {
        console.error('获取置顶笔记失败:', err);
        res.status(500).json({ success: false, message: err.message });
    }
});

// ==================== 公开：最近更新（排除已置顶的，避免重复显示） ====================
router.get('/api/notes/recent', optionalAdmin, (req, res) => {
    try {
        let days = parseInt(req.query.days);
        if (isNaN(days) || days < 1) days = 3;
        if (days > 30) days = 30;

        let limit = parseInt(req.query.limit);
        if (isNaN(limit) || limit < 1) limit = 20;
        if (limit > 100) limit = 100;

        const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
            .toISOString()
            .replace('T', ' ')
            .slice(0, 19);

        const notes = db.prepare(`
            SELECT id, title, createdBy, folderId, createdAt, updatedAt,
                (LENGTH(COALESCE(content,'')) - LENGTH(REPLACE(COALESCE(content,''), '/uploads/notes_files/', '')))
                  / LENGTH('/uploads/notes_files/') AS inlineMedia
            FROM notes
            WHERE updatedAt >= ? AND (pinned_at IS NULL)
            ORDER BY updatedAt DESC
            LIMIT ?
        `).all(cutoff, limit);

        const noteIds = notes.map(n => n.id);
        const attachMap = {};
        if (noteIds.length > 0) {
            const chunkSize = 100;
            for (let i = 0; i < noteIds.length; i += chunkSize) {
                const chunk = noteIds.slice(i, i + chunkSize);
                const ph = chunk.map(() => '?').join(',');
                const atts = db.prepare(
                    `SELECT noteId, COUNT(*) as cnt FROM note_attachments WHERE noteId IN (${ph}) GROUP BY noteId`
                ).all(...chunk);
                for (const a of atts) attachMap[a.noteId] = a.cnt;
            }
        }
        for (const n of notes) {
            n.attachCount = attachMap[n.id] || 0;
            n.inlineMedia = Math.max(0, Number(n.inlineMedia) || 0);
            // 媒体总数：附件表 + 正文内嵌（用于列表展示）
            n.mediaCount = n.attachCount + n.inlineMedia;
        }

        const folderIds = [...new Set(notes.map(n => n.folderId).filter(f => f > 0))];
        const folderMap = {};
        if (folderIds.length > 0) {
            const ph = folderIds.map(() => '?').join(',');
            const fRows = db.prepare(`SELECT id, name FROM note_folders WHERE id IN (${ph})`).all(...folderIds);
            for (const f of fRows) folderMap[f.id] = f.name;
        }
        for (const n of notes) {
            n.folderName = n.folderId ? (folderMap[n.folderId] || null) : null;
        }

        res.setHeader('Cache-Control', 'private, max-age=30');
        res.json({ success: true, notes, days, count: notes.length });
    } catch (err) {
        console.error('获取最近更新失败:', err);
        res.status(500).json({ success: false, message: err.message });
    }
});

// ==================== 公开：获取所有笔记（列表） ====================
router.get('/api/notes', optionalAdmin, (req, res) => {
    try {
        const { folderId, limit = 200 } = req.query;
        // inlineMedia：正文里引用的上传文件数（图片/视频多插在正文，不写入 note_attachments）
        let sql = `SELECT id, title, createdBy, folderId, createdAt, updatedAt, pinned_at,
            (LENGTH(COALESCE(content,'')) - LENGTH(REPLACE(COALESCE(content,''), '/uploads/notes_files/', '')))
              / LENGTH('/uploads/notes_files/') AS inlineMedia
            FROM notes WHERE 1=1`;
        const params = [];
        if (folderId !== undefined && folderId !== '' && folderId !== 'null') {
            const fid = parseInt(folderId);
            if (!isNaN(fid) && fid >= 0) {
                sql += ' AND folderId = ?';
                params.push(fid);
            }
        }
        let parsedLimit = parseInt(limit);
        if (isNaN(parsedLimit) || parsedLimit < 1) parsedLimit = 200;
        if (parsedLimit > 500) parsedLimit = 500;
        // 置顶的排最前面，然后按更新时间倒序
        sql += ' ORDER BY (pinned_at IS NULL) ASC, pinned_at DESC, updatedAt DESC LIMIT ?';
        params.push(parsedLimit);

        const notes = db.prepare(sql).all(...params);

        const noteIds = notes.map(n => n.id);
        const attachMap = {};
        if (noteIds.length > 0) {
            const chunkSize = 100;
            for (let i = 0; i < noteIds.length; i += chunkSize) {
                const chunk = noteIds.slice(i, i + chunkSize);
                const ph = chunk.map(() => '?').join(',');
                const atts = db.prepare(`SELECT noteId, COUNT(*) as cnt FROM note_attachments WHERE noteId IN (${ph}) GROUP BY noteId`).all(...chunk);
                for (const a of atts) attachMap[a.noteId] = a.cnt;
            }
        }
        for (const n of notes) {
            n.attachCount = attachMap[n.id] || 0;
            n.inlineMedia = Math.max(0, Number(n.inlineMedia) || 0);
            n.mediaCount = n.attachCount + n.inlineMedia;
        }

        res.setHeader('Cache-Control', 'private, max-age=30, must-revalidate');
        res.json({ success: true, notes });
    } catch (err) {
        console.error('获取笔记列表失败:', err);
        res.status(500).json({ success: false, message: err.message });
    }
});

// ==================== 公开：获取单篇笔记 ====================
router.get('/api/notes/:id', optionalAdmin, (req, res) => {
    const id = parseInt(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: '无效的ID' });
    try {
        const note = db.prepare('SELECT * FROM notes WHERE id = ?').get(id);
        if (!note) return res.status(404).json({ success: false, message: '笔记不存在' });

        const attachments = db.prepare('SELECT id, fileUrl, fileName, fileType, fileSize FROM note_attachments WHERE noteId = ?').all(id);
        note.attachments = attachments;

        if (note.folderId) {
            const folder = db.prepare('SELECT id, name FROM note_folders WHERE id = ?').get(note.folderId);
            note.folder = folder || null;
        }

        const attSig = attachments.map(a => `${a.id}:${a.fileSize}`).join(',');
        const etag = 'W/"' + crypto.createHash('md5')
            .update(`${note.id}|${note.updatedAt || ''}|${attSig}`)
            .digest('hex').slice(0, 16) + '"';

        res.setHeader('ETag', etag);
        res.setHeader('Cache-Control', 'private, max-age=86400, must-revalidate');

        const clientEtag = req.headers['if-none-match'];
        if (clientEtag && clientEtag === etag) {
            return res.status(304).end();
        }

        res.json({ success: true, note });
    } catch (err) {
        console.error('获取笔记失败:', err);
        res.status(500).json({ success: false, message: err.message });
    }
});

// ==================== 管理员：置顶/取消置顶 ====================
router.put('/api/notes/:id/pin', isAdmin, (req, res) => {
    const id = parseInt(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: '无效的ID' });

    const { pinned } = req.body || {};

    try {
        const note = db.prepare('SELECT id FROM notes WHERE id = ?').get(id);
        if (!note) return res.status(404).json({ success: false, message: '笔记不存在' });

        if (pinned) {
            db.prepare(`UPDATE notes SET pinned_at = datetime('now') WHERE id = ?`).run(id);
        } else {
            db.prepare(`UPDATE notes SET pinned_at = NULL WHERE id = ?`).run(id);
        }

        res.json({ success: true, pinned: !!pinned });
    } catch (err) {
        console.error('置顶操作失败:', err);
        res.status(500).json({ success: false, message: err.message });
    }
});

// ==================== 管理员：创建笔记 ====================
router.post('/api/notes', isAdmin, (req, res) => {
    const { title, content, folderId = 0, attachments = [], pinned = false } = req.body || {};
    if (!title) return res.status(400).json({ success: false, message: '标题不能为空' });
    try {
        db.exec('BEGIN TRANSACTION');
        const result = db.prepare(`INSERT INTO notes (title, content, createdBy, folderId, createdAt, updatedAt, pinned_at)
            VALUES (?, ?, 1, ?, datetime('now'), datetime('now'), ${pinned ? "datetime('now')" : 'NULL'})`).run(title, content || '', folderId);
        const noteId = result.lastInsertRowid;

        if (Array.isArray(attachments) && attachments.length) {
            const stmt = db.prepare(`INSERT INTO note_attachments (noteId, fileUrl, fileName, fileType, fileSize, createdAt) VALUES (?, ?, ?, ?, ?, datetime('now'))`);
            for (const att of attachments) {
                if (!att.fileUrl || !att.fileName) continue;
                stmt.run(noteId, att.fileUrl, att.fileName, att.fileType || null, att.fileSize || 0);
            }
        }
        db.exec('COMMIT');
        res.json({ success: true, id: noteId });
    } catch (err) {
        try { db.exec('ROLLBACK'); } catch (e) {}
        console.error('创建笔记失败:', err);
        res.status(500).json({ success: false, message: err.message });
    }
});

// ==================== 管理员：更新笔记 ====================
router.put('/api/notes/:id', isAdmin, (req, res) => {
    const id = parseInt(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: '无效的ID' });
    const { title, content, folderId, attachments } = req.body || {};
    if (!title) return res.status(400).json({ success: false, message: '标题不能为空' });

    try {
        const existing = db.prepare('SELECT id FROM notes WHERE id = ?').get(id);
        if (!existing) return res.status(404).json({ success: false, message: '笔记不存在' });

        const shouldProcessAttachments = attachments !== undefined;

        db.exec('BEGIN TRANSACTION');

        let sql = `UPDATE notes SET title = ?, content = ?, updatedAt = datetime('now')`;
        const params = [title, content || ''];
        if (folderId !== undefined) {
            sql += `, folderId = ?`;
            params.push(parseInt(folderId) || 0);
        }
        sql += ' WHERE id = ?';
        params.push(id);
        db.prepare(sql).run(...params);

        if (shouldProcessAttachments) {
            db.prepare('DELETE FROM note_attachments WHERE noteId = ?').run(id);
            if (Array.isArray(attachments) && attachments.length) {
                const stmt = db.prepare(`INSERT INTO note_attachments (noteId, fileUrl, fileName, fileType, fileSize, createdAt) VALUES (?, ?, ?, ?, ?, datetime('now'))`);
                for (const att of attachments) {
                    if (!att.fileUrl || !att.fileName) continue;
                    stmt.run(id, att.fileUrl, att.fileName, att.fileType || null, att.fileSize || 0);
                }
            }
        }
        db.exec('COMMIT');
        res.json({ success: true });
    } catch (err) {
        try { db.exec('ROLLBACK'); } catch (e) {}
        console.error('更新笔记失败:', err);
        res.status(500).json({ success: false, message: err.message });
    }
});

// ==================== 管理员：删除笔记 ====================
router.delete('/api/notes/:id', isAdmin, (req, res) => {
    const id = parseInt(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: '无效的ID' });
    try {
        db.exec('BEGIN TRANSACTION');
        db.prepare('DELETE FROM note_attachments WHERE noteId = ?').run(id);
        db.prepare('DELETE FROM notes WHERE id = ?').run(id);
        db.exec('COMMIT');
        res.json({ success: true });
    } catch (err) {
        try { db.exec('ROLLBACK'); } catch (e) {}
        res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = router;