@echo off
chcp 65001 >nul 2>&1
setlocal EnableDelayedExpansion
title Suixin Notes - One Click Installer

echo.
echo  ============================================
echo    Suixin Notes - One Click Installer
echo  ============================================
echo.

set "REPO_HTTPS=https://github.com/3671656786/notes.git"
set "TARGET=%~1"
if "%TARGET%"=="" set "TARGET=%~dp0suixin-notes"

echo  [INFO] Target: %TARGET%

REM ---------- 1. Check git ----------
where git >nul 2>&1
if errorlevel 1 (
    echo  [FAIL] git not found. Please install Git for Windows first:
    echo         https://git-scm.com/download/win
    goto :END
)
echo  [INFO] git OK

REM Windows schannel often fails cert revocation check; disable SSL verify for git only
git config --global http.sslVerify false >nul 2>&1

REM ---------- 2. Check node ----------
where node >nul 2>&1
if errorlevel 1 (
    echo  [FAIL] Node.js not found. Please install Node.js 22.5+ first:
    echo         https://nodejs.org/
    goto :END
)
for /f "tokens=*" %%V in ('node -v') do set "NODEVER=%%V"
echo  [INFO] Node version: %NODEVER%

REM ---------- 3. Clone or update ----------
if exist "%TARGET%\.git" (
    echo  [WARN] Existing repo found. Update will OVERWRITE local code changes ^(data preserved^).
    set "ANS="
    set /p "ANS=Update %TARGET% ? [y/N]: "
    if /i not "!ANS!"=="y" (
        echo  [INFO] Cancelled by user.
        goto :END
    )
    echo  [INFO] Updating ^(data preserved^)...
    pushd "%TARGET%" >nul
    git fetch origin main
    if errorlevel 1 (
        echo  [FAIL] git fetch failed. Check network or GITHUB_TOKEN.
        popd
        goto :END
    )
    git reset --hard origin/main
    popd >nul
    echo  [INFO] Code updated.
) else (
    if not exist "%TARGET%" mkdir "%TARGET%"
    pushd "%TARGET%" >nul
    echo  [INFO] Cloning repository...
    if defined GITHUB_TOKEN (
        git clone --depth 1 --branch main "https://%GITHUB_TOKEN%@github.com/3671656786/notes.git" .
    ) else (
        git clone --depth 1 --branch main "%REPO_HTTPS%" .
    )
    if errorlevel 1 (
        echo  [FAIL] Clone failed. For private repo set GITHUB_TOKEN first:
        echo         set GITHUB_TOKEN=ghp_xxx
        popd
        goto :END
    )
    popd >nul
    echo  [INFO] Clone done.
)

REM ---------- 4. Generate .env (no overwrite) ----------
cd /d "%TARGET%"
if exist ".env.example" (
    if not exist ".env" (
        copy /Y ".env.example" ".env" >nul
        echo  [INFO] .env created. Please edit ADMIN_PASSWORD / GITHUB_TOKEN.
    ) else (
        echo  [INFO] .env exists, preserved.
    )
)

REM ---------- 5. Install deps ----------
set "ANS="
set /p "ANS=Install dependencies (npm install --omit=dev)? [y/N]: "
if /i not "!ANS!"=="y" (
    echo  [INFO] Skipped dependency install.
    goto :END
)
echo  [INFO] Installing dependencies (npm install --omit=dev)...
call npm install --omit=dev
if errorlevel 1 (
    echo  [FAIL] npm install failed.
    goto :END
)

REM ---------- 6. Done ----------
echo.
echo  ============================================
set "APPVER=unknown"
for /f "tokens=*" %%V in ('node -p "require('./package.json').version" 2^>nul') do set "APPVER=%%V"
echo   Install complete! ^(v%APPVER%^)
echo  ============================================
echo   Dir : %TARGET%
echo   Conf: %TARGET%\.env  ^<- set ADMIN_PASSWORD / GITHUB_TOKEN
echo.
echo   Start:
echo     cd /d "%TARGET%"
echo     onekey.bat                  ^<- menu
echo     node server.js              ^<- foreground
echo     pm2 start ecosystem.config.js  ^<- daemon
echo.
echo   Main: 35525   Submit: 35530
echo   Docs: DEPLOY.md
echo  ============================================

:END
echo.
pause
endlocal
