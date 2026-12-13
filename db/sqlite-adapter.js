// db/sqlite-adapter.js
// 数据库驱动适配层：优先使用 Node 内置 node:sqlite（零原生模块、无 ABI 问题），
// 老版本 Node（<22）无内置 SQLite 时自动回退 better-sqlite3。
//
// 为什么做这层：
//   better-sqlite3 是 .node 原生模块，Node 大版本升级后 ABI 变化即崩溃
//   （NODE_MODULE_VERSION 127 vs 147）。机器上多 Node 或迁移服务器时尤其容易踩。
//   Node 22.5+ 内置 node:sqlite 的 DatabaseSync，API 与 better-sqlite3 高度相近，
//   用它可彻底摆脱原生编译。
//
// 对外暴露与 better-sqlite3 一致的构造方式：new Database(path, options)
// 并补齐项目用到的 pragma() 方法。

let backend = 'node:sqlite';
let NativeDb;

try {
    const sqlite = require('node:sqlite');
    NativeDb = sqlite.DatabaseSync || sqlite.Database;
    if (!NativeDb) throw new Error('node:sqlite 无 DatabaseSync');
} catch (e) {
    // 回退到 better-sqlite3（Node < 22）
    backend = 'better-sqlite3';
    try {
        NativeDb = require('better-sqlite3');
    } catch (e2) {
        console.error('❌ 无可用 SQLite 驱动：node:sqlite 不可用，且 better-sqlite3 加载失败');
        console.error('   node:sqlite 需要 Node >= 22.5；请升级 Node 或安装 better-sqlite3');
        throw e2;
    }
}

console.log(`🗄️  SQLite 驱动: ${backend}`);

/** 把 node:sqlite 的 DatabaseSync 包装成 better-sqlite3 风格 */
function wrapNodeSqlite(db) {
    // pragma(sql, {simple}) —— 兼容 better-sqlite3 用法
    db.pragma = function (sql, opts) {
        const s = String(sql).trim();
        // 查询型 PRAGMA（无 = 号）返回值
        if (!/=/.test(s)) {
            try {
                const row = db.prepare('PRAGMA ' + s).get();
                if (opts && opts.simple) {
                    if (!row) return undefined;
                    return row[Object.keys(row)[0]];
                }
                return row ? [row] : [];
            } catch (e) { return undefined; }
        }
        // 设置型 PRAGMA（含 = 号），exec 即可
        try { db.exec('PRAGMA ' + s); } catch (e) {}
        return undefined;
    };
    return db;
}

class Database extends NativeDb {
    constructor(path, options) {
        // node:sqlite 的 DatabaseSync 用 { readOnly: true }，better-sqlite3 用 { readonly: true }
        // node:sqlite 要求 options 必须是对象（不能是 undefined），默认给 {}
        let nativeOpts = options || {};
        if (backend === 'node:sqlite' && options && options.readonly !== undefined) {
            nativeOpts = Object.assign({}, options, { readOnly: options.readonly });
            delete nativeOpts.readonly;
        }
        super(path, nativeOpts);
        if (backend === 'node:sqlite') wrapNodeSqlite(this);
    }

    /**
     * backup(destPath) —— 兼容 better-sqlite3 的 db.backup()。
     * node:sqlite 没有实例方法，用模块级 backup(db, path)（同步），
     * 这里返回 Promise 以兼容调用方的 await。
     */
    backup(destPath) {
        if (backend === 'node:sqlite') {
            const { backup } = require('node:sqlite');
            backup(this, destPath);
            return Promise.resolve();
        }
        return super.backup(destPath);
    }
}

module.exports = Database;
module.exports.backend = backend;
