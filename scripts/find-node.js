// scripts/find-node.js
// 自动探测「能加载 better-sqlite3 的 Node 运行时」。
//
// 背景：原生模块 .node 按 Node ABI 编译，换 Node 大版本就失效。
// 本机常存在多个 Node（如 v22 与 v26 尝鲜版），双击脚本可能选中不兼容的那个，
// 报 NODE_MODULE_VERSION 127/147 不匹配。迁移到服务器后 Node 版本同样未知。
//
// 策略：依次候选当前 node、同机其它 node，实际 require 测试，
// 输出第一个可用的 node 绝对路径；找不到则输出当前 node（让上层给出清晰错误）。
// 纯只读探测，不修改任何文件。

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
// 用独立探测脚本文件，避免 -e 内联代码在不同 shell/Node 下的转义差异
const PROBE_FILE = path.join(__dirname, '_node-probe.js');

/** 用某个 node 探测是否能加载原生模块 */
function canLoad(nodeBin) {
    try {
        const r = spawnSync(nodeBin, [PROBE_FILE], {
            cwd: ROOT, encoding: 'utf8', timeout: 8000,
            env: Object.assign({}, process.env, { TZ: 'Asia/Shanghai' })
        });
        return r.status === 0 && (r.stdout || '').trim() === 'OK';
    } catch (e) {
        return false;
    }
}

/** 收集候选 node 路径（去重） */
function candidates() {
    const out = [];
    const add = p => { if (p && fs.existsSync(p) && !out.includes(p)) out.push(p); };

    add(process.execPath); // 当前 node 优先

    // PATH 中所有 node/node.exe
    const isWin = process.platform === 'win32';
    const name = isWin ? 'node.exe' : 'node';
    for (const dir of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
        add(path.join(dir, name));
    }
    // Windows 常见安装位置兜底
    if (isWin) {
        const pf = [process.env['ProgramFiles'], process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
            .filter(Boolean);
        for (const base of pf) {
            add(path.join(base, 'node.exe'));
            add(path.join(base, 'nodejs', 'node.exe'));
        }
    }
    return out;
}

const list = candidates();
let chosen = process.execPath; // 默认回退当前 node
for (const bin of list) {
    if (canLoad(bin)) { chosen = bin; break; }
}

// 只输出路径，供 bat/sh/control.js 捕获
process.stdout.write(chosen);
