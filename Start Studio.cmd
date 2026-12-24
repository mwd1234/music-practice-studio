@echo off
setlocal EnableExtensions DisableDelayedExpansion
pushd "%~dp0" || exit /b 1
set "runtime=node.exe"
if exist "runtime\node.exe" set "runtime=.\runtime\node.exe"
"%runtime%" -e "process.exit(parseInt(process.versions.node, 10) >= 20 ? 0 : 1)"
if errorlevel 1 goto missing
if /i "%~1"=="scanner" goto scanner
"%runtime%" scripts\launch.mjs
if errorlevel 1 goto failed
goto done

:scanner
"%runtime%" scripts\setup-scanner.mjs
if errorlevel 1 goto failed
if not "%STUDIO_SMOKE%"=="1" pause
goto done

:missing
echo Music Practice Studio needs Node.js 20 or later.
echo Extract the entire Windows download, or install the LTS version from https://nodejs.org/ and try again.
:failed
if not "%STUDIO_SMOKE%"=="1" pause
popd
exit /b 1

:done
popd
exit /b 0
