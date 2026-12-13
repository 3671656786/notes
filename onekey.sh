#!/usr/bin/env bash
# 随心云笔记 - 一键运维（Ubuntu / Linux / macOS 通用）
# 用法: bash onekey.sh  或  ./onekey.sh（需 chmod +x）

cd "$(dirname "$0")" || exit 1

# 版本号：单一来源 package.json
VERSION=$(node -p "require('./package.json').version" 2>/dev/null || echo "unknown")

while true; do
  clear 2>/dev/null || true
  echo ""
  echo "  ═══════════════════════════════════════"
  echo "     随心云笔记 - 一键运维"
  echo "     版本 v${VERSION}"
  echo "  ═══════════════════════════════════════"
  echo ""
  echo "   1) 启动服务（自动安装依赖）"
  echo "   2) 停止服务"
  echo "   3) 重启服务"
  echo "   4) 查看服务状态"
  echo "   5) 检查/安装依赖"
  echo "   6) 备份数据库（导出快照）"
  echo "   7) 恢复数据库（从快照）"
  echo "   8) 开启维护模式"
  echo "   9) 关闭维护模式"
  echo "  10) 在线更新代码（从 GitHub 拉取，不覆盖数据）"
  echo "  11) 补全缺失代码文件（不覆盖已有）"
  echo "  12) 回滚更新"
  echo "   0) 退出"
  echo ""
  echo "  ───────────────────────────────────────"
  echo "   PM2: pm2 start ecosystem.config.js"
  echo "   端口: 35525（主站） / 35530（投稿站）"
  echo "  ═══════════════════════════════════════"
  echo ""
  printf "请选择: "
  read -r choice
  echo ""

  case "$choice" in
    1)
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
    3) node scripts/control.js restart ;;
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
    *) echo "无效选择" ;;
  esac

  echo ""
  read -r -p "按回车返回菜单..." _
done
