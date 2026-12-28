@echo off
cd /d "%~dp0"
if "%LOCALAPPDATA%"=="" (
  echo Windows LOCALAPPDATA is not configured.
  exit /b 1
)
set "APP_RUNTIME=%LOCALAPPDATA%\PreopInspector"
if not exist "%APP_RUNTIME%\.venv\Scripts\python.exe" (
  echo Run setup.ps1 first to install the Python environment.
  exit /b 1
)
"%APP_RUNTIME%\.venv\Scripts\python.exe" app.py
