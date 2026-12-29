param([int]$Port = 3000)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

try {
    $inspectionTunnels = Invoke-RestMethod -Uri 'http://127.0.0.1:4040/api/tunnels' -TimeoutSec 5
} catch {
    throw 'Start ngrok for port 3000 first, then run phone-test.ps1 again.'
}

$inspectionTunnel = $inspectionTunnels.tunnels | Where-Object {
    $_.public_url -like 'https://*' -and
    $_.config.addr -in @("http://localhost:$Port", "http://127.0.0.1:$Port", "localhost:$Port", "127.0.0.1:$Port", "$Port")
} | Select-Object -First 1
if (-not $inspectionTunnel) {
    throw "No HTTPS ngrok tunnel points to localhost:$Port. Start ngrok http $Port first."
}

$inspectionAddress = [uri]$inspectionTunnel.public_url
if ($inspectionAddress.Scheme -ne 'https' -or $inspectionAddress.UserInfo) {
    throw 'The tunnel did not return a valid HTTPS portal address.'
}
$env:PREOP_ALLOWED_HOSTS = $inspectionAddress.Authority
$env:PREOP_PUBLIC_ORIGIN = $inspectionAddress.GetLeftPart([System.UriPartial]::Authority)
$env:PORT = "$Port"
$env:HOST = '127.0.0.1'

$python = Join-Path $env:LOCALAPPDATA 'PreopInspector\.venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $python)) {
    throw 'Run setup.ps1 first to install the Python environment.'
}

Write-Host ''
Write-Host 'OPEN THIS ADDRESS ON YOUR PHONE:' -ForegroundColor Green
Write-Host $inspectionAddress.AbsoluteUri -ForegroundColor Cyan
Write-Host "Allowed portal host: $($inspectionAddress.Authority)"
Write-Host 'Keep this window and ngrok open. Allow camera and microphone access on the phone.'
Write-Host 'Use this script (not run.cmd) for phone access so the HTTPS host is allowlisted.'
Write-Host 'If Python reports that the port is already in use, stop its earlier window with Ctrl+C first.'
Write-Host ''
& $python "$PSScriptRoot\app.py"
