#!/usr/bin/env bash
# 随心云笔记 - 一键运维（Ubuntu / Linux / macOS 通用）
# 用法: bash onekey.sh  或  ./onekey.sh（需 chmod +x）

cd "$(dirname "$0")" || exit 1

# 版本号：单一来源 package.json
VERSION=$(node -p "require('./package.json').version" 2>/dev/null || echo "unknown")

# 颜色（仅终端支持时启用）
if [ -t 1 ] && [ "${NO_COLOR:-}" = "" ]; then
  C_DIM=$'\033[2m'; C_B=$'\033[1m'; C_CYAN=$'\033[36m'; C_GREEN=$'\033[32m'
  C_YELLOW=$'\033[33m'; C_RED=$'\033[31m'; C_GRAY=$'\033[90m'; C_RST=$'\033[0m'
else
  C_DIM=""; C_B=""; C_CYAN=""; C_GREEN=""; C_YELLOW=""; C_RED=""; C_GRAY=""; C_RST=""
fi

# 服务状态指示灯（Linux 用 ss，失败回退 /proc）
service_state() {
  if command -v ss >/dev/null 2>&1; then
    if ss -ltn 2>/dev/null | grep -q ':35525'; then echo "up"; else echo "down"; fi
  elif [ -d /proc ]; then
    if grep -q ':8AC5' /proc/net/tcp 2>/dev/null; then echo "up"; else echo "down"; fi
  else
    echo "unknown"
  fi
}

# 顶栏
print_header() {
  local state dot
  state=$(service_state)
  case "$state" in
    up)   dot="${C_GREEN}● 运行中${C_RST}" ;;
    down) dot="${C_RED}● 已停止${C_RST}" ;;
    *)    dot="${C_GRAY}● 未知${C_RST}" ;;
  esac
  echo ""
  echo "  ${C_CYAN}┌────────────────────────────────────────────────┐${C_RST}"
  echo "    ${C_B}随心云笔记${C_RST} ${C_DIM}·${C_RST} ${C_B}一键运维${C_RST}"
  echo "    ${C_GRAY}v${VERSION}${C_RST}    ${dot}"
  echo "  ${C_CYAN}└────────────────────────────────────────────────┘${C_RST}"
}

# 菜单项：$1 数字  $2 文字  $3 说明（可选，灰色）
item() {
  local n="$1" text="$2" desc="${3:-}"
  if [ -n "$desc" ]; then
    printf "   ${C_YELLOW}%2s${C_RST})  %s  ${C_DIM}— %s${C_RST}\n" "$n" "$text" "$desc"
  else
    printf "   ${C_YELLOW}%2s${C_RST})  %s\n" "$n" "$text"
  fi
}

# 分组标题
group() {
  printf "  ${C_DIM}── %s ──────────────────────────────${C_RST}\n" "$1"
}

while true; do
  clear 2>/dev/null || true
  print_header
  echo ""
  group "服务控制"
  item 1 "启动服务"   "自动安装依赖"
  item 2 "停止服务"
  item 3 "重启服务"
  item 4 "查看状态"   "含版本与 WAL 检查"
  echo ""
  group "数据与依赖"
  item 5 "检查 / 安装依赖"
  item 6 "备份数据库" "导出快照"
  item 7 "恢复数据库" "从快照"
  echo ""
  group "站点维护"
  item 8 "开启维护模式"
  item 9 "关闭维护模式"
  echo ""
  group "代码更新"
  item 10 "在线更新"   "从 GitHub 拉取，不动数据"
  item 11 "补全缺失文件" "不覆盖已有"
  item 12 "回滚更新"
  echo ""
  group "退出"
  item 0 "退出"
  echo ""
  printf "  ${C_DIM}端口 35525 主站 · 35530 投稿站 ｜ suixin help 查看命令行用法${C_RST}\n"
  echo ""
  printf "  ${C_CYAN}➜${C_RST} ${C_B}请选择${C_RST} ${C_DIM}[0-12]${C_RST}: "
  read -r choice
  echo ""

  case "$choice" in
    1)
      # 启动前体检：ecosystem.config.js 被手改坏是高频故障（pm2 报 malformated）
      if ! node -e "require('./ecosystem.config.js')" >/dev/null 2>&1; then
        echo "⚠️  检测到 ecosystem.config.js 语法异常，正在自动修复..."
        node scripts/repair-config.js
        echo ""
      fi
      # 「启动服务（自动安装依赖）」：先确保依赖存在，避免 control.js 自身或服务因缺包失败
      # dotenv 不再是硬依赖（utils/env 有兜底），这里只需检查 express 等必需包
      if [ ! -d node_modules/express ] || [ ! -d node_modules/express-session ] || [ ! -d node_modules/multer ]; then
        echo "检测到依赖缺失，正在安装（npm install --omit=dev）..."
        if ! npm install --omit=dev; then
          echo "⚠️  默认源安装失败，尝试国内镜像 registry.npmmirror.com ..."
          if ! npm install --omit=dev --registry=https://registry.npmmirror.com; then
            echo "❌ 依赖安装失败，请检查网络后重试（菜单 5 可单独安装）"
            read -r -p "按回车返回菜单..." _
            continue
          fi
        fi
        echo "✅ 依赖安装完成"
        echo ""
      fi
      node scripts/control.js start
      ;;
    2) node scripts/control.js stop ;;
    3)
      if ! node -e "require('./ecosystem.config.js')" >/dev/null 2>&1; then
        echo "⚠️  ecosystem.config.js 异常，先修复..."
        node scripts/repair-config.js
        echo ""
      fi
      node scripts/control.js restart ;;
    4) node scripts/control.js status; echo ""; node scripts/db-snapshot.js check ;;
    5) node scripts/control.js deps ;;
    6) node scripts/control.js backup ;;
    7)
       echo "默认从 db-snapshot 目录恢复，按 Ctrl+C 取消"
       read -r -p "回车继续..." _
       node scripts/control.js restore
       ;;
    8)
       read -r -p "维护提示消息（可直接回车）: " msg
       node scripts/control.js maint-on "$msg"
       ;;
    9) node scripts/control.js maint-off ;;
    10)
      node scripts/auto-update.js pull
      echo ""
      read -r -p "立即重启服务？[y/N]: " ans
      if [ "$ans" = "y" ] || [ "$ans" = "Y" ]; then node scripts/control.js restart; fi
      ;;
    11) node scripts/auto-update.js fill ;;
    12)
      node scripts/auto-update.js rollback
      node scripts/control.js restart
      ;;
    0) exit 0 ;;
    *) printf "  ${C_RED}✗ 无效选择${C_RST}：%s（请输入 0-12）\n" "$choice" ;;
  esac

  echo ""
  printf "  ${C_DIM}按回车返回菜单...${C_RST}"
  read -r _
done
