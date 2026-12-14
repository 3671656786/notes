// db/session-store.js
// 持久化 Session Store（SQLite 独立库文件：sessions.db）
//
// 目的：
//   1. 管理员登录态、人机验证通过状态，**不随服务器重启 / 进程重启而丢失**
//   2. 与业务库（notes.db / submissions.db）分离，独立文件，互不影响
//   3. 零额外依赖：复用项目内的 SQLite 适配层（node:sqlite / better-sqlite3）
//
// 设计要点：
//   - 表：sessions(sid PRIMARY KEY, data TEXT, expires_at INTEGER)
//   - 过期时间取自 cookie.expires（express-session rolling 已按 30 分钟续期），
//     没有则用 ttlMs 兜底
//   - 定时清理过期行（unref，不阻塞进程退出）
//   - 所有回调都是异步风格，但底层是同步 SQLite（数据量小，延迟可忽略）

const path = require('path');
const fs = require('fs');
const session = require('express-session');
const Database = require('./sqlite-adapter');

class SQLiteSessionStore extends session.Store {
    constructor(options = {}) {
        super();
        this.ttlMs = options.ttlMs || 30 * 60 * 1000;
        this.dbPath = options.dbPath || path.join(__dirname, '..', 'sessions.db');

        // 独立数据库文件：目录不存在则创建
        try { fs.mkdirSync(path.dirname(this.dbPath), { recursive: true }); } catch (e) { /* ignore */ }

        this.db = new Database(this.dbPath);
        try { this.db.pragma('journal_mode = WAL'); } catch (e) { /* 某些驱动只读或初始化早期 */ }
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS sessions (
                sid        TEXT PRIMARY KEY,
                data       TEXT NOT NULL,
                expires_at INTEGER NOT NULL,
                created_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
        `);

        // 每小时清理一次过期会话（unref：不阻止进程退出）
        this._pruneTimer = setInterval(() => this.prune(), 60 * 60 * 1000);
        if (this._pruneTimer.unref) this._pruneTimer.unref();
        this.prune();

        // 启动自检：能读能写才说明会话可持久化（否则每次访问都会新建会话 → 反复要求验证）
        try {
            const probeSid = '__probe__' + Date.now();
            this.db.prepare('INSERT OR REPLACE INTO sessions (sid, data, expires_at, created_at) VALUES (?, ?, ?, ?)')
                .run(probeSid, JSON.stringify({ ok: 1 }), Date.now() + 60000, Date.now());
            const row = this.db.prepare('SELECT data FROM sessions WHERE sid = ?').get(probeSid);
            this.db.prepare('DELETE FROM sessions WHERE sid = ?').run(probeSid);
            if (!row) throw new Error('写入后读不到');
            console.log('💾 会话存储自检通过（读写正常）');
        } catch (e) {
            console.error('❌ 会话存储自检失败:', e.message);
            console.error('   后果：每次访问都会新建会话，导致反复要求人机验证。');
            console.error('   请检查 sessions.db 所在目录是否可写：', this.dbPath);
        }
    }

    /** 计算过期时间戳 */
    _expiresOf(sess) {
        const c = sess && sess.cookie;
        if (c && c.expires) {
            const t = new Date(c.expires).getTime();
            if (!isNaN(t)) return t;
        }
        return Date.now() + this.ttlMs;
    }

    get(sid, cb) {
        try {
            const row = this.db.prepare('SELECT data, expires_at FROM sessions WHERE sid = ?').get(sid);
            if (!row) return cb(null, null);
            if (Number(row.expires_at) <= Date.now()) {
                try { this.db.prepare('DELETE FROM sessions WHERE sid = ?').run(sid); } catch (e) {}
                return cb(null, null);
            }
            let sess = null;
            try { sess = JSON.parse(row.data); } catch (e) { return cb(null, null); }
            return cb(null, sess);
        } catch (e) {
            return cb(e);
        }
    }

    set(sid, sess, cb) {
        try {
            const now = Date.now();
            this.db.prepare(`
                INSERT INTO sessions (sid, data, expires_at, created_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(sid) DO UPDATE SET
                    data = excluded.data,
                    expires_at = excluded.expires_at
            `).run(sid, JSON.stringify(sess), this._expiresOf(sess), now);
            return cb && cb(null);
        } catch (e) {
            return cb && cb(e);
        }
    }

    touch(sid, sess, cb) {
        try {
            this.db.prepare('UPDATE sessions SET expires_at = ? WHERE sid = ?')
                .run(this._expiresOf(sess), sid);
            return cb && cb(null);
        } catch (e) {
            return cb && cb(e);
        }
    }

    destroy(sid, cb) {
        try {
            this.db.prepare('DELETE FROM sessions WHERE sid = ?').run(sid);
            return cb && cb(null);
        } catch (e) {
            return cb && cb(e);
        }
    }

    /** 清理过期会话；返回删除条数 */
    prune() {
        try {
            const r = this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
            return r && typeof r.changes === 'number' ? r.changes : 0;
        } catch (e) {
            return 0;
        }
    }

    length(cb) {
        try {
            const row = this.db.prepare('SELECT COUNT(*) AS c FROM sessions').get();
            return cb(null, (row && row.c) || 0);
        } catch (e) {
            return cb(e);
        }
    }

    clear(cb) {
        try {
            this.db.prepare('DELETE FROM sessions').run();
            return cb && cb(null);
        } catch (e) {
            return cb && cb(e);
        }
    }

    all(cb) {
        try {
            const rows = this.db.prepare('SELECT sid, data FROM sessions').all();
            const out = {};
            for (const r of rows) {
                try { out[r.sid] = JSON.parse(r.data); } catch (e) {}
            }
            return cb(null, out);
        } catch (e) {
            return cb(e);
        }
    }

    close() {
        try { clearInterval(this._pruneTimer); } catch (e) {}
        try { this.db.close(); } catch (e) {}
    }
}

module.exports = SQLiteSessionStore;
module.exports.SQLiteSessionStore = SQLiteSessionStore;
