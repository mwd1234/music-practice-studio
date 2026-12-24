@echo off
setlocal EnableExtensions DisableDelayedExpansion
pushd "%~dp0" || exit /b 1
call "Start Studio.cmd" scanner
set "result=%errorlevel%"
popd
exit /b %result%
