#!/bin/sh
set -eu
IFS= read -r VAULT_TOKEN
VAULT_TOKEN=$(printf '%s' "$VAULT_TOKEN" | tr -d '\r')
export VAULT_TOKEN
if [ "${1:-setup}" = "renew" ]; then
  vault token renew >/dev/null
  exit 0
fi
# Re-running initialization must preserve the existing transit key and all its versions.
if ! vault secrets list -format=json | grep -q '"transit/"'; then
  vault secrets enable -path=transit transit >/dev/null
fi
if ! vault read transit/keys/data-keys >/dev/null 2>&1; then
  vault write transit/keys/data-keys type=aes256-gcm96 derived=true exportable=false allow_plaintext_backup=false >/dev/null
fi
vault policy write planner-storage - >/dev/null <<'POLICY'
path "transit/encrypt/data-keys" { capabilities = ["update"] }
path "transit/decrypt/data-keys" { capabilities = ["update"] }
path "auth/token/renew-self" { capabilities = ["update"] }
POLICY
vault token create -orphan -no-default-policy -policy=planner-storage -period=24h -format=json
