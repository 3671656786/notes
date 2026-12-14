# 随心云笔记

[![最新版本](https://img.shields.io/github/v/release/3671656786/notes?label=%E7%89%88%E6%9C%AC&sort=semver&color=2f7a5f)](https://github.com/3671656786/notes/releases/latest)
[![License](https://img.shields.io/github/license/3671656786/notes?color=2f7a5f)](https://github.com/3671656786/notes/blob/main/LICENSE)

一个轻量、可自托管的笔记与投稿系统。基于 Node.js + Express + SQLite，**零外部数据库依赖**，支持双站点部署、人机验证、在线更新。

## 特性

- 📝 **笔记系统**：Markdown 编辑、文件夹分类、提取码访问、附件上传
- 📬 **投稿系统**：独立投稿站、投稿码鉴权、投稿审核、查询码追踪
- 🛡️ **人机验证**：Cloudflare Turnstile，防代理下载与脚本刷取
- ⬆️ **在线更新**：从 GitHub 拉取代码，**绝不覆盖数据**，支持一键回滚
- 🖥️ **双端适配**：桌面/移动端响应式，纸张风格 UI
- 🌏 **跨平台**：Windows 一键脚本 + Linux 一键脚本 + pm2 守护

## 架构

```
                    ┌─────────────────────────────┐
                    │      Nginx (80/443)         │
                    │  TLS终止 + 反代 + 传真实IP  │
                    └──────────┬──────────────────┘
                               │
              note.your-domain.com   submit.your-domain.com
                       │                    │
                   :35525              :35530
                    └──────────┬─────────────┘
                               │
              ┌────────────────▼────────────────┐
              │   单个 Node 进程 (server.js)      │
              │  主站 app  +  投稿站 app          │
              │  共享 Session / SQLite 连接      │
              └────────────────┬────────────────┘
                               │
                     notes.db / submissions.db
                          (WAL 模式)
```

**为什么同进程双端口？** 避免两个 Node 进程同时写 SQLite 造成锁竞争；Session 与数据库连接天然共享。投稿站只开放投稿相关接口，主站接口在投稿站一律 404。

## 目录结构

| 路径 | 说明 |
|---|---|
| `server.js` | 主入口，同时监听主站与投稿站两个端口 |
| `submit-site.js` | 投稿站 Express app（独立、受限） |
| `server-pm2.js` | pm2 专用启动入口（含 Node ABI 自适配） |
| `db/` | 数据库层（`sqlite-adapter.js` 优先用 Node 内置 SQLite） |
| `routes/` | 所有 API 路由 |
| `middleware/` | 鉴权、人机验证、访问统计、维护模式等 |
| `public/` | 前端静态资源 |
| `scripts/` | 运维脚本（一键控制中心、在线更新、数据库快照） |
| `onekey.sh` / `onekey.bat` | Linux / Windows 一键运维菜单 |
| `ecosystem.config.js` | pm2 配置（Windows / Linux 同一份，日志目录可用 `PM2_LOG_DIR` 覆盖）|
| `nginx-sites-example.conf` | Nginx 反代配置样例 |
| `update-config.json` | 在线更新源配置 |
| `DEPLOY.md` | 详细部署文档 |

---

## 快速开始

### 环境要求

- **Node.js ≥ 22.5**（推荐 22 LTS 或更高；内置 `node:sqlite`，无需编译原生模块）
- npm（随 Node 安装）
- 可选：pm2（进程守护）、Nginx（反向代理 + HTTPS）

### 一键安装（推荐）

**Linux**（一行命令完成克隆+装依赖）：

```bash
curl -fsSL https://raw.githubusercontent.com/3671656786/notes/main/install.sh | sudo bash
# 指定目录: ... | sudo bash -s -- /opt/my-notes
# 私有仓库: GITHUB_TOKEN=ghp_xxx bash -c 'curl -fsSL .../install.sh | bash'
```

**Windows**：下载 `install.bat` 双击运行，或：

```powershell
Invoke-WebRequest -Uri https://raw.githubusercontent.com/3671656786/notes/main/install.bat -OutFile install.bat
.\install.bat
```

两个脚本都会自动克隆代码、生成 `.env`、安装依赖，且**保留已有数据**。

### 手动运行（Windows / Linux 通用）

```bash
npm install --omit=dev
cp .env.example .env       # 编辑 .env 设置密码与 GITHUB_TOKEN
node server.js
# 主站:   http://localhost:35525
# 投稿站: http://localhost:35530
```

Windows 用户也可双击 `onekey.bat` 用菜单操作。

---

完整部署（Linux + Nginx + pm2 + 人机验证 + 在线更新）请见 **[DEPLOY.md](DEPLOY.md)**。

---

## 常用命令

```bash
# 启动 / 停止 / 重启 / 状态
node scripts/control.js start
node scripts/control.js stop
node scripts/control.js restart
node scripts/control.js status

# 数据库备份 / 恢复
node scripts/control.js backup
node scripts/control.js restore db-snapshot

# 维护模式
node scripts/control.js maint-on "维护原因"
node scripts/control.js maint-off

# 在线更新（管理员面板也可操作）
node scripts/auto-update.js check              # 检查更新
node scripts/auto-update.js pull               # 拉取更新
node scripts/auto-update.js pull --restart     # 更新并重启
node scripts/auto-update.js rollback           # 回滚
```

## 安全须知

1. **`.env` 与密钥文件绝不入库**——已在 `.gitignore` 中排除。
2. 在线更新**只覆盖代码文件**，数据库、`.env`、`uploads/`、密钥目录 `.workbuddy/` 永不触碰。
3. 部署后请务必修改 `ADMIN_PASSWORD` 与 `SESSION_SECRET`。
4. 公网部署务必配置 Turnstile 人机验证与 HTTPS。

## 许可证

见 [LICENSE](LICENSE)。
