$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$runtimeRoot = Join-Path $env:LOCALAPPDATA 'PreopInspector'
$venvPath = Join-Path $runtimeRoot '.venv'
$taskPython = Join-Path $venvPath 'Scripts\python.exe'
if (-not (Test-Path -LiteralPath $taskPython)) {
    New-Item -ItemType Directory -Path $runtimeRoot -Force | Out-Null
    python -m venv $venvPath
    if ($LASTEXITCODE -ne 0) { throw 'Install Python 3.11 or later, then retry.' }
}
& $taskPython -m pip install -r requirements.lock.txt
if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }
& $taskPython -m scripts.prepare_model
if ($LASTEXITCODE -ne 0) { throw 'Speech-model download failed. Check internet access and retry.' }
Write-Output 'Setup complete. Double-click run.cmd to start the app.'
