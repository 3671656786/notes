// utils/env.js
// 零依赖 .env 加载器
//
// 为什么需要它：
//   运维脚本（control.js / db-snapshot.js）要在「安装依赖之前」就能运行，
//   但 dotenv 属于依赖，未安装时会 require 失败。本模块优先用 dotenv，
//   缺失时用手写解析兜底，保证脚本在裸环境也能读取 .env。

const path = require('path');
const fs = require('fs');

function parseEnvFile(file) {
    if (!fs.existsSync(file)) return;
    let content = '';
    try { content = fs.readFileSync(file, 'utf8'); } catch (e) { return; }

    // 去掉 BOM
    if (content.charCodeAt(0) === 0xFEFF) content = content.slice(1);

    for (const line of content.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eq = trimmed.indexOf('=');
        if (eq === -1) continue;
        const key = trimmed.slice(0, eq).trim();
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

        let val = trimmed.slice(eq + 1).trim();
        // 去掉包裹引号
        if ((val.startsWith('"') && val.endsWith('"')) ||
            (val.startsWith("'") && val.endsWith("'"))) {
            val = val.slice(1, -1);
        }
        // 不覆盖已存在的环境变量（与 dotenv 默认行为一致）
        if (process.env[key] === undefined) process.env[key] = val;
    }
}

/**
 * 加载 .env（幂等，多次调用安全）
 * @param {string} [rootDir] 项目根目录，默认本文件上一级
 */
function loadEnv(rootDir) {
    const root = rootDir || path.resolve(__dirname, '..');
    // 优先用 dotenv（若已安装，行为最标准）；quiet 关闭 v17+ 的广告提示
    try {
        require('dotenv').config({ path: path.join(root, '.env'), quiet: true });
        return;
    } catch (e) {
        // dotenv 未安装：走零依赖兜底
    }
    parseEnvFile(path.join(root, '.env'));
}

module.exports = { loadEnv, parseEnvFile };
