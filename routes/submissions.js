// routes/submissions.js
// 投稿公开接口

const express = require('express');
const router = express.Router();
const turnstile = require('../middleware/turnstile');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const db = require('../db/submissions-connection');
const { requireSubmissionAccess } = require('../middleware/submissionAuth');
const { generateQueryToken } = require('../db/submissions-init');
const { isExpired, toSqlUtc } = require('../utils/time');
const { getClientIp } = require('../utils/ip');

// ==================== 路径常量 ====================
const UPLOADS_SUBMISSIONS_DIR = process.env.UPLOADS_SUBMISSIONS_DIR
    ? path.resolve(process.env.UPLOADS_SUBMISSIONS_DIR)
    : path.join(__dirname, '../uploads/submissions');
if (!fs.existsSync(UPLOADS_SUBMISSIONS_DIR)) {
    try { fs.mkdirSync(UPLOADS_SUBMISSIONS_DIR, { recursive: true }); } catch (e) {}
}

const MAX_FILE_SIZE = parseInt(process.env.SUBMISSION_MAX_FILE_SIZE) || 100 * 1024 * 1024;
const SESSION_TTL = parseInt(process.env.SUBMISSION_SESSION_TTL) || 2 * 60 * 60 * 1000;
const DAILY_LIMIT = parseInt(process.env.SUBMISSION_DAILY_LIMIT_PER_IP) || 10;

// ==================== 限流 ====================
const rateLimitMap = new Map();
function checkRateLimit(ip, max, windowMs) {
    const now = Date.now();
    let entry = rateLimitMap.get(ip);
    if (!entry || entry.resetAt < now) {
        entry = { count: 0, resetAt: now + windowMs };
        rateLimitMap.set(ip, entry);
    }
    entry.count++;
    return entry.count <= max;
}
setInterval(() => {
    const now = Date.now();
    for (const [ip, entry] of rateLimitMap) {
        if (entry.resetAt < now) rateLimitMap.delete(ip);
    }
}, 5 * 60 * 1000).unref();

// ==================== 工具：修正 content 中的临时附件 URL ====================
/**
 * 把 content 里所有 `/uploads/submissions/tmp-xxx/` 替换为 `/uploads/submissions/{submissionId}/`
 * 用于：提交/重提后的 URL 重写 + 读取时兼容历史数据
 */
function fixContentUrls(content, submissionId) {
    if (!content || typeof content !== 'string') return content || '';
    return content.replace(
        /\/uploads\/submissions\/tmp-[A-Za-z0-9_-]+\//g,
        `/uploads/submissions/${submissionId}/`
    );
}

// ==================== 文件上传 ====================
function makeUploadStorage(submissionId) {
    const dir = path.join(UPLOADS_SUBMISSIONS_DIR, String(submissionId));
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    return multer.diskStorage({
        destination: (req, file, cb) => cb(null, dir),
        filename: (req, file, cb) => {
            const unique = Date.now() + '-' + Math.round(Math.random() * 1E9);
            const ext = path.extname(file.originalname);
            cb(null, unique + ext);
        }
    });
}

const ALLOWED_MIME_PREFIXES = ['image/', 'video/'];
const ALLOWED_MIME_EXACT = ['application/pdf', 'text/plain', 'text/markdown'];

function fileFilter(req, file, cb) {
    const mime = file.mimetype || '';
    const ok = ALLOWED_MIME_PREFIXES.some(p => mime.startsWith(p)) || ALLOWED_MIME_EXACT.includes(mime);
    if (ok) cb(null, true);
    else cb(new Error('不支持的文件类型：' + mime));
}

function getTempPrefix(req) {
    const tempId = 'tmp-' + (req.sessionID || 'unknown').slice(0, 16);
    return { tempId, prefix: `/uploads/submissions/${tempId}/` };
}

// ==================== 投稿归属判断（session 模式） ====================
function findOwnSubmission(id, req) {
    const access = req.submissionAccess;
    if (!access) return null;
    const sub = db.prepare('SELECT * FROM submissions WHERE id = ?').get(id);
    if (!sub) return null;
    if (sub.code_id !== access.codeId) return null;
    return sub;
}

// ==================== 检查投稿码状态 ====================
function getCodeStatus(record) {
    if (!record) return { valid: false, reason: 'not_found' };
    if (!record.enabled) return { valid: false, reason: 'disabled' };
    if (isExpired(record.expires_at)) return { valid: false, reason: 'expired' };
    const exhausted = record.max_uses > 0 && record.used_count >= record.max_uses;
    return { valid: true, exhausted };
}

// ==================== 公共：执行投稿更新 ====================
function performResubmit({ sid, sub, title, content, submitter_name, submitter_contact, attachments, req, res }) {
    const { tempId, prefix: tempPrefix } = getTempPrefix(req);
    const oldPrefix = `/uploads/submissions/${sid}/`;

    const finalAttachments = [];
    const movedNewFiles = [];

    if (Array.isArray(attachments)) {
        for (const att of attachments) {
            if (!att || !att.fileUrl || !att.fileName) continue;
            if (typeof att.fileUrl !== 'string') continue;
            if (att.fileUrl.includes('..')) continue;
            const isOld = att.fileUrl.startsWith(oldPrefix);
            const isNew = att.fileUrl.startsWith(tempPrefix);
            if (!isOld && !isNew) continue;
            finalAttachments.push({
                fileUrl: att.fileUrl,
                fileName: String(att.fileName).slice(0, 255),
                fileType: att.fileType || null,
                fileSize: parseInt(att.fileSize) || 0,
                isNew
            });
        }
    }

    try {
        const oldAtts = db.prepare('SELECT id, fileUrl FROM submission_attachments WHERE submission_id = ?').all(sid);
        const oldUrls = oldAtts.map(a => a.fileUrl);

        const finalDir = path.join(UPLOADS_SUBMISSIONS_DIR, String(sid));
        const tempDir = path.join(UPLOADS_SUBMISSIONS_DIR, tempId);

        // 1. 移动新上传的文件到正式目录
        for (const att of finalAttachments) {
            if (!att.isNew) continue;
            const oldName = path.basename(att.fileUrl);
            const oldPath = path.join(tempDir, oldName);
            const newPath = path.join(finalDir, oldName);
            if (fs.existsSync(oldPath)) {
                if (!fs.existsSync(finalDir)) fs.mkdirSync(finalDir, { recursive: true });
                fs.renameSync(oldPath, newPath);
                movedNewFiles.push({ oldPath, newPath });
                att.fileUrl = `/uploads/submissions/${sid}/${oldName}`;
            }
        }

        // ✅ 2. 修正 content 中的 URL（把 tmp-xxx/ 替换为 {sid}/）
        const fixedContent = fixContentUrls(content, sid);

        // 3. 数据库事务：更新投稿 + 重建附件记录
        db.exec('BEGIN');

        db.prepare(`
            UPDATE submissions
            SET title = ?, content = ?,
                submitter_name = ?, submitter_contact = ?,
                status = 'pending',
                reject_reason = NULL,
                reviewed_at = NULL,
                reviewer = NULL,
                updated_at = datetime('now')
            WHERE id = ?
        `).run(
            String(title).trim(),
            fixedContent,
            submitter_name ? String(submitter_name).slice(0, 100) : null,
            submitter_contact ? String(submitter_contact).slice(0, 200) : null,
            sid
        );

        db.prepare('DELETE FROM submission_attachments WHERE submission_id = ?').run(sid);
        if (finalAttachments.length) {
            const stmt = db.prepare(`
                INSERT INTO submission_attachments
                    (submission_id, fileUrl, fileName, fileType, fileSize, createdAt)
                VALUES (?, ?, ?, ?, ?, datetime('now'))
            `);
            for (const att of finalAttachments) {
                stmt.run(sid, att.fileUrl, att.fileName, att.fileType, att.fileSize);
            }
        }

        db.exec('COMMIT');

        // 4. 清理不再引用的旧附件文件
        const keepUrls = new Set(finalAttachments.map(a => a.fileUrl));
        for (const url of oldUrls) {
            if (keepUrls.has(url)) continue;
            let rel = url.replace(/^\/+/, '');
            if (rel.startsWith('uploads/submissions/')) rel = rel.substring('uploads/submissions/'.length);
            const filePath = path.join(UPLOADS_SUBMISSIONS_DIR, rel);
            try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch (e) {}
        }

        try { if (fs.existsSync(tempDir)) fs.rmSync(tempDir, { recursive: true, force: true }); } catch (e) {}

        res.json({ success: true, submissionId: sid, message: '修改成功，已重新提交审核' });
    } catch (err) {
        try { db.exec('ROLLBACK'); } catch (e) {}
        for (const f of movedNewFiles) {
            try { if (fs.existsSync(f.newPath)) fs.renameSync(f.newPath, f.oldPath); } catch (e) {}
        }
        console.error('重新提交失败:', err);
        res.status(500).json({ success: false, message: err.message });
    }
}

// ==================== 1. 验证投稿码 ====================
router.post('/api/submission/verify-code', turnstile.requireAction('submit-code'), (req, res) => {
    const ip = getClientIp(req);
    if (!checkRateLimit('verify:' + ip, 5, 60 * 1000)) {
        return res.status(429).json({ success: false, message: '尝试过于频繁，请稍后再试' });
    }

    const { code } = req.body || {};
    if (!code || typeof code !== 'string' || !code.trim()) {
        return res.status(400).json({ success: false, message: '请输入投稿码' });
    }
    const trimmed = code.trim();
    if (trimmed.length > 64) {
        return res.status(400).json({ success: false, message: '投稿码格式无效' });
    }

    try {
        const record = db.prepare('SELECT * FROM submission_codes WHERE code = ?').get(trimmed);
        const status = getCodeStatus(record);

        if (!status.valid) {
            const msgMap = {
                not_found: '投稿码无效',
                disabled: '投稿码已被禁用',
                expired: '投稿码已过期'
            };
            return res.json({ success: false, message: msgMap[status.reason] || '投稿码不可用' });
        }

        req.session.submissionAccess = {
            codeId: record.id,
            code: record.code,
            startedAt: Date.now(),
            expiresAt: Date.now() + SESSION_TTL,
            exhausted: status.exhausted
        };
        req.session.save(() => {
            res.json({
                success: true,
                codeId: record.id,
                exhausted: status.exhausted,
                message: status.exhausted ? '投稿码已用完，仅可查看/修改已有投稿' : ''
            });
        });
    } catch (err) {
        console.error('验证投稿码失败:', err);
        res.status(500).json({ success: false, message: err.message });
    }
});

// ==================== 2. 查询投稿码状态 ====================
router.post('/api/submission/query-code', turnstile.requireAction('submit-code'), (req, res) => {
    const ip = getClientIp(req);
    if (!checkRateLimit('query:' + ip, 20, 60 * 1000)) {
        return res.status(429).json({ success: false, message: '查询过于频繁，请稍后再试' });
    }

    const { code } = req.body || {};
    if (!code || typeof code !== 'string' || !code.trim()) {
        return res.status(400).json({ success: false, message: '请输入投稿码' });
    }
    const trimmed = code.trim();
    if (trimmed.length > 64) {
        return res.status(400).json({ success: false, message: '投稿码格式无效' });
    }

    try {
        const record = db.prepare(
            'SELECT code, max_uses, used_count, expires_at, enabled, created_at FROM submission_codes WHERE code = ?'
        ).get(trimmed);

        if (!record) return res.json({ success: true, exists: false, status: 'not_found' });

        const expired = isExpired(record.expires_at);
        const isExhausted = record.max_uses > 0 && record.used_count >= record.max_uses;
        const isDisabled = !record.enabled;

        let status = 'valid';
        if (isDisabled) status = 'disabled';
        else if (expired) status = 'expired';
        else if (isExhausted) status = 'exhausted';

        const remaining = record.max_uses === 0 ? -1 : Math.max(0, record.max_uses - record.used_count);

        res.json({
            success: true,
            exists: true,
            status,
            used_count: record.used_count,
            max_uses: record.max_uses,
            remaining,
            expires_at: record.expires_at || null,
            is_expired: expired,
            is_exhausted: isExhausted,
            is_disabled: isDisabled
        });
    } catch (err) {
        console.error('查询投稿码失败:', err);
        res.status(500).json({ success: false, message: err.message });
    }
});

// ==================== 3. 检查会话状态 ====================
router.get('/api/submission/session', (req, res) => {
    const access = req.session && req.session.submissionAccess;
    if (!access) return res.json({ success: true, hasAccess: false });
    if (access.expiresAt && Date.now() > access.expiresAt) {
        req.session.submissionAccess = null;
        return res.json({ success: true, hasAccess: false });
    }
    res.json({
        success: true,
        hasAccess: true,
        codeId: access.codeId,
        expiresAt: access.expiresAt,
        exhausted: !!access.exhausted
    });
});

// ==================== 4. 退出投稿会话 ====================
router.post('/api/submission/logout', (req, res) => {
    if (req.session) req.session.submissionAccess = null;
    res.json({ success: true });
});

// ==================== 5. 上传附件 ====================
router.post('/api/submission/upload', requireSubmissionAccess, (req, res, next) => {
    const ip = getClientIp(req);
    if (!checkRateLimit('upload:' + ip, 100, 60 * 60 * 1000)) {
        return res.status(429).json({ success: false, message: '上传过于频繁' });
    }
    const { tempId } = getTempPrefix(req);
    const uploader = multer({
        storage: makeUploadStorage(tempId),
        fileFilter,
        limits: { fileSize: MAX_FILE_SIZE }
    }).array('files', 20);
    uploader(req, res, next);
}, (req, res) => {
    if (!req.files || !req.files.length) {
        return res.status(400).json({ success: false, message: '未上传文件' });
    }
    const { tempId } = getTempPrefix(req);
    const attachments = req.files.map(f => ({
        fileUrl: `/uploads/submissions/${tempId}/${f.filename}`,
        fileName: f.originalname,
        fileType: f.mimetype,
        fileSize: f.size
    }));
    res.json({ success: true, attachments });
});

// ==================== 6. 提交新投稿 ====================
router.post('/api/submission/submit', turnstile.requireAction('submit'), requireSubmissionAccess, (req, res) => {
    const ip = getClientIp(req);

    try {
        // created_at 由 SQLite datetime('now') 写入（UTC 空格格式），cutoff 必须同格式
        const dayAgo = toSqlUtc(new Date(Date.now() - 24 * 60 * 60 * 1000));
        const recent = db.prepare(
            "SELECT COUNT(*) AS c FROM submissions WHERE submitter_ip = ? AND created_at >= ?"
        ).get(ip, dayAgo);
        if (recent && recent.c >= DAILY_LIMIT) {
            return res.status(429).json({ success: false, message: `今日投稿已达上限（${DAILY_LIMIT} 条），请明天再试` });
        }
    } catch (e) {}

    const { title, content, submitter_name, submitter_contact, attachments } = req.body || {};

    if (!title || typeof title !== 'string' || !title.trim()) {
        return res.status(400).json({ success: false, message: '标题不能为空' });
    }
    if (title.length > 200) {
        return res.status(400).json({ success: false, message: '标题不能超过 200 字符' });
    }
    const contentStr = typeof content === 'string' ? content : '';
    if (contentStr.length > 500 * 1024) {
        return res.status(400).json({ success: false, message: '内容过长（最多 500KB）' });
    }
    if (!contentStr.trim() && (!attachments || !attachments.length)) {
        return res.status(400).json({ success: false, message: '内容或附件至少填写一样' });
    }

    const access = req.submissionAccess;

    try {
        const codeRec = db.prepare('SELECT * FROM submission_codes WHERE id = ?').get(access.codeId);
        const status = getCodeStatus(codeRec);
        if (!status.valid) {
            const msgMap = {
                not_found: '投稿码已失效',
                disabled: '投稿码已被禁用',
                expired: '投稿码已过期'
            };
            return res.status(403).json({ success: false, message: msgMap[status.reason] || '投稿码不可用' });
        }
        if (status.exhausted) {
            return res.status(403).json({
                success: false,
                message: '投稿码已用完，无法提交新投稿。如需修改已有投稿，请点"查看我的投稿"进行修改。'
            });
        }
    } catch (e) {
        return res.status(500).json({ success: false, message: e.message });
    }

    const { prefix: tempPrefix } = getTempPrefix(req);
    const validAttachments = [];
    if (Array.isArray(attachments)) {
        for (const att of attachments) {
            if (!att || !att.fileUrl || !att.fileName) continue;
            if (typeof att.fileUrl !== 'string') continue;
            if (!att.fileUrl.startsWith(tempPrefix)) continue;
            if (att.fileUrl.includes('..')) continue;
            validAttachments.push({
                fileUrl: att.fileUrl,
                fileName: String(att.fileName).slice(0, 255),
                fileType: att.fileType || null,
                fileSize: parseInt(att.fileSize) || 0
            });
        }
    }

    let queryToken = generateQueryToken();
    let attempts = 0;
    while (attempts < 5) {
        const exists = db.prepare('SELECT id FROM submissions WHERE query_token = ?').get(queryToken);
        if (!exists) break;
        queryToken = generateQueryToken();
        attempts++;
    }

    let submissionId = null;
    try {
        db.exec('BEGIN');
        const result = db.prepare(`
            INSERT INTO submissions
                (title, content, submitter_name, submitter_contact, submitter_ip, submitter_ua, code_id, status, created_at, updated_at, query_token)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', datetime('now'), datetime('now'), ?)
        `).run(
            title.trim(),
            contentStr,
            submitter_name ? String(submitter_name).slice(0, 100) : null,
            submitter_contact ? String(submitter_contact).slice(0, 200) : null,
            ip,
            (req.headers['user-agent'] || '').slice(0, 500),
            access.codeId,
            queryToken
        );
        submissionId = result.lastInsertRowid;

        if (validAttachments.length) {
            const stmt = db.prepare(`
                INSERT INTO submission_attachments
                    (submission_id, fileUrl, fileName, fileType, fileSize, createdAt)
                VALUES (?, ?, ?, ?, ?, datetime('now'))
            `);
            for (const att of validAttachments) {
                stmt.run(submissionId, att.fileUrl, att.fileName, att.fileType, att.fileSize);
            }
        }

        db.prepare('UPDATE submission_codes SET used_count = used_count + 1 WHERE id = ?').run(access.codeId);
        db.exec('COMMIT');

        try {
            const updated = db.prepare('SELECT * FROM submission_codes WHERE id = ?').get(access.codeId);
            const s = getCodeStatus(updated);
            if (req.session.submissionAccess) {
                req.session.submissionAccess.exhausted = s.exhausted;
            }
        } catch (e) {}
    } catch (err) {
        try { db.exec('ROLLBACK'); } catch (e) {}
        console.error('提交投稿失败:', err);
        return res.status(500).json({ success: false, message: err.message });
    }

    // 移动临时目录到正式目录
    const { tempId } = getTempPrefix(req);
    const tempDir = path.join(UPLOADS_SUBMISSIONS_DIR, tempId);
    const finalDir = path.join(UPLOADS_SUBMISSIONS_DIR, String(submissionId));

    if (validAttachments.length > 0 || fs.existsSync(tempDir)) {
        try {
            if (!fs.existsSync(finalDir)) fs.mkdirSync(finalDir, { recursive: true });
            for (const att of validAttachments) {
                const oldName = path.basename(att.fileUrl);
                const oldPath = path.join(tempDir, oldName);
                const newPath = path.join(finalDir, oldName);
                if (fs.existsSync(oldPath)) fs.renameSync(oldPath, newPath);
                const newUrl = `/uploads/submissions/${submissionId}/${oldName}`;
                db.prepare('UPDATE submission_attachments SET fileUrl = ? WHERE submission_id = ? AND fileUrl = ?')
                    .run(newUrl, submissionId, att.fileUrl);
            }

            // ✅ 关键修复：同步更新 content 中的 URL
            // 把 /uploads/submissions/{tempId}/ 替换为 /uploads/submissions/{submissionId}/
            const tempPrefixForReplace = `/uploads/submissions/${tempId}/`;
            const finalPrefixForReplace = `/uploads/submissions/${submissionId}/`;
            let newContent = contentStr;
            if (newContent.includes(tempPrefixForReplace)) {
                newContent = newContent.split(tempPrefixForReplace).join(finalPrefixForReplace);
                db.prepare('UPDATE submissions SET content = ? WHERE id = ?').run(newContent, submissionId);
                console.log(`✅ 投稿 #${submissionId} 的 content 中附件路径已重写`);
            }

            try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (e) {}
        } catch (err) {
            console.error('移动投稿附件失败:', err);
        }
    }

    res.json({
        success: true,
        submissionId,
        queryToken,
        message: '投稿成功，请妥善保存查询码'
    });
});

// ==================== 7. 用查询码查询投稿状态 ====================
router.post('/api/submission/query-status', turnstile.requireAction('submit-status'), (req, res) => {
    const ip = getClientIp(req);
    if (!checkRateLimit('qstatus:' + ip, 30, 60 * 1000)) {
        return res.status(429).json({ success: false, message: '查询过于频繁，请稍后再试' });
    }

    const { queryToken } = req.body || {};
    if (!queryToken || typeof queryToken !== 'string' || !queryToken.trim()) {
        return res.status(400).json({ success: false, message: '请输入查询码' });
    }
    const trimmed = queryToken.trim().toUpperCase();
    if (trimmed.length < 4 || trimmed.length > 32) {
        return res.status(400).json({ success: false, message: '查询码格式无效' });
    }

    try {
        const sub = db.prepare(`
            SELECT id, title, status, reject_reason, created_at, updated_at, reviewed_at,
                   approved_note_id, target_folder_id, submitter_name, code_id,
                   (SELECT COUNT(*) FROM submission_attachments WHERE submission_id = submissions.id) AS attachCount
            FROM submissions
            WHERE query_token = ?
        `).get(trimmed);

        if (!sub) {
            return res.json({ success: true, exists: false, status: 'not_found' });
        }

        let relatedSubmissions = [];
        try {
            relatedSubmissions = db.prepare(`
                SELECT id, title, status, reject_reason, created_at, updated_at, reviewed_at,
                       approved_note_id, query_token,
                       (SELECT COUNT(*) FROM submission_attachments WHERE submission_id = submissions.id) AS attachCount
                FROM submissions
                WHERE code_id = ?
                ORDER BY updated_at DESC
                LIMIT 100
            `).all(sub.code_id);
        } catch (e) {
            console.error('查询相关投稿失败:', e.message);
        }

        res.json({
            success: true,
            exists: true,
            submission: {
                id: sub.id,
                title: sub.title,
                status: sub.status,
                reject_reason: sub.reject_reason,
                created_at: sub.created_at,
                updated_at: sub.updated_at,
                reviewed_at: sub.reviewed_at,
                approved_note_id: sub.approved_note_id,
                target_folder_id: sub.target_folder_id,
                submitter_name: sub.submitter_name,
                attachCount: sub.attachCount,
                query_token: trimmed
            },
            relatedSubmissions
        });
    } catch (err) {
        console.error('查询投稿状态失败:', err);
        res.status(500).json({ success: false, message: err.message });
    }
});

// ==================== 8. 查询本次 session 的投稿记录 ====================
router.get('/api/submission/my-submissions', requireSubmissionAccess, (req, res) => {
    const access = req.submissionAccess;
    try {
        const rows = db.prepare(`
            SELECT id, title, status, reject_reason, created_at, updated_at, reviewed_at, approved_note_id, query_token,
                   (SELECT COUNT(*) FROM submission_attachments WHERE submission_id = submissions.id) AS attachCount
            FROM submissions
            WHERE code_id = ?
            ORDER BY updated_at DESC LIMIT 100
        `).all(access.codeId);
        res.json({ success: true, submissions: rows });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ==================== 9. 获取自己的投稿详情（session 模式） ====================
router.get('/api/submission/detail/:id', requireSubmissionAccess, (req, res) => {
    const id = parseInt(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: '无效ID' });

    const sub = findOwnSubmission(id, req);
    if (!sub) return res.status(404).json({ success: false, message: '投稿不存在或无权访问' });
    if (sub.status === 'approved') {
        return res.status(403).json({ success: false, message: '已通过的投稿不能修改' });
    }

    try {
        const attachments = db.prepare(
            'SELECT id, fileUrl, fileName, fileType, fileSize FROM submission_attachments WHERE submission_id = ?'
        ).all(id);

        res.json({
            success: true,
            submission: {
                id: sub.id,
                title: sub.title,
                // ✅ 兜底修正：兼容历史数据里残留的 tmp- 路径
                content: fixContentUrls(sub.content || '', sub.id),
                submitter_name: sub.submitter_name,
                submitter_contact: sub.submitter_contact,
                status: sub.status,
                reject_reason: sub.reject_reason,
                created_at: sub.created_at,
                updated_at: sub.updated_at,
                query_token: sub.query_token,
                attachments
            }
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ==================== 10. 修改后重新提交（session 模式） ====================
router.post('/api/submission/resubmit/:id', requireSubmissionAccess, (req, res) => {
    const id = parseInt(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: '无效ID' });

    const sub = findOwnSubmission(id, req);
    if (!sub) return res.status(404).json({ success: false, message: '投稿不存在或无权访问' });
    if (sub.status === 'approved') {
        return res.status(403).json({ success: false, message: '已通过的投稿不能修改' });
    }

    try {
        const codeRec = db.prepare('SELECT * FROM submission_codes WHERE id = ?').get(sub.code_id);
        if (!codeRec) return res.status(403).json({ success: false, message: '投稿码已失效' });
        if (!codeRec.enabled) return res.status(403).json({ success: false, message: '投稿码已被禁用' });
        if (isExpired(codeRec.expires_at)) {
            return res.status(403).json({ success: false, message: '投稿码已过期' });
        }
    } catch (e) {
        return res.status(500).json({ success: false, message: e.message });
    }

    const { title, content, submitter_name, submitter_contact, attachments } = req.body || {};
    if (!title || typeof title !== 'string' || !title.trim()) {
        return res.status(400).json({ success: false, message: '标题不能为空' });
    }
    if (title.length > 200) {
        return res.status(400).json({ success: false, message: '标题不能超过 200 字符' });
    }
    const contentStr = typeof content === 'string' ? content : '';
    if (contentStr.length > 500 * 1024) {
        return res.status(400).json({ success: false, message: '内容过长（最多 500KB）' });
    }

    return performResubmit({
        sid: id, sub,
        title, content: contentStr,
        submitter_name, submitter_contact,
        attachments, req, res
    });
});

// ==================== 11. 用查询码获取详情（无需 session） ====================
router.post('/api/submission/detail-by-token', turnstile.requireAction('submit-status'), (req, res) => {
    const { queryToken, id } = req.body || {};
    if (!queryToken || typeof queryToken !== 'string') {
        return res.status(400).json({ success: false, message: '缺少查询码' });
    }
    const sid = parseInt(id);
    if (!sid) return res.status(400).json({ success: false, message: '无效ID' });

    const token = queryToken.trim().toUpperCase();
    try {
        const sub = db.prepare('SELECT * FROM submissions WHERE id = ? AND query_token = ?').get(sid, token);
        if (!sub) return res.status(404).json({ success: false, message: '投稿不存在或查询码不匹配' });
        if (sub.status === 'approved') {
            return res.status(403).json({ success: false, message: '已通过的投稿不能修改' });
        }

        const attachments = db.prepare(
            'SELECT id, fileUrl, fileName, fileType, fileSize FROM submission_attachments WHERE submission_id = ?'
        ).all(sid);

        res.json({
            success: true,
            submission: {
                id: sub.id,
                title: sub.title,
                // ✅ 兜底修正
                content: fixContentUrls(sub.content || '', sub.id),
                submitter_name: sub.submitter_name,
                submitter_contact: sub.submitter_contact,
                status: sub.status,
                reject_reason: sub.reject_reason,
                created_at: sub.created_at,
                updated_at: sub.updated_at,
                query_token: sub.query_token,
                attachments
            }
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ==================== 12. 用查询码重新提交（无需 session） ====================
router.post('/api/submission/resubmit-by-token', turnstile.requireAction('submit'), (req, res) => {
    const { queryToken, id, title, content, submitter_name, submitter_contact, attachments } = req.body || {};
    if (!queryToken || typeof queryToken !== 'string') {
        return res.status(400).json({ success: false, message: '缺少查询码' });
    }
    const sid = parseInt(id);
    if (!sid) return res.status(400).json({ success: false, message: '无效ID' });

    const token = queryToken.trim().toUpperCase();

    if (!title || !String(title).trim()) return res.status(400).json({ success: false, message: '标题不能为空' });
    if (String(title).length > 200) return res.status(400).json({ success: false, message: '标题不能超过 200 字符' });
    const contentStr = typeof content === 'string' ? content : '';
    if (contentStr.length > 500 * 1024) return res.status(400).json({ success: false, message: '内容过长（最多 500KB）' });

    let sub;
    try {
        sub = db.prepare('SELECT * FROM submissions WHERE id = ? AND query_token = ?').get(sid, token);
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
    if (!sub) return res.status(404).json({ success: false, message: '投稿不存在或查询码不匹配' });
    if (sub.status === 'approved') return res.status(403).json({ success: false, message: '已通过的投稿不能修改' });

    try {
        const codeRec = db.prepare('SELECT * FROM submission_codes WHERE id = ?').get(sub.code_id);
        if (!codeRec) return res.status(403).json({ success: false, message: '投稿码已失效' });
        if (!codeRec.enabled) return res.status(403).json({ success: false, message: '投稿码已被禁用' });
        if (isExpired(codeRec.expires_at)) {
            return res.status(403).json({ success: false, message: '投稿码已过期' });
        }
    } catch (e) {
        return res.status(500).json({ success: false, message: e.message });
    }

    return performResubmit({
        sid, sub,
        title, content: contentStr,
        submitter_name, submitter_contact,
        attachments, req, res
    });
});

module.exports = router;