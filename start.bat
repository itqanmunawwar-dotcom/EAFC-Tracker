@echo off
rem Start the tracker in the tray, or share the screen if a match is already on.
rem Log: data\tracker.log
rem   start.bat          asks, then starts the tracker (press 2 to share now)
rem   start.bat tracker  start the tracker with no question
rem   start.bat share    share this screen until Ctrl+C
cd /d "%~dp0"
if /I "%~1"=="share" goto share
if /I "%~1"=="tracker" goto tracker

echo.
echo  [1] Start tracker
echo  [2] Share screen now   (match already on)
echo.
choice /c 12 /n /t 5 /d 1 /m "Press 2 to share this screen. Tracker starts on its own: "
if errorlevel 2 goto share

:tracker
start "" ".venv\Scripts\pythonw.exe" -m tracker.main
exit /b

:share
title EAFC screen share
".venv\Scripts\python.exe" -m tracker.stream
exit /b
