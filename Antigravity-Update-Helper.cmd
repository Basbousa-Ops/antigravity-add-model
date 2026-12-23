@echo off
setlocal EnableExtensions
title Antigravity Update Helper

set "REPO=%~dp0"
if "%REPO:~-1%"=="\" set "REPO=%REPO:~0,-1%"
set "RESOURCES=%LOCALAPPDATA%\Programs\antigravity\resources"
set "INTERACTIVE=1"
set "CHECK_ONLY=0"

:parse_args
if "%~1"=="" goto args_done
if /i "%~1"=="--resources" (
    if "%~2"=="" (
        echo [ERROR] --resources requires a path.
        endlocal
        exit /b 1
    )
    set "RESOURCES=%~2"
    shift
    shift
    goto parse_args
)
if /i "%~1"=="--no-pause" (
    set "INTERACTIVE=0"
    shift
    goto parse_args
)
if /i "%~1"=="--non-interactive" (
    set "INTERACTIVE=0"
    shift
    goto parse_args
)
if /i "%~1"=="--check" (
    set "CHECK_ONLY=1"
    shift
    goto parse_args
)
if /i "%~1"=="--help" goto usage
if /i "%~1"=="-h" goto usage
set "ARG=%~1"
if "%ARG:~0,1%"=="-" (
    echo [ERROR] Unknown option: %~1
    endlocal
    exit /b 1
)
set "RESOURCES=%~1"
shift
goto parse_args

:usage
echo Usage: Antigravity-Update-Helper.cmd [--resources PATH] [--check] [--non-interactive] [--no-pause]
endlocal
exit /b 0

:args_done
echo ================================================
echo   Antigravity Update Helper
echo ================================================
echo.
echo   Target: %RESOURCES%
echo   Make sure Antigravity is closed first!
echo.

pushd "%REPO%"
if errorlevel 1 (
    echo [ERROR] Could not access repository directory: %REPO%
    if "%INTERACTIVE%"=="1" pause
    endlocal
    exit /b 1
)

echo [1/3] Building patch...
call npm run build
if errorlevel 1 (
    echo.
    echo [ERROR] Build failed. No application files were changed.
    goto fail
)

echo.
echo [2/3] Checking compatibility (backup-free in-place)...
node scripts/deploy.mjs --check --patch-language-server --no-backup --resources "%RESOURCES%"
if errorlevel 1 (
    echo.
    echo [ERROR] Compatibility check failed. No files were changed.
    goto fail
)

if "%CHECK_ONLY%"=="1" (
    echo.
    echo Check passed! No files were changed.
    goto done
)

echo.
echo [3/3] Applying backup-free in-place patch...
node scripts/deploy.mjs --patch-language-server --no-backup --resources "%RESOURCES%"
if errorlevel 1 (
    echo.
    echo [ERROR] Patch failed. Make sure Antigravity is closed.
    goto fail
)

echo.
echo Done! Your custom models in custom_models.json are safe and no backup folder was created.
echo You can now open Antigravity.
echo.

:done
popd
if "%INTERACTIVE%"=="1" pause
endlocal
exit /b 0

:fail
popd
if "%INTERACTIVE%"=="1" pause
endlocal
exit /b 1
