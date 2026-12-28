param([string]$TaskName = 'PreopInspectorPilot')

$ErrorActionPreference = 'Stop'
$runner = Join-Path $PSScriptRoot 'run-background.ps1'
if (-not (Test-Path -LiteralPath $runner)) {
    throw 'run-background.ps1 is missing.'
}
$identity = "$env:USERDOMAIN\$env:USERNAME"
$action = New-ScheduledTaskAction `
    -Execute 'powershell.exe' `
    -Argument ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $runner + '"') `
    -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $identity
$settings = New-ScheduledTaskSettingsSet `
    -RestartCount 20 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -StartWhenAvailable `
    -MultipleInstances IgnoreNew `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries
$principal = New-ScheduledTaskPrincipal `
    -UserId $identity `
    -LogonType Interactive `
    -RunLevel Limited
Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $action `
    -Trigger $trigger `
    -Settings $settings `
    -Principal $principal `
    -Description 'Runs the local Preop Inspector phone portal and restarts it after failure.' `
    -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName
Write-Host "Started $TaskName. The portal will also start at sign-in."
