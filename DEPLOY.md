# 随心云笔记 · Linux 部署指南

本文面向 Ubuntu/Debian 服务器，涵盖从零部署到 pm2 守护、域名解析、人机验证、在线更新的完整流程。

---

## 目录

1. [环境准备](#1-环境准备)
2. [下载代码（自动脚本一键安装）](#2-下载代码自动脚本一键安装)
3. [配置环境变量](#3-配置环境变量)
4. [一键脚本运维](#4-一键脚本运维)
5. [pm2 守护进程（推荐）](#5-pm2-守护进程推荐)
6. [Nginx 反代与 HTTPS](#6-nginx-反代与-https)
7. [域名与 Cloudflare 人机验证](#7-域名与-cloudflare-人机验证)
8. [在线更新与回滚](#8-在线更新与回滚)
9. [数据备份与恢复](#9-数据备份与恢复)
10. [常见问题排查](#10-常见问题排查)

---

## 1. 环境准备

```bash
# 更新系统
sudo apt update && sudo apt upgrade -y

# 安装基础工具
sudo apt install -y curl wget git unzip build-essential python3

# 安装 Node.js 22 LTS（内置 node:sqlite，无需编译 better-sqlite3）
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs

# 验证版本（需 >= 22.5）
node -v
npm -v
```

> **为什么选 Node 22.5+？** 项目优先使用 Node 内置的 `node:sqlite` 驱动，零原生模块、零 ABI 问题。老版本会回退到 `better-sqlite3`（需要编译），不推荐。

---

## 2. 下载代码（自动脚本一键安装）

### 方式 0：一行命令全自动（最简）

```bash
# 默认安装到 /opt/suixin-notes
curl -fsSL https://raw.githubusercontent.com/3671656786/notes/main/install.sh | sudo bash

# 自定义目录
curl -fsSL https://raw.githubusercontent.com/3671656786/notes/main/install.sh | sudo bash -s -- /opt/my-notes

# 私有仓库 / 解除 60次限制
GITHUB_TOKEN=ghp_xxx sudo -E bash -c 'curl -fsSL https://raw.githubusercontent.com/3671656786/notes/main/install.sh | bash'
```

脚本自动完成：检查 git/Node → 克隆或更新代码 → 生成 `.env`（不覆盖）→ 安装依赖 → 输出启动提示。**重复运行安全**：检测到已有仓库走更新，`--hard reset` 到远程版本但保留 `.env`、`*.db`、`uploads/` 等数据。

Windows 对应脚本 `install.bat`（双击即可，纯英文提示避免编码问题）。

### 方式 A：从 GitHub 克隆（推荐）

```bash
# 克隆到 /opt 目录
sudo git clone https://github.com/3671656786/notes.git /opt/suixin-notes
cd /opt/suixin-notes

# 安装依赖（生产环境）
npm install --omit=dev
```

### 方式 B：配置 GitHub Token 后克隆（私有仓库）

如果仓库是私有的，或想解除 GitHub 匿名访问 **60 次/小时**的限制，用 Token 认证。Token 统一放在 `.env` 的 `GITHUB_TOKEN`：

```bash
cd /opt
sudo git clone https://github.com/3671656786/notes.git suixin-notes
cd suixin-notes

# 生成 .env 并填入 Token
sudo cp .env.example .env
sudo nano .env
# 设置: GITHUB_TOKEN=ghp_你的Token

npm install --omit=dev
```

> Token 在 [GitHub Settings → Tokens](https://github.com/settings/tokens) 生成，需勾选 `repo` 权限。填入 `.env` 后，在线更新会自动读取，**不再需要任何外部密钥文件**——换机器只需复制 `.env`。

### 一键安装脚本

项目提供 `onekey.sh` 一键运维菜单，包含依赖安装、启停、备份、更新等：

```bash
cd /opt/suixin-notes
chmod +x onekey.sh
./onekey.sh
```

菜单如下：

```
  ============================================
     随心云笔记  -  一键运维
  ============================================
    1. 启动服务（自动检查依赖）
    2. 停止服务
    3. 重启服务
    4. 查看状态
    5. 检查 / 安装依赖
    6. 备份数据库（导出快照）
    7. 恢复数据库（从快照）
    8. 开启维护模式
    9. 关闭维护模式
   10. 在线更新代码（从 GitHub 拉取，不覆盖数据）
   11. 回滚更新
    0. 退出
```

> 若从 GitHub 直接克隆后没有 `onekey.sh`（被 .gitignore 排除的本地脚本），可手动执行等价命令，见第 4、5 节。

---

## 3. 配置环境变量

```bash
cd /opt/suixin-notes
sudo cp .env.example .env
sudo nano .env
```

**必须修改的项**：

```ini
PORT=35525
SUBMIT_PORT=35530
ADMIN_USERNAME=admin
ADMIN_PASSWORD=你的强密码
SESSION_SECRET=一个足够长的随机字符串   # 生成: openssl rand -hex 32
TRUST_PROXY=                            # 同机 Nginx 留空；经 Cloudflare CDN 设为 1
```

Turnstile 人机验证（第 7 节详述）：

```ini
TURNSTILE_SITE_KEY=你的SiteKey
TURNSTILE_SECRET_KEY=你的SecretKey
TURNSTILE_REGION=global
TURNSTILE_SKIP_LOCAL=1
```

> `.env` 已被 `.gitignore` 排除，不会被提交到仓库。

---

## 4. 一键脚本运维

### 注册为系统命令（推荐，SSH 里随处可用）

```bash
cd /opt/suixin-notes
sudo bash scripts/register-cli.sh /opt/suixin-notes
```

注册后可在**任意目录**直接调用：

```bash
suixin                 # 一键运维菜单
suixin status          # 状态（含版本号；被 pm2 托管时显示 [online] PID 重启次数）
suixin start|stop|restart  # 自动识别 pm2：托管中走 pm2，否则按端口管理
suixin version         # 查看版本
suixin update --restart  # 在线更新并重启
suixin check           # 检查是否有新版本
suixin fill            # 补全缺失代码
suixin rollback        # 回滚
suixin logs            # 实时日志
suixin ts              # Turnstile 密钥自检（判断 Secret 是否有效）
suixin maint-on "消息" # 开启维护
suixin help            # 全部命令
```

> **pm2 识别**：只要该应用被 pm2 托管（online 或 stopped），`suixin start/stop/restart`
> 都会走 `pm2 start/stop/restart`，不会另起前台进程抢端口；未托管时退回按端口启停。

> 一键安装脚本（`install.sh`，root 运行时）会自动完成注册；已装好的环境手动跑上面这条即可。

### 直接调用脚本

```bash
# 前台启动（调试用，Ctrl+C 停止）
node scripts/control.js start

# 后台/守护启动请用 pm2（第 5 节）

# 其他命令
node scripts/control.js status      # 查看双站状态
node scripts/control.js stop        # 停止
node scripts/control.js restart     # 重启
node scripts/control.js deps        # 检查/安装依赖
node scripts/control.js backup      # 数据库快照
node scripts/control.js maint-on "数据库维护"   # 维护模式
node scripts/control.js maint-off              # 关闭维护
```

`status` 会同时显示两个站点：

```
✅ 主站运行中（端口 35525，PID 12345）
✅ 投稿站运行中（端口 35530，PID 12345）
```

---

## 5. pm2 守护进程（推荐）

pm2 提供进程守护、开机自启、日志管理、崩溃自动重启。**生产环境强烈推荐**。

### 安装 pm2

```bash
sudo npm install -g pm2
```

### 启动

```bash
cd /opt/suixin-notes

# 用项目自带的 ecosystem.config.js 启动
pm2 start ecosystem.config.js

# 查看状态
pm2 list
```

正常输出：

```
│ id │ name         │ mode │ status │ ↺ │ uptime │
│ 0  │ suixin-notes │ fork │ online │ 0 │ 5m     │
```

> **为什么入口是 `server-pm2.js`？** ecosystem.config.js 里配置的 script 是 `server-pm2.js`，它是 pm2 专用入口——无条件拉起服务、依赖预检快速失败、并带 Node ABI 自适配（即使 pm2 用错 Node 版本也能自动切换到兼容版本）。不要改成 `utils/bootstrap.js`，那个在 pm2 fork 模式下会因 `require.main` 判断失效而不启动。

### 常用 pm2 命令

```bash
pm2 list                       # 查看所有进程
pm2 status                     # 同上
pm2 describe suixin-notes      # 查看详细信息
pm2 logs suixin-notes          # 实时日志
pm2 logs suixin-notes --lines 100 --nostream   # 查看最近100行
pm2 restart suixin-notes       # 重启
pm2 reload suixin-notes        # 平滑重载
pm2 stop suixin-notes          # 停止
pm2 delete suixin-notes        # 删除进程
pm2 monit                      # 实时监控面板（CPU/内存）
pm2 flush                      # 清空日志
```

### 开机自启

```bash
# 生成 systemd 自启配置（按提示执行输出的命令）
pm2 startup

# 保存当前进程列表，重启后自动恢复
pm2 save
```

重启服务器后验证：

```bash
pm2 list                       # suixin-notes 应自动 online
```

### 日志位置

项目日志配置在 `ecosystem.config.js`：

```bash
tail -f logs/pm2-out.log       # 标准输出
tail -f logs/pm2-error.log     # 错误输出
```

**自定义日志目录**（如宝塔面板 `/www/wwwlogs/pm2/`）——用环境变量，不要手改配置文件：

```bash
PM2_LOG_DIR=/www/wwwlogs/pm2/云笔记 pm2 start ecosystem.config.js
# 目录不存在会自动创建
```

---

## 6. Nginx 反代与 HTTPS

### 配置反代

项目提供配置样例 `nginx-sites-example.conf`。复制并修改：

```bash
sudo cp /opt/suixin-notes/nginx-sites-example.conf /etc/nginx/sites-available/suixin
sudo ln -s /etc/nginx/sites-available/suixin /etc/nginx/sites-enabled/
sudo nginx -t
sudo systemctl reload nginx
```

样例包含两个 server 块：
- `note.your-domain.com` → `127.0.0.1:35525`（主站）
- `submit.your-domain.com` → `127.0.0.1:35530`（投稿站）

**关键点**：反代必须传递真实 IP（投稿归属、访问统计、限流都依赖）：

```nginx
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
proxy_set_header X-Forwarded-Proto $scheme;
client_max_body_size 110m;   # 投稿附件最大 100MB
```

### 配置 HTTPS（Let's Encrypt）

```bash
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d note.your-domain.com -d submit.your-domain.com
```

certbot 会自动修改 Nginx 配置并配置证书自动续期。

> 若使用 Cloudflare CDN（小黄云代理），需在 `.env` 设 `TRUST_PROXY=1`，并建议开启 Authenticated Origin Pulls 或用防火墙限制源站 IP，防止绕过 CDN 伪造 XFF。

---

## 7. 域名与 Cloudflare 人机验证

### DNS 解析

在域名服务商添加 A 记录：

```
note.your-domain.com    → 服务器公网 IP
submit.your-domain.com   → 服务器公网 IP
```

### Turnstile 配置

1. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com) → Turnstile → 创建 Widget
2. 区域选择：海外服务器选 **Rest of World**（`.env` 里 `TURNSTILE_REGION=global`）；中国区选 China
3. **在 widget 的"允许的域名"里添加两个域名**：
   - `note.your-domain.com`
   - `submit.your-domain.com`
4. 把 Site Key 和 Secret Key 填入 `.env`，重启服务

> 一个 widget 可绑定多个域名，不用为投稿站单独新建。

### 验证行为

| 场景 | 行为 |
|---|---|
| 本地 `127.0.0.1` 直连 | 跳过验证（`TURNSTILE_SKIP_LOCAL=1` 时，方便调试）|
| 公网访问主站/投稿站 | 页面级验证（**30 分钟闲置**过期，活跃自动续期）|
| **管理员登录** | **双重验证**：先过页面级，再在登录表单完成一次（防自动破解）|
| **附件下载** | 动作级验证，**5 分钟**内有效 |
| **提取码查询** | 动作级验证，**5 分钟**内有效 |
| **投稿：查询投稿码 / 查询状态 / 确定投稿 / 详情 / 重新提交** | 动作级验证，**5 分钟**内有效 |
| 未配置 `TURNSTILE_*` 密钥 | 全部验证自动关闭（回退为无验证）|

### 会话与缓存

- **会话有效期 30 分钟**：`rolling:true`，指「**30 分钟无访问**」才过期，活跃访问自动续期（主站与投稿站共用）
- **附件永久缓存**：上传文件名为「时间戳-随机串」，同 URL 内容永不变化，故 `/uploads/*` 返回
  `Cache-Control: public, max-age=31536000, immutable`，浏览器与 CDN 回访**不再消耗流量**

---

## 8. 在线更新与回滚

系统支持从 GitHub 拉代码更新，**数据安全是首要设计**：

- ✅ 只覆盖白名单代码文件（`public/`、`db/`、`routes/` 等）
- ❌ 绝不触碰：`*.db`、`.env`、`uploads/`、`.workbuddy/`（密钥）、`node_modules/`
- 💾 更新前自动备份数据库快照
- ↩️ 支持一键回滚

### 方式 A：管理员面板（推荐）

登录管理后台 → 「在线更新」标签页 → 选择代码源 → 检查/拉取/重启/回滚，实时日志。

代码源二选一：
- **GitHub Token**：从 `.env` 的 `GITHUB_TOKEN` 读取（推荐，解除 60次/小时限制）
- **GH-Proxy**：`gh-proxy.com` 加速代理（网络受限时）

### 方式 B：命令行

```bash
cd /opt/suixin-notes
node scripts/auto-update.js check              # 检查新版本
node scripts/auto-update.js pull               # 拉取更新（不重启）
node scripts/auto-update.js pull --restart     # 更新并重启
node scripts/auto-update.js rollback           # 回滚
node scripts/auto-update.js config             # 查看配置
```

### 配置更新源

编辑 `update-config.json`：

```json
{
  "source": "token",
  "repoHttps": "https://github.com/3671656786/notes.git",
  "proxyPrefix": "https://gh-proxy.com/",
  "branch": "main"
}
```

Token 在 `.env` 里配置：`GITHUB_TOKEN=ghp_xxx`。无需任何外部密钥文件。

---

## 9. 数据备份与恢复

### 备份

```bash
node scripts/control.js backup
# 生成 db-snapshot/ 目录（WAL 已合并的自包含快照）
```

建议加入 crontab 定时备份：

```bash
# 每天凌晨 3 点备份
0 3 * * * cd /opt/suixin-notes && node scripts/control.js backup >> /var/log/suixin-backup.log 2>&1
```

### 恢复

```bash
node scripts/control.js stop
node scripts/control.js restore db-snapshot
node scripts/control.js start
```

> 迁移到新服务器：直接复制整个项目目录（含 `.env`、`*.db`、`uploads/`），在新机器 `npm install --omit=dev` 后启动即可。数据库文件是 WAL 模式，复制前先执行 `backup` 合并 WAL。

---

## 10. 常见问题排查

### Q1: 启动报 `NODE_MODULE_VERSION` 不匹配

**原因**：Node 版本变了，原生模块 `better-sqlite3` 的 ABI 不匹配。

**解决**：项目优先用内置 `node:sqlite`，升级到 Node ≥ 22.5 即可彻底避免：

```bash
node -v   # 确认 >= 22.5
```

如果必须用老 Node，重装原生模块：

```bash
npm rebuild better-sqlite3
```

### Q2: pm2 里进程一直 `waiting restart` / 反复重启

**原因**：入口用错了 `utils/bootstrap.js`（pm2 fork 模式下 `require.main` 判断失效）。

**解决**：确认 `ecosystem.config.js` 的 `script` 指向 `server-pm2.js`：

```bash
grep 'script:' ecosystem.config.js
# 应为: script: path.join(__dirname, 'server-pm2.js')
```

然后 `pm2 delete suixin-notes && pm2 start ecosystem.config.js`。

### Q2.1: `pm2 start` 报 `File ecosystem.config.js malformed` / `SyntaxError: Unexpected string`**原因**：`ecosystem.config.js` 被手动改坏了（常见于把日志路径改成宝塔路径时多留了旧代码片段，例如把 `path.join(__dirname,'logs','pm2-error.log')` 改成了 `"/www/wwwlogs/pm2/xxx/err.log", 'logs', 'pm2-error.log'),`，括号/引号不匹配）。

**解决**：不要手改路径，用环境变量 `PM2_LOG_DIR`；配置坏了一键修复：

```bash
cd /opt/suixin-notes
node scripts/auto-update.js pull            # 从仓库拉回正确配置
# 或只补回这一个文件：
git checkout -- ecosystem.config.js        # 若是 git 克隆
```

自定义日志目录（宝塔等）请这样启动，无需改文件：

```bash
PM2_LOG_DIR=/www/wwwlogs/pm2/云笔记 pm2 start ecosystem.config.js
```

> 配置文件已内置：日志目录不存在会自动创建；Windows 与 Linux 用同一份配置即可（路径用 `path.join` 与 `__dirname`，平台无关）。

### Q3: 投稿站拿不到真实 IP / 都显示 127.0.0.1

**原因**：Nginx 没传 XFF，或未走反代。

**解决**：检查 Nginx 配置的 `proxy_set_header X-Forwarded-For`，并确认 `.env` 的 `TRUST_PROXY`（同机 Nginx 留空，远程代理设 1）。本地诊断：

```bash
curl http://127.0.0.1:35530/api/submission/diag-ip
```

### Q4: 公网访问一直要求人机验证 / 验证框空白 / 报错 110200

**症状与原因对照**：

| 现象 | 原因 | 解决 |
|---|---|---|
| 验证框**完全空白**、无任何提示 | 前端 `turnstile.render()` 参数非法（v1.0.6 已修复 `appearance:'auto'` → `'always'`）| 升级到 ≥ v1.0.6 |
| 框内显示「无法连接此网站 / 故障排除」，错误码 **110200** | **域名未在该 widget 的主机名管理里授权** | 见下方步骤 |
| 组件通过但页面仍提示「验证失败：人机验证失败」 | `.env` 的 `TURNSTILE_SECRET_KEY` 与组件不匹配（Cloudflare 返回 `invalid-input-secret`）| 用控制台**复制按钮**重取 Secret（别手抄，`I/l/1`、`O/0` 易错）|
| 一直要求验证 | 验证已过期（30 分钟未访问）| 重新验证即可 |

**添加域名（110200 的修复）**：

1. Cloudflare 控制台 → **Turnstile** → 选中该 widget
2. → **Settings（设置）** → **Hostname Management（主机名管理）** → **Add Hostnames**
3. 添加 `your-domain.com`（**加根域名会自动覆盖所有子域**，如 `note.your-domain.com`、`submit.your-domain.com`）
4. 保存后**清除浏览器缓存**或换个无痕窗口重试

> 注意：主机名不支持 `*` 通配符；加根域名即可覆盖子域。免费版每个 widget 最多 10 个主机名。

**核对密钥**（务必 SITE 与 SECRET 属于**同一个 widget**）：

```bash
grep -E '^TURNSTILE_(SITE|SECRET)_KEY' .env
```
与 Cloudflare 控制台「Widget 密钥」页逐位对照，改完 `suixin restart`。

### Q5: 在线更新拉取失败

**排查**：

```bash
# Token 源：确认 .env 中配置了 GITHUB_TOKEN
grep GITHUB_TOKEN .env              # 应为 GITHUB_TOKEN=ghp_xxx

# 测试仓库可达
node scripts/auto-update.js check

# 网络受限时切换到 gh-proxy 源（管理面板或改 update-config.json 的 source 为 proxy）
```

### Q6: 运行一键脚本报 `Cannot find module 'dotenv'`

**原因**：服务器还没 `npm install`，但运维脚本需要读 `.env`。旧版本 `control.js` 硬依赖 dotenv，导致「装依赖之前的脚本自己先崩」的死锁。

**说明**：v1.0.3 起运维脚本改用零依赖 `.env` 加载器（`utils/env.js`）；v1.0.4 起 `server.js` 与 pm2 入口也不再硬依赖 dotenv。**即使 node_modules 残缺也能启动**（express 等必需包仍需安装）。一键脚本选项 1 会先自动安装依赖（默认源失败自动切 npmmirror 镜像）。

**若仍遇到**（旧版本）：

```bash
cd /opt/suixin-notes
npm install --omit=dev      # 先装依赖
./onekey.sh                 # 再运行
```

---

## 附：端口与进程速查

| 项目 | 值 |
|---|---|
| 主站端口 | 35525 |
| 投稿站端口 | 35530 |
| pm2 进程名 | `suixin-notes` |
| pm2 入口 | `server-pm2.js` |
| 数据库 | `notes.db`、`submissions.db` |
| 日志 | `logs/pm2-out.log`、`logs/pm2-error.log` |
| 更新配置 | `update-config.json` |
