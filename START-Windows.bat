@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 goto nonode
node --disable-warning=ExperimentalWarning start.js
echo.
pause
exit /b
:nonode
echo.
echo  Node.js is not installed.
echo  1. Open https://nodejs.org
echo  2. Click the green LTS button, download and install it
echo  3. Double-click this file again
echo.
pause
