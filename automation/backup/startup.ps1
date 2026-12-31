# Per-user Windows logon launcher. The CLI still checks pause, recovery and worker locks.
param([ValidateSet('install','remove','status')] [string]$Action = 'status')
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$cli = Join-Path $PSScriptRoot 'cli.mjs'
$startup = [Environment]::GetFolderPath('Startup')
$hash = [Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($root))
$id = [BitConverter]::ToString($hash,0,6).Replace('-','')
$file = Join-Path $startup "Job Workspace Backup $id.lnk"
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$arguments = '"' + $cli + '" ensure'
$shell = New-Object -ComObject WScript.Shell
if (Test-Path -LiteralPath $file) {
    $link = $shell.CreateShortcut($file)
    if ($link.Arguments -ne $arguments -or $link.TargetPath -ne $node) {
        throw 'Existing logon shortcut belongs to a different installation.'
    }
    if ($Action -eq 'remove') { Remove-Item -LiteralPath $file }
} elseif ($Action -eq 'install') {
    if (Test-Path -LiteralPath (Join-Path $root '.local/recovery-required.json')) { throw 'Finish recovery first.' }
    $link = $shell.CreateShortcut($file)
    $link.TargetPath = $node
    $link.Arguments = $arguments
    $link.WorkingDirectory = $root
    $link.WindowStyle = 7
    $link.Description = 'Resume enabled private job workspace backups on sign-in'
    $link.Save()
}
[pscustomobject]@{ Registered = (Test-Path -LiteralPath $file); Action = $Action }