#requires -Version 7.0
# Build inside a disposable Windows stage prepared by the release packager.
param(
    [Parameter(Mandatory)][string] $Stage,
    [Parameter(Mandatory)][string] $Output,
    [ValidateNotNullOrEmpty()][string] $Signer
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
. "$PSScriptRoot\trust.ps1"

$Stage = (Get-Item -LiteralPath $Stage).FullName
$Output = [IO.Directory]::CreateDirectory($Output).FullName
$base = 'Music-Practice-Studio-Windows-x64-Setup'
if ($PSBoundParameters.ContainsKey('Signer')) {
    $Signer = (Get-Item -LiteralPath $Signer).FullName
    if (![IO.File]::Exists($Signer) -or [IO.Path]::GetExtension($Signer) -ne '.ps1') { throw 'Expected a signing script.' }
} else {
    $base += '-TEST'
    Write-Warning 'Unsigned setup for local testing only. Do not distribute.'
}
$installer = Join-Path $Stage "$base.exe"
$destination = Join-Path $Output "$base.exe"
$launcher = Join-Path $Stage 'Music Practice Studio.exe'
foreach ($path in $launcher, $installer, $destination) {
    if (Test-Path -LiteralPath $path) { throw "Refusing to replace $path" }
}

$release = Get-Content -Raw -LiteralPath "$Stage\studio-release.json" | ConvertFrom-Json
$version = $release.version
if ($release.name -ne 'music-practice-studio' -or $version -notmatch '^\d{1,5}\.\d{1,5}\.\d{1,5}$') {
    throw 'Expected a Music Practice Studio release with a numeric major.minor.patch version.'
}
$csc = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$iscc = "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe"
if (!(Test-Path -LiteralPath $iscc)) { $iscc = (Get-Command ISCC.exe -CommandType Application).Source }
$versionFile = Join-Path $Stage "$([guid]::NewGuid()).cs"
try {
    Set-Content -LiteralPath $versionFile -Encoding ascii -Value ('[assembly: System.Reflection.AssemblyVersion("{0}.0")]' -f $version)
    & $csc /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 "/out:$launcher" `
        "/win32icon:$PSScriptRoot\..\studio.ico" "/win32manifest:$PSScriptRoot\Studio.manifest" `
        /reference:System.Windows.Forms.dll /reference:System.Drawing.dll "$PSScriptRoot\Studio.cs" $versionFile
    if ($LASTEXITCODE -ne 0) { throw 'Failed to compile the Windows launcher.' }
} finally {
    if (Test-Path -LiteralPath $versionFile -PathType Leaf) { Remove-Item -LiteralPath $versionFile }
}

$options = @("/DStage=$Stage", "/DStudioVersion=$version", "/O$Stage", "/F$base")
if ($Signer) {
    $shell = Join-Path $PSHOME 'pwsh.exe'
    & $shell -NoProfile -NonInteractive -File $Signer -Path $launcher
    if ($LASTEXITCODE -ne 0) { throw 'Failed to sign the Windows launcher.' }
    $publisher = Get-StudioPublisher $launcher

    # Sign from inside Inno Setup so the embedded uninstaller is signed too.
    # Inno expands $q as a quotation mark and $f as a quoted absolute filename.
    $command = '/Sstudio=$q{0}$q -NoProfile -NonInteractive -File $q{1}$q -Path $f'
    $options += '/DSignedBuild'
    $options += ($command -f $shell.Replace('$', '$$'), $Signer.Replace('$', '$$'))
}
& $iscc @options "$PSScriptRoot\setup.iss"
if ($LASTEXITCODE -ne 0) { throw 'Inno Setup compilation failed.' }
if ($Signer -and (Get-StudioPublisher $installer) -cne $publisher) {
    throw 'The installer and launcher must have the same publisher.'
}
[IO.File]::Move($installer, $destination)
Write-Host "Created $destination"
