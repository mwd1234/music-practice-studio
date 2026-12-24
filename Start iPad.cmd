@echo off
setlocal EnableExtensions DisableDelayedExpansion
pushd "%~dp0" || exit /b 1
set "runtime=node.exe"
if exist "runtime\node.exe" set "runtime=.\runtime\node.exe"
"%runtime%" -e "process.exit(parseInt(process.versions.node, 10) >= 20 ? 0 : 1)"
if errorlevel 1 goto missing
if "%STUDIO_SMOKE%"=="1" (
  "%runtime%" --check scripts\ipad.mjs
) else (
  "%runtime%" scripts\ipad.mjs --open
)
if errorlevel 1 goto failed
popd
exit /b 0

:missing
echo Music Practice Studio needs Node.js 20 or later.
echo Extract the entire Windows download, or install the LTS version from https://nodejs.org/ and try again.
:failed
if not "%STUDIO_SMOKE%"=="1" pause
popd
exit /b 1
