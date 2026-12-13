// db/submissions-init.js
const db = require('./submissions-connection');

async function initSubmissionsDatabase() {
    await db._waitReady();

    // 注意：updated_at / query_token 的索引不能在下面这段 SQL 里建。
    // 旧库的 submissions 表存在但缺这两列时，CREATE TABLE 会被跳过，
    // 此时建索引会报 "no such column"，导致整个初始化失败。移到补列之后再建。
    db.exec(`
        CREATE TABLE IF NOT EXISTS submission_codes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            code TEXT UNIQUE NOT NULL,
            note TEXT,
            max_uses INTEGER DEFAULT 0,
            used_count INTEGER DEFAULT 0,
            expires_at DATETIME DEFAULT NULL,
            enabled INTEGER DEFAULT 1,
            created_at DATETIME DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_submission_codes_code ON submission_codes(code);

        CREATE TABLE IF NOT EXISTS submissions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            content TEXT,
            submitter_name TEXT,
            submitter_contact TEXT,
            submitter_ip TEXT,
            submitter_ua TEXT,
            code_id INTEGER,
            status TEXT DEFAULT 'pending',
            reject_reason TEXT,
            target_folder_id INTEGER,
            approved_note_id INTEGER,
            reviewed_at DATETIME DEFAULT NULL,
            reviewer TEXT,
            created_at DATETIME DEFAULT (datetime('now')),
            updated_at DATETIME DEFAULT (datetime('now')),
            query_token TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_submissions_status ON submissions(status);
        CREATE INDEX IF NOT EXISTS idx_submissions_code ON submissions(code_id);
        CREATE INDEX IF NOT EXISTS idx_submissions_created ON submissions(created_at);

        CREATE TABLE IF NOT EXISTS submission_attachments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            submission_id INTEGER NOT NULL,
            fileUrl TEXT NOT NULL,
            fileName TEXT NOT NULL,
            fileType TEXT,
            fileSize INTEGER,
            createdAt DATETIME DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_sub_att_submission ON submission_attachments(submission_id);
    `);

    // ===== 兼容旧库：添加缺失字段 =====
    try {
        const cols = db.prepare('PRAGMA table_info(submissions)').all();
        const colNames = cols.map(c => c.name);

        if (!colNames.includes('updated_at')) {
            console.log('🔧 检测到旧库缺少 updated_at 字段，正在添加...');
            db.exec('ALTER TABLE submissions ADD COLUMN updated_at DATETIME');
            db.exec('UPDATE submissions SET updated_at = created_at WHERE updated_at IS NULL');
            console.log('✅ updated_at 字段已添加');
        }

        if (!colNames.includes('query_token')) {
            console.log('🔧 检测到旧库缺少 query_token 字段，正在添加...');
            db.exec('ALTER TABLE submissions ADD COLUMN query_token TEXT');
            // 给旧数据生成查询码
            const oldRows = db.prepare('SELECT id FROM submissions WHERE query_token IS NULL').all();
            if (oldRows.length) {
                const updateStmt = db.prepare('UPDATE submissions SET query_token = ? WHERE id = ?');
                for (const row of oldRows) {
                    updateStmt.run(generateQueryToken(), row.id);
                }
                console.log(`✅ query_token 字段已添加，为 ${oldRows.length} 条历史投稿生成查询码`);
            } else {
                console.log('✅ query_token 字段已添加');
            }
        }
    } catch (e) {
        console.error('⚠️  检查字段失败:', e.message);
    }

    // ===== 索引（必须在补列之后，兼容旧库）=====
    try {
        db.exec('CREATE INDEX IF NOT EXISTS idx_submissions_updated ON submissions(updated_at)');
        db.exec('CREATE INDEX IF NOT EXISTS idx_submissions_query_token ON submissions(query_token)');
    } catch (e) {
        console.error('⚠️  创建索引失败:', e.message);
    }

    console.log('✅ 投稿数据库表结构初始化完成');
}

// ===== 查询码生成工具（供 init 和 routes 使用）=====
function generateQueryToken() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let s = '';
    for (let i = 0; i < 12; i++) {
        s += chars[Math.floor(Math.random() * chars.length)];
        if (i === 3 || i === 7) s += '-';
    }
    return s; // 格式：XXXX-XXXX-XXXX
}

module.exports = { initSubmissionsDatabase, generateQueryToken };