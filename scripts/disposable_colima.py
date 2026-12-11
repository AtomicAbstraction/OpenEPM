"""Owned Colima qualification lifecycle; never prepare or repair a shared VM.

Qualified tool pair: Colima 0.10.3 / Lima 2.2.0, VZ, default user-v2 network.
Colima sets up dnsmasq after Lima provisioning. The dependency hook repairs
the image's absent resolver before package installation. Normal package-cache
cleanup also avoids Colima's upgradable-package detection bug (#1611).
Colima remains the final DNS owner. Remove these hooks after a fresh upstream
image/tool pair passes without them; do not copy per-iteration recovery code.
Early SSH probes can race Lima's environment-triggered user termination and
enable-linger. The image's existing SSH condition gates the first login until
Lima user initialization has finished. This applies only to fresh owned VMs;
remove it when the qualified upstream boot sequence no longer has that race.

Call prepare(home, profile, evidence) with a new /private/tmp/epm-vm-* home,
an owned epm-* profile and an existing evidence directory. Call inspect() for
subsequent readiness, and cleanup() when the exact run no longer needs it.
Errors retain the owned lifecycle marker for inspection and explicit cleanup;
never rerun prepare() against a failed existing home. No shared VM changes,
boot-script replay, automatic recovery reboot or database snapshots are used.
"""
from __future__ import annotations

import datetime
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import time


GATEWAY = '192.168.5.2'
HOLD_BOOT_SSH = r'''set -eu
# Both Ubuntu ssh.service and ssh.socket honor this existing condition.
# Boot provisioning runs before regular Lima user/session initialization.
test ! -e /etc/ssh/sshd_not_to_be_run
umask 077
printf 'Open EPM disposable boot sequencing\n' > /etc/ssh/sshd_not_to_be_run
echo 'Open EPM qualification: SSH held for user initialization'
'''

RELEASE_BOOT_SSH = r'''#!/bin/sh
set -eu
test "$(cat /etc/ssh/sshd_not_to_be_run)" = 'Open EPM disposable boot sequencing'
# Do not release the first login if Lima failed to initialize the user.
test "$(loginctl show-user '{{.User}}' --property=Linger --value)" = yes
rm /etc/ssh/sshd_not_to_be_run
systemctl start ssh.service
echo 'Open EPM qualification: SSH released after user initialization'
'''

BOOTSTRAP_RESOLVER = r'''#!/bin/sh
set -eu
# Bounded to the same gateway configured in this owned Colima template.
if [ ! -e /etc/resolv.conf ]; then
    if [ -L /etc/resolv.conf ]; then
        resolver_target=$(readlink /etc/resolv.conf)
        echo "Open EPM qualification: dangling resolver target $resolver_target"
        case "$resolver_target" in
            /run/systemd/resolve/stub-resolv.conf|../run/systemd/resolve/stub-resolv.conf)
                rm /etc/resolv.conf ;;
            *) echo 'Unexpected resolver symlink; refusing to replace it' >&2; exit 1 ;;
        esac
    fi
    umask 022
    printf '# Bootstrap resolver; Colima replaces this after provisioning\nnameserver %s\n' \
        '__GATEWAY__' > /etc/resolv.conf
    echo 'Open EPM qualification: supplied missing bootstrap resolver'
else
    echo 'Open EPM qualification: existing resolver preserved'
fi
'''.replace('__GATEWAY__', GATEWAY)

PACKAGE_CACHE_CLEANUP = r'''#!/bin/sh
set -eu
command -v rsync
test "$(dpkg-query --show --showformat='${db:Status-Status}' dnsmasq)" = installed
# v0.10.3 mistakes an installed-but-upgradable dnsmasq for an absent package.
# Remove only disposable apt caches after dependency installation. This keeps
# installed versions intact and lets Colima perform its own final DNS setup.
apt-get clean
apt-get distclean
echo 'Open EPM qualification: dependency package caches removed'
'''


class PreparationError(RuntimeError):
    pass


KNOWN_CLOUD_DEPRECATION = (
    'Deprecated cloud-config provided: users.0.ssh-authorized-keys:  '
    'Deprecated in version 18.3. Use **ssh_authorized_keys** instead., '
    'users.0.uid:  Changed in version 22.3. The use of ``string`` type is deprecated. '
    'Use an ``integer`` instead.'
)


def checked(condition: bool, message: str) -> None:
    if not condition:
        raise PreparationError(message)


def shared_env() -> dict[str, str]:
    return {k: v for k, v in os.environ.items() if k not in (
        'COLIMA_HOME', 'COLIMA_PROFILE', 'LIMA_HOME', 'LIMA_INSTANCE',
        'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH')}


def owned_env(home: Path) -> dict[str, str]:
    return {**shared_env(), 'COLIMA_HOME': str(home)}


def output(args: list[str], *, env=None) -> str:
    return subprocess.check_output(args, env=env or shared_env(), text=True).strip()


def records(value: str) -> list[dict]:
    return [json.loads(line) for line in value.splitlines() if line.strip()]


def write(path: Path, value: dict) -> None:
    path.write_text(json.dumps(value, indent=2) + '\n')


def validate_identity(home: Path, profile: str) -> None:
    checked(home.is_absolute() and home.parent == Path('/private/tmp')
            and re.fullmatch(r'epm-vm-[a-z0-9-]+', home.name) is not None,
            'Disposable home must be a direct epm-vm-* directory in /private/tmp')
    checked(not home.is_symlink() and home.resolve() == home,
            'Disposable home cannot be a symlink')
    checked(re.fullmatch(r'epm-[a-z0-9-]{1,55}', profile) is not None,
            'Profile must be an explicit owned epm-* identity')


def shared_state() -> dict:
    network = Path.home() / '.colima/_lima/_networks/user-v2'
    pid = int((network / 'usernet_user-v2.pid').read_text())
    return {
        'pid': pid,
        'command': output(['ps', '-o', 'command=', '-p', str(pid)]),
        'leases': json.loads(output(['curl', '--silent', '--show-error', '--max-time', '5',
            '--unix-socket', str(network / 'user-v2_ep.sock'),
            'http://lima/services/dhcp/leases'])),
        'profiles': records(output(['colima', 'list', '--json'])),
        'context': output(['docker', 'context', 'show']),
    }


def verify_cloud_result(value: dict, returncode: int, stderr: str) -> None:
    checked(value.get('status') == 'done' and value.get('errors') == [],
            'Cloud-init did not complete successfully')
    errors = value.get('recoverable_errors')
    checked(isinstance(errors, dict) and set(errors) <= {'DEPRECATED'},
            'Unreviewed cloud-init recoverable error')
    warnings = errors.get('DEPRECATED', [])
    checked(isinstance(warnings, list) and all(
        message == KNOWN_CLOUD_DEPRECATION for message in warnings),
        'Unreviewed cloud-init deprecation')
    checked(returncode == 0 or (returncode == 1 and bool(warnings)
            and 'exit status 2' in stderr), 'Unexpected cloud-init command exit')


def wait_for_system_readiness(ssh: list[str], env: dict[str, str], evidence: Path,
                              *, label: str) -> None:
    """Wait for completed boot; never turn a degraded result into readiness."""
    path = evidence / (label + '-system.json')
    try:
        result = subprocess.run(ssh + ['systemctl', 'is-system-running', '--wait'],
                                env=env, text=True, capture_output=True, timeout=30)
    except subprocess.TimeoutExpired as error:
        write(path, {'passed': False, 'timedOut': True, 'timeoutSeconds': 30})
        raise PreparationError('Guest boot did not complete within 30 seconds') from error
    state = result.stdout.strip()
    ready = result.returncode == 0 and state == 'running'
    write(path, {'passed': ready, 'state': state, 'exitCode': result.returncode,
                 'stderr': result.stderr, 'waitedForCompletedBoot': True})
    checked(ready, f'Guest system is not ready: {state!r} (exit {result.returncode})')


def owner(home: Path, profile: str) -> dict:
    validate_identity(home, profile)
    marker = home / '.openepm-disposable.json'
    checked(marker.is_file() and not marker.is_symlink(), 'Owned lifecycle marker missing')
    value = json.loads(marker.read_text())
    checked(value.get('home') == str(home) and value.get('profile') == profile
            and value.get('uid') == os.getuid(), 'Owned lifecycle identity mismatch')
    return value


def inspect(home: Path, profile: str, evidence: Path, *, label: str = 'ready') -> dict:
    """Read actual guest state. A successful colima start is insufficient."""
    binding = owner(home, profile)
    env = owned_env(home)
    ssh = ['colima', '--profile', profile, 'ssh', '--']
    cloud = subprocess.run(ssh + ['sudo', '-n', 'cloud-init', 'status', '--format', 'json'],
                           env=env, text=True, capture_output=True, timeout=30)
    value = json.loads(cloud.stdout)
    write(evidence / (label + '-cloud.json'), {
        'exitCode': cloud.returncode, 'stderr': cloud.stderr, 'cloud': value})
    # Retain diagnostic evidence even when readiness is rejected.
    boot = subprocess.run(ssh + ['sudo', '-n', 'cat', '/var/log/cloud-init-output.log'],
                          env=env, text=True, capture_output=True, timeout=30)
    (evidence / (label + '-boot.log')).write_text(boot.stdout + boot.stderr)
    checked(boot.returncode == 0, 'Could not retain boot diagnostic evidence')
    verify_cloud_result(value, cloud.returncode, cloud.stderr)
    wait_for_system_readiness(ssh, env, evidence, label=label)
    checked(output(ssh + ['systemctl', 'is-active', 'cloud-final', 'dnsmasq', 'docker'],
                   env=env).splitlines() == ['active'] * 3, 'Boot, DNS or Docker is not active')
    subprocess.run(ssh + ['test', '!', '-e', '/etc/ssh/sshd_not_to_be_run'],
                   env=env, check=True, timeout=30)
    checked(output(ssh + ['which', 'rsync'], env=env) == '/usr/bin/rsync', 'rsync missing')
    checked(bool(output(ssh + ['getent', 'hosts', 'ports.ubuntu.com'], env=env)), 'DNS failed')
    context = json.loads(output(['docker', 'context', 'inspect', 'colima-' + profile]))
    checked(context[0]['Endpoints']['docker']['Host']
            == 'unix://' + str(home / profile / 'docker.sock'),
            'Docker context does not target the owned VM')
    info = json.loads(output(['docker', '--context', 'colima-' + profile,
                             'info', '--format', '{{json .}}']))
    checked(bool(info.get('ServerVersion')) and info.get('OSType') == 'linux',
            'Docker daemon is not ready')
    checked(shared_state() == binding['sharedBefore'], 'Shared runtime or network changed')
    result = {'passed': True, 'at': datetime.datetime.now(datetime.timezone.utc).isoformat(),
              'profile': profile, 'cloudInit': 'done', 'system': 'running',
              'dnsAndRsyncReady': True, 'dockerVersion': info['ServerVersion'],
              'sharedUnchanged': True}
    write(evidence / (label + '.json'), result)
    return result


def prepare(home: Path, profile: str, evidence: Path) -> dict:
    """Create one empty owned VM and reject any incomplete initial boot."""
    validate_identity(home, profile)
    checked(not home.exists(), 'Disposable home already exists; inspect it instead of restarting')
    checked(evidence.is_dir() and not evidence.is_symlink(), 'Evidence directory must exist')
    checked(output(['colima', 'version']).splitlines()[0] == 'colima version 0.10.3'
            and output(['limactl', '--version']) == 'limactl version 2.2.0',
            'Tool version changed; requalify bootstrap hook before reuse')
    contexts = output(['docker', 'context', 'ls', '--format', '{{.Name}}']).splitlines()
    checked('colima-' + profile not in contexts, 'Docker context already exists')
    before = shared_state()
    home.mkdir(mode=0o700)
    binding = {'home': str(home), 'profile': profile, 'uid': os.getuid(),
               'sharedBefore': before, 'createdAt': datetime.datetime.now(datetime.timezone.utc).isoformat()}
    write(home / '.openepm-disposable.json', binding)
    write(evidence / 'owner.json', binding)
    template = home / '_templates/default.yaml'
    template.parent.mkdir()
    # JSON is valid YAML; no extra configuration library or shell escaping.
    template.write_text(json.dumps({'network': {'gatewayAddress': GATEWAY},
        'provision': [{'mode': 'boot', 'script': HOLD_BOOT_SSH},
                      {'mode': 'dependency', 'script': BOOTSTRAP_RESOLVER},
                      {'mode': 'system', 'script': PACKAGE_CACHE_CLEANUP},
                      {'mode': 'system', 'script': RELEASE_BOOT_SSH}]}))
    command = ['colima', 'start', '--profile', profile, '--runtime', 'docker',
               '--arch', 'aarch64', '--cpu', '4', '--memory', '8',
               '--disk', '32', '--root-disk', '20', '--vm-type', 'vz',
               '--mount-type', 'virtiofs', '--mount', str(Path.home()) + ':w',
               '--activate=false', '--ssh-config=false']
    started = time.monotonic()
    with (evidence / 'startup.log').open('w') as log:
        result = subprocess.run(command, env=owned_env(home), stdout=log,
                                stderr=subprocess.STDOUT, timeout=600)
    write(evidence / 'start.json', {'command': command, 'exitCode': result.returncode,
                                  'seconds': round(time.monotonic() - started, 2)})
    checked(result.returncode == 0, 'Colima start failed; inspect retained startup log')
    config = home / '_lima' / ('colima-' + profile) / 'lima.yaml'
    (evidence / 'generated-lima.yaml').write_bytes(config.read_bytes())
    return inspect(home, profile, evidence)


def cleanup(home: Path, profile: str, evidence: Path) -> None:
    """Delete only this marked qualification VM, its disk, network and credentials."""
    binding = owner(home, profile)
    checked(shared_state() == binding['sharedBefore'], 'Shared state changed before cleanup')
    env = owned_env(home)
    profiles = records(output(['colima', 'list', '--json'], env=env))
    checked(all(p['name'] == profile for p in profiles), 'Unexpected profile in owned home')
    network = home / '_lima/_networks/user-v2'
    pidfile = network / 'usernet_user-v2.pid'
    pid = int(pidfile.read_text()) if pidfile.exists() else None
    command = None
    if pid is not None:
        process = subprocess.run(['ps', '-o', 'command=', '-p', str(pid)],
                                 text=True, capture_output=True)
        if process.returncode == 0:
            command = process.stdout.strip()
            checked(str(pidfile) in command and pid != binding['sharedBefore']['pid'],
                    'Network process identity does not belong to owned home')
    if profiles:
        subprocess.run(['colima', 'delete', '--profile', profile, '--data', '--force'],
                       env=env, check=True, timeout=120)
    checked(not records(output(['colima', 'list', '--json'], env=env)), 'Owned VM remains')
    disk_env = {**shared_env(), 'LIMA_HOME': str(home / '_lima')}
    for disk in records(output(['limactl', 'disk', 'list', '--json'], env=disk_env)):
        checked(disk['name'] == 'colima-' + profile and not disk['instance'],
                'Unexpected or attached disk; refusing cleanup')
        subprocess.run(['limactl', 'disk', 'delete', disk['name']], env=disk_env, check=True)
    checked(not records(output(['limactl', 'disk', 'list', '--json'], env=disk_env)),
            'Owned disk remains')
    if command:
        process = subprocess.run(['ps', '-o', 'command=', '-p', str(pid)],
                                 text=True, capture_output=True)
        if process.returncode == 0:
            checked(process.stdout.strip() == command, 'Network PID was reused')
            os.kill(pid, signal.SIGTERM)
            for _ in range(50):
                if subprocess.run(['ps', '-p', str(pid)], stdout=subprocess.DEVNULL).returncode:
                    break
                time.sleep(.2)
            else:
                raise PreparationError('Owned usernet did not exit')
    checked(shared_state() == binding['sharedBefore'], 'Shared state changed during cleanup')
    shutil.rmtree(home)
    write(evidence / 'cleanup.json', {'passed': True, 'homeRemoved': not home.exists(),
        'ownedVmDiskNetworkAndCredentialsRemoved': True, 'sharedUnchanged': True,
        'databaseSnapshotCreated': False, 'at': datetime.datetime.now(datetime.timezone.utc).isoformat()})
