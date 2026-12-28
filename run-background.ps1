$ErrorActionPreference = 'Stop'
$python = Join-Path $env:LOCALAPPDATA 'PreopInspector\.venv\Scripts\python.exe'
$runtime = Join-Path $env:LOCALAPPDATA 'PreopInspector'
if (-not (Test-Path -LiteralPath $python)) {
    throw 'Preop Inspector runtime is missing. Run setup.ps1.'
}
New-Item -ItemType Directory -Path $runtime -Force | Out-Null
Set-Location -LiteralPath $PSScriptRoot
$stdout = Join-Path $runtime 'server.out.log'
$stderr = Join-Path $runtime 'server.err.log'
while ($true) {
    $listener = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue
    if (-not $listener) {
        & $python (Join-Path $PSScriptRoot 'app.py') 1>> $stdout 2>> $stderr
    }
    Start-Sleep -Seconds 5
}
