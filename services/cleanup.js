// services/cleanup.js
const fs = require('fs');
const path = require('path');
const db = require('../db/connection');

const UPLOADS_DIR = process.env.UPLOADS_NOTES_DIR
    ? path.resolve(process.env.UPLOADS_NOTES_DIR)
    : path.join(__dirname, '../uploads/notes_files');

// 宽限期：修改时间距今 < 6h 的文件不删（可能是刚上传还没保存到笔记的）
const GRACE_PERIOD_MS = 6 * 60 * 60 * 1000;
// 定时执行间隔：6 小时
const INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * 从 fileUrl 中提取文件名
 * 支持: /uploads/notes_files/xxx.jpg | notes_files/xxx.jpg | xxx.jpg
 */
function extractFilename(fileUrl) {
    if (!fileUrl || typeof fileUrl !== 'string') return null;
    let rel = fileUrl.replace(/^\/+/, '').replace(/\\/g, '/');
    if (rel.startsWith('uploads/notes_files/')) rel = rel.substring('uploads/notes_files/'.length);
    else if (rel.startsWith('notes_files/')) rel = rel.substring('notes_files/'.length);
    const parts = rel.split('/').filter(Boolean);
    return parts.length ? parts[parts.length - 1] : null;
}

/**
 * 执行一次清理
 * @returns {Promise<{checked:number, deleted:number, skipped:number, errors:string[]}>}
 */
async function cleanupOrphans() {
    const result = { checked: 0, deleted: 0, skipped: 0, errors: [] };
    try {
        if (!fs.existsSync(UPLOADS_DIR)) return result;

        // 1) 收集数据库中所有被引用的文件名
        const rows = db.prepare('SELECT fileUrl FROM note_attachments').all();
        const referenced = new Set();
        for (const r of rows) {
            const name = extractFilename(r.fileUrl);
            if (name) referenced.add(name);
        }

        // 2) 扫描磁盘
        let files;
        try { files = fs.readdirSync(UPLOADS_DIR); }
        catch (e) { result.errors.push('readdir failed: ' + e.message); return result; }

        const now = Date.now();

        for (const name of files) {
            result.checked++;

            // 被引用 → 跳过
            if (referenced.has(name)) continue;

            const filePath = path.join(UPLOADS_DIR, name);

            let stat;
            try { stat = fs.statSync(filePath); }
            catch (e) { continue; }

            if (!stat.isFile()) continue;

            // 宽限期 → 跳过
            if (now - stat.mtimeMs < GRACE_PERIOD_MS) {
                result.skipped++;
                continue;
            }

            // 删除
            try {
                fs.unlinkSync(filePath);
                result.deleted++;
                console.log(`🗑️  清理孤儿附件: ${name} (${(stat.size / 1024).toFixed(1)} KB)`);
            } catch (e) {
                result.errors.push(`${name}: ${e.message}`);
                console.error(`❌ 删除失败 ${name}:`, e.message);
            }
        }
    } catch (e) {
        result.errors.push('cleanup error: ' + e.message);
        console.error('❌ 清理任务出错:', e);
    }
    return result;
}

let timer = null;
let initialTimer = null;

/**
 * 启动定时清理任务
 * - 启动 60 秒后跑一次
 * - 之后每 6 小时跑一次
 */
function startCleanupTask() {
    initialTimer = setTimeout(async () => {
        console.log('🧹 首次扫描孤儿附件...');
        const r = await cleanupOrphans();
        console.log(`🧹 完成: 检查 ${r.checked} 个文件, 删除 ${r.deleted} 个, 跳过 ${r.skipped} 个 (宽限期内)`);
    }, 60 * 1000);
    initialTimer.unref();

    timer = setInterval(async () => {
        console.log('🧹 定时清理孤儿附件...');
        const r = await cleanupOrphans();
        console.log(`🧹 完成: 检查 ${r.checked} 个文件, 删除 ${r.deleted} 个, 跳过 ${r.skipped} 个`);
    }, INTERVAL_MS);
    timer.unref();

    console.log(`🧹 孤儿附件清理任务已启动 (宽限期 ${GRACE_PERIOD_MS / 3600000}h, 间隔 ${INTERVAL_MS / 3600000}h)`);
}

function stopCleanupTask() {
    if (timer) { clearInterval(timer); timer = null; }
    if (initialTimer) { clearTimeout(initialTimer); initialTimer = null; }
}

module.exports = {
    cleanupOrphans,
    startCleanupTask,
    stopCleanupTask,
    UPLOADS_DIR,
    GRACE_PERIOD_MS,
};