// routes/folders.js
const express = require('express');
const router = express.Router();
const db = require('../db/connection');
const { isAdmin } = require('../middleware/auth');

// 公开：获取所有文件夹
router.get('/api/folders', (req, res) => {
    try {
        const folders = db.prepare('SELECT * FROM note_folders ORDER BY parentId, name').all();
        res.json({ success: true, folders });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// 管理员：创建文件夹
router.post('/api/folders', isAdmin, (req, res) => {
    const { name, parentId = 0 } = req.body || {};
    if (!name || !name.trim()) return res.status(400).json({ success: false, message: '名称不能为空' });
    try {
        const existing = db.prepare('SELECT id FROM note_folders WHERE parentId = ? AND name = ?').get(parentId, name.trim());
        if (existing) return res.status(400).json({ success: false, message: '该位置已存在同名文件夹' });
        const result = db.prepare(`INSERT INTO note_folders (name, parentId, createdBy, createdAt, updatedAt) VALUES (?, ?, 1, datetime('now'), datetime('now'))`).run(name.trim(), parentId);
        res.json({ success: true, id: result.lastInsertRowid });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// 管理员：重命名
router.put('/api/folders/:id', isAdmin, (req, res) => {
    const id = parseInt(req.params.id);
    const { name } = req.body || {};
    if (!id || !name) return res.status(400).json({ success: false, message: '参数错误' });
    try {
        const folder = db.prepare('SELECT * FROM note_folders WHERE id = ?').get(id);
        if (!folder) return res.status(404).json({ success: false, message: '文件夹不存在' });
        const existing = db.prepare('SELECT id FROM note_folders WHERE parentId = ? AND name = ? AND id != ?').get(folder.parentId, name.trim(), id);
        if (existing) return res.status(400).json({ success: false, message: '同名文件夹已存在' });
        db.prepare('UPDATE note_folders SET name = ?, updatedAt = datetime("now") WHERE id = ?').run(name.trim(), id);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// 管理员：删除文件夹（递归删除子文件夹和笔记）
router.delete('/api/folders/:id', isAdmin, (req, res) => {
    const id = parseInt(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: '无效ID' });
    try {
        // 循环获取所有子文件夹
        const allFolderIds = [id];
        const queue = [id];
        while (queue.length > 0) {
            const cur = queue.shift();
            const children = db.prepare('SELECT id FROM note_folders WHERE parentId = ?').all(cur);
            for (const c of children) {
                allFolderIds.push(c.id);
                queue.push(c.id);
            }
        }

        db.exec('BEGIN TRANSACTION');
        const fph = allFolderIds.map(() => '?').join(',');
        const notes = db.prepare(`SELECT id FROM notes WHERE folderId IN (${fph})`).all(...allFolderIds);
        const noteIds = notes.map(n => n.id);
        if (noteIds.length > 0) {
            const nph = noteIds.map(() => '?').join(',');
            db.prepare(`DELETE FROM note_attachments WHERE noteId IN (${nph})`).run(...noteIds);
            db.prepare(`DELETE FROM notes WHERE id IN (${nph})`).run(...noteIds);
        }
        db.prepare(`DELETE FROM note_folders WHERE id IN (${fph})`).run(...allFolderIds);
        db.exec('COMMIT');
        res.json({ success: true });
    } catch (err) {
        try { db.exec('ROLLBACK'); } catch (e) {}
        res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = router;