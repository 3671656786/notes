// utils/ip.js
// 统一客户端 IP 获取：同时兼容 Nginx 反向代理与直连场景
//
// 安全策略：
//   - 仅当直连对端是「本机/内网」(Nginx 与本服务同机或同内网) 时才采信转发头，
//     防止公网客户端伪造 X-Forwarded-For 绕过限流。
//   - 若 Nginx 在另一台公网机器上，可设置 TRUST_PROXY=1 强制采信转发头。
//   - 直连公网用户时忽略转发头，使用 socket 真实地址。

/** 规范化 IP：去掉 ::ffff: 前缀等 */
function normalizeIp(ip) {
    if (!ip || typeof ip !== 'string') return 'unknown';
    let s = ip.trim();
    if (s.toLowerCase().startsWith('::ffff:')) s = s.slice(7);
    // 去掉 IPv6  zone id，如 fe80::1%eth0
    const pct = s.indexOf('%');
    if (pct > -1) s = s.slice(0, pct);
    return s || 'unknown';
}

/** 判断是否为回环/内网地址（可信的代理来源） */
function isTrustedPeer(ip) {
    const s = normalizeIp(ip);
    if (s === 'unknown') return false;
    if (s === '::1' || s === '127.0.0.1' || s.startsWith('127.')) return true;
    // IPv4 私网
    if (/^10\./.test(s)) return true;
    if (/^192\.168\./.test(s)) return true;
    const m172 = /^172\.(\d+)\./.exec(s);
    if (m172 && +m172[1] >= 16 && +m172[1] <= 31) return true;
    // IPv6 链路本地 / 唯一本地
    if (/^fe[89ab][0-9a-f]:/i.test(s)) return true;
    if (/^fd[0-9a-f]{2}:/i.test(s)) return true;
    return false;
}

function socketIp(req) {
    return normalizeIp(
        (req.socket && req.socket.remoteAddress) ||
        (req.connection && req.connection.remoteAddress) ||
        ''
    );
}

/** 从转发头中取出客户端 IP（取最左侧，即原始客户端） */
function fromForwardedHeaders(req) {
    const xff = req.headers['x-forwarded-for'];
    if (xff) {
        const first = String(xff).split(',')[0].trim();
        if (first) return normalizeIp(first);
    }
    const realIp = req.headers['x-real-ip'];
    if (realIp) return normalizeIp(String(realIp).split(',')[0].trim());
    return null;
}

/** 获取客户端 IP —— 供访问统计、限流、投稿归属等统一使用 */
function getClientIp(req) {
    const peer = socketIp(req);
    const trustAny = String(process.env.TRUST_PROXY || '') === '1' ||
                     String(process.env.TRUST_PROXY || '').toLowerCase() === 'true';

    // Express 配置了 trust proxy 时，req.ip 已由框架按 hop 计算
    if (trustAny && req.ip && normalizeIp(req.ip) !== peer) {
        const viaReq = normalizeIp(req.ip);
        if (viaReq !== 'unknown') return viaReq;
    }

    const forwarded = fromForwardedHeaders(req);
    if (forwarded && (trustAny || isTrustedPeer(peer))) {
        return forwarded;
    }

    return peer === '' ? 'unknown' : peer;
}

/**
 * 判断是否为「真正的本地直连」（用于本地调试跳过人机验证）。
 *
 * 关键：香港服务器若用 Nginx 反代，Nginx -> Node 的 socket 也是 127.0.0.1，
 * 因此不能只看 socket，否则公网访客会被误判为本地而绕过验证。
 * 必须同时满足：
 *   1) socket 对端是回环地址（不可被请求头伪造）
 *   2) 没有任何转发头（有 XFF/X-Real-IP 即为代理转发的公网请求）
 *   3) Host 是 127.0.0.1 / localhost / ::1（本地浏览器直连特征）
 */
function isLocalDirect(req) {
    const peer = socketIp(req);
    const loopback = peer === '127.0.0.1' || peer === '::1' || peer.startsWith('127.');
    if (!loopback) return false;

    const headers = req.headers || {};
    if (headers['x-forwarded-for'] || headers['x-real-ip'] || headers['x-forwarded-host']) {
        return false; // 经代理转发，不视为本地直连
    }

    const rawHost = String(headers.host || '').toLowerCase();
    // IPv6 形如 [::1]:35525，普通形如 localhost:35525 / 127.0.0.1:35525
    let host;
    if (rawHost.startsWith('[')) {
        const end = rawHost.indexOf(']');
        host = end > -1 ? rawHost.slice(1, end) : '';
    } else {
        host = rawHost.split(':')[0];
    }
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '0:0:0:0:0:0:0:1';
}

module.exports = { getClientIp, normalizeIp, isTrustedPeer, isLocalDirect, socketIp };
