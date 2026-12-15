@echo off
rem Run the tracker in a visible console with the log on screen and debug screenshots on.
rem Start it by double-clicking, or via explorer.exe, so it is not tied to any other program.
cd /d "%~dp0.."
title EAFC tracker (debug)
".venv\Scripts\python.exe" -m tracker.main --debug
echo.
echo Tracker stopped. Press any key to close.
pause >nul
