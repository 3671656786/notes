// 内部脚本：在指定 node 下执行依赖检查（由 control.js 用兼容 node 拉起）
const { ensureDependencies } = require('../utils/bootstrap');
const ok = ensureDependencies();
process.exit(ok ? 0 : 1);
