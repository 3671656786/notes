// middleware/auth.js
function isAdmin(req, res, next) {
    if (req.session && req.session.isAdmin) {
        return next();
    }
    res.status(401).json({ success: false, message: '需要管理员登录' });
}

// 可选登录：不强制要求登录
function optionalAdmin(req, res, next) {
    req.isAdmin = !!(req.session && req.session.isAdmin);
    next();
}

module.exports = { isAdmin, optionalAdmin };