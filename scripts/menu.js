// scripts/menu.js
// 中文菜单渲染器：由 onekey.bat（纯 ASCII 控制逻辑）调用。
// 中文由 Node 以 UTF-8 输出，bat 里 chcp 65001 后即可正确显示，
// 从根本上规避「bat 文件 UTF-8 中文被 cmd 按 GBK 解析成乱码」的问题。
// 注：Windows cmd 对 ANSI 颜色支持不稳，这里只用排版美化，不输出颜色控制符。

const net = require('net');

let VERSION = 'unknown';
try { VERSION = require('../package.json').version || 'unknown'; } catch (e) {}

// 快速探测 35525 是否在监听（不阻塞，220ms 超时）
function probe(port) {
    return new Promise((resolve) => {
        const s = net.connect({ host: '127.0.0.1', port });
        const done = (v) => { try { s.destroy(); } catch (e) { /* ignore */ } resolve(v); };
        s.setTimeout(220);
        s.once('connect', () => done(true));
        s.once('timeout', () => done(false));
        s.once('error', () => done(false));
    });
}

// 中文按 2 列宽计算，保证对齐
function width(str) {
    let w = 0;
    for (const ch of str) w += /[\u4e00-\u9fa5\u3000-\u303f\uff00-\uffef]/.test(ch) ? 2 : 1;
    return w;
}
function padRight(str, total) {
    return str + ' '.repeat(Math.max(0, total - width(str)));
}

const W = 52;
const line = (ch) => '  ' + ch.repeat(W);

function group(title) {
    const head = `── ${title} `;
    return '  ' + head + '─'.repeat(Math.max(0, W - width(head)));
}
function item(n, text, desc) {
    const left = `  ${String(n).padStart(2, ' ')}.  `;
    return left + (desc ? padRight(text, 18) + desc : text);
}

async function main() {
    const up = await probe(35525);
    const out = [];
    out.push('');
    out.push(line('═'));
    out.push(`   随心云笔记 · 一键运维`);
    out.push(`   版本 v${VERSION}    状态：${up ? '● 运行中' : '○ 已停止'}`);
    out.push(line('═'));
    out.push('');
    out.push(group('服务控制'));
    out.push(item(1, '启动服务', '自动安装依赖'));
    out.push(item(2, '停止服务', ''));
    out.push(item(3, '重启服务', ''));
    out.push(item(4, '查看状态', '含版本与 WAL 检查'));
    out.push('');
    out.push(group('数据与依赖'));
    out.push(item(5, '检查 / 安装依赖', ''));
    out.push(item(6, '备份数据库', '导出快照'));
    out.push(item(7, '恢复数据库', '从快照'));
    out.push('');
    out.push(group('站点维护'));
    out.push(item(8, '开启维护模式', ''));
    out.push(item(9, '关闭维护模式', ''));
    out.push('');
    out.push(group('代码更新'));
    out.push(item(10, '在线更新', '从 GitHub 拉取，不动数据'));
    out.push(item(11, '补全缺失文件', '不覆盖已有'));
    out.push(item(12, '回滚更新', ''));
    out.push('');
    out.push(group('退出'));
    out.push(item(0, '退出', ''));
    out.push('');
    out.push('  端口 35525 主站 · 35530 投稿站');
    out.push(line('─'));
    out.push('');

    process.stdout.write(out.join('\n') + '\n');
}

main();
