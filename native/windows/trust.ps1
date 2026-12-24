function Get-StudioPublisher([string] $Path) {
    $signature = Get-AuthenticodeSignature -LiteralPath $Path
    if ($signature.Status -ne 'Valid' -or $signature.SignatureType -ne 'Authenticode' -or
        !$signature.SignerCertificate -or !$signature.TimeStamperCertificate) {
        throw "A trusted Authenticode signature and timestamp are required on $Path. $($signature.StatusMessage)"
    }
    $subject = $signature.SignerCertificate.Subject
    if (!$subject -or ($env:MPS_WINDOWS_PUBLISHER -and $env:MPS_WINDOWS_PUBLISHER -cne $subject)) {
        throw "Unexpected publisher on $Path"
    }
    return $subject
}
