// services/submissionCleanup.js
// 定时清理：
// 1. 超期拒绝的投稿（默认 30 天）
// 2. 长时间未修改的待审投稿（默认 7 天）
// 3. 投稿目录下的孤立临时目录（tmp-* 且超过 24 小时）

const path = require('path');
const fs = require('fs');
const subDb = require('../db/submissions-connection');
const { toSqlUtc } = require('../utils/time');

const UPLOADS_SUBMISSIONS_DIR = process.env.UPLOADS_SUBMISSIONS_DIR
    ? path.resolve(process.env.UPLOADS_SUBMISSIONS_DIR)
    : path.join(__dirname, '../uploads/submissions');

const CLEANUP_DAYS = parseInt(process.env.SUBMISSION_CLEANUP_DAYS) || 30;
const PENDING_EXPIRE_DAYS = parseInt(process.env.SUBMISSION_PENDING_EXPIRE_DAYS) || 7;
const INTERVAL_MS = 6 * 60 * 60 * 1000;

function deleteSubmissionRowAndFiles(id) {
    try {
        subDb.exec('BEGIN');
        subDb.prepare('DELETE FROM submission_attachments WHERE submission_id = ?').run(id);
        subDb.prepare('DELETE FROM submissions WHERE id = ?').run(id);
        subDb.exec('COMMIT');

        const dir = path.join(UPLOADS_SUBMISSIONS_DIR, String(id));
        if (fs.existsSync(dir)) {
            try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
        }
        return true;
    } catch (e) {
        try { subDb.exec('ROLLBACK'); } catch (e2) {}
        console.error(`[投稿清理] 删除投稿 #${id} 失败:`, e.message);
        return false;
    }
}

function cleanExpiredRejected() {
    // reviewed_at 为 SQLite datetime('now') 写入的 UTC 空格格式，cutoff 必须同格式
    const cutoff = toSqlUtc(new Date(Date.now() - CLEANUP_DAYS * 24 * 60 * 60 * 1000));
    let deleted = 0;
    try {
        const rows = subDb.prepare(`
            SELECT id FROM submissions
            WHERE status = 'rejected' AND reviewed_at IS NOT NULL AND reviewed_at < ?
        `).all(cutoff);
        for (const row of rows) {
            if (deleteSubmissionRowAndFiles(row.id)) deleted++;
        }
    } catch (err) {
        console.error('[投稿清理] 清理超期拒绝失败:', err.message);
    }
    return deleted;
}

function cleanStalePending() {
    // updated_at 为 SQLite datetime('now') 写入的 UTC 空格格式，cutoff 必须同格式
    const cutoff = toSqlUtc(new Date(Date.now() - PENDING_EXPIRE_DAYS * 24 * 60 * 60 * 1000));
    let deleted = 0;
    try {
        const rows = subDb.prepare(`
            SELECT id, title, updated_at FROM submissions
            WHERE status = 'pending' AND updated_at < ?
        `).all(cutoff);
        for (const row of rows) {
            console.log(`🗑️  清理超期待审投稿 #${row.id}「${row.title}」(最后修改 ${row.updated_at})`);
            if (deleteSubmissionRowAndFiles(row.id)) deleted++;
        }
    } catch (err) {
        console.error('[投稿清理] 清理超期待审失败:', err.message);
    }
    return deleted;
}

function cleanOrphanTempDirs() {
    if (!fs.existsSync(UPLOADS_SUBMISSIONS_DIR)) return 0;
    let deleted = 0;
    try {
        const entries = fs.readdirSync(UPLOADS_SUBMISSIONS_DIR);
        const now = Date.now();
        const TTL = 24 * 60 * 60 * 1000;
        for (const name of entries) {
            if (!name.startsWith('tmp-')) continue;
            const full = path.join(UPLOADS_SUBMISSIONS_DIR, name);
            try {
                const stat = fs.statSync(full);
                if (!stat.isDirectory()) continue;
                if (now - stat.mtimeMs < TTL) continue;
                fs.rmSync(full, { recursive: true, force: true });
                deleted++;
            } catch (e) {}
        }
    } catch (err) {
        console.error('[投稿清理] 清理临时目录失败:', err.message);
    }
    return deleted;
}

function cleanMissingSubmissionDirs() {
    if (!fs.existsSync(UPLOADS_SUBMISSIONS_DIR)) return 0;
    let deleted = 0;
    try {
        const entries = fs.readdirSync(UPLOADS_SUBMISSIONS_DIR);
        for (const name of entries) {
            if (name.startsWith('tmp-')) continue;
            const id = parseInt(name);
            if (isNaN(id)) continue;
            const exists = subDb.prepare('SELECT id FROM submissions WHERE id = ?').get(id);
            if (!exists) {
                const full = path.join(UPLOADS_SUBMISSIONS_DIR, name);
                try {
                    fs.rmSync(full, { recursive: true, force: true });
                    deleted++;
                } catch (e) {}
            }
        }
    } catch (err) {
        console.error('[投稿清理] 清理孤立目录失败:', err.message);
    }
    return deleted;
}

let timer = null;
let initialTimer = null;

function startSubmissionCleanup() {
    initialTimer = setTimeout(() => {
        console.log('🧹 投稿清理任务首次执行...');
        const a = cleanExpiredRejected();
        const b = cleanStalePending();
        const c = cleanOrphanTempDirs();
        const d = cleanMissingSubmissionDirs();
        console.log(`🧹 投稿清理完成: 超期拒绝 ${a} 条, 超期待审 ${b} 条, 临时目录 ${c} 个, 孤立目录 ${d} 个`);
    }, 60 * 1000);
    initialTimer.unref();

    timer = setInterval(() => {
        const a = cleanExpiredRejected();
        const b = cleanStalePending();
        const c = cleanOrphanTempDirs();
        const d = cleanMissingSubmissionDirs();
        if (a + b + c + d > 0) {
            console.log(`🧹 投稿清理: 超期拒绝 ${a}, 超期待审 ${b}, 临时目录 ${c}, 孤立目录 ${d}`);
        }
    }, INTERVAL_MS);
    timer.unref();

    console.log(`🧹 投稿清理任务已启动 (拒绝保留 ${CLEANUP_DAYS} 天, 待审过期 ${PENDING_EXPIRE_DAYS} 天, 间隔 6h)`);
}

function stopSubmissionCleanup() {
    if (timer) { clearInterval(timer); timer = null; }
    if (initialTimer) { clearTimeout(initialTimer); initialTimer = null; }
}

module.exports = { startSubmissionCleanup, stopSubmissionCleanup };