// services/submissionMover.js
// 审核通过时：移动附件到主库目录 + 重写 content URL + 写入主库

const path = require('path');
const fs = require('fs');
const subDb = require('../db/submissions-connection');
const mainDb = require('../db/connection');

const UPLOADS_SUBMISSIONS_DIR = process.env.UPLOADS_SUBMISSIONS_DIR
    ? path.resolve(process.env.UPLOADS_SUBMISSIONS_DIR)
    : path.join(__dirname, '../uploads/submissions');

const UPLOADS_NOTES_DIR = process.env.UPLOADS_NOTES_DIR
    ? path.resolve(process.env.UPLOADS_NOTES_DIR)
    : path.join(__dirname, '../uploads/notes_files');

if (!fs.existsSync(UPLOADS_NOTES_DIR)) {
    try { fs.mkdirSync(UPLOADS_NOTES_DIR, { recursive: true }); } catch (e) {}
}

function generateNewFilename(originalName) {
    const unique = Date.now() + '-' + Math.round(Math.random() * 1E9);
    const ext = path.extname(originalName || '');
    return unique + ext;
}

function resolveSubmissionFilePath(fileUrl) {
    let rel = String(fileUrl || '').replace(/^\/+/, '');
    if (rel.startsWith('uploads/submissions/')) {
        rel = rel.substring('uploads/submissions/'.length);
    }
    if (!rel || rel.includes('..')) return null;
    const fullPath = path.join(UPLOADS_SUBMISSIONS_DIR, rel);
    const pathRel = path.relative(UPLOADS_SUBMISSIONS_DIR, fullPath);
    if (pathRel.startsWith('..') || path.isAbsolute(pathRel)) return null;
    return fullPath;
}

async function moveSubmissionToMain({ submission, attachments, targetFolderId, reviewer }) {
    const movedFiles = [];

    try {
        const urlMap = {};

        for (const att of attachments || []) {
            const oldPath = resolveSubmissionFilePath(att.fileUrl);
            if (!oldPath || !fs.existsSync(oldPath)) {
                console.warn(`⚠️  附件缺失，跳过: ${att.fileUrl}`);
                continue;
            }

            const newName = generateNewFilename(att.fileName);
            const newPath = path.join(UPLOADS_NOTES_DIR, newName);

            try {
                fs.copyFileSync(oldPath, newPath);
                movedFiles.push({ oldPath, newPath });
            } catch (err) {
                console.error('复制附件失败:', err);
                throw new Error('复制附件失败: ' + att.fileName);
            }

            const newUrl = `/uploads/notes_files/${newName}`;
            urlMap[att.fileUrl] = newUrl;
        }

        let newContent = submission.content || '';
        for (const [oldUrl, newUrl] of Object.entries(urlMap)) {
            newContent = newContent.split(oldUrl).join(newUrl);
        }

        let noteId = null;
        try {
            mainDb.exec('BEGIN');

            const result = mainDb.prepare(`
                INSERT INTO notes (title, content, createdBy, folderId, createdAt, updatedAt)
                VALUES (?, ?, 1, ?, datetime('now'), datetime('now'))
            `).run(submission.title, newContent, targetFolderId);
            noteId = result.lastInsertRowid;

            if (attachments && attachments.length) {
                const stmt = mainDb.prepare(`
                    INSERT INTO note_attachments (noteId, fileUrl, fileName, fileType, fileSize, createdAt)
                    VALUES (?, ?, ?, ?, ?, datetime('now'))
                `);
                for (const att of attachments) {
                    const newUrl = urlMap[att.fileUrl];
                    if (!newUrl) continue;
                    stmt.run(noteId, newUrl, att.fileName, att.fileType || null, att.fileSize || 0);
                }
            }

            mainDb.exec('COMMIT');
        } catch (err) {
            try { mainDb.exec('ROLLBACK'); } catch (e) {}
            for (const f of movedFiles) {
                try { fs.unlinkSync(f.newPath); } catch (e) {}
            }
            console.error('写入主库失败:', err);
            return { success: false, error: '写入主库失败: ' + err.message };
        }

        try {
            subDb.prepare(`
                UPDATE submissions
                SET status = 'approved',
                    approved_note_id = ?,
                    target_folder_id = ?,
                    reviewed_at = datetime('now'),
                    updated_at = datetime('now'),
                    reviewer = ?
                WHERE id = ?
            `).run(noteId, targetFolderId, reviewer || 'admin', submission.id);
        } catch (err) {
            console.error('更新投稿状态失败:', err);
        }

        const subDir = path.join(UPLOADS_SUBMISSIONS_DIR, String(submission.id));
        if (fs.existsSync(subDir)) {
            try { fs.rmSync(subDir, { recursive: true, force: true }); } catch (e) {}
        }

        return { success: true, noteId };
    } catch (err) {
        for (const f of movedFiles) {
            try { fs.unlinkSync(f.newPath); } catch (e) {}
        }
        console.error('通过投稿流程失败:', err);
        return { success: false, error: err.message };
    }
}

module.exports = { moveSubmissionToMain };