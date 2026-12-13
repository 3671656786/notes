@echo off
chcp 65001 >nul 2>&1
cd /d "%~dp0"
title Suixin Notes

:MENU
cls
node scripts/menu.js
set "choice="
set /p choice=
echo.

if "%choice%"=="1" goto START
if "%choice%"=="2" goto STOP
if "%choice%"=="3" goto RESTART
if "%choice%"=="4" goto STATUS
if "%choice%"=="5" goto DEPS
if "%choice%"=="6" goto BACKUP
if "%choice%"=="7" goto RESTORE
if "%choice%"=="8" goto MAINTON
if "%choice%"=="9" goto MAINTOFF
if "%choice%"=="10" goto UPDATE
if "%choice%"=="11" goto FILL
if "%choice%"=="12" goto ROLLBACK
if "%choice%"=="0" exit /b
goto MENU

:UPDATE
node scripts/auto-update.js pull
echo.
set /p doRestart=Restart service now? [y/N]:
if /i "%doRestart%"=="y" node scripts/control.js restart
echo.
pause
goto MENU

:FILL
node scripts/auto-update.js fill
echo.
pause
goto MENU

:ROLLBACK
node scripts/auto-update.js rollback
echo.
node scripts/control.js restart
echo.
pause
goto MENU

:START
if not exist "node_modules\express" goto INSTALL_DEPS
if not exist "node_modules\express-session" goto INSTALL_DEPS
if not exist "node_modules\multer" goto INSTALL_DEPS
goto START_RUN

:INSTALL_DEPS
echo  Dependencies missing, installing ^(npm install --omit=dev^)...
call npm install --omit=dev
if errorlevel 1 (
    echo  [WARN] Default registry failed, trying npmmirror...
    call npm install --omit=dev --registry=https://registry.npmmirror.com
    if errorlevel 1 (
        echo  [FAIL] npm install failed. Check network.
        pause
        goto MENU
    )
)
echo  [OK] Dependencies installed.
echo.

:START_RUN
node scripts/control.js start
echo.
pause
goto MENU

:STOP
node scripts/control.js stop
echo.
pause
goto MENU

:RESTART
node scripts/control.js restart
echo.
pause
goto MENU

:STATUS
node scripts/control.js status
echo.
node scripts/db-snapshot.js check
echo.
pause
goto MENU

:DEPS
node scripts/control.js deps
echo.
pause
goto MENU

:BACKUP
node scripts/control.js backup
echo.
pause
goto MENU

:RESTORE
echo Restore from: db-snapshot
pause
node scripts/control.js restore
echo.
pause
goto MENU

:MAINTON
set "msg="
set /p msg=Message:
node scripts/control.js maint-on %msg%
echo.
pause
goto MENU

:MAINTOFF
node scripts/control.js maint-off
echo.
pause
goto MENU
