#!/usr/bin/env bash
# ============================================================
# scripts/register-cli.sh
# 将「随心云笔记」注册为 Linux 系统命令，方便 SSH 里直接调用：
#
#   suixin                打开一键运维菜单
#   suixin start|stop|restart|status|version
#   suixin update [--restart]  在线更新
#   suixin fill           补全缺失代码
#   suixin rollback       回滚
#   suixin logs           跟踪日志
#
# 用法：
#   sudo bash scripts/register-cli.sh [项目目录]
#   sudo bash scripts/register-cli.sh /root/notes
# ============================================================

set -euo pipefail

PROJECT_DIR="${1:-$(cd "$(dirname "$0")/.." && pwd)}"
BIN="/usr/local/bin/suixin"

GREEN='\033[0;32m'; RED='\033[0;31m'; YELLOW='\033[1;33m'; NC='\033[0m'
info(){ echo -e "${GREEN}[OK]${NC} $*"; }
warn(){ echo -e "${YELLOW}[WARN]${NC} $*"; }
fail(){ echo -e "${RED}[FAIL]${NC} $*"; exit 1; }

[ -f "$PROJECT_DIR/server.js" ] || fail "不是有效项目目录：$PROJECT_DIR（缺少 server.js）"

if [ "$(id -u)" != "0" ]; then
    fail "需要 root 权限：sudo bash scripts/register-cli.sh $PROJECT_DIR"
fi

command -v node >/dev/null 2>&1 || fail "未找到 node，请先安装 Node.js"

cat > "$BIN" <<EOF
#!/usr/bin/env bash
# 随心云笔记 CLI（由 register-cli.sh 自动生成，请勿手改）
DIR="$PROJECT_DIR"
if [ ! -d "\$DIR" ]; then
    echo "项目目录不存在：\$DIR（可用 sudo bash \$DIR/scripts/register-cli.sh 重新注册）" >&2
    exit 1
fi
cd "\$DIR" || exit 1
cmd="\${1:-menu}"
shift || true
case "\$cmd" in
    menu)        exec bash "\$DIR/onekey.sh" ;;
    start|stop|restart|status|version|deps|backup|restore)
                 exec node "\$DIR/scripts/control.js" "\$cmd" "\$@" ;;
    fix|repair|repair-config)
                 exec node "\$DIR/scripts/repair-config.js" "\$@" ;;
    ts|ts-check|turnstile-check)
                 exec node "\$DIR/scripts/turnstile-check.js" ;;
    update)      exec node "\$DIR/scripts/auto-update.js" pull "\$@" ;;
    check)       exec node "\$DIR/scripts/auto-update.js" check ;;
    fill)        exec node "\$DIR/scripts/auto-update.js" fill ;;
    rollback)    exec node "\$DIR/scripts/auto-update.js" rollback ;;
    logs)        shift 0; exec tail -n 100 -f "\$DIR/logs/pm2-out.log" "\$DIR/logs/pm2-error.log" 2>/dev/null ;;
    maint-on)    exec node "\$DIR/scripts/control.js" maint-on "\$@" ;;
    maint-off)   exec node "\$DIR/scripts/control.js" maint-off ;;
    help|-h|--help)
        cat <<'USAGE'
随心云笔记 CLI

  suixin                    打开一键运维菜单
  suixin start              启动服务
  suixin stop               停止服务
  suixin restart            重启服务
  suixin status             查看状态（含版本）
  suixin version            查看版本
  suixin update             在线更新（加 --restart 更新后重启）
  suixin check              检查是否有新版本
  suixin fill               补全缺失代码文件
  suixin rollback           回滚到上次更新前
  suixin logs               实时查看日志
  suixin fix                修复被改坏的 ecosystem.config.js
  suixin ts                 检查 Turnstile 密钥是否有效
  suixin maint-on "消息"    开启维护模式
  suixin maint-off          关闭维护模式

项目目录: \$DIR
USAGE
        ;;
    *) echo "未知命令: \$cmd（用 suixin help 查看用法）" >&2; exit 1 ;;
esac
EOF

chmod +x "$BIN"
info "已注册系统命令：$BIN"
info "项目目录：$PROJECT_DIR"
echo ""
echo "  现在可在任意目录直接使用："
echo "    suixin            # 打开菜单"
echo "    suixin status     # 查看状态"
echo "    suixin start      # 启动服务"
echo "    suixin help       # 查看全部命令"
echo ""
command -v suixin >/dev/null 2>&1 && info "suixin 已在 PATH 中 ✓" || warn "请确认 /usr/local/bin 在 PATH 中"
