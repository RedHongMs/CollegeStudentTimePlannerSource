"""Initialize a fresh Linux cloud environment without printing credentials.

Run from the backend deployment directory, as its owner, with passwordless sudo
for Docker. Reuses matching Vault state and never overwrites an existing .env.
"""
from pathlib import Path
import json
import os
import secrets
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parent.parent
os.chdir(ROOT)
os.umask(0o077)
COMPOSE = ['sudo', '-n', 'docker', 'compose', '-f', 'compose.yaml', '-f', 'compose.cloud.yaml']


def docker(*args, input_text=None, accepted=(0,)):
    result = subprocess.run(COMPOSE + list(args), input=input_text, capture_output=True, text=True)
    if result.returncode not in accepted:
        # Captured output can contain credentials, so report only the failing step.
        raise RuntimeError('Docker step failed: ' + ' '.join(args[:3]))
    return result.stdout


def main():
    hostname = os.environ.get('CLOUD_API_HOST', '')
    if not hostname or any(c not in 'abcdefghijklmnopqrstuvwxyz0123456789.-' for c in hostname):
        raise RuntimeError('Set CLOUD_API_HOST to a lowercase DNS hostname.')
    env_path = ROOT / '.env'
    if not env_path.exists():
        values = {
            key: secrets.token_hex(32) for key in (
                'MYSQL_PASSWORD', 'MYSQL_ROOT_PASSWORD', 'KEY_MYSQL_PASSWORD',
                'KEY_MYSQL_ROOT_PASSWORD', 'AUTH_SIGNING_KEY')
        }
        values['CLOUD_API_HOST'] = hostname
        lines = []
        for line in (ROOT / '.env.example').read_text().splitlines():
            key = line.partition('=')[0]
            lines.append(key + '=' + values[key] if key in values else line)
        if not any(line.startswith('CLOUD_API_HOST=') for line in lines):
            lines.append('CLOUD_API_HOST=' + hostname)
        with env_path.open('x') as output:
            output.write('\n'.join(lines) + '\n')
    else:
        configured = [line.partition('=')[2] for line in env_path.read_text().splitlines()
                      if line.startswith('CLOUD_API_HOST=')]
        if configured != [hostname]:
            raise RuntimeError('Existing .env hostname differs; inspect locally before continuing.')
    os.chmod(env_path, 0o600)

    secret_dir = ROOT / '.secrets'
    secret_dir.mkdir(mode=0o700, exist_ok=True)
    os.chmod(secret_dir, 0o700)
    token_path = secret_dir / 'vault-app-token'
    recovery_path = secret_dir / 'vault-init.json'
    if not token_path.exists():
        token_path.touch(mode=0o600, exist_ok=False)
    docker('up', '-d', '--pull', 'never', 'mysql', 'key-mysql', 'vault')
    status = None
    for _ in range(40):
        try:
            raw = docker('exec', '-T', 'vault', 'vault', 'status', '-format=json', accepted=(0, 2))
            status = json.loads(raw)
            break
        except (RuntimeError, json.JSONDecodeError):
            time.sleep(1)
    if status is None:
        raise RuntimeError('Vault did not respond.')
    if not status['initialized']:
        if recovery_path.exists():
            raise RuntimeError('Recovery file exists for another Vault state; not overwritten.')
        recovery = docker('exec', '-T', 'vault', 'vault', 'operator', 'init',
                          '-key-shares=1', '-key-threshold=1', '-format=json')
        with recovery_path.open('x') as output:
            output.write(recovery)
    if not recovery_path.exists():
        raise RuntimeError('Existing Vault requires its matching recovery material.')
    os.chmod(recovery_path, 0o600)
    recovery = json.loads(recovery_path.read_text())
    if status['sealed']:
        docker('exec', '-T', 'vault', 'sh', '-c',
               'read -r unseal; vault operator unseal "$unseal" >/dev/null',
               input_text=recovery['unseal_keys_b64'][0] + '\n')
    if token_path.stat().st_size == 0:
        response = docker('exec', '-T', 'vault', 'sh', '/vault/config/setup.sh',
                          input_text=recovery['root_token'] + '\n')
        token_path.write_text(json.loads(response)['auth']['client_token'])
    else:
        docker('exec', '-T', 'vault', 'sh', '/vault/config/setup.sh', 'renew',
               input_text=token_path.read_text() + '\n')
    subprocess.run(['sudo', '-n', 'chown', f'{os.getuid()}:10001', str(token_path)], check=True)
    os.chmod(token_path, 0o640)
    print('Cloud storage initialized/unsealed; existing credentials and volumes preserved.')


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print('Initialization stopped: ' + str(error), file=sys.stderr)
        sys.exit(1)
