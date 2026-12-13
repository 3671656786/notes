// 内部探测脚本：被 find-node.js 调用，判断当前 node 能否使用 SQLite 驱动
// 走适配层（优先内置 node:sqlite），绝大多数 Node 都可直接用，无需切换 node。
const path = require('path');
try {
    const Database = require(path.join(__dirname, '..', 'db', 'sqlite-adapter'));
    const db = new Database(':memory:');
    db.close();
    process.stdout.write('OK');
} catch (e) {
    process.stdout.write('FAIL');
}
