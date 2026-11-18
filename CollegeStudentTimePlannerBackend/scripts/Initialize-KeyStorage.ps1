# Local development only. Production requires separate operators and protected recovery custody.
$ErrorActionPreference = 'Stop'
$keyStorageProject = Split-Path -Parent $PSScriptRoot
$keySecretDirectory = Join-Path $keyStorageProject '.secrets'
$keyInitPath = Join-Path $keySecretDirectory 'vault-init.json'
$keyTokenPath = Join-Path $keySecretDirectory 'vault-app-token'
$keyEncoding = New-Object System.Text.UTF8Encoding($false)
New-Item -ItemType Directory -Path $keySecretDirectory -Force | Out-Null
if (-not (Test-Path -LiteralPath $keyTokenPath)) {
    [System.IO.File]::WriteAllText($keyTokenPath, '', $keyEncoding)
}
docker compose --project-directory $keyStorageProject up -d mysql key-mysql vault
if ($LASTEXITCODE -ne 0) { throw 'Storage container startup failed.' }
$vaultReady = $false
for ($attempt = 0; $attempt -lt 30; $attempt++) {
    try {
        $vaultStatusRaw = docker compose --project-directory $keyStorageProject exec -T vault vault status -format=json 2>$null
        $vaultStatus = ($vaultStatusRaw -join "`n") | ConvertFrom-Json
        if ($null -ne $vaultStatus.initialized) { $vaultReady = $true; break }
    } catch { }
    Start-Sleep -Seconds 1
}
if (-not $vaultReady) { throw 'Vault did not respond.' }
if (-not $vaultStatus.initialized) {
    if (Test-Path -LiteralPath $keyInitPath) { throw 'A recovery file already exists for another Vault state; do not overwrite it.' }
    $keyInitRaw = docker compose --project-directory $keyStorageProject exec -T vault vault operator init -key-shares=1 -key-threshold=1 -format=json
    if ($LASTEXITCODE -ne 0) { throw 'Vault initialization failed.' }
    [System.IO.File]::WriteAllText($keyInitPath, ($keyInitRaw -join "`n"), $keyEncoding)
}
if (-not (Test-Path -LiteralPath $keyInitPath)) { throw 'Vault already initialized; restore the matching local recovery file or unseal with your operator.' }
$keyInit = [System.IO.File]::ReadAllText($keyInitPath) | ConvertFrom-Json
if ($vaultStatus.sealed) {
    $keyInit.unseal_keys_b64[0] | docker compose --project-directory $keyStorageProject exec -T vault sh -c 'read -r unseal; vault operator unseal "$unseal" >/dev/null'
    if ($LASTEXITCODE -ne 0) { throw 'Vault unseal failed.' }
}
if ((Get-Item -LiteralPath $keyTokenPath).Length -eq 0) {
    $keyTokenRaw = $keyInit.root_token | docker compose --project-directory $keyStorageProject exec -T vault sh /vault/config/setup.sh
    if ($LASTEXITCODE -ne 0) { throw 'Vault transit configuration failed.' }
    $keyTokenResponse = ($keyTokenRaw -join "`n") | ConvertFrom-Json
    [System.IO.File]::WriteAllText($keyTokenPath, $keyTokenResponse.auth.client_token, $keyEncoding)
} else {
    # Verify / renew the existing restricted token, never silently replace it with a root token.
    $keyAppToken = [System.IO.File]::ReadAllText($keyTokenPath)
    $keyAppToken | docker compose --project-directory $keyStorageProject exec -T vault sh /vault/config/setup.sh renew
    if ($LASTEXITCODE -ne 0) { throw 'Restricted token renewal failed; check Vault status and token validity. An expired token requires operator replacement.' }
}
Write-Output 'Local key storage initialized and unsealed. Recovery material is in ignored .secrets; protect and back it up separately.'
