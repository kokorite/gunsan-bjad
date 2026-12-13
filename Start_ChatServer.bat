@echo off
rem Koko chat server (local). Close this window to stop.
cd /d "%~dp0"
if not exist node_modules\ws call npm install --no-audit --no-fund
node server.js
pause
