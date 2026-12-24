#requires -Version 7.0
# Run under a clean Windows account. Never repair a developer's own installation.
param(
    [Parameter(Mandatory)][string] $Installer,
    [switch] $Signed
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\trust.ps1"
$Installer = (Get-Item -LiteralPath $Installer).FullName
if ($Signed) { $publisher = Get-StudioPublisher $Installer }
elseif (!$Installer.EndsWith('-TEST.exe')) { throw 'Use -Signed to check a distribution installer.' }

$name = 'Music Practice Studio'
$shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) "$name.lnk"
$desktop = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) "$name.lnk"
$registration = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{822BF8C0-3EE2-4414-B1F3-4CD603C2349D}_is1'
foreach ($path in $registration, $shortcut, $desktop, "$env:LOCALAPPDATA\Programs\$name") {
    if (Test-Path -LiteralPath $path) { throw "Use a clean test account. Found $path" }
}
$id = [guid]::NewGuid().ToString()
$root = Join-Path ([IO.Path]::GetTempPath()) "Studio test $id"
$app = Join-Path $root "Programs\$name"
$library = Join-Path $root "$name\Library"
$marker = Join-Path $library 'practice-test.txt'
$launcher = Join-Path $app "$name.exe"
$remove = Join-Path $app 'unins000.exe'
$silent = '/VERYSILENT /SUPPRESSMSGBOXES /SP- /NORESTART'
$local = 'http://127.0.0.1:8765'

function Invoke-Setup([string] $File, [string] $Options) {
    $process = Start-Process -FilePath $File -ArgumentList $Options -Wait -PassThru
    if ($process.ExitCode -ne 0) { throw "$File failed with exit code $($process.ExitCode)" }
}

function Start-Studio([string] $Mode) {
    $info = [Diagnostics.ProcessStartInfo]::new($launcher, $Mode)
    $info.UseShellExecute = $false
    $info.Environment['LOCALAPPDATA'] = $root
    return [Diagnostics.Process]::Start($info)
}

function Wait-ForSuccess($Process) {
    if (!$Process.WaitForExit(35000)) {
        $Process.Kill()
        throw 'The test launcher timed out.'
    }
    if ($Process.ExitCode -ne 0) { throw "Launcher failed with exit code $($Process.ExitCode)" }
}

function Assert-StudioPortFree {
    $client = [Net.Sockets.TcpClient]::new()
    try {
        $client.Connect([Net.IPAddress]::Loopback, 8765)
        throw 'The Studio test port is already in use.'
    } catch [Net.Sockets.SocketException] {
        if ($_.Exception.SocketErrorCode -ne 'ConnectionRefused') { throw }
    } finally { $client.Dispose() }
}

function Test-Desktop {
    Assert-StudioPortFree
    $process = Start-Studio '--no-browser'
    try {
        $ready = $false
        for ($i = 0; $i -lt 50; $i++) {
            Start-Sleep -Milliseconds 200
            $process.Refresh()
            if ($process.HasExited) { throw 'Studio exited before it was ready.' }
            if (!$process.MainWindowHandle) { continue }
            try {
                $page = Invoke-WebRequest "$local/studio/" -NoProxy -TimeoutSec 2
                $ready = $page.StatusCode -eq 200 -and $page.Headers['X-Studio-Instance']
                if ($ready) { break }
            } catch [System.Net.Http.HttpRequestException] { continue }
        }
        if (!$ready) { throw 'The installed Studio did not serve its home screen.' }
        $null = Invoke-RestMethod "$local/api/library" -Headers @{ 'X-Piano-Library' = '1' } -NoProxy -TimeoutSec 5
        if (!(Test-Path -LiteralPath $library -PathType Container)) { throw 'The library was not isolated.' }
        if (!(Test-Path -LiteralPath $marker)) { [IO.File]::WriteAllText($marker, $id) }
        if ([IO.File]::ReadAllText($marker) -ne $id) { throw 'Unexpected practice data.' }
        Wait-ForSuccess (Start-Studio '--no-browser')
        if ($process.HasExited) { throw 'The second launch stopped the original window.' }
    } finally {
        if (!$process.HasExited) {
            $null = $process.CloseMainWindow()
            Wait-ForSuccess $process
        }
    }
    # A still-running Node child would prevent a repair or uninstall.
    Assert-StudioPortFree
}

Write-Host "Testing installation under $root"
$action = $null
if (Test-Path -LiteralPath $root) { throw "Temporary path already exists at $root" }
try {
    $null = New-Item -ItemType Directory -Path $root
    foreach ($action in 'Install', 'Reinstall') {
        Write-Host "$action and launch"
        Invoke-Setup $Installer "$silent /DIR=""$app"""
        foreach ($path in $launcher, $remove, $shortcut, $registration, "$app\runtime\LICENSE", "$app\Getting Started.txt") {
            if (!(Test-Path -LiteralPath $path)) { throw "Missing $path" }
        }
        if (Test-Path -LiteralPath $desktop) { throw 'Desktop shortcut should be opt-in.' }
        if ($Signed -and (Get-StudioPublisher $launcher) -cne $publisher) { throw 'Unexpected launcher publisher.' }
        if ($Signed -and (Get-StudioPublisher $remove) -cne $publisher) { throw 'Unexpected uninstaller publisher.' }
        if ($action -eq 'Reinstall' -and [IO.File]::ReadAllText($marker) -ne $id) { throw 'Reinstall changed practice data.' }
        Wait-ForSuccess (Start-Studio '--smoke')
        Test-Desktop
    }
} finally {
    if (Test-Path -LiteralPath $remove) {
        if ($Signed -and (Get-StudioPublisher $remove) -cne $publisher) { throw 'Unexpected uninstaller publisher.' }
        Invoke-Setup $remove $silent
    }
    foreach ($path in $launcher, $remove, $shortcut, $registration, "$app\runtime\node.exe") {
        if (Test-Path -LiteralPath $path) { throw "Uninstall left $path" }
    }
    if (Test-Path -LiteralPath $marker) {
        if ([IO.File]::ReadAllText($marker) -ne $id) { throw 'Uninstall changed practice data.' }
        [IO.File]::Delete($marker)
    } elseif ($action -eq 'Reinstall') { throw 'Uninstall removed practice data.' }
    # Only remove empty directories. Preserve unexpected files for inspection.
    foreach ($dir in $app, "$root\Programs", $library, "$root\$name", $root) {
        if (Test-Path -LiteralPath $dir) { [IO.Directory]::Delete($dir) }
    }
}
Write-Host 'Windows install, scanner check, launch, reopen, quit, repair, library retention and uninstall passed.'
