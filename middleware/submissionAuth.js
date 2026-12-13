// middleware/submissionAuth.js
// 投稿会话鉴权中间件

function requireSubmissionAccess(req, res, next) {
    const access = req.session && req.session.submissionAccess;
    if (!access) {
        return res.status(401).json({ success: false, message: '请先验证投稿码', needCode: true });
    }
    if (access.expiresAt && Date.now() > access.expiresAt) {
        if (req.session) req.session.submissionAccess = null;
        return res.status(401).json({ success: false, message: '投稿会话已过期，请重新输入投稿码', needCode: true });
    }
    req.submissionAccess = access;
    next();
}

module.exports = { requireSubmissionAccess };