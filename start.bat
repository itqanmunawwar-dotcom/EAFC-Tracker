@echo off
rem Start the tracker in the tray (no console window). Log: data\tracker.log
cd /d "%~dp0"
start "" ".venv\Scripts\pythonw.exe" -m tracker.main
