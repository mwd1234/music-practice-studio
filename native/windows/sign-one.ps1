#Requires -Version 7.0
# Inno Setup runs this once per executable. A throw must fail the entire build.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Path)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'Authenticode signing requires Windows.' }

$publisher = $env:MPS_WINDOWS_PUBLISHER
$thumbprint = $env:MPS_WINDOWS_CERT_SHA1
$dlib = $env:MPS_ARTIFACT_DLIB
$metadata = $env:MPS_ARTIFACT_METADATA
if ([string]::IsNullOrWhiteSpace($publisher)) {
    throw 'Set MPS_WINDOWS_PUBLISHER to the exact full signing certificate Subject.'
}
if (($thumbprint -and ($dlib -or $metadata)) -or (-not $thumbprint -and (-not $dlib -or -not $metadata))) {
    throw 'Set either MPS_WINDOWS_CERT_SHA1 or both MPS_ARTIFACT_DLIB and MPS_ARTIFACT_METADATA.'
}

function Get-MicrosoftTool([string]$File, [string]$Name) {
    if (-not [IO.Path]::IsPathFullyQualified($File) -or [IO.Path]::GetFileName($File) -ne $Name) {
        throw "Specify an absolute path to $Name."
    }
    $signature = Get-AuthenticodeSignature -LiteralPath $File
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.GetNameInfo('SimpleName', $false) -ne 'Microsoft Corporation') {
        throw "Expected a valid Microsoft Corporation signature on $Name."
    }
    return $File
}

function Assert-Publisher($Certificate) {
    if ($Certificate.Subject -ceq $Certificate.Issuer -or
        -not [string]::Equals($Certificate.Subject, $publisher, [StringComparison]::Ordinal) -or
        ($thumbprint -and $Certificate.Thumbprint -ne $thumbprint)) {
        throw 'Expected a CA-issued signing certificate matching the configured publisher and signing identity.'
    }
}

# Inno can supply temporary filenames. Check the executable itself, not its suffix.
$target = Get-Item -LiteralPath $Path
if ($target -isnot [IO.FileInfo] -or $target.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) {
    throw 'Sign only a regular executable file.'
}
$reader = [IO.BinaryReader]::new([IO.File]::OpenRead($target.FullName))
try {
    if ($reader.ReadUInt16() -ne 0x5A4D) { throw 'Missing MZ executable header.' }
    $reader.BaseStream.Position = 0x3C
    $reader.BaseStream.Position = $reader.ReadUInt32()
    if ($reader.ReadUInt32() -ne 0x4550) { throw 'Missing PE executable header.' }
} finally {
    $reader.Dispose()
}

$tool = $env:MPS_SIGNTOOL
if (-not $tool) {
    $sdk = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
    $tool = Get-ChildItem -LiteralPath $sdk -Directory -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match '^10\.0\.\d+\.\d+$' } |
        Sort-Object { [version]$_.Name } -Descending |
        ForEach-Object { Join-Path $_.FullName 'x64\signtool.exe' } |
        Where-Object { [IO.File]::Exists($_) } |
        Select-Object -First 1
    if (-not $tool) { throw 'Install the Windows SDK signing tools or set MPS_SIGNTOOL.' }
}
$tool = Get-MicrosoftTool $tool 'signtool.exe'

if ($thumbprint) {
    if ($thumbprint -notmatch '\A[0-9A-Fa-f]{40}\z') { throw 'Expected a 40-digit hex certificate thumbprint.' }
    $cert = Get-Item -LiteralPath "Cert:\CurrentUser\My\$thumbprint"
    Assert-Publisher $cert
    if (-not $cert.HasPrivateKey -or -not $cert.Verify()) {
        throw 'The signing certificate needs a trusted, valid chain and an accessible private key.'
    }
    # /sha1 selects a certificate. The file and RFC 3161 timestamp both use SHA-256.
    $identity = @('/s', 'My', '/sha1', $thumbprint)
    $timestamp = 'http://timestamp.digicert.com'
} else {
    $dlib = Get-MicrosoftTool $dlib 'Azure.CodeSigning.Dlib.dll'
    if (-not [IO.Path]::IsPathFullyQualified($metadata)) { throw 'MPS_ARTIFACT_METADATA must be an absolute path.' }
    $profile = Get-Content -LiteralPath $metadata -Raw | ConvertFrom-Json -AsHashtable
    if ($profile['Endpoint'] -notmatch '\Ahttps://[a-z0-9]+\.codesigning\.azure\.net/?\z' -or
        [string]::IsNullOrWhiteSpace($profile['CodeSigningAccountName']) -or
        [string]::IsNullOrWhiteSpace($profile['CertificateProfileName'])) {
        throw 'Expected an Artifact Signing regional endpoint, account and certificate profile in the metadata file.'
    }
    $identity = @('/dlib', $dlib, '/dmdf', $metadata)
    $timestamp = 'http://timestamp.acs.microsoft.com'
}

& $tool sign /fd SHA256 /tr $timestamp /td SHA256 @identity $target.FullName
if ($LASTEXITCODE -ne 0) { throw "SignTool signing failed or warned (exit $LASTEXITCODE)." }
& $tool verify /pa /all /tw /v $target.FullName
if ($LASTEXITCODE -ne 0) { throw "SignTool verification failed or warned (exit $LASTEXITCODE)." }
$signed = Get-AuthenticodeSignature -LiteralPath $target.FullName
if ($signed.Status -ne 'Valid' -or $signed.SignatureType -ne 'Authenticode' -or -not $signed.TimeStamperCertificate) {
    throw 'Expected a valid embedded Authenticode signature with a trusted timestamp.'
}
Assert-Publisher $signed.SignerCertificate
