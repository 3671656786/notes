#!/usr/bin/env node
// maintenance.js
// 维护模式开关脚本（独立运行，不依赖服务端）

const fs = require('fs');
const path = require('path');

const STATE_FILE = process.env.MAINTENANCE_FILE
    ? path.resolve(process.env.MAINTENANCE_FILE)
    : path.join(__dirname, 'maintenance.json');

// ==================== 工具 ====================
function readState() {
    try {
        if (!fs.existsSync(STATE_FILE)) return { enabled: false };
        const raw = fs.readFileSync(STATE_FILE, 'utf8');
        if (!raw.trim()) return { enabled: false };
        return JSON.parse(raw);
    } catch (e) {
        return { enabled: false };
    }
}

function writeState(obj) {
    fs.writeFileSync(STATE_FILE, JSON.stringify(obj, null, 2), 'utf8');
}

function formatTime(iso) {
    if (!iso) return '-';
    try {
        const d = new Date(iso);
        const pad = n => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    } catch (e) { return iso; }
}

function printHelp() {
    console.log('');
    console.log('🔧 随心云笔记 - 维护模式开关');
    console.log('');
    console.log('用法:');
    console.log('  node maintenance.js on [消息]     开启维护模式');
    console.log('  node maintenance.js off           关闭维护模式');
    console.log('  node maintenance.js status        查看当前状态');
    console.log('  node maintenance.js help          显示帮助');
    console.log('');
    console.log('示例:');
    console.log('  node maintenance.js on');
    console.log('  node maintenance.js on "系统升级中，预计 30 分钟"');
    console.log('  node maintenance.js off');
    console.log('');
    console.log('说明:');
    console.log('  - 状态文件: ' + STATE_FILE);
    console.log('  - 修改后服务端会自动感知，无需重启');
    console.log('  - 维护期间所有访问都会看到维护页面');
    console.log('  - 可通过环境变量 MAINTENANCE_FILE 自定义状态文件路径');
    console.log('');
}

// ==================== 命令实现 ====================
function cmdOn(message) {
    const state = {
        enabled: true,
        message: message || '',
        startedAt: new Date().toISOString(),
        startedBy: 'cli'
    };
    writeState(state);
    console.log('');
    console.log('✅ 已开启维护模式');
    console.log('');
    console.log('  状态: 已启用');
    if (message) {
        console.log('  消息: ' + message);
    } else {
        console.log('  消息: （使用默认消息）');
    }
    console.log('  时间: ' + formatTime(state.startedAt));
    console.log('');
    console.log('  ⚠️  网站现在处于维护状态，所有访问将看到维护页面。');
    console.log('  💡  完成后执行 "node maintenance.js off" 关闭维护。');
    console.log('');
}

function cmdOff() {
    const prev = readState();
    const state = {
        enabled: false,
        message: '',
        startedAt: null,
        startedBy: null,
        endedAt: new Date().toISOString()
    };
    writeState(state);
    console.log('');
    console.log('✅ 已关闭维护模式');
    console.log('');
    console.log('  状态: 已停用');
    if (prev && prev.startedAt) {
        console.log('  上次开启: ' + formatTime(prev.startedAt));
        const duration = Math.round((Date.now() - new Date(prev.startedAt).getTime()) / 1000);
        if (duration < 60) {
            console.log('  持续时间: ' + duration + ' 秒');
        } else if (duration < 3600) {
            console.log('  持续时间: ' + Math.round(duration / 60) + ' 分钟');
        } else {
            console.log('  持续时间: ' + (duration / 3600).toFixed(1) + ' 小时');
        }
    }
    console.log('');
    console.log('  ✅ 网站已恢复正常，所有用户可正常访问。');
    console.log('');
}

function cmdStatus() {
    const state = readState();
    console.log('');
    console.log('📋 维护模式状态');
    console.log('');
    console.log('  状态: ' + (state.enabled ? '🔴 已启用（维护中）' : '🟢 已停用（正常运行）'));
    if (state.enabled) {
        if (state.message) console.log('  消息: ' + state.message);
        if (state.startedAt) console.log('  开启时间: ' + formatTime(state.startedAt));
        if (state.startedBy) console.log('  操作来源: ' + state.startedBy);
        if (state.startedAt) {
            const duration = Math.round((Date.now() - new Date(state.startedAt).getTime()) / 1000);
            if (duration < 60) console.log('  已持续: ' + duration + ' 秒');
            else if (duration < 3600) console.log('  已持续: ' + Math.round(duration / 60) + ' 分钟');
            else console.log('  已持续: ' + (duration / 3600).toFixed(1) + ' 小时');
        }
    }
    console.log('');
    console.log('  状态文件: ' + STATE_FILE);
    console.log('  文件存在: ' + (fs.existsSync(STATE_FILE) ? '是' : '否'));
    console.log('');
}

// ==================== 主入口 ====================
function main() {
    const args = process.argv.slice(2);
    const cmd = (args[0] || 'help').toLowerCase();

    switch (cmd) {
        case 'on':
        case 'start':
        case 'enable':
            cmdOn(args.slice(1).join(' '));
            break;
        case 'off':
        case 'stop':
        case 'disable':
            cmdOff();
            break;
        case 'status':
        case 'state':
        case 'st':
            cmdStatus();
            break;
        case 'help':
        case '-h':
        case '--help':
        default:
            printHelp();
            break;
    }
}

main();