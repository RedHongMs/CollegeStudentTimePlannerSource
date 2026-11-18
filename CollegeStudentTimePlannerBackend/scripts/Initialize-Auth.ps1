$ErrorActionPreference = 'Stop'
$authProject = Split-Path -Parent $PSScriptRoot
$authEnvPath = Join-Path $authProject '.env'
if (-not (Test-Path -LiteralPath $authEnvPath)) { throw 'Copy .env.example to .env and configure database passwords first.' }
$authEnv = [System.IO.File]::ReadAllText($authEnvPath)
$authEntry = [regex]::Match($authEnv, '(?m)^AUTH_SIGNING_KEY=([^\r\n]*)')
if ($authEntry.Success -and $authEntry.Groups[1].Value -match '^[0-9a-fA-F]{64}$') {
    Write-Output 'Existing authentication signing key preserved.'
    return
}
if ($authEntry.Success -and $authEntry.Groups[1].Value -ne 'replace_with_independent_random_64_hex_characters' -and $authEntry.Groups[1].Value -ne '') {
    throw 'Existing AUTH_SIGNING_KEY has an unexpected format; inspect locally. It was not overwritten.'
}
$authBytes = New-Object byte[] 32
$authRng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
try { $authRng.GetBytes($authBytes) } finally { $authRng.Dispose() }
$authValue = [BitConverter]::ToString($authBytes).Replace('-', '').ToLowerInvariant()
if ($authEntry.Success) {
    $authEnv = $authEnv.Substring(0, $authEntry.Index) + "AUTH_SIGNING_KEY=$authValue" + $authEnv.Substring($authEntry.Index + $authEntry.Length)
} else {
    $authEnv = $authEnv.TrimEnd("`r", "`n") + "`r`nAUTH_SIGNING_KEY=$authValue`r`n"
}
[System.IO.File]::WriteAllText($authEnvPath, $authEnv, (New-Object System.Text.UTF8Encoding($false)))
[Array]::Clear($authBytes, 0, $authBytes.Length)
Write-Output 'Independent authentication signing key initialized in ignored .env; value not displayed.'
