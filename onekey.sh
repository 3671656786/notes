#!/usr/bin/env bash
# 随心云笔记 - 一键运维（Ubuntu / Linux / macOS 通用）
# 用法: bash onekey.sh  或  ./onekey.sh（需 chmod +x）

cd "$(dirname "$0")" || exit 1

while true; do
  clear 2>/dev/null || true
  echo ""
  echo "  ═══════════════════════════════════════"
  echo "     随心云笔记 - 一键运维"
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
  echo "  11) 回滚更新"
  echo "   0) 退出"
  echo ""
  echo "  ───────────────────────────────────────"
  echo "   PM2: pm2 start ecosystem.config.js"
  echo "   端口: 35525"
  echo "  ═══════════════════════════════════════"
  echo ""
  printf "请选择 [0-9]: "
  read -r choice
  echo ""

  case "$choice" in
    1) node scripts/control.js start ;;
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
      [ "$ans" = "y" ] || [ "$ans" = "Y" ] && node scripts/control.js restart
      ;;
    11)
      node scripts/auto-update.js rollback
      node scripts/control.js restart
      ;;
    0) exit 0 ;;
    *) echo "无效选择" ;;
  esac

  echo ""
  read -r -p "按回车返回菜单..." _
done
