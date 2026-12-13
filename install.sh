#!/usr/bin/env bash
# ============================================================
# 随心云笔记 · Linux 一键安装 / 更新脚本
# ============================================================
# 用法：
#   一键运行（推荐）：
#     curl -fsSL https://raw.githubusercontent.com/3671656786/notes/main/install.sh | sudo bash
#
#   指定安装目录：
#     curl -fsSL https://raw.githubusercontent.com/3671656786/notes/main/install.sh | sudo bash -s -- /opt/my-notes
#
#   私有仓库 / 解除 60次限制（传 Token）：
#     GITHUB_TOKEN=ghp_xxx bash -c 'curl -fsSL https://raw.githubusercontent.com/3671656786/notes/main/install.sh | bash'
#
# 脚本做的事：
#   1. 检查并安装 git / Node.js（>=22.5）
#   2. 克隆或更新代码到目标目录
#   3. 从 .env.example 生成 .env（已存在则不覆盖）
#   4. npm install --omit=dev
#   5. 提示启动方式（pm2 / 一键脚本）
#
# 数据安全：绝不删除 .env / *.db / uploads/，已存在的数据原样保留。
# ============================================================

set -euo pipefail

REPO_HTTPS="https://github.com/3671656786/notes.git"
REPO_SSH="git@github.com:3671656786/notes.git"
BRANCH="main"
TARGET="${1:-/opt/suixin-notes}"
TOKEN="${GITHUB_TOKEN:-}"

GREEN='\033[0;32m'; YELLOW='\033[1;33m'; RED='\033[0;31m'; NC='\033[0m'
info()  { echo -e "${GREEN}[INFO]${NC} $*"; }
warn()  { echo -e "${YELLOW}[WARN]${NC} $*"; }
fail()  { echo -e "${RED}[FAIL]${NC} $*"; exit 1; }

# 二次确认：防止误操作。非交互环境（curl|bash 管道）下自动放行，
# 交互式终端下必须由用户输入 y/yes 才继续。设置 ASSUME_YES=1 可跳过。
confirm() {
    local prompt="$1"
    if [ "${ASSUME_YES:-0}" = "1" ]; then return 0; fi
    if [ ! -t 0 ]; then
        warn "非交互模式，自动确认: $prompt"
        return 0
    fi
    printf "%b [y/N]: " "$prompt"
    read -r ans || true
    case "$ans" in
        y|Y|yes|YES|Yes) return 0 ;;
        *) fail "用户取消操作" ;;
    esac
}

info "随心云笔记 一键安装"
info "目标目录: $TARGET"

# ---------- 1. 检查依赖 ----------
if ! command -v git >/dev/null 2>&1; then
    info "未检测到 git，正在安装..."
    if command -v apt-get >/dev/null 2>&1; then
        apt-get update -qq && apt-get install -y -qq git
    elif command -v yum >/dev/null 2>&1; then
        yum install -y git
    else
        fail "无法自动安装 git，请手动安装后重试"
    fi
fi

if ! command -v node >/dev/null 2>&1; then
    warn "未检测到 Node.js，请手动安装 Node.js 22.5+："
    echo "  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -"
    echo "  apt-get install -y nodejs"
    fail "Node.js 未安装"
fi

NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
NODE_MINOR=$(node -p "process.versions.node.split('.')[1]")
if [ "$NODE_MAJOR" -lt 22 ] || { [ "$NODE_MAJOR" -eq 22 ] && [ "$NODE_MINOR" -lt 5 ]; }; then
    warn "当前 Node 版本 $(node -v) 偏低，建议 >=22.5（内置 SQLite，无需编译原生模块）"
else
    info "Node 版本: $(node -v) ✓"
fi

# ---------- 2. 克隆或更新代码 ----------
if [ -d "$TARGET/.git" ]; then
    warn "检测到已有仓库，更新将用远程代码覆盖本地代码改动（数据文件保留）"
    confirm "确定继续更新 $TARGET 吗？"
    info "执行更新（保留数据）..."
    cd "$TARGET"
    git fetch origin "$BRANCH" || fail "git fetch 失败，检查网络或 Token"
    git reset --hard "origin/$BRANCH" || fail "git reset 失败"
    info "代码已更新到 origin/$BRANCH"
else
    if [ -e "$TARGET" ] && [ "$(ls -A "$TARGET" 2>/dev/null)" ]; then
        fail "目标目录 $TARGET 非空且不是 git 仓库，请换目录或手动处理"
    fi
    mkdir -p "$TARGET"
    cd "$TARGET"

    # 选择克隆地址：Token > SSH > HTTPS
    if [ -n "$TOKEN" ]; then
        CLONE_URL="https://${TOKEN}@github.com/3671656786/notes.git"
        info "使用 Token 克隆（已脱敏）"
    elif git -c http.sslVerify=false ls-remote "$REPO_SSH" HEAD >/dev/null 2>&1; then
        CLONE_URL="$REPO_SSH"
        info "使用 SSH 克隆"
    else
        CLONE_URL="$REPO_HTTPS"
        info "使用 HTTPS 克隆（公开仓库）"
    fi

    # Windows(Git Bash) 下 schannel 证书吊销检查常失败，关闭 SSL 校验仅对本次克隆
    git -c http.sslVerify=false clone --depth 1 --branch "$BRANCH" "$CLONE_URL" . || fail "克隆失败。私有仓库请用 GITHUB_TOKEN=xxx 传 Token"
    info "代码克隆完成"
fi

cd "$TARGET"

# ---------- 3. 生成 .env（不覆盖）----------
if [ -f .env.example ] && [ ! -f .env ]; then
    cp .env.example .env
    info "已生成 .env（请编辑设置管理员密码和 GITHUB_TOKEN）"
elif [ -f .env ]; then
    info ".env 已存在，保留不动 ✓"
fi

# 确保 .env 里有 GITHUB_TOKEN 行（如果传了 Token 且 .env 里没有）
if [ -n "$TOKEN" ] && [ -f .env ]; then
    if ! grep -q '^GITHUB_TOKEN=' .env; then
        echo "GITHUB_TOKEN=$TOKEN" >> .env
        info "已将 Token 写入 .env"
    fi
fi

# ---------- 4. 安装依赖 ----------
confirm "准备安装依赖（npm install --omit=dev），继续吗？"
info "正在安装依赖（npm install --omit=dev）..."
npm install --omit=dev || fail "依赖安装失败"

# ---------- 4.5 注册系统命令（仅 root 且 Linux）----------
if [ "$(uname -s)" = "Linux" ] && [ "$(id -u)" = "0" ] && [ -f scripts/register-cli.sh ]; then
    bash scripts/register-cli.sh "$TARGET" || warn "系统命令注册失败（可稍后手动执行 sudo bash scripts/register-cli.sh）"
fi

# ---------- 5. 完成提示 ----------
echo ""
info "═══════════════════════════════════════"
VERSION=$(node -p "require('./package.json').version" 2>/dev/null || echo "unknown")
info " 安装完成！(v${VERSION})"
info "═══════════════════════════════════════"
echo "  目录: $TARGET"
echo "  配置: $TARGET/.env  ← 请先设置 ADMIN_PASSWORD / SESSION_SECRET / GITHUB_TOKEN"
echo ""
echo "  启动方式："
echo "    suixin                       # 已注册系统命令，任意目录直接调用（推荐）"
echo "    cd $TARGET && ./onekey.sh     # 一键菜单"
echo "    npm install -g pm2 && pm2 start ecosystem.config.js   # 推荐（守护+自启）"
echo "    或 ./onekey.sh                                         # 一键菜单"
echo "    或 node server.js                                      # 前台调试"
echo ""
echo "  主站端口: 35525   投稿站端口: 35530"
echo "  详细部署文档: DEPLOY.md"
info "═══════════════════════════════════════"
