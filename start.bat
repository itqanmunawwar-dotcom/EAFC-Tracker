@echo off
rem Start the tracker in the tray (no console window). Log: data\tracker.log
rem Screen share starts once this tracker sees the game, including a match already on.
rem Tray: Share screen / Stop sharing.
cd /d "%~dp0"
start "" ".venv\Scripts\pythonw.exe" -m tracker.main
