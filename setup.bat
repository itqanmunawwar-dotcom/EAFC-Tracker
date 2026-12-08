@echo off
rem Install or update the tracker (run again after git pull). Options: -SkipTests -Startup
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup.ps1" %*
pause
