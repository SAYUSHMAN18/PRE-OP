$ErrorActionPreference = 'Stop'
$env:PREOP_ENV = 'production'
$python = Join-Path $env:LOCALAPPDATA 'PreopInspector\.venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $python)) {
    throw 'Run setup.ps1 before starting the production profile.'
}
& $python (Join-Path $PSScriptRoot 'scripts\preflight.py') --production
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& $python (Join-Path $PSScriptRoot 'app.py')
exit $LASTEXITCODE
