@echo off
setlocal EnableExtensions
pushd "%~dp0"
call npm run build
if errorlevel 1 (
  popd
  endlocal
  exit /b 1
)
set "HAS_RESTORE="
set "HAS_NO_BACKUP="
for %%A in (%*) do (
  if /i "%%~A"=="--restore" set "HAS_RESTORE=1"
  if /i "%%~A"=="--no-backup" set "HAS_NO_BACKUP=1"
)
if defined HAS_RESTORE (
  node "%~dp0scripts\deploy.mjs" %*
) else if defined HAS_NO_BACKUP (
  node "%~dp0scripts\deploy.mjs" %*
) else (
  node "%~dp0scripts\deploy.mjs" --no-backup %*
)
set "patchExit=%errorlevel%"
popd
endlocal & exit /b %patchExit%
