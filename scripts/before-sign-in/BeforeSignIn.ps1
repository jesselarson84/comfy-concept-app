# BeforeSignIn.ps1 - the app and ComfyUI while nobody is signed in to Windows (COMFY-630).
# Runs as you from the task "Comfy UI before sign-in" (Install-BeforeSignIn.ps1), from the moment Windows starts, with no
# password kept anywhere. While someone is signed in it does nothing: the normal start-up (AtSignIn.ps1, the tray and
# the "ComfyUI Background" task) is in charge then.
# No Google Drive here: Windows gives it only to someone who signed in. Files waits with copying to Drive until then.
param(
    [switch]$PretendSignedOut, [switch]$NoComfy, [int]$Rounds = 0,  # for trying it by hand
    [int]$Port = 3100, [int]$EverySec = 5, [string]$Log = ""
)
$ErrorActionPreference = 'Continue'
$repo = Split-Path (Split-Path $PSScriptRoot)
$node = Join-Path $repo 'runtime\node.exe'
if (-not (Test-Path -LiteralPath $node)) { $node = 'node' }
$supervisor = Join-Path $repo 'scripts\comfy-background\ComfyBackground.ps1'
$log = if ($Log) { $Log } else { Join-Path $repo "data\server.log" }
function Say($m) { try { "$((Get-Date).ToUniversalTime().ToString("o")) before sign-in: $m" | Out-File -LiteralPath $log -Append -Encoding utf8 -ErrorAction Stop } catch {} }
# Signed in = the Windows desktop runs (also while the screen is locked).
function SignedIn { -not $PretendSignedOut -and [bool](Get-Process -Name explorer -ErrorAction SilentlyContinue) }
function Listening([int]$p) { [bool](Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue) }

$app = $null; $comfy = $null; $n = 0
while ($true) {
    if (-not (SignedIn)) {
        if (-not (Listening $Port) -and (-not $app -or $app.HasExited)) {
            Say 'starting the app'
            $app = Start-Process -FilePath "$env:SystemRoot\System32\cmd.exe" -ArgumentList ('/d /c ""' + $node + '" server\index.js >> "' + $log + '" 2>&1"') -WorkingDirectory $repo -WindowStyle Hidden -PassThru
        }
        if (-not $NoComfy -and (Test-Path -LiteralPath $supervisor) -and (-not $comfy -or $comfy.HasExited)) {
            $comfy = Start-Process -FilePath 'powershell.exe' -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $supervisor + '"') -WindowStyle Hidden -PassThru
        }
    }
    $n++; if ($Rounds -and $n -ge $Rounds) { break }
    Start-Sleep -Seconds $EverySec
}
if ($Rounds) { $app.Id }
