@echo off
setlocal
"%LOCALAPPDATA%\PreopInspector\.venv\Scripts\python.exe" "%~dp0scripts\backup_runtime.py" %*
exit /b %ERRORLEVEL%
