// utils/time.js
// 统一时间处理工具
//
// 背景：项目里同时存在三种时间字符串格式，直接做字符串比较会出错：
//   1. SQLite datetime('now')        -> 'YYYY-MM-DD HH:MM:SS'   (UTC，空格分隔)
//   2. 前端 <input datetime-local>    -> 'YYYY-MM-DDTHH:mm'      (本地墙上时间，无时区)
//   3. JS Date.toISOString()          -> 'YYYY-MM-DDTHH:mm:ss.sssZ' (UTC，带 Z)
//
// server.js 固定 TZ=Asia/Shanghai，因此 (2) 表示北京时间。
// 若把 (2) 与 (3) 直接字符串比较，过期时间会整整偏差 8 小时。

/** 把任意支持的日期表示解析为时间戳(ms)；无法解析返回 NaN */
function toTimestamp(value) {
    if (value === null || value === undefined || value === '') return NaN;
    if (value instanceof Date) return value.getTime();
    if (typeof value === 'number') return value;
    // 无时区的字符串在 TZ=Asia/Shanghai 下按北京时间解析，带 Z/偏移的按绝对时间解析
    return Date.parse(String(value));
}

/**
 * expires_at 是否已过期；空值表示永不过期。
 * 非法值保守视为不过期，避免误锁合法用户（真正的校验在写入端完成）。
 */
function isExpired(expiresAt, now = Date.now()) {
    if (expiresAt === null || expiresAt === undefined || expiresAt === '') return false;
    const ts = toTimestamp(expiresAt);
    if (Number.isNaN(ts)) return false;
    return ts <= now;
}

/**
 * 生成与 SQLite datetime('now') 同格式、同语义(UTC) 的字符串。
 * 用于和 created_at / updated_at / reviewed_at 等列做正确的字符串比较。
 */
function toSqlUtc(date = new Date()) {
    return date.toISOString().replace('T', ' ').slice(0, 19);
}

module.exports = { toTimestamp, isExpired, toSqlUtc };
