param([ValidateSet('normal','seed','verify')][string]$Mode = 'normal')
$ErrorActionPreference = 'Stop'
$testStorageProject = Split-Path -Parent $PSScriptRoot
$testStorageSecrets = Join-Path $testStorageProject '.secrets'
$testStorageState = Join-Path $testStorageSecrets 'test-state'
New-Item -ItemType Directory -Path $testStorageState -Force | Out-Null
# The build image is separate from the small production runtime.
docker build --target builder -t college-student-time-planner-backend-check $testStorageProject
if ($LASTEXITCODE -ne 0) { throw 'Test image build failed.' }
docker run --rm --network college-student-time-planner_default --network college-student-time-planner_key_private --env TEST_DOCKER_NETWORK=1 --env "STORAGE_RECOVERY_MODE=$Mode" --mount "type=bind,source=$testStorageProject\.env,target=/app/.env,readonly" --mount "type=bind,source=$testStorageSecrets\vault-app-token,target=/run/secrets/vault_app_token,readonly" --mount "type=bind,source=$testStorageState,target=/test-state" college-student-time-planner-backend-check cargo test --locked --release -- --include-ignored
if ($LASTEXITCODE -ne 0) { throw 'Storage verification failed; preserve fixture and inspect before cleanup.' }
