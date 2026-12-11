import fcntl
import hashlib
import json
import os
import shlex
import shutil
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'deploy' / 'release' / 'epmctl'
SCHEMA = ROOT / 'deploy' / 'release' / 'release-manifest.schema.json'
EXAMPLE = ROOT / 'deploy' / 'release' / 'release-manifest.example.json'
COMPOSE = ROOT / 'deploy' / 'release' / 'compose.yaml'
IDENTITY_COMPOSE = ROOT / 'deploy' / 'release' / 'compose.identity.yaml'
ENV_EXAMPLE = ROOT / 'deploy' / 'release' / 'openepm.env.example'
SOURCE_MANIFEST = ROOT / 'deploy' / 'release' / 'source-package.manifest.json'
LAUNCHER_INSTALLER = ROOT / 'deploy' / 'release' / 'install-sandbox-launcher'
LAUNCHER_UNIT = ROOT / 'deploy' / 'release' / 'host' / 'openepm-sandbox-launcher.service'
LAUNCHER_BUILDER = ROOT / 'scripts' / 'build_openepm_sandbox_launcher.py'

class ReleaseControllerTests(unittest.TestCase):

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name).resolve()
        self.release_dir = self.root / 'release'
        self.release_dir.mkdir()
        ingress = ROOT / 'scripts/openepm_release_ingress.py'
        shutil.copyfile(ingress, self.release_dir / ingress.name)
        self.maintenance_dir = self.root / 'release-maintenance'
        for relative in ('python-authoring-catalog.empty.json', 'proxy/openepm-base.yaml.template', 'proxy/traefik.yaml',
                         'operations/otel-collector.yaml'):
            asset = self.root / relative
            asset.parent.mkdir(exist_ok=True)
            shutil.copyfile(ROOT / 'deploy' / relative, asset)
        self.script = self.release_dir / 'epmctl'
        self.script.write_bytes(SCRIPT.read_bytes().replace(
            b'/run/openepm-release-maintenance',
            shlex.quote(str(self.maintenance_dir)).encode()))
        self.script.chmod(SCRIPT.stat().st_mode)
        self.bin = self.root / 'bin'
        self.bin.mkdir()
        self.log = self.root / 'docker.log'
        self.compose = self.root / 'compose.yaml'
        self.identity_compose = self.root / 'compose.identity.yaml'
        self.environment = self.root / 'openepm.env'
        self.release_manifest = self.root / 'release-manifest.json'
        self.release_signature = self.root / 'release-manifest.sig'
        self.release_inventory = self.root / 'release-inventory.json'
        self.signing_root = self.root / 'offline-root-public.pem'
        self.signing_policy = self.root / 'signing-trust-policy.json'
        self.signing_policy_signature = self.root / 'signing-trust-policy.sig'
        self.signing_sequence_state = self.root / 'state' / 'trust-sequence'
        self.bootstrap_verifier = self.release_dir / 'verify_openepm_release_bootstrap.py'
        self.compose.write_text('services: {}\n')
        self.identity_compose.write_text('services: {}\n')
        digest = '0' * 64
        images = ('APPLICATION', 'DATABASE', 'OPERATIONS', 'BUILDER', 'IDENTITY', 'PROXY', 'BROWSER_GATEWAY', 'BROWSER_SESSION_STORE', 'OTEL_COLLECTOR')
        self.environment.write_text(''.join((f'EPM_{name}_IMAGE=registry.invalid/{name.lower()}@sha256:{digest}\n' for name in images)) + 'EPM_IDENTITY_MODE=bundled\n' + 'EPM_ENCRYPTION_AT_REST_MODE=deployment-volume\n' + f"EPM_ENCRYPTED_VOLUME_PATHS={self.root / 'docker'} {self.root / 'export'} {self.root / 'secrets'} {self.root / 'tls'} {self.root / 'proxy'}\n" + f"EPM_SECRETS_DIR={self.root / 'secrets'}\n" + f"EPM_TLS_DIR={self.root / 'tls'}\n" + f"EPM_PROXY_CONFIG_DIR={self.root / 'proxy'}\n" + 'EPM_PUBLIC_HOST=epm.example.invalid\n' + 'EPM_IDENTITY_PUBLIC_HOST=identity.example.invalid\n' + 'EPM_OIDC_ISSUER=https://identity.example.invalid/realms/openepm\n' + 'EPM_OIDC_JWKS_URL=https://identity:8443/realms/openepm/protocol/openid-connect/certs\n' + 'EPM_OIDC_ALLOW_INTERNAL_HTTP_JWKS=\n' + 'EPM_KEYCLOAK_DIRECTORY_URL=https://identity:8443\n' + 'EPM_OIDC_AUD_MCP=openepm-mcp\n' + 'EPM_OIDC_AUD_WEB=openepm-web\n' + f"EPM_BACKUP_EXPORT_DIR={self.root / 'export'}\n" + f"EPM_SANDBOX_SOCKET_DIR={self.root / 'run'}\n" + 'EPM_PLATFORM_OPERATOR_ISSUER=https://identity.example.invalid/realms/openepm\n')
        self.release_inventory.write_bytes((ROOT / 'deploy/release/release-inventory.json').read_bytes())
        inventory_sha = hashlib.sha256(self.release_inventory.read_bytes()).hexdigest()
        self.release_manifest.write_text(json.dumps({'format': 'openepm-release-manifest-v3', 'status': 'final-qualified', 'schemaMigration': '0393_fixture.sql', 'architectures': ['linux/amd64'], 'images': {'operations': {'reference': 'registry.invalid/operations', 'digests': {'linux/amd64': 'sha256:' + digest}}}, 'artifacts': {'inventory': {'path': self.release_inventory.name, 'sha256': inventory_sha}}}, sort_keys=True) + '\n')
        self.release_signature.write_text('fixture-signature\n')
        self.signing_root.write_text('fixture-offline-root-public-key\n')
        self.signing_policy.write_text('{"fixture":true}\n')
        self.signing_policy_signature.write_text('fixture-policy-signature\n')
        self.bootstrap_verifier.write_text(
            'import os, sys\n'
            'minimum = int(sys.argv[sys.argv.index("--minimum-trust-policy-sequence") + 1])\n'
            'sequence = int(os.environ.get("TEST_BOOTSTRAP_SEQUENCE", "7"))\n'
            'sys.exit(9) if os.environ.get("TEST_BOOTSTRAP_FAIL") == "1" or minimum > sequence else None\n'
            'print(sequence)\n')
        self.secrets = self.root / 'secrets'
        self.secrets.mkdir()
        (self.root / 'tls').mkdir()
        (self.root / 'docker').mkdir()
        (self.root / 'export').mkdir()
        (self.root / 'tls' / 'tls.crt').write_text('certificate\n')
        (self.root / 'tls' / 'tls.key').write_text('private-key\n')
        self.profiles = self.secrets / 'epm_python_builder_profiles.json'
        self.key = self.secrets / 'epm_sandbox_control_key'
        self.profiles.write_text('{"profiles":[]}\n')
        self.key.write_bytes(b'k' * 32)
        for name in ('epm_postgres_password', 'control_postgres_password', 'epm_provision_dsn', 'epm_lifecycle_dsn', 'epm_security_dsn', 'epm_access_dsn', 'epm_runtime_dsn', 'epm_worker_dsn', 'epm_python_coordinator_dsn', 'epm_python_coordinator_password', 'epm_python_build_capability_key', 'epm_admin_dsn', 'control_admin_dsn', 'epm_preview_secret', 'oidc_client_secret', 'keycloak_database_url', 'keycloak_database_username', 'keycloak_database_password', 'keycloak_bootstrap_config.json', 'keycloak_admin_username', 'keycloak_admin_password', 'keycloak_directory_client_secret', 'keycloak_web_client_secret', 'keycloak_initial_admin_password', 'keycloak_internal_tls_certificate', 'keycloak_internal_tls_private_key', 'keycloak_internal_ca_certificate', 'browser_gateway.cfg', 'browser_gateway_alpha.yaml', 'browser_session_store.conf', 'backup_encryption_key', 'epm_runtime_password', 'epm_access_password', 'epm_worker_password', 'epm_lifecycle_password', 'epm_provision_password', 'epm_security_password'):
            (self.secrets / name).write_text('s' * 32)
        self.socket_path = self.root / 'sandbox-launcher.sock'
        self.socket_server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.socket_server.bind(str(self.socket_path))
        self._program('runsc', '#!/bin/sh\n[ "${1:-}" = --version ] && exit 0\nexit 1\n')
        self._program('curl', '#!/bin/sh\n[ "${TEST_CURL_FAIL:-0}" = 0 ]\n')
        self._program('python3', """#!/bin/sh
case "${2:-}" in
    */openepm_release_ingress.py)
        printf 'public-ingress-probe %s\\n' "$*" >> "$TEST_DOCKER_LOG"
        if [ "${TEST_UPGRADE_RENDERED_ROUTE_DRIFT_PHASE:-}" = ingress ]; then
            printf '\\n# candidate routes changed during public ingress\\n' >> "$TEST_UPGRADE_RENDERED_ROUTE_FILE"
        fi
        if [ "${TEST_PUBLIC_INGRESS_FAIL:-0}" = 1 ]; then
            printf '%s\\n' 'epmctl: public MCP OAuth metadata differs from the release' >&2
            exit 69
        fi
        exit 0
        ;;
esac
exec """ + shlex.quote(sys.executable) + ' "$@"\n')
        self._program('uname', '#!/bin/sh\n[ "${1:-}" = -s ] && { printf \'Linux\\n\'; exit 0; }\nprintf \'%s\\n\' "${TEST_MACHINE:-x86_64}"\n')
        self._program('lsb_release', '#!/bin/sh\n[ "${1:-}" = -is ] && printf \'%s\\n\' "${TEST_OS_ID:-Ubuntu}"\n')
        self._program('findmnt', "#!/bin/sh\nprintf '/dev/mapper/openepm-crypt\\n'\n")
        self._program('lsblk', '#!/bin/sh\nprintf \'%s\\n\' "${TEST_BLOCK_TYPE:-crypt}"\n')
        self._program('cryptsetup', '#!/bin/sh\nprintf \'  type:  %s\\n\' "${TEST_CRYPT_TYPE:-LUKS2}"\n')
        self._program('dmsetup', '#!/bin/sh\n[ "${TEST_DM_CRYPT:-1}" = 1 ] && printf \'0 1 crypt aes-xts-plain64 redacted 0 8:1 0\\n\'\n')
        self._program('realpath', '#!/bin/sh\nfor value in "$@"; do result=$value; done\nprintf \'%s\\n\' "$result"\n')
        self._program('openssl', '#!/bin/sh\n[ "${TEST_OPENSSL_FAIL:-0}" = 0 ]\n')
        self._program('docker', '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$TEST_DOCKER_LOG"\nif [ -n "${TEST_DOCKER_FAIL_ONCE_CONTAINS:-}" ]; then\n  case "$*" in *"$TEST_DOCKER_FAIL_ONCE_CONTAINS"*)\n    if [ ! -e "$TEST_DOCKER_FAIL_ONCE_MARKER" ]; then\n      : > "$TEST_DOCKER_FAIL_ONCE_MARKER"; exit 9\n    fi;;\n  esac\nfi\ncase "$*" in *"${TEST_DOCKER_FAIL_CONTAINS:-__never__}"*) exit 9 ;; esac\ncase "$*" in *"${TEST_DOCKER_FAIL_CONTAINS_2:-__never__}"*) exit 9 ;; esac\ncase "$*" in\n  "info --format {{.DockerRootDir}}") printf \'%s\n\' "$TEST_DOCKER_ROOT"; exit 0 ;;\nesac\ncase "$1 ${2:-}" in\n  "compose version") exit 0 ;;\n  "info --format") printf \'%s\n\' \'{"runsc":{"path":"runsc"}}\'; exit 0 ;;\n  "info ") exit 0 ;;\n  "network inspect") printf \'true true\n\'; exit 0 ;;\n  "network create") exit 0 ;;\n  "ps -q") case "$*" in\n      *"label=openepm.python-build=true"*) [ "${TEST_ACTIVE_BUILDS:-0}" = 1 ] && printf \'build-container\n\';;\n    esac; exit 0 ;;\n  "run --rm"*) exit 0 ;;\n  "compose "*) case "$*" in\n      *"keycloak-bootstrap"*)\n        if [ -n "${TEST_KEYCLOAK_BOOTSTRAP_OUTPUT:-}" ]; then\n          printf \'%s\n\' "$TEST_KEYCLOAK_BOOTSTRAP_OUTPUT"\n        else\n          printf \'%s\n\' \'{"format":"openepm-keycloak-bootstrap-result-v1","initialAdministratorSubject":"initial-subject-123"}\'\n        fi;;\n      *"test -x /usr/local/bin/"*) [ "${TEST_RELEASE_TOOLS:-0}" = 1 ] || exit 9 ;;\n      *"ps --status running --services"*) [ -n "${TEST_TARGET_SERVICES:-}" ] && printf \'%b\' "$TEST_TARGET_SERVICES";;\n      *"--project-name recovery_"*" up -d --wait --wait-timeout 300 "*) [ "${TEST_TARGET_START_FAIL:-0}" = 1 ] && exit 9;;\n      *"--project-name recovery_test"*" up -d --wait --wait-timeout 300 "*) [ "${TEST_TARGET_START_FAIL:-0}" = 1 ] && exit 9;;\n      *"--project-name openepm"*" up -d --wait --wait-timeout 300 "*) [ "${TEST_SOURCE_START_FAIL:-0}" = 1 ] && exit 9;;\n      *"--project-name openepm"*"ps --status running -q"*) [ "${TEST_SOURCE_RUNNING:-${TEST_STACK_RUNNING:-0}}" = 1 ] && printf \'running\\n\';;\n      *"ps --status running -q"*|*"ps -a -q"*) [ "${TEST_STACK_RUNNING:-0}" = 1 ] && printf \'running\\n\';;\n    esac; exit 0 ;;\nesac\nexit 1\n')
        self._program('systemctl', """#!/bin/sh
[ "$1" = is-active ] || exit 1
state=${TEST_SYSTEMCTL_STATE:-active}
if [ "$state" = dbus-error ]; then
    printf 'private system bus detail\\n' >&2
    exit 1
fi
[ "$2" = --quiet ] || printf '%s\\n' "$state"
[ "$state" = active ]
""")
        self._program('chown', '#!/bin/sh\nexit 0\n')
        self._program('stat', '#!/bin/sh\ncase "$2" in\n  %u) printf \'0\n\' ;;\n  %a|%Lp) case "${3:-}" in *.restore-ready) printf \'600\n\';; *) printf \'400\n\';; esac ;;\n  *) exit 1 ;;\nesac\n')
        self._program('docker-compose', '#!/bin/sh\nprintf \'standalone:%s\\n\' "$*" >> "$TEST_DOCKER_LOG"\n[ "$1" = version ] && exit 0\nexit 0\n')

    def tearDown(self):
        self.socket_server.close()
        self.temporary.cleanup()

    def _program(self, name, body):
        path = self.bin / name
        path.write_text(body)
        path.chmod(path.stat().st_mode | stat.S_IXUSR)

    def _epmctl_invocation(self, *arguments, extra=None):
        env = {**os.environ, 'PATH': str(self.bin) + os.pathsep + os.environ.get('PATH', ''), 'TEST_DOCKER_LOG': str(self.log), 'EPM_RELEASE_COMPOSE_FILE': str(self.compose), 'EPM_RELEASE_IDENTITY_COMPOSE_FILE': str(self.identity_compose), 'EPM_RELEASE_ENV_FILE': str(self.environment), 'EPM_RELEASE_MANIFEST_FILE': str(self.release_manifest), 'EPM_RELEASE_MANIFEST_SIGNATURE_FILE': str(self.release_signature), 'EPM_RELEASE_INVENTORY_FILE': str(self.release_inventory), 'EPM_SIGNING_OFFLINE_ROOT_FILE': str(self.signing_root), 'EPM_SIGNING_TRUST_POLICY_FILE': str(self.signing_policy), 'EPM_SIGNING_TRUST_POLICY_SIGNATURE_FILE': str(self.signing_policy_signature), 'EPM_SIGNING_TRUST_SEQUENCE_STATE_FILE': str(self.signing_sequence_state), 'EPM_MINIMUM_TRUST_POLICY_SEQUENCE': '7', 'EPM_SANDBOX_CONTROL_SOCKET': str(self.socket_path), 'TEST_DOCKER_ROOT': str(self.root / 'docker')}
        env.update(extra or {})
        return ['/bin/sh', str(self.script), *arguments], env

    def run_epmctl(self, *arguments, extra=None):
        if arguments and arguments[0] == 'restore':
            self._stub_restore_inventory()
        command, env = self._epmctl_invocation(*arguments, extra=extra)
        return subprocess.run(command, env=env, text=True, capture_output=True, check=False)

    def _stub_restore_inventory(self):
        for name in ('openepm_release_restore_target.py', 'openepm_release_status.py',
                     'openepm_release_inventory.py', 'openepm_release_upgrade.py'):
            (self.release_dir / name).write_bytes((ROOT / 'scripts' / name).read_bytes())
        original = self.bin / 'docker-original'
        if original.exists():
            return
        from scripts.openepm_release_status import SERVICE_IMAGE_ROLES

        manifest = json.loads(self.release_manifest.read_text())
        manifest['images'] = {
            role: {'reference': f'registry.invalid/{role}',
                   'digests': {'linux/amd64': 'sha256:' + '0' * 64}}
            for role in set(SERVICE_IMAGE_ROLES.values())
        }
        self.release_manifest.write_text(json.dumps(manifest, sort_keys=True) + '\n')
        model = {service: {'image': f'registry.invalid/{role}@sha256:' + '0' * 64,
                           'platform': 'linux/amd64'}
                 for service, role in SERVICE_IMAGE_ROLES.items()}
        (self.root / 'restore-compose-services.json').write_text(json.dumps(model))
        (self.bin / 'docker').rename(original)
        self._program('docker', f'#!{sys.executable}\n' + '''
import hashlib, json, os, subprocess, sys
from pathlib import Path
args = sys.argv[1:]
original = os.path.join(os.path.dirname(__file__), 'docker-original')
project = os.environ.get('EPM_RESTORE_TARGET_PROJECT', '')
log_path = Path(os.environ['TEST_DOCKER_LOG'])
snapshot = log_path.with_name(project + '-restore-fixture.json')
started = log_path.with_name(project + '-started-services.json')
source_down = log_path.with_name('prior-release-stopped.json')
services_config = log_path.with_name('restore-compose-services.json')
calls = log_path.read_text() if log_path.exists() else ''
after_health = 'exec -T platform' in calls
after_proxy = '--no-deps proxy' in calls
after_gateway = 'gateway-probe ' in calls
after_ingress = 'public-ingress-probe ' in calls

def container_id(owner, service):
    replaced = (owner == project and after_health and (
        service == 'db' and os.environ.get('TEST_RESTORE_OVERWRITE_AFTER_HEALTH') == '1'
        or service == 'platform' and os.environ.get('TEST_RESTORE_REPLACED_PLATFORM') == '1'))
    replaced = replaced or (owner == 'openepm' and after_health and service == 'platform'
                            and os.environ.get('TEST_RESTORE_PRIOR_REPLACEMENT') == '1')
    return hashlib.sha256((owner + service + str(replaced)).encode()).hexdigest()

def source_state(service):
    stopped = json.loads(source_down.read_text()) if source_down.exists() else []
    return 'exited' if service in stopped else 'running'

source_names = ['db', 'control-db', 'platform', 'identity', 'worker', 'proxy']
if os.environ.get('TEST_RESTORE_SOURCE_WORKSPACE_SCOPE'):
    source_names.append('workspace')

if args == ['info', '--format', '{{.ID}}']:
    switched = after_health and os.environ.get('TEST_RESTORE_DAEMON_CHANGED') == '1'
    print('other-daemon' if switched else 'restore-qualification-daemon')
elif args[0] == 'compose' and args[-3:] == ['config', '--format', 'json']:
    project = args[args.index('--project-name') + 1]
    services = json.loads(services_config.read_text())
    for service, volume in (('db', 'data'), ('control-db', 'control')):
        services[service]['volumes'] = [{'type': 'volume', 'source': volume, 'target': '/var/lib/postgresql'}]
    if (os.environ.get('TEST_RESTORE_DRIFTED_CONFIGURATION') == '1'
            or after_health and os.environ.get('TEST_RESTORE_DRIFT_AFTER_HEALTH') == '1'):
        services['worker']['cpus'] = 2.25
    if 'COMPOSE_RESTORE_CPU_OVERRIDE' in os.environ:
        services['worker']['cpus'] = float(os.environ['COMPOSE_RESTORE_CPU_OVERRIDE'])
    if os.environ.get('TEST_RESTORE_OPERATIONS_IMAGE'):
        services['operations']['image'] = os.environ['TEST_RESTORE_OPERATIONS_IMAGE']
    print(json.dumps({'name': project, 'services': services,
                     'volumes': {key: {'name': project + '_' + key} for key in ('data', 'control')},
                     'networks': {'database': {'name': project + '_database'}}}))
elif args[0] == 'compose' and args[-3:] == ['config', '--hash', '*']:
    for service in json.loads(services_config.read_text()):
        print(service, '2' * 64)
elif args[:2] == ['image', 'inspect']:
    for _ in args[args.index('--format')+2:]:
        print(json.dumps(['sha256:' + '1'*64, 'linux', 'amd64']))
elif args[:2] == ['container', 'ls'] and '--filter' in args:
    owner = args[args.index('--filter')+1].split('=', 2)[2]
    if owner == 'openepm':
        names = source_names if os.environ.get('TEST_SOURCE_RUNNING') == '1' else []
    elif started.exists():
        names = ['db', 'control-db', *json.loads(started.read_text())]
        if os.environ.get('TEST_RESTORE_MISSING_WORKER') == '1' and 'worker' in names:
            names.remove('worker')
    else:
        names = os.environ.get('TEST_TARGET_SERVICES', 'db' + chr(10) + 'control-db')
        names = names.replace(chr(92)*2 + 'n', chr(10)).replace(chr(92) + 'n', chr(10)).splitlines()
    for service in names:
        state = source_state(service) if owner == 'openepm' else 'running'
        print(json.dumps([owner, service, state, container_id(owner, service), 'False']))
elif args[:2] == ['container', 'inspect']:
    if 'EPM_PG_WORKSPACE_ID' in args[args.index('--format')+1]:
        print(json.dumps('EPM_PG_WORKSPACE_ID=' + os.environ['TEST_RESTORE_SOURCE_WORKSPACE_SCOPE']))
        sys.exit(0)
    requested = args[args.index('--format')+2:]
    for owner in ('openepm', project):
        for service in json.loads(services_config.read_text()):
            cid = container_id(owner, service)
            if cid not in requested:
                continue
            state = source_state(service) if owner == 'openepm' else 'running'
            if '.NetworkSettings.Networks' in args[args.index('--format')+1]:
                host = {'web': '172.30.0.10', 'browser-gateway': '172.30.0.13'}[service]
                print(cid, state, '2026-11-23T10:00:00Z', 'a' * 64, host)
                continue
            if 'index .State "Health"' in args[args.index('--format')+1]:
                print(json.dumps([cid, state, 'healthy']))
                continue
            if '.HostConfig.PortBindings' in args[args.index('--format')+1]:
                is_public = os.environ.get('TEST_RESTORE_PRIOR_PUBLISHED') == service
                print(json.dumps([cid, 'bridge', {'8443/tcp': [{}]} if is_public else {}]))
                continue
            suffix = {'db':'data', 'control-db':'control'}.get(service)
            mounts = ([{'Type':'volume','Name':owner+'_'+suffix,'Destination':'/var/lib/postgresql'}]
                      if suffix else [])
            image = '9' if owner == project and os.environ.get('TEST_RESTORE_WRONG_IMAGE') == service else '1'
            config = '9' if owner == project and os.environ.get('TEST_RESTORE_WRONG_CONFIG') == service else '2'
            changed_start = (owner == project and (after_proxy if service == 'worker' else after_health)
                             and os.environ.get('TEST_RESTORE_RESTARTED_SERVICE') == service)
            changed_start = changed_start or (owner == project and after_gateway and service == 'router'
                and os.environ.get('TEST_RESTORE_ROUTER_RESTARTS_DURING_GATEWAY') == '1')
            changed_start = changed_start or (owner == project and after_ingress and service == 'proxy'
                and os.environ.get('TEST_RESTORE_PROXY_RESTARTS_DURING_INGRESS') == '1')
            start_time = '2026-11-23T10:00:01Z' if changed_start else '2026-11-23T10:00:00Z'
            print(json.dumps([cid, 'sha256:'+image*64, state, owner, service, 'False', config*64,
                              mounts, start_time]))
elif args[:2] == ['volume', 'inspect']:
    run_id = json.loads(snapshot.read_text())['services']['db']['labels']['openepm.restore.run']
    replaced = os.environ.get('TEST_RESTORE_REPLACED_VOLUME') == '1'
    for volume in args[args.index('--format')+2:]:
        time = '2026-11-23T10:00:01Z' if replaced else '2026-11-23T10:00:00Z'
        print(json.dumps([volume, time, project, run_id]))
elif args[:2] == ['network', 'inspect']:
    print('a' * 64, 'true', project, 'application')
elif args[0] == 'compose' and args[-3:] == ['port', 'proxy', '443']:
    with log_path.open('a') as log:
        log.write(' '.join(args) + '\\n')
    print('0.0.0.0:443')
elif args[0] == 'exec' and args[1] == container_id(project, 'web'):
    with log_path.open('a') as log:
        log.write('gateway-probe ' + args[1] + ' ' + args[-1] + '\\n')
    print(os.environ.get('TEST_RESTORE_GATEWAY_REPLY', 'ready'))
elif args[:2] in [['container', 'ls'], ['network', 'ls'], ['volume', 'ls']]:
    project = os.environ.get('EPM_RESTORE_TARGET_PROJECT', '')
    if args[0] == 'container' and os.environ.get('TEST_STACK_RUNNING') == '1':
        print(json.dumps(['a' * 64, project + '-db-1', project, '']))
    if args[0] == 'volume' and os.environ.get('TEST_RESTORE_EXISTING_VOLUME') == '1':
        print(json.dumps([project + '_data', project + '_data', '', '']))
    if args[0] == 'network' and os.environ.get('TEST_RESTORE_INVENTORY_FAILURE') == '1':
        sys.exit(9)
elif args[0] == 'compose' and 'up' in args and args[-2:] == ['db', 'control-db']:
    completed = subprocess.run([original, *args])
    if completed.returncode:
        sys.exit(completed.returncode)
    overlay = args[max(i for i, arg in enumerate(args[:args.index('up')]) if arg == '-f') + 1]
    snapshot.write_bytes(Path(overlay).read_bytes())
    sys.exit(0)
elif (args[0] == 'compose' and 'up' in args and '--no-deps' in args
      and args[args.index('--project-name')+1] == project):
    completed = subprocess.run([original, *args])
    if completed.returncode == 0:
        existing = json.loads(started.read_text()) if started.exists() else []
        new = args[args.index('--no-deps')+1:]
        if os.environ.get('TEST_RESTORE_MISSING_WORKER') == '1' and 'worker' in new:
            new.remove('worker')
        started.write_text(json.dumps([*existing, *new]))
    sys.exit(completed.returncode)
elif args[:4] == ['container', 'stop', '--time', '15']:
    source_targets = {name for name in source_names if container_id('openepm', name) in args[4:]}
    if source_targets:
        stopped = set(json.loads(source_down.read_text())) if source_down.exists() else set()
        source_down.write_text(json.dumps(sorted(stopped | source_targets)))
    if started.exists() and os.environ.get('TEST_RESTORE_TARGET_STOP_FAILURE') != '1':
        remaining = [name for name in json.loads(started.read_text()) if container_id(project, name) not in args[4:]]
        if remaining:
            started.write_text(json.dumps(remaining))
        else:
            started.unlink()
elif args[:2] == ['container', 'start']:
    with log_path.open('a') as log:
        log.write(' '.join(args) + '\\n')
    if os.environ.get('TEST_SOURCE_START_FAIL') == '1':
        sys.exit(9)
    source_targets = {name for name in source_names if container_id('openepm', name) in args[2:]}
    if not source_targets or len(source_targets) != len(args[2:]):
        sys.exit(11)
    stopped = set(json.loads(source_down.read_text()))
    source_down.write_text(json.dumps(sorted(stopped - source_targets)))
    sys.exit(0)
elif args[:2] == ['container', 'exec'] and args[2] == container_id('openepm', 'platform'):
    if os.environ.get('TEST_RESTORE_PRIOR_HEALTH_FAILURE') == '1':
        sys.exit(9)
elif args[0] == 'compose' and 'stop' in args and args[args.index('--project-name')+1] == project:
    completed = subprocess.run([original, *args])
    if completed.returncode == 0:
        started.unlink(missing_ok=True)
    sys.exit(completed.returncode)
elif args[0] == 'compose' and any(arg in args for arg in (
        '/usr/local/bin/openepm-release-restore', '/usr/local/bin/openepm-release-restore-verify')):
    completed = subprocess.run([original, *args])
    if completed.returncode:
        sys.exit(completed.returncode)
    overlay_path = args[max(i for i, arg in enumerate(args[:args.index('run')]) if arg == '-f') + 1]
    overlay = json.loads(Path(overlay_path).read_text())
    mount = overlay['services']['operations']['volumes'][0]
    recovered = Path(mount['source'])
    if '/usr/local/bin/openepm-release-restore' in args:
        (recovered / 'restore').mkdir()
        (recovered / 'restore' / 'fixture').write_text('verified configuration fixture')
    else:
        if os.environ.get('TEST_RESTORE_REQUIRE_READ_ONLY_RECHECK') == '1' and mount.get('read_only') is not True:
            sys.exit(9)
        restored_file = recovered / 'restore' / 'fixture'
        if not restored_file.is_file() or restored_file.read_text() != 'verified configuration fixture':
            sys.exit(9)
        if os.environ.get('TEST_RESTORE_EXISTING_MARKER_DURING_VERIFY') == '1':
            recovered.with_suffix('.restore-ready').write_text('foreign marker')
    sys.exit(0)
else:
    os.execv(original, [original, *args])
with open(os.environ['TEST_DOCKER_LOG'], 'a') as log:
    log.write(' '.join(args) + '\\n')
''')

    def set_identity(self, identity):
        lines = self.environment.read_text().splitlines()
        values = {'EPM_IDENTITY_MODE': identity}
        self.environment.write_text('\n'.join((f'{key}={values[key]}' if key in values else line for line in lines for key in [line.partition('=')[0]])) + '\n')

    def certificate_staging(self):
        staging = self.root / 'certificate-staging'
        staging.mkdir(mode=448)
        for name in ('tls.crt', 'tls.key', 'keycloak_internal_tls_certificate', 'keycloak_internal_tls_private_key', 'keycloak_internal_ca_certificate'):
            (staging / name).write_text('new-' + name + '\n')
            (staging / name).chmod(256)
        self._program('stat', f"""#!/bin/sh\ncase "$2" in\n  %u) printf '0\\n' ;;\n  %a|%Lp) case "$3" in\n    {staging}) printf '700\\n' ;;\n    *) printf '400\\n' ;;\n  esac ;;\n  *) exit 1 ;;\nesac\n""")
        self._program('id', '#!/bin/sh\n[ "$1" = -u ] && printf \'0\\n\'\n')
        self._program('openssl', '#!/bin/sh\ncase "$*" in\n  *"-checkhost ${TEST_CERTIFICATE_REJECT_HOST:-__never__}"*) exit 1 ;;\n  *"-checkend "*) [ "${TEST_CERTIFICATE_EXPIRED:-0}" = 0 ] ;;\n  "verify "*) [ "${TEST_CERTIFICATE_REJECT_TRUST:-0}" = 0 ] ;;\n  "x509 "*" -pubkey -noout") printf \'%s\\n\' certificate-public-key ;;\n  "pkey -pubin -outform DER") cat ;;\n  "pkey "*" -pubout -outform DER")\n    if [ "${TEST_CERTIFICATE_KEY_MISMATCH:-0}" = 1 ]; then\n      printf \'%s\\n\' mismatched-private-key\n    else\n      printf \'%s\\n\' certificate-public-key\n    fi ;;\n  "x509 "*" -fingerprint -sha256") printf \'%s\\n\' \'sha256 Fingerprint=AA:BB\' ;;\n  "s_client "*) printf \'%s\\n\' presented-certificate ;;\n  *) [ "${TEST_CERTIFICATE_INVALID:-0}" = 0 ] ;;\nesac\n')
        return staging

    def test_doctor_accepts_supported_architecture_and_required_tools(self):
        result = self.run_epmctl('doctor')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('architecture=amd64', result.stdout)
        self.assertIn('runsc=available', result.stdout)
        self.assertIn('sandbox_config=secure', result.stdout)
        self.assertIn('encryption_at_rest=deployment-volume', result.stdout)

    def test_certificate_renewal_validates_stops_promotes_and_restarts(self):
        staging = self.certificate_staging()
        result = self.run_epmctl('renew-certificates', '--staging-dir', str(staging), extra={'TEST_STACK_RUNNING': '1'})
        self.assertEqual(0, result.returncode, result.stderr)
        self.assertIn('certificate_renewal=complete', result.stdout)
        self.assertIn('rollback_material=removed', result.stdout)
        calls = self.log.read_text()
        self.assertIn(' ps --status running -q', calls)
        self.assertIn(' stop', calls)
        self.assertIn(' up -d --wait --wait-timeout 300 ', calls)
        self.assertIn('exec -T platform python -m scripts.check_postgres_mcp_health', calls)
        self.assertEqual('new-tls.crt\n', (self.root / 'tls' / 'tls.crt').read_text())
        self.assertEqual('new-keycloak_internal_ca_certificate\n', (self.secrets / 'keycloak_internal_ca_certificate').read_text())
        self.assertFalse(list((self.root / 'tls').glob('.openepm-certificate-rollback.*')))

    def test_certificate_renewal_rejects_before_downtime_and_rolls_back_health(self):
        staging = self.certificate_staging()
        rejected = self.run_epmctl('renew-certificates', '--staging-dir', str(staging), extra={'TEST_STACK_RUNNING': '1', 'TEST_CERTIFICATE_KEY_MISMATCH': '1'})
        self.assertEqual(78, rejected.returncode)
        self.assertIn('do not match', rejected.stderr)
        self.assertNotIn(' stop', self.log.read_text())
        self.log.write_text('')
        marker = self.root / 'certificate-health-failed-once'
        recovered = self.run_epmctl('renew-certificates', '--staging-dir', str(staging), extra={'TEST_STACK_RUNNING': '1', 'TEST_DOCKER_FAIL_ONCE_CONTAINS': 'exec -T platform python -m scripts.check_postgres_mcp_health', 'TEST_DOCKER_FAIL_ONCE_MARKER': str(marker)})
        self.assertEqual(69, recovered.returncode)
        self.assertIn('prior material restored', recovered.stderr)
        self.assertEqual('certificate\n', (self.root / 'tls' / 'tls.crt').read_text())
        self.assertEqual('s' * 32, (self.secrets / 'keycloak_internal_ca_certificate').read_text())
        calls = self.log.read_text()
        self.assertGreaterEqual(calls.count(' up -d --wait --wait-timeout 300 '), 2)
        self.assertGreaterEqual(calls.count('exec -T platform python -m scripts.check_postgres_mcp_health'), 2)

    def test_certificate_renewal_rejects_expiry_hostname_and_trust_before_stop(self):
        staging = self.certificate_staging()
        cases = (({'TEST_CERTIFICATE_EXPIRED': '1'}, 'expires inside'), ({'TEST_CERTIFICATE_REJECT_HOST': 'epm.example.invalid'}, 'does not identify required hostname'), ({'TEST_CERTIFICATE_REJECT_TRUST': '1'}, 'not trusted'))
        for extra, expected in cases:
            with self.subTest(expected=expected):
                self.log.write_text('')
                result = self.run_epmctl('renew-certificates', '--staging-dir', str(staging), extra={'TEST_STACK_RUNNING': '1', **extra})
                self.assertEqual(78, result.returncode)
                self.assertIn(expected, result.stderr)
                self.assertNotIn(' stop', self.log.read_text())

    def test_doctor_rejects_unencrypted_or_implicit_production_policy(self):
        content = self.environment.read_text().replace('EPM_ENCRYPTION_AT_REST_MODE=deployment-volume', 'EPM_ENCRYPTION_AT_REST_MODE=none')
        self.environment.write_text(content)
        result = self.run_epmctl('doctor')
        self.assertEqual(result.returncode, 78)
        self.assertIn('none is not permitted for production', result.stderr)

    def test_doctor_rejects_non_ubuntu_non_luks_and_missing_persistent_path(self):
        result = self.run_epmctl('doctor', extra={'TEST_OS_ID': 'Debian'})
        self.assertEqual(result.returncode, 78)
        self.assertIn('requires an Ubuntu host', result.stderr)
        result = self.run_epmctl('doctor', extra={'TEST_BLOCK_TYPE': 'disk'})
        self.assertEqual(result.returncode, 78)
        self.assertIn('not dm-crypt', result.stderr)
        content = self.environment.read_text().replace(f" {self.root / 'export'}", '')
        self.environment.write_text(content)
        result = self.run_epmctl('doctor')
        self.assertEqual(result.returncode, 78)
        self.assertIn('inventory omits persistent path', result.stderr)

    def test_doctor_rejects_unsupported_architecture(self):
        result = self.run_epmctl('doctor', extra={'TEST_MACHINE': 'riscv64'})
        self.assertEqual(result.returncode, 78)
        self.assertIn('unsupported host architecture', result.stderr)

    def test_packaged_doctor_checks_bundled_assets_before_image_verification(self):
        (self.release_dir / 'qualification-bundle-manifest.json').write_text('{}')
        assets = self.release_dir / 'release-assets'
        missing = assets / 'proxy/traefik.yaml'
        override = {'EPM_RELEASE_ASSETS_DIR': str(self.root)}
        refused = self.run_epmctl('doctor', extra=override)
        self.assertEqual(78, refused.returncode)
        self.assertIn(str(assets / 'proxy/openepm-base.yaml.template'), refused.stderr)
        self.assertNotIn('run --rm', self.log.read_text())
        for name in ('proxy', 'operations'):
            shutil.copytree(self.root / name, assets / name)
        passed = self.run_epmctl('doctor', extra=override)
        self.assertEqual(0, passed.returncode, passed.stderr)
        missing.unlink()
        missing.symlink_to(self.root / 'proxy/traefik.yaml')
        refused = self.run_epmctl('doctor', extra=override)
        self.assertEqual(78, refused.returncode)
        self.assertIn(str(missing), refused.stderr)

    def test_doctor_rejects_docker_without_runsc_runtime(self):
        self._program('docker', '#!/bin/sh\ncase "$1 ${2:-}" in\n  "compose version"|"info ") exit 0 ;;\n\t  "info --format") printf \'%s\n\' \'{}\'; exit 0 ;;\n\t  "run --rm") exit 0 ;;\nesac\nexit 1\n')
        result = self.run_epmctl('doctor')
        self.assertEqual(78, result.returncode)
        self.assertIn('Docker runsc runtime is unavailable', result.stderr)

    def test_doctor_rejects_writable_control_key_permissions(self):
        self._program('stat', '#!/bin/sh\ncase "$2" in\n  %u) printf \'0\n\' ;;\n  %a|%Lp) printf \'666\n\' ;;\n  *) exit 1 ;;\nesac\n')
        result = self.run_epmctl('doctor')
        self.assertEqual(78, result.returncode)
        self.assertIn('permissions are too broad', result.stderr)

    def test_doctor_rejects_retired_hosted_authoring_configuration(self):
        with self.environment.open("a") as stream:
            stream.write("EPM_NOTEBOOK_MODE=disabled\n")
        result = self.run_epmctl("doctor")
        self.assertEqual(78, result.returncode)
        self.assertIn("retired", result.stderr)
        calls = self.log.read_text() if self.log.exists() else ""
        self.assertNotIn(" up ", calls)
        self.assertNotIn("run --rm", calls)

    def test_doctor_rejects_retired_external_identity_mode(self):
        self.set_identity('external')
        result = self.run_epmctl('doctor', extra={'TEST_CURL_FAIL': '1'})
        self.assertEqual(78, result.returncode)
        self.assertIn('external identity profiles are retired', result.stderr)

    def test_doctor_rejects_operator_issuer_drift(self):
        self.environment.write_text(self.environment.read_text().replace('EPM_PLATFORM_OPERATOR_ISSUER=https://identity.example.invalid/realms/openepm', 'EPM_PLATFORM_OPERATOR_ISSUER=https://other.example.invalid/realm'))
        drift = self.run_epmctl('doctor')
        self.assertEqual(78, drift.returncode)
        self.assertIn('operator issuer', drift.stderr)

    def test_doctor_rejects_invalid_or_shared_oidc_audiences(self):
        self.environment.write_text(self.environment.read_text().replace('EPM_OIDC_AUD_WEB=openepm-web', 'EPM_OIDC_AUD_WEB=openepm-mcp'))
        result = self.run_epmctl('doctor')
        self.assertEqual(78, result.returncode)
        self.assertIn('audiences must be distinct', result.stderr)

    def test_operator_status_is_available_when_launcher_is_down_and_filters_payloads(self):
        for name in ('openepm_release_status.py', 'openepm_release_inventory.py'):
            (self.release_dir / name).write_bytes((ROOT / 'scripts' / name).read_bytes())
        original = self.bin / 'docker-original'
        original.write_bytes((self.bin / 'docker').read_bytes())
        original.chmod(0o755)
        manifest = json.loads(self.release_manifest.read_bytes())
        roles = ('application', 'database', 'operations', 'builder', 'identity', 'proxy',
                 'browser_gateway', 'browser_session_store', 'telemetry_collector')
        manifest['images'] = {role: {'reference': 'registry.invalid/' + role,
            'digests': {'linux/amd64': 'sha256:' + '0'*64}} for role in roles}
        self.release_manifest.write_text(json.dumps(manifest))
        self._program('docker', """#!/usr/bin/env python3
import json, os, sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
args = sys.argv[1:]
if args[-5:] == ['ps', '--all', '--no-trunc', '--format', 'json']:
    mode = os.environ.get('TEST_OPERATOR_COMPOSE_MODE')
    if mode == 'failed':
        print('private compose failure', file=sys.stderr)
        sys.exit(9)
    print(os.environ['TEST_OPERATOR_OBSERVATIONS'] if mode != 'over-limit' else 'x' * 1_048_577)
elif args[:2] == ['image', 'inspect']:
    print(os.environ['TEST_CURRENT_IMAGE_ID'], 'linux/amd64')
elif args[:2] == ['container', 'inspect']:
    identity = args[-1]
    observation = next(row for row in json.loads(os.environ['TEST_OPERATOR_OBSERVATIONS'])
                       if row['ID'] == identity)
    service = observation['Service']
    one_off = observation.get('TestOneOff', False)
    image = os.environ['TEST_CURRENT_IMAGE_ID']
    if service == 'workspace' and observation['State'] != 'running':
        print(identity, image, 'openepm', service, one_off, observation['State'],
              observation['ExitCode'], 'not-reported')
    elif service == 'worker':
        image = os.environ.get('TEST_WRONG_WORKER_IMAGE_ID', image)
        mode = os.environ.get('TEST_OPERATOR_WORKER_MODE', 'ready')
        if mode == 'removed':
            sys.exit(1)
        if mode == 'stopped':
            print(identity, image, 'openepm', service, one_off, 'exited', 137, 'healthy')
        elif mode == 'missing-probe':
            print(identity, image, 'openepm', service, one_off, 'running', 0, 'healthy')
        else:
            now = datetime.now(timezone.utc)
            ended = now - timedelta(seconds=31 if mode == 'stale-probe' else 1)
            health = {'Status':'healthy','Log':[{'Start':(ended-timedelta(seconds=1)).isoformat(),
                'End':ended.isoformat(),'ExitCode':0,'Output':'openepm-worker-health-v1:ready'}]}
            print(identity, image, 'openepm', service, one_off, 'running', 0, 'healthy',
                  json.dumps((now-timedelta(seconds=60)).isoformat()),
                  json.dumps(['CMD','python','-m','scripts.check_postgres_worker_health'], separators=(',',':')),
                  json.dumps(health))
    elif service == 'python-build-broker':
        now = datetime.now(timezone.utc)
        result = os.environ.get('TEST_OPERATOR_BROKER_RESULT', 'ready')
        health = {'Status':'healthy','Log':[{'Start':(now-timedelta(seconds=2)).isoformat(),
            'End':(now-timedelta(seconds=1)).isoformat(),
            'ExitCode':0 if result == 'ready' else 1,'Output':result}]}
        print(identity, image, 'openepm', service, one_off, 'running', 0, 'healthy',
              json.dumps((now-timedelta(seconds=60)).isoformat()),
              json.dumps(['CMD','python','-m','scripts.serve_openepm_python_build_broker','--healthcheck'],
                         separators=(',',':')), json.dumps(health))
    elif service in ('platform', 'router', 'web', 'workspace'):
        now = datetime.now(timezone.utc)
        result = os.environ.get('TEST_OPERATOR_ROUTER_RESULT', 'ready') if service == 'router' else 'ready'
        health = {'Status':'healthy','Log':[{'Start':(now-timedelta(seconds=2)).isoformat(),
            'End':(now-timedelta(seconds=1)).isoformat(),
            'ExitCode':0 if result == 'ready' else 1,'Output':result}]}
        print(identity, image, 'openepm', service, one_off, 'running', 0, 'healthy',
              json.dumps((now-timedelta(seconds=60)).isoformat()),
              json.dumps(['CMD','python','-m','scripts.check_postgres_mcp_health'],
                         separators=(',',':')), json.dumps(health))
    else:
        print(identity, image, 'openepm', service, one_off, 'running', 0, 'healthy')
else:
    original = str(Path(__file__).with_name('docker-original'))
    os.execv(original, [original, *args])
""")
        profile = json.loads(self.release_inventory.read_text())['profile']
        observations = [{'Project': 'openepm', 'Service': name, 'ID': format(index, '064x'),
            'State': 'running', 'Health': 'healthy', 'ExitCode': 0,
            'Command': 'do-not-echo-private-command'} for index, name in enumerate(profile['services'], 1)]
        runtime = {'TEST_OPERATOR_OBSERVATIONS': json.dumps(observations),
            'TEST_CURRENT_IMAGE_ID': 'sha256:' + 'b'*64}
        ready = self.run_epmctl('status', '--json', extra=runtime)
        self.assertEqual(0, ready.returncode, ready.stderr or ready.stdout)
        ready_state = json.loads(ready.stdout)
        self.assertEqual('matched', ready_state['releaseImageCheck'])
        self.assertEqual([], ready_state['observedOptionalProfiles'])
        self.assertFalse(self.signing_sequence_state.exists())
        unknown = {**observations[0], 'Service': 'private-unclassified-fixture', 'ID': 'e' * 64}
        unknown_runtime = {**runtime, 'TEST_OPERATOR_OBSERVATIONS': json.dumps([*observations, unknown])}
        structured = self.run_epmctl('status', '--json', extra=unknown_runtime)
        described = self.run_epmctl('status', '--diagnose', extra=unknown_runtime)
        self.assertEqual((69, 69), (structured.returncode, described.returncode))
        unknown_check = json.loads(structured.stdout)
        self.assertEqual(1, unknown_check['unclassifiedContainerCount'])
        self.assertIn('signed release inventory', unknown_check['unclassifiedContainerNextAction'])
        self.assertIn(unknown_check['unclassifiedContainerNextAction'], described.stdout)
        self.assertNotIn(unknown['Service'], structured.stdout + described.stdout)
        workspace = {'Project': 'openepm', 'Service': 'workspace', 'ID': 'a' * 64,
                     'State': 'running', 'Health': 'healthy', 'ExitCode': 0,
                     'Command': 'private-workspace-identifier'}
        with_workspace = {**runtime, 'TEST_OPERATOR_OBSERVATIONS': json.dumps([*observations, workspace])}
        active_workspace = self.run_epmctl('status', '--json', extra=with_workspace)
        self.assertEqual(0, active_workspace.returncode, active_workspace.stderr or active_workspace.stdout)
        active_report = json.loads(active_workspace.stdout)
        self.assertEqual(['workspace'], active_report['observedOptionalProfiles'])
        self.assertEqual(0, active_report['unclassifiedContainerCount'])
        workspace_result = next(item for item in active_report['components'] if item['service']=='workspace')
        self.assertEqual(('checks-passed', 'matched'),
                         (workspace_result['readiness'], workspace_result['releaseImageCheck']))
        self.assertEqual('ready', workspace_result['instances'][0]['lastListenerCheck']['result'])
        self.assertNotIn('private-workspace-identifier', active_workspace.stdout)
        stopped = {**workspace, 'State':'exited', 'Health':'', 'ExitCode':1}
        stopped_workspace = self.run_epmctl('status', '--diagnose', extra={**runtime,
            'TEST_OPERATOR_OBSERVATIONS': json.dumps([*observations, stopped])})
        self.assertEqual(69, stopped_workspace.returncode)
        self.assertIn('Observed optional profiles: workspace', stopped_workspace.stdout)
        self.assertIn('workspace: unavailable', stopped_workspace.stdout)
        self.assertNotIn('Unclassified containers:', stopped_workspace.stdout)
        self.assertNotIn('private-workspace-identifier', stopped_workspace.stdout)
        router_failure = {**runtime, 'TEST_OPERATOR_ROUTER_RESULT': 'OIDC_DEPENDENCY_NOT_READY'}
        diagnostic = self.run_epmctl('status', '--json', extra=router_failure)
        self.assertEqual(69, diagnostic.returncode, diagnostic.stderr or diagnostic.stdout)
        components = {item['service']: item for item in json.loads(diagnostic.stdout)['components']}
        self.assertEqual('not-confirmed', components['router']['readiness'])
        self.assertEqual('healthy', components['router']['instances'][0]['health'])
        self.assertEqual('OIDC_DEPENDENCY_NOT_READY', components['router']['instances'][0]['lastListenerCheck']['result'])
        self.assertEqual('checks-passed', components['web']['readiness'])
        text_diagnosis = self.run_epmctl('status', '--diagnose', extra=router_failure)
        self.assertEqual(69, text_diagnosis.returncode)
        self.assertIn('identity-jwks (service-check: unavailable)', text_diagnosis.stdout)
        self.assertIn('Check the listener audience settings', text_diagnosis.stdout)
        self.assertNotIn('do-not-echo-private-command', text_diagnosis.stdout)
        failed_broker = self.run_epmctl('status', '--json', extra={
            **runtime, 'TEST_OPERATOR_BROKER_RESULT': 'listener-unavailable'})
        self.assertEqual(69, failed_broker.returncode, failed_broker.stderr)
        broker_report = json.loads(failed_broker.stdout)
        broker = next(item for item in broker_report['components']
                      if item['service'] == 'python-build-broker')
        self.assertFalse(broker_report['componentChecksPassed'])
        self.assertEqual('not-confirmed', broker['readiness'])
        self.assertEqual('healthy', broker['instances'][0]['health'])
        self.assertEqual('listener-unavailable', broker['instances'][0]['lastBrokerCheck']['result'])
        drift = self.run_epmctl('status', '--json', extra={
            **runtime, 'TEST_WRONG_WORKER_IMAGE_ID': 'sha256:' + 'c'*64})
        self.assertEqual(69, drift.returncode, drift.stderr)
        value = json.loads(drift.stdout)
        self.assertTrue(value['componentChecksPassed'])
        self.assertEqual('different', value['releaseImageCheck'])
        worker = next(item for item in value['components'] if item['service'] == 'worker')
        self.assertEqual('checks-passed', worker['readiness'])
        self.assertEqual('different', worker['releaseImageCheck'])
        self.assertNotIn(runtime['TEST_CURRENT_IMAGE_ID'], drift.stdout)
        self.assertNotIn(observations[0]['ID'], drift.stdout)
        web = next(row for row in observations if row['Service'] == 'web')
        extra_web = {**web, 'ID': 'f' * 64}
        for rows in (observations + [extra_web],
                     [{**row, 'TestOneOff': True} if row == web else row for row in observations]):
            with self.subTest(topology=len(rows)):
                diagnosis = self.run_epmctl('status', '--json', extra={
                    **runtime, 'TEST_OPERATOR_OBSERVATIONS': json.dumps(rows)})
                self.assertEqual(69, diagnosis.returncode, diagnosis.stderr or diagnosis.stdout)
                report = json.loads(diagnosis.stdout)
                self.assertFalse(report['componentChecksPassed'])
                self.assertEqual('matched', report['releaseImageCheck'])
                self.assertEqual('unexpected-instances', next(item['readiness']
                    for item in report['components'] if item['service'] == 'web'))
                self.assertNotIn(extra_web['ID'], diagnosis.stdout)
        for mode, readiness, source, probe in (
                ('stopped','unavailable','container-inspect','not-observed'),
                ('removed','not-confirmed','compose-only','not-observed'),
                ('missing-probe','not-confirmed','container-inspect','not-observed'),
                ('stale-probe','not-confirmed','container-inspect','stale')):
            with self.subTest(worker=mode):
                diagnosis = self.run_epmctl('status','--json',extra={**runtime,'TEST_OPERATOR_WORKER_MODE':mode})
                self.assertEqual(69, diagnosis.returncode, diagnosis.stderr)
                report = json.loads(diagnosis.stdout)
                worker = next(item for item in report['components'] if item['service']=='worker')
                self.assertEqual(readiness, worker['readiness'])
                self.assertEqual(source, worker['instances'][0]['instanceObservation'])
                self.assertEqual(probe, worker['instances'][0]['lastWorkerCheck']['status'])
                self.assertFalse(report['componentChecksPassed'])
                if mode=='stopped':
                    self.assertEqual(('exited',137,'not-reported'), tuple(worker['instances'][0][key]
                        for key in ('state','exitCode','health')))
                if mode=='stale-probe':
                    self.assertEqual('healthy',worker['instances'][0]['health'])
                    self.assertNotIn('result',worker['instances'][0]['lastWorkerCheck'])
        self.socket_server.close()
        self.socket_path.unlink()
        self.signing_sequence_state.parent.mkdir(parents=True, exist_ok=True)
        self.signing_sequence_state.write_text('7\n')
        before_bytes = self.signing_sequence_state.read_bytes()
        before_mtime = self.signing_sequence_state.stat().st_mtime_ns
        result = self.run_epmctl('status', '--json', extra=runtime)
        self.assertEqual(69, result.returncode, result.stderr)
        value = json.loads(result.stdout)
        self.assertEqual(before_bytes, self.signing_sequence_state.read_bytes())
        self.assertEqual(before_mtime, self.signing_sequence_state.stat().st_mtime_ns)
        self.assertEqual('socket-unavailable', value['launcher']['status'])
        self.assertEqual(len(profile['services']), len(value['components']))
        self.assertFalse(value['componentChecksPassed'])
        self.assertNotIn('do-not-echo', result.stdout)
        calls = self.log.read_text()
        self.assertNotIn(' up ', calls)
        self.assertNotIn(' stop', calls)
        self.assertNotIn(' psql ', calls)
        self.assertIn('run --rm --read-only --network none', calls)
        for raw, expected in (('dbus-error', 'unavailable'), ('unknown', 'unavailable'),
                              ('inactive', 'inactive'), ('failed', 'inactive')):
            with self.subTest(launcher=raw):
                checked = self.run_epmctl('status', '--json', extra={
                    **runtime,
                    'TEST_SYSTEMCTL_STATE': raw})
                self.assertEqual(69, checked.returncode, checked.stderr)
                self.assertEqual(expected, json.loads(checked.stdout)['launcher']['status'])
                self.assertNotIn('private system bus detail', checked.stdout + checked.stderr)
        text = self.run_epmctl('status', '--diagnose', extra={
            **runtime,
            'TEST_SYSTEMCTL_STATE': 'dbus-error'})
        self.assertEqual(69, text.returncode, text.stderr)
        self.assertIn('Sandbox launcher: unavailable', text.stdout)
        self.assertIn('Check access to systemd', text.stdout)
        self.assertIn('durable', text.stdout)
        self.assertIn('sandbox-launcher (host: unavailable)', text.stdout)
        for mode, observations_json, reason in (
                ('failed', runtime['TEST_OPERATOR_OBSERVATIONS'], 'COMPOSE_QUERY_FAILED'),
                ('over-limit', '[]', 'COMPOSE_OUTPUT_LIMIT'),
                ('success', 'private malformed compose response', 'COMPOSE_OBSERVATION_INVALID'),
                ('success', '[{"Project":"foreign","Service":"worker"}]', 'COMPOSE_OBSERVATION_INVALID'),
                ('success', '[]', None)):
            with self.subTest(mode=mode, reason=reason):
                observed = self.run_epmctl('status', '--json', extra={**runtime,
                    'TEST_OPERATOR_COMPOSE_MODE': mode, 'TEST_OPERATOR_OBSERVATIONS': observations_json,
                    'TEST_SYSTEMCTL_STATE': 'inactive'})
                self.assertEqual(69, observed.returncode, observed.stderr)
                self.assertEqual('', observed.stderr)
                report = json.loads(observed.stdout)
                self.assertEqual('inactive', report['launcher']['status'])
                self.assertEqual(value['releaseManifestSha256'], report['releaseManifestSha256'])
                self.assertEqual('not-confirmed', report['releaseImageCheck'])
                self.assertFalse(report['componentChecksPassed'])
                self.assertEqual(reason, report['composeObservation'].get('reason'))
                self.assertEqual(None if reason else 0, report['unclassifiedContainerCount'])
                self.assertEqual(None if reason else [], report['observedOptionalProfiles'])
                self.assertEqual({'not-observed' if reason else 'missing'},
                                 {item['readiness'] for item in report['components']})
                self.assertNotIn('private', observed.stdout)
        failed_text = self.run_epmctl('status', '--diagnose', extra={**runtime,
            'TEST_OPERATOR_COMPOSE_MODE': 'failed', 'TEST_SYSTEMCTL_STATE': 'inactive'})
        self.assertEqual(69, failed_text.returncode, failed_text.stderr)
        self.assertIn('Compose observation: unavailable', failed_text.stdout)
        self.assertIn('Check the configured Docker context', failed_text.stdout)
        self.assertIn('worker: not-observed', failed_text.stdout)
        self.assertIn('Sandbox launcher: inactive', failed_text.stdout)
        self.assertEqual('', failed_text.stderr)
        self.assertEqual(before_mtime, self.signing_sequence_state.stat().st_mtime_ns)
        self.signing_sequence_state.unlink()
        self.run_epmctl('status', '--json', extra=runtime)
        self.assertFalse(self.signing_sequence_state.exists())
        self.signing_sequence_state.write_text('8\n')
        denied = self.run_epmctl('status', '--json', extra=runtime)
        self.assertEqual(78, denied.returncode)
        self.assertEqual('', denied.stdout)
        self.assertIn('bootstrap verification failed', denied.stderr)
        self.assertEqual('8\n', self.signing_sequence_state.read_text())

    def test_diagnosis_does_not_fetch_a_missing_release_verifier(self):
        for name in ('openepm_release_status.py', 'openepm_release_inventory.py'):
            (self.release_dir / name).write_bytes((ROOT / 'scripts' / name).read_bytes())
        self._program('docker', '''#!/bin/sh
printf '%s\\n' "$*" >> "$TEST_DOCKER_LOG"
case "$*" in
    info*|"compose version"*) exit 0 ;;
    "run --rm"*" --pull=never "*)
        printf '%s\\n' 'private daemon response' >&2
        exit "${TEST_LOCAL_VERIFIER_EXIT:-125}" ;;
    "run --rm"*)
        printf '%s\\n' 'implicit verifier fetch' >> "$TEST_DOCKER_LOG"
        exit 0 ;;
esac
exit 9
''')
        for form in ('--json', '--diagnose'):
            with self.subTest(form=form):
                observed = self.run_epmctl('status', form)
                self.assertEqual(69, observed.returncode)
                self.assertEqual('', observed.stdout)
                self.assertIn('local release verifier', observed.stderr)
                self.assertNotIn('private daemon response', observed.stderr)
        rejected = self.run_epmctl('status', '--json', extra={'TEST_LOCAL_VERIFIER_EXIT': '1'})
        self.assertEqual(78, rejected.returncode)
        self.assertEqual('', rejected.stdout)
        self.assertIn('release manifest validation failed', rejected.stderr)
        self.assertNotIn('private daemon response', rejected.stderr)
        calls = self.log.read_text()
        self.assertNotIn('implicit verifier fetch', calls)
        self.assertNotIn('ps --all', calls)
        self.assertTrue(all('--pull=never' in line for line in calls.splitlines()
                            if line.startswith('run --rm')))
        self.assertFalse(self.signing_sequence_state.exists())

    def test_status_uses_only_explicit_release_files_and_project(self):
        result = self.run_epmctl('status', extra={'EPM_RELEASE_PROJECT_NAME': 'qualified'})
        self.assertEqual(result.returncode, 0, result.stderr)
        invocation = self.log.read_text().splitlines()[-1]
        self.assertEqual(invocation, f'compose --project-name qualified --env-file {self.environment} -f {self.compose} -f {self.identity_compose} ps')

    def test_status_fails_closed_when_launcher_socket_is_absent(self):
        self.socket_server.close()
        self.socket_path.unlink()
        result = self.run_epmctl('status')
        self.assertEqual(69, result.returncode)
        self.assertIn('launcher socket is unavailable', result.stderr)

    def test_status_supports_standalone_compose_v2(self):
        self._program('docker', '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$TEST_DOCKER_LOG"\n[ "$1" = info ] && exit 0\ncase "$1 ${2:-}" in "run --rm") exit 0;; esac\nexit 1\n')
        result = self.run_epmctl('status')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(self.log.read_text().splitlines()[-1].startswith('standalone:--project-name'))

    def test_up_stop_and_logs_are_compose_operations(self):
        for arguments, suffix in [(('up',), '--profile v2 --profile python-build --profile bundled-identity up -d --wait --wait-timeout 300 db control-db proxy browser-session-store telemetry-collector platform router web worker python-build-broker identity browser-gateway'), (('stop',), 'stop'), (('logs', 'router'), 'logs router')]:
            result = self.run_epmctl(*arguments)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertTrue(self.log.read_text().splitlines()[-1].endswith(suffix))

    def test_release_mutations_refuse_another_host_maintenance_holder(self):
        self._program('id', '#!/bin/sh\n[ "$1" = -u ] && printf "0\\n"\n')
        self.maintenance_dir.mkdir(mode=0o700)
        holder = os.open(self.maintenance_dir, os.O_RDONLY | os.O_DIRECTORY)
        try:
            fcntl.flock(holder, fcntl.LOCK_EX | fcntl.LOCK_NB)
            bundle = 'openepm-base-20261028T120000Z-123'
            for arguments in (
                ('upgrade',), ('up',), ('stop',), ('install',), ('uninstall',), ('backup',),
                ('restore', bundle), ('activate-restored', bundle),
                ('renew-certificates', '--staging-dir', str(self.root / 'staging')),
            ):
                with self.subTest(arguments=arguments):
                    before = self.log.read_text() if self.log.exists() else ''
                    busy = self.run_epmctl(*arguments, extra={'EPM_RESTORE_TARGET_PROJECT': 'recovery_test'})
                    self.assertEqual(75, busy.returncode, busy.stderr)
                    self.assertIn('another release maintenance command is running', busy.stderr)
                    self.assertEqual(before, self.log.read_text() if self.log.exists() else '')
            diagnostic = self.run_epmctl('status')
            self.assertEqual(0, diagnostic.returncode, diagnostic.stderr)
            malformed = self.run_epmctl('restore', '../bundle')
            self.assertEqual(64, malformed.returncode, malformed.stderr)
        finally:
            os.close(holder)
        released = self.run_epmctl('up')
        self.assertEqual(0, released.returncode, released.stderr)

    def test_maintenance_lock_survives_controller_exit_while_its_command_runs(self):
        (self.bin / 'docker').rename(self.bin / 'docker-delegate')
        self._program('docker', r'''#!/bin/sh
delegate="$(dirname "$0")/docker-delegate"
case "$*" in
  *' --profile operations pull')
    : > "$TEST_MAINTENANCE_ENTERED"
    while [ ! -e "$TEST_MAINTENANCE_RELEASE" ]; do sleep .02; done
    ;;
esac
exec "$delegate" "$@"
''')
        ready = self.root / 'maintenance-entered'
        release = self.root / 'maintenance-release'
        command, env = self._epmctl_invocation('install', extra={
            'TEST_MAINTENANCE_ENTERED': str(ready), 'TEST_MAINTENANCE_RELEASE': str(release),
        })
        with subprocess.Popen(command, env=env, text=True, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, start_new_session=True) as first:
            try:
                deadline = time.monotonic() + 10
                while not ready.exists() and first.poll() is None and time.monotonic() < deadline:
                    time.sleep(.02)
                self.assertTrue(ready.exists(), 'install never entered its held image-pull step')
                for project in ('openepm', 'another_release'):
                    busy = self.run_epmctl('stop', extra={'EPM_RELEASE_PROJECT_NAME': project})
                    self.assertEqual(75, busy.returncode, busy.stderr)
                first.kill()
                self.assertEqual(-signal.SIGKILL, first.wait(timeout=5))
                orphan = self.run_epmctl('stop')
                self.assertEqual(75, orphan.returncode, orphan.stderr)
                release.touch()
                first.communicate(timeout=5)
            finally:
                try:
                    os.killpg(first.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
        resumed = self.run_epmctl('stop')
        self.assertEqual(0, resumed.returncode, resumed.stderr)

    def test_maintenance_refuses_unsafe_directory_before_docker(self):
        alternate = self.root / 'alternate'
        alternate.mkdir(mode=0o700)
        self.maintenance_dir.symlink_to(alternate)
        symbolic = self.run_epmctl('up')
        self.assertEqual(78, symbolic.returncode, symbolic.stderr)
        self.assertIn('host maintenance directory is unavailable or unsafe', symbolic.stderr)
        self.maintenance_dir.unlink()
        self.maintenance_dir.mkdir(mode=0o755)
        public = self.run_epmctl('up')
        self.assertEqual(78, public.returncode, public.stderr)
        self.assertIn('mode 0700', public.stderr)
        self.assertFalse(self.log.exists())

    def test_long_lived_service_inventory_excludes_one_shot_services(self):
        result = self.run_epmctl('up')
        self.assertEqual(result.returncode, 0, result.stderr)
        invocation = self.log.read_text().splitlines()[-1]
        for service in ('browser-session-store', 'browser-gateway', 'python-build-broker', 'identity'):
            self.assertIn(' ' + service, invocation)
        for service in (' builder', ' operations', 'keycloak-bootstrap', 'control-bootstrap'):
            self.assertNotIn(service, invocation)

    def _bundle(self):
        name = 'openepm-base-20261028T120000Z-123'
        path = self.root / 'export' / name
        path.mkdir(parents=True, exist_ok=True)
        (path / 'manifest.json').write_text('{"fixture":"authenticated restore bundle"}\n')
        (self.root / 'export' / '.openepm-host-visible').write_text('host\n')
        return name

    def test_backup_requires_qualified_tool_and_completed_host_visible_bundle(self):
        proxy = self.root / 'proxy' / 'openepm-base.yaml'
        routes = b'# serving source configuration\n'
        proxy.write_bytes(routes)
        route_time = proxy.stat().st_mtime_ns
        result = self.run_epmctl('backup')
        self.assertEqual(69, result.returncode)
        self.assertIn('qualified openepm-release-backup tool', result.stderr)
        self.assertEqual(routes, proxy.read_bytes())
        self.assertEqual(route_time, proxy.stat().st_mtime_ns)
        self._program('docker', f"""#!/bin/sh\nprintf '%s\\n' "$*" >> "$TEST_DOCKER_LOG"\ncase "$*" in "info --format {{{{.DockerRootDir}}}}") printf '%s\\n' "$TEST_DOCKER_ROOT"; exit 0;; esac\ncase "$1 ${{2:-}}" in "compose version"|"info ") exit 0;; "info --format") printf '%s\\n' '{{"runsc":{{}}}}'; exit 0;; esac\ncase "$*" in\n  "run --rm"*) exit 0 ;;\n  *"test -x /usr/local/bin/openepm-release-backup"*) exit 0 ;;\n  *"/usr/local/bin/openepm-release-backup"*) mkdir -p '{self.root / 'export'}/openepm-base-20261028T120000Z-123'; printf '%s\\n' 'bundle=openepm-base-20261028T120000Z-123'; exit 0 ;;\n  *"compose --project-name"*) exit 0 ;;\nesac\nexit 1\n""")
        result = self.run_epmctl('backup')
        self.assertEqual(0, result.returncode, result.stderr)
        self.assertIn('backup=complete', result.stdout)
        self.assertIn('bundle=openepm-base-20261028T120000Z-123', result.stdout)
        self.assertEqual(routes, proxy.read_bytes())
        self.assertEqual(route_time, proxy.stat().st_mtime_ns)

    def test_restore_requires_fresh_distinct_target_and_uses_only_target_project(self):
        name = self._bundle()
        proxy = self.root / 'proxy' / 'openepm-base.yaml'
        source_routes = b'# serving source configuration\n'
        proxy.write_bytes(source_routes)
        source_proxy = proxy.stat()
        export = self.root / 'export'
        export.chmod(0o750)
        same = self.run_epmctl('restore', name, extra={'EPM_RESTORE_TARGET_PROJECT': 'openepm'})
        self.assertEqual(78, same.returncode)
        self.assertIn('refuses to target', same.stderr)
        result = self.run_epmctl('restore', name, extra={'EPM_RESTORE_TARGET_PROJECT': 'recovery_test',
            'TEST_RELEASE_TOOLS': '1', 'TEST_SOURCE_RUNNING': '1'})
        self.assertEqual(0, result.returncode, result.stderr)
        calls = self.log.read_text()
        self.assertIn('--project-name recovery_test', calls)
        self.assertIn('openepm-release-restore ' + name, calls)
        self.assertIn('openepm-release-restore-verify ' + name, calls)
        self.assertNotIn('--project-name openepm stop', calls)
        self.assertNotIn(' down', calls)
        self.assertIn('restore=verified', result.stdout)
        backup_manifest = self.root / 'export' / name / 'manifest.json'
        digest = hashlib.sha256(backup_manifest.read_bytes()).hexdigest()
        self.assertIn('backup_manifest_sha256=' + digest, result.stdout)
        for tool in ('openepm-release-restore', 'openepm-release-restore-verify'):
            self.assertIn(f'{tool} {name} --expected-manifest-sha256 {digest}', calls)
        marker = self.root / 'export' / f'.{name}.recovery_test.restore-ready'
        self.assertTrue(marker.is_file())
        self.assertEqual(384, stat.S_IMODE(marker.stat().st_mode))
        self.assertIn('format=openepm-restored-target-v3', marker.read_text())
        self.assertRegex(marker.read_text(), r'target_sha256=[0-9a-f]{64}')
        recovered = marker.with_suffix('.recovered-config') / 'restore' / 'fixture'
        self.assertEqual('verified configuration fixture', recovered.read_text())
        self.assertIn('run --rm --no-deps -T operations', calls)
        self.assertLess(calls.index('up -d --wait'), calls.index('run --rm --no-deps -T control-bootstrap'))
        self.assertLess(calls.index('run --rm --no-deps -T control-bootstrap'),
                        calls.index('operations /usr/local/bin/openepm-release-restore '))
        self.assertEqual(source_routes, proxy.read_bytes())
        self.assertEqual(source_proxy.st_ino, proxy.stat().st_ino)
        self.assertEqual(source_proxy.st_mtime_ns, proxy.stat().st_mtime_ns)
        self.assertEqual(0o750, stat.S_IMODE(export.stat().st_mode))
        self.assertFalse((self.root / 'run').exists())

    def test_restore_does_not_publish_activation_marker_when_verification_fails(self):
        name = self._bundle()
        proxy = self.root / 'proxy' / 'openepm-base.yaml'
        source_routes = b'# serving source configuration\n'
        proxy.write_bytes(source_routes)
        source_proxy = proxy.stat()
        result = self.run_epmctl('restore', name, extra={'EPM_RESTORE_TARGET_PROJECT': 'recovery_test',
            'TEST_RELEASE_TOOLS': '1', 'TEST_SOURCE_RUNNING': '1',
            'TEST_DOCKER_FAIL_CONTAINS': 'operations /usr/local/bin/openepm-release-restore-verify'})
        self.assertEqual(69, result.returncode)
        self.assertIn('verification failed', result.stderr)
        marker = self.root / 'export' / f'.{name}.recovery_test.restore-ready'
        self.assertFalse(marker.exists())
        self.assertFalse(marker.with_suffix('.recovered-config').exists())
        calls = self.log.read_text()
        self.assertNotIn('--project-name openepm stop', calls)
        self.assertIn('--project-name recovery_test', calls)
        self.assertNotIn('down -v --remove-orphans', calls)
        self.assertEqual(source_routes, proxy.read_bytes())
        self.assertEqual(source_proxy.st_ino, proxy.stat().st_ino)
        self.assertEqual(source_proxy.st_mtime_ns, proxy.stat().st_mtime_ns)

    def test_restore_and_activation_refuse_unbound_compose_before_touching_resources(self):
        name = self._prepare_activation()
        fresh = 'recovery_fresh'
        for settings, message in (
            ({'TEST_RESTORE_OPERATIONS_IMAGE': 'registry.invalid/other@sha256:' + '1' * 64},
             'candidate Compose service image or platform differs from the release'),
            ({'COMPOSE_RESTORE_CPU_OVERRIDE': '2.25'},
             'inherited shell settings override the candidate release configuration'),
        ):
            for command, target in (('restore', fresh), ('activate-restored', 'recovery_test')):
                with self.subTest(command=command, settings=settings):
                    self.log.write_text('')
                    result = self.run_epmctl(command, name, extra={
                        'EPM_RESTORE_TARGET_PROJECT': target, 'TEST_SOURCE_RUNNING': '1', **settings})
                    self.assertEqual(78, result.returncode, result.stderr)
                    self.assertIn(message, result.stderr)
                    calls = self.log.read_text()
                    self.assertNotIn(' pull ', calls)
                    self.assertNotIn(' up ', calls)
                    self.assertNotIn(' stop', calls)
                    self.assertNotIn('/usr/local/bin/openepm-release-restore', calls)
                    marker = self.root / 'export' / f'.{name}.{target}.activated'
                    self.assertFalse(marker.exists())
        self.assertTrue((self.root / 'export' / f'.{name}.recovery_test.restore-ready').is_file())

    def test_restore_and_activation_refuse_a_different_expected_backup_manifest(self):
        name = self._prepare_activation()
        for command, target in (('restore', 'recovery_fresh'), ('activate-restored', 'recovery_test')):
            with self.subTest(command=command):
                self.log.write_text('')
                result = self.run_epmctl(command, name, extra={
                    'EPM_RESTORE_TARGET_PROJECT': target, 'TEST_SOURCE_RUNNING': '1',
                    'EPM_RESTORE_EXPECTED_BACKUP_MANIFEST_SHA256': '0' * 64})
                self.assertEqual(78, result.returncode, result.stderr)
                self.assertIn('restore backup manifest differs from the expected digest', result.stderr)
                for action in (' pull ', ' up ', ' stop', '/usr/local/bin/openepm-release-restore'):
                    self.assertNotIn(action, self.log.read_text())
                self.assertNotIn('backup_manifest_sha256=', result.stdout)

    def test_failed_restore_import_removes_owned_target_volumes_for_retry(self):
        name = self._bundle()
        result = self.run_epmctl('restore', name, extra={'EPM_RESTORE_TARGET_PROJECT': 'recovery_test', 'TEST_RELEASE_TOOLS': '1', 'TEST_DOCKER_FAIL_CONTAINS': 'operations /usr/local/bin/openepm-release-restore ' + name})
        self.assertEqual(69, result.returncode)
        self.assertIn('source unchanged and target cleaned', result.stderr)
        calls = self.log.read_text()
        self.assertIn('--project-name recovery_test', calls)
        self.assertIn('volume ls', calls)
        self.assertNotIn('down -v --remove-orphans', calls)
        self.assertNotIn('--project-name openepm down', calls)

    def _prepare_activation(self, *, target='recovery_test'):
        name = self._bundle()
        restored = self.run_epmctl('restore', name, extra={'EPM_RESTORE_TARGET_PROJECT': target, 'TEST_RELEASE_TOOLS': '1'})
        self.assertEqual(0, restored.returncode, restored.stderr)
        self.log.write_text('')
        return name

    def test_activate_restored_switches_only_after_exact_marker_and_prestate(self):
        name = self._prepare_activation()
        result = self.run_epmctl('activate-restored', name, extra={
            'EPM_RESTORE_TARGET_PROJECT': 'recovery_test', 'TEST_SOURCE_RUNNING': '1',
            'TEST_TARGET_SERVICES': 'db\\ncontrol-db\\n', 'TEST_RESTORE_REQUIRE_READ_ONLY_RECHECK': '1'})
        self.assertEqual(0, result.returncode, result.stderr)
        self.assertIn('activation=verified', result.stdout)
        self.assertRegex(result.stdout, r'activated_runtime_sha256=[0-9a-f]{64}')
        manifest = self.root / 'export' / name / 'manifest.json'
        self.assertIn('backup_manifest_sha256=' + hashlib.sha256(manifest.read_bytes()).hexdigest(),
                      result.stdout)
        calls = self.log.read_text()
        lines = calls.splitlines()
        source_stop = next(index for index, line in enumerate(lines) if line.startswith('container stop --time 15 '))
        verify_target, = [index for index, line in enumerate(lines)
                          if 'openepm-release-restore-verify' in line]
        self.assertIn('--project-name recovery_test', lines[verify_target])
        self.assertIn('--no-deps', lines[verify_target])
        self.assertIn('--expected-manifest-sha256 ' + hashlib.sha256(manifest.read_bytes()).hexdigest(),
                      lines[verify_target])
        self.assertLess(verify_target, source_stop)
        target_start = next((index for index, line in enumerate(lines) if '--project-name recovery_test' in line and ' up -d --wait ' in line))
        self.assertLess(source_stop, target_start)
        self.assertIn('--no-deps', lines[target_start])
        self.assertNotIn(' db ', lines[target_start])
        self.assertNotIn(' control-db ', lines[target_start])
        self.assertNotIn(' proxy ', lines[target_start] + ' ')
        self.assertNotIn(' worker ', lines[target_start] + ' ')
        health = next(i for i, line in enumerate(lines) if 'exec -T platform' in line)
        worker = next(i for i, line in enumerate(lines) if line.endswith('--no-deps worker'))
        proxy = next(i for i, line in enumerate(lines) if line.endswith('--no-deps proxy'))
        self.assertLess(target_start, health)
        self.assertLess(health, worker)
        self.assertLess(worker, proxy)
        self.assertIn('exec -T platform python -m scripts.check_postgres_mcp_health', calls)
        self.assertNotIn('bootstrap', calls)
        self.assertNotIn('apply_postgres_migrations', calls)
        ready = self.root / 'export' / f'.{name}.recovery_test.restore-ready'
        activated = self.root / 'export' / f'.{name}.recovery_test.activated'
        self.assertFalse(ready.exists())
        self.assertTrue(activated.is_file())

    def test_activate_restored_reverifies_recovered_configuration_before_pausing_source(self):
        name = self._prepare_activation()
        ready = self.root / 'export' / f'.{name}.recovery_test.restore-ready'
        original_marker = ready.read_bytes()
        recovered = ready.with_suffix('.recovered-config') / 'restore' / 'fixture'
        recovered.write_text('changed after verified staging')
        result = self.run_epmctl('activate-restored', name, extra={
            'EPM_RESTORE_TARGET_PROJECT': 'recovery_test', 'TEST_SOURCE_RUNNING': '1'})
        self.assertEqual(69, result.returncode, result.stderr)
        self.assertIn('restored target verification failed before activation', result.stderr)
        self.assertIn('openepm-release-restore-verify', self.log.read_text())
        self.assertNotIn('container stop ', self.log.read_text())
        self.assertNotIn(' up -d ', self.log.read_text())
        self.assertEqual(original_marker, ready.read_bytes())
        self.assertFalse(ready.with_suffix('.activated').exists())
        self.assertEqual('changed after verified staging', recovered.read_text())

    def test_activate_restored_refuses_ready_record_changed_during_preflight(self):
        name = self._prepare_activation()
        ready = self.root / 'export' / f'.{name}.recovery_test.restore-ready'
        result = self.run_epmctl('activate-restored', name, extra={
            'EPM_RESTORE_TARGET_PROJECT': 'recovery_test', 'TEST_SOURCE_RUNNING': '1',
            'TEST_RESTORE_EXISTING_MARKER_DURING_VERIFY': '1'})
        self.assertEqual(78, result.returncode, result.stderr)
        self.assertIn('restore-ready marker or backup manifest changed during activation preflight', result.stderr)
        self.assertEqual('foreign marker', ready.read_text())
        self.assertNotIn('container stop ', self.log.read_text())
        self.assertNotIn(' up -d ', self.log.read_text())

    def test_activate_restored_rejects_stale_marker_and_unexpected_target_service(self):
        name = self._prepare_activation()
        current_manifest = self.release_manifest.read_text()
        changed = json.loads(current_manifest)
        changed['release'] = 'changed-after-restore'
        self.release_manifest.write_text(json.dumps(changed, sort_keys=True) + '\n')
        stale = self.run_epmctl('activate-restored', name, extra={'EPM_RESTORE_TARGET_PROJECT': 'recovery_test', 'TEST_SOURCE_RUNNING': '1', 'TEST_TARGET_SERVICES': 'db\\ncontrol-db\\n'})
        self.assertEqual(78, stale.returncode)
        self.assertIn('differs from current release', stale.stderr)
        self.assertNotIn(' stop', self.log.read_text())
        self.release_manifest.write_text(current_manifest)
        self.log.write_text('')
        unexpected = self.run_epmctl('activate-restored', name, extra={'EPM_RESTORE_TARGET_PROJECT': 'recovery_test', 'TEST_SOURCE_RUNNING': '1', 'TEST_TARGET_SERVICES': 'db\\ncontrol-db\\nworker\\n'})
        self.assertEqual(78, unexpected.returncode)
        self.assertIn('only its verified database services', unexpected.stderr)
        self.assertNotIn(' stop', self.log.read_text())

    def test_activate_restored_refuses_replaced_volume_changed_bundle_or_changed_config(self):
        name = self._prepare_activation()
        extra = {'EPM_RESTORE_TARGET_PROJECT': 'recovery_test', 'TEST_SOURCE_RUNNING': '1'}
        for flag in ('TEST_RESTORE_REPLACED_VOLUME', 'TEST_RESTORE_DRIFTED_CONFIGURATION'):
            with self.subTest(flag=flag):
                self.log.write_text('')
                result = self.run_epmctl('activate-restored', name, extra={**extra, flag: '1'})
                self.assertEqual(78, result.returncode, result.stderr)
                self.assertIn('database identity or effective configuration changed', result.stderr)
                self.assertNotIn(' stop', self.log.read_text())
        manifest = self.root / 'export' / name / 'manifest.json'
        manifest.write_text('{"fixture":"replacement manifest"}\n')
        result = self.run_epmctl('activate-restored', name, extra=extra)
        self.assertEqual(78, result.returncode, result.stderr)
        self.assertIn('database identity or effective configuration changed', result.stderr)
        self.assertNotIn(' stop', self.log.read_text())

    def test_activate_restored_keeps_legacy_record_and_requires_fresh_verification(self):
        name = self._prepare_activation()
        marker = self.root / 'export' / f'.{name}.recovery_test.restore-ready'
        legacy = marker.read_text().replace('restored-target-v3', 'restored-target-v2').split('restore_run_id=')[0]
        marker.write_text(legacy)
        result = self.run_epmctl('activate-restored', name, extra={
            'EPM_RESTORE_TARGET_PROJECT': 'recovery_test', 'TEST_SOURCE_RUNNING': '1'})
        self.assertEqual(78, result.returncode, result.stderr)
        self.assertIn('legacy restore record lacks database identity', result.stderr)
        self.assertEqual(legacy, marker.read_text())
        self.assertNotIn(' stop', self.log.read_text())

    def test_activate_restored_rolls_back_when_database_identity_changes_after_health(self):
        name = self._prepare_activation()
        extra = {'EPM_RESTORE_TARGET_PROJECT': 'recovery_test', 'TEST_SOURCE_RUNNING': '1'}
        result = self.run_epmctl('activate-restored', name, extra={**extra, 'TEST_RESTORE_OVERWRITE_AFTER_HEALTH': '1'})
        self.assertEqual(69, result.returncode, result.stderr)
        self.assertIn('restored database or serving identity check failed after health', result.stderr)
        self.assertIn('prior release was restarted', result.stderr)
        target_identity = hashlib.sha256(b'recovery_testidentityFalse').hexdigest()
        target_stop, = [line for line in self.log.read_text().splitlines()
                        if line.startswith('container stop --time 15 ') and target_identity in line]
        durable = [hashlib.sha256(('recovery_test' + name + str(replaced)).encode()).hexdigest()
                   for name in ('db', 'control-db') for replaced in (True, False)]
        self.assertTrue(set(durable).isdisjoint(target_stop.split()[4:]))
        marker = self.root / 'export' / f'.{name}.recovery_test.restore-ready'
        self.assertTrue(marker.is_file())
        self.assertFalse(marker.with_suffix('.activated').exists())
        self.log.write_text('')
        retry = self.run_epmctl('activate-restored', name, extra=extra)
        self.assertEqual(0, retry.returncode, retry.stderr)

    def test_activate_restored_rolls_back_unverified_serving_instances(self):
        name = self._prepare_activation()
        extra = {'EPM_RESTORE_TARGET_PROJECT': 'recovery_test', 'TEST_SOURCE_RUNNING': '1'}
        ready = self.root / 'export' / f'.{name}.recovery_test.restore-ready'
        ready_bytes = ready.read_bytes()
        for setting, value, detail, health_checked in (
            ('TEST_RESTORE_WRONG_IMAGE', 'router', 'running router image differs', False),
            ('TEST_RESTORE_WRONG_CONFIG', 'web', 'running web configuration differs', False),
            ('TEST_RESTORE_MISSING_WORKER', '1', 'serving inventory differs', True),
            ('TEST_RESTORE_REPLACED_PLATFORM', '1', 'serving instances changed during the health check', True),
            ('TEST_RESTORE_RESTARTED_SERVICE', 'worker', 'previously verified restored services changed', True),
            ('TEST_RESTORE_DRIFT_AFTER_HEALTH', '1', 'database identity or effective configuration changed', True),
        ):
            with self.subTest(setting=setting):
                self.log.write_text('')
                result = self.run_epmctl('activate-restored', name, extra={**extra, setting: value})
                self.assertEqual(69, result.returncode, result.stderr)
                self.assertIn(detail, result.stderr)
                self.assertIn('prior release was restarted', result.stderr)
                self.assertEqual(health_checked, 'exec -T platform' in self.log.read_text())
                self.assertEqual(ready_bytes, ready.read_bytes())
                self.assertFalse(ready.with_suffix('.activated').exists())
                self.assertNotIn('activated_runtime_sha256', result.stdout)
                lines = self.log.read_text().splitlines()
                if setting == 'TEST_RESTORE_RESTARTED_SERVICE':
                    proxy_id = hashlib.sha256(b'recovery_testproxyFalse').hexdigest()
                    target_stops = [line for line in lines[lines.index(next(line for line in lines
                        if line.endswith('--no-deps proxy'))):] if line.startswith('container stop ')]
                    self.assertEqual(f'container stop --time 15 {proxy_id}', target_stops[0])
                else:
                    self.assertFalse(any(line.endswith('--no-deps proxy') for line in lines))

    def test_activate_restored_keeps_the_prior_workspace_listener_profile(self):
        self.environment.write_text(self.environment.read_text() + 'EPM_PG_WORKSPACE_ID=fixture-workspace\n')
        name = self._prepare_activation()
        extra = {'EPM_RESTORE_TARGET_PROJECT': 'recovery_test', 'TEST_SOURCE_RUNNING': '1'}
        mismatch = self.run_epmctl('activate-restored', name, extra={**extra,
            'TEST_RESTORE_SOURCE_WORKSPACE_SCOPE': 'other-workspace'})
        self.assertEqual(78, mismatch.returncode, mismatch.stderr)
        self.assertIn('workspace scope differs', mismatch.stderr)
        self.assertNotIn(' stop', self.log.read_text())
        self.log.write_text('')
        result = self.run_epmctl('activate-restored', name, extra={**extra,
            'TEST_RESTORE_SOURCE_WORKSPACE_SCOPE': 'fixture-workspace'})
        self.assertEqual(0, result.returncode, result.stderr)
        target_start = next(line for line in self.log.read_text().splitlines()
                            if '--project-name recovery_test' in line and ' up -d --wait ' in line)
        self.assertIn('--profile workspace', target_start)
        self.assertTrue(target_start.endswith(' workspace'), target_start)

    def test_activate_restored_requires_external_sandboxes_to_be_quiescent(self):
        name = self._prepare_activation()
        active_build = self.run_epmctl('activate-restored', name, extra={'EPM_RESTORE_TARGET_PROJECT': 'recovery_test', 'TEST_SOURCE_RUNNING': '1', 'TEST_TARGET_SERVICES': 'db\\ncontrol-db\\n', 'TEST_ACTIVE_BUILDS': '1'})
        self.assertEqual(78, active_build.returncode)
        self.assertIn('Python build sandboxes', active_build.stderr)
        self.assertNotIn(' stop', self.log.read_text())

    def test_activate_restored_rolls_back_target_start_and_health_failures(self):
        for variable, message in (('TEST_TARGET_START_FAIL', 'activation failed'), ('TEST_DOCKER_FAIL_CONTAINS', 'health check failed')):
            with self.subTest(variable=variable):
                name = self._prepare_activation()
                extra = {'EPM_RESTORE_TARGET_PROJECT': 'recovery_test', 'TEST_SOURCE_RUNNING': '1', 'TEST_TARGET_SERVICES': 'db\\ncontrol-db\\n', variable: 'exec -T platform python -m scripts.check_postgres_mcp_health' if variable == 'TEST_DOCKER_FAIL_CONTAINS' else '1'}
                result = self.run_epmctl('activate-restored', name, extra=extra)
                self.assertEqual(69, result.returncode)
                self.assertIn(message, result.stderr)
                calls = self.log.read_text()
                self.assertIn('--project-name recovery_test', calls)
                self.assertIn('container start ' + hashlib.sha256(b'openepmplatformFalse').hexdigest(), calls)
                self.assertTrue((self.root / 'export' / f'.{name}.recovery_test.restore-ready').exists())
                for suffix in ('restore-ready', 'activated'):
                    path = self.root / 'export' / f'.{name}.recovery_test.{suffix}'
                    if path.exists():
                        path.unlink()
                shutil.rmtree(self.root / 'export' / f'.{name}.recovery_test.recovered-config')
                self.log.write_text('')

    def test_activate_restored_keeps_ingress_closed_when_gateway_session_store_is_unready(self):
        name = self._prepare_activation()
        extra = {'EPM_RESTORE_TARGET_PROJECT': 'recovery_test', 'TEST_SOURCE_RUNNING': '1'}
        ready = self.root / 'export' / f'.{name}.recovery_test.restore-ready'
        original = ready.read_bytes()
        result = self.run_epmctl('activate-restored', name, extra={
            **extra, 'TEST_RESTORE_GATEWAY_REPLY': 'session-store-unavailable'})
        self.assertEqual(69, result.returncode, result.stderr)
        self.assertIn('Browser gateway session store is unavailable', result.stderr)
        self.assertIn('prior release was restarted', result.stderr)
        self.assertNotIn('activation=verified', result.stdout)
        self.assertEqual(original, ready.read_bytes())
        self.assertFalse(ready.with_suffix('.activated').exists())
        self.assertNotIn('--no-deps worker', self.log.read_text())
        self.assertNotIn('--no-deps proxy', self.log.read_text())
        self.log.write_text('')
        retry = self.run_epmctl('activate-restored', name, extra=extra)
        self.assertEqual(0, retry.returncode, retry.stderr)
        self.assertIn('activation=verified', retry.stdout)

    def test_activate_restored_rechecks_the_candidate_runtime_after_gateway_readiness(self):
        name = self._prepare_activation()
        result = self.run_epmctl('activate-restored', name, extra={
            'EPM_RESTORE_TARGET_PROJECT': 'recovery_test', 'TEST_SOURCE_RUNNING': '1',
            'TEST_RESTORE_ROUTER_RESTARTS_DURING_GATEWAY': '1'})
        self.assertEqual(69, result.returncode, result.stderr)
        self.assertIn('runtime or recovery binding changed during Browser gateway verification', result.stderr)
        self.assertIn('prior release was restarted', result.stderr)
        self.assertNotIn('activation=verified', result.stdout)
        self.assertNotIn('--no-deps worker', self.log.read_text())
        self.assertNotIn('--no-deps proxy', self.log.read_text())

    def test_activate_restored_withholds_success_when_public_routes_fail(self):
        name = self._prepare_activation()
        extra = {'EPM_RESTORE_TARGET_PROJECT': 'recovery_test', 'TEST_SOURCE_RUNNING': '1'}
        ready = self.root / 'export' / f'.{name}.recovery_test.restore-ready'
        original = ready.read_bytes()
        for condition, message in (
            ('TEST_PUBLIC_INGRESS_FAIL', 'public MCP OAuth metadata differs'),
            ('TEST_RESTORE_PROXY_RESTARTS_DURING_INGRESS', 'restored serving instances changed'),
        ):
            with self.subTest(condition=condition):
                self.log.write_text('')
                result = self.run_epmctl('activate-restored', name, extra={**extra, condition: '1'})
                self.assertEqual(69, result.returncode, result.stderr)
                self.assertIn(message, result.stderr)
                self.assertIn('prior release was restarted', result.stderr)
                self.assertNotIn('activation=verified', result.stdout)
                self.assertEqual(original, ready.read_bytes())
                self.assertFalse(ready.with_suffix('.activated').exists())
                lines = self.log.read_text().splitlines()
                proxy = next(i for i, line in enumerate(lines) if line.endswith('--no-deps proxy'))
                port = next(i for i, line in enumerate(lines) if line.endswith('port proxy 443'))
                ingress = next(i for i, line in enumerate(lines) if line.startswith('public-ingress-probe'))
                self.assertLess(proxy, port)
                self.assertLess(port, ingress)
        self.log.write_text('')
        result = self.run_epmctl('activate-restored', name, extra=extra)
        self.assertEqual(0, result.returncode, result.stderr)
        self.assertIn('activation=verified', result.stdout)

    def test_activate_restored_rolls_back_marker_failure_and_reports_failed_rollback(self):
        name = self._prepare_activation()
        self._program('mv', '#!/bin/sh\nexit 1\n')
        marker_failure = self.run_epmctl('activate-restored', name, extra={'EPM_RESTORE_TARGET_PROJECT': 'recovery_test', 'TEST_SOURCE_RUNNING': '1', 'TEST_TARGET_SERVICES': 'db\\ncontrol-db\\n'})
        self.assertEqual(69, marker_failure.returncode)
        self.assertIn('marker publication failed', marker_failure.stderr)
        self.assertIn('prior release was restarted', marker_failure.stderr)
        self.assertTrue((self.root / 'export' / f'.{name}.recovery_test.restore-ready').exists())
        self._program('mv', '#!/bin/sh\n/bin/mv "$@"\n')
        self.log.write_text('')
        failed_rollback = self.run_epmctl('activate-restored', name, extra={'EPM_RESTORE_TARGET_PROJECT': 'recovery_test', 'TEST_SOURCE_RUNNING': '1', 'TEST_TARGET_SERVICES': 'db\\ncontrol-db\\n', 'TEST_DOCKER_FAIL_CONTAINS': 'exec -T platform python -m scripts.check_postgres_mcp_health', 'TEST_SOURCE_START_FAIL': '1'})
        self.assertEqual(69, failed_rollback.returncode)
        self.assertIn('manual recovery required', failed_rollback.stderr)

    def test_activate_restored_keeps_prior_stopped_until_target_pause_is_verified(self):
        name = self._prepare_activation()
        extra = {'EPM_RESTORE_TARGET_PROJECT': 'recovery_test', 'TEST_SOURCE_RUNNING': '1',
                 'TEST_RESTORE_TARGET_STOP_FAILURE': '1', 'TEST_RESTORE_RESTARTED_SERVICE': 'worker'}
        result = self.run_epmctl('activate-restored', name, extra=extra)
        self.assertEqual(69, result.returncode, result.stderr)
        self.assertIn('target services could not be confirmed stopped; manual recovery required', result.stderr)
        self.assertNotIn('prior release was restarted', result.stderr)
        self.assertNotIn('container start ', self.log.read_text())
        ready = self.root / 'export' / f'.{name}.recovery_test.restore-ready'
        self.assertTrue(ready.is_file())
        self.assertFalse(ready.with_suffix('.activated').exists())

    def test_activate_restored_refuses_changes_to_the_captured_prior_project(self):
        name = self._prepare_activation()
        extra = {'EPM_RESTORE_TARGET_PROJECT': 'recovery_test', 'TEST_SOURCE_RUNNING': '1',
                 'TEST_RESTORE_DRIFT_AFTER_HEALTH': '1', 'TEST_RESTORE_PRIOR_REPLACEMENT': '1'}
        result = self.run_epmctl('activate-restored', name, extra=extra)
        self.assertEqual(69, result.returncode, result.stderr)
        self.assertIn('exact prior-release restart failed', result.stderr)
        self.assertNotIn('container start ', self.log.read_text())
        self.assertNotIn('--project-name openepm up', self.log.read_text())

    def test_activate_restored_holds_prior_proxy_when_prior_health_fails(self):
        name = self._prepare_activation()
        extra = {'EPM_RESTORE_TARGET_PROJECT': 'recovery_test', 'TEST_SOURCE_RUNNING': '1',
                 'TEST_RESTORE_DRIFT_AFTER_HEALTH': '1', 'TEST_RESTORE_PRIOR_HEALTH_FAILURE': '1'}
        result = self.run_epmctl('activate-restored', name, extra=extra)
        self.assertEqual(69, result.returncode, result.stderr)
        self.assertIn('captured prior release platform readiness check failed', result.stderr)
        self.assertIn('exact prior-release restart failed', result.stderr)
        proxy = hashlib.sha256(b'openepmproxyFalse').hexdigest()
        worker = hashlib.sha256(b'openepmworkerFalse').hexdigest()
        self.assertNotIn(f'container start {proxy}', self.log.read_text())
        self.assertNotIn(f'container start {worker}', self.log.read_text())

    def test_activate_restored_refuses_recovery_on_a_different_docker_daemon(self):
        name = self._prepare_activation()
        extra = {'EPM_RESTORE_TARGET_PROJECT': 'recovery_test', 'TEST_SOURCE_RUNNING': '1',
                 'TEST_RESTORE_DAEMON_CHANGED': '1'}
        result = self.run_epmctl('activate-restored', name, extra=extra)
        self.assertEqual(69, result.returncode, result.stderr)
        self.assertIn('Docker daemon changed since the prior release was captured', result.stderr)
        self.assertNotIn('container start ', self.log.read_text())
        target_internal = hashlib.sha256(b'recovery_testidentityFalse').hexdigest()
        self.assertFalse(any(target_internal in line for line in self.log.read_text().splitlines()
                             if line.startswith('container stop ')))

    def test_activate_restored_refuses_a_public_prior_identity_before_stopping_services(self):
        name = self._prepare_activation()
        extra = {'EPM_RESTORE_TARGET_PROJECT': 'recovery_test', 'TEST_SOURCE_RUNNING': '1',
                 'TEST_RESTORE_PRIOR_PUBLISHED': 'identity'}
        result = self.run_epmctl('activate-restored', name, extra=extra)
        self.assertEqual(78, result.returncode, result.stderr)
        self.assertIn('unverified host listener outside its proxy', result.stderr)
        self.assertNotIn('container stop ', self.log.read_text())

    def test_restore_rejects_existing_target_before_import(self):
        name = self._bundle()
        result = self.run_epmctl('restore', name, extra={'EPM_RESTORE_TARGET_PROJECT': 'recovery_test', 'TEST_STACK_RUNNING': '1', 'TEST_RELEASE_TOOLS': '1'})
        self.assertEqual(78, result.returncode)
        self.assertIn('fresh target', result.stderr)
        self.assertNotIn('openepm-release-restore ' + name, self.log.read_text())

    def test_restore_rejects_preexisting_unlabelled_volume_or_failed_inventory(self):
        name = self._bundle()
        for flag, exit_code in (('TEST_RESTORE_EXISTING_VOLUME', 78),
                                ('TEST_RESTORE_INVENTORY_FAILURE', 69)):
            with self.subTest(flag=flag):
                self.log.write_text('')
                result = self.run_epmctl('restore', name, extra={
                    'EPM_RESTORE_TARGET_PROJECT': 'recovery_test',
                    'TEST_RELEASE_TOOLS': '1', flag: '1'})
                self.assertEqual(exit_code, result.returncode, result.stderr)
                calls = self.log.read_text()
                self.assertNotIn('up -d --wait', calls)
                self.assertNotIn('openepm-release-restore ' + name, calls)
                self.assertNotIn(' down', calls)

    def test_restore_preserves_an_existing_ready_marker_before_startup(self):
        name = self._bundle()
        marker = self.root / 'export' / f'.{name}.recovery_test.restore-ready'
        marker.write_text('prior verified restore\n')
        result = self.run_epmctl('restore', name, extra={
            'EPM_RESTORE_TARGET_PROJECT': 'recovery_test', 'TEST_RELEASE_TOOLS': '1'})
        self.assertEqual(78, result.returncode, result.stderr)
        self.assertEqual('prior verified restore\n', marker.read_text())
        self.assertNotIn('--project-name recovery_test', self.log.read_text())

    def test_restore_publication_conflict_preserves_foreign_marker_and_cleans_private_configuration(self):
        name = self._bundle()
        marker = self.root / 'export' / f'.{name}.recovery_test.restore-ready'
        result = self.run_epmctl('restore', name, extra={
            'EPM_RESTORE_TARGET_PROJECT': 'recovery_test', 'TEST_RESTORE_EXISTING_MARKER_DURING_VERIFY': '1'})
        self.assertEqual(69, result.returncode, result.stderr)
        self.assertIn('cannot publish restore-ready marker', result.stderr)
        self.assertEqual('foreign marker', marker.read_text())
        self.assertFalse(marker.with_suffix('.recovered-config').exists())

    def test_restore_preserves_existing_recovered_configuration(self):
        name = self._bundle()
        recovered = self.root / 'export' / f'.{name}.recovery_test.recovered-config'
        recovered.mkdir(mode=0o700)
        configuration = recovered / 'retained-configuration'
        configuration.write_text('previous restore')
        result = self.run_epmctl('restore', name, extra={'EPM_RESTORE_TARGET_PROJECT': 'recovery_test'})
        self.assertEqual(78, result.returncode, result.stderr)
        self.assertIn('restore output already exists', result.stderr)
        self.assertEqual('previous restore', configuration.read_text())
        self.assertNotIn('--project-name recovery_test', self.log.read_text())

    def test_restore_stops_before_import_when_target_identity_database_initialization_fails(self):
        name = self._bundle()
        result = self.run_epmctl('restore', name, extra={'EPM_RESTORE_TARGET_PROJECT': 'recovery_test',
            'TEST_DOCKER_FAIL_CONTAINS': 'run --rm --no-deps -T control-bootstrap'})
        marker = self.root / 'export' / f'.{name}.recovery_test.restore-ready'
        self.assertEqual(69, result.returncode, result.stderr)
        self.assertIn('target identity database initialization failed', result.stderr)
        self.assertIn('target cleaned', result.stderr)
        self.assertNotIn('operations /usr/local/bin/openepm-release-restore ', self.log.read_text())
        self.assertFalse(marker.exists())
        self.assertFalse(marker.with_suffix('.recovered-config').exists())

    def _stub_upgrade_docker(self):
        for name in ('openepm_release_upgrade.py', 'openepm_release_status.py', 'openepm_release_inventory.py'):
            (self.release_dir / name).write_bytes((ROOT / 'scripts' / name).read_bytes())
        roles = {
            'db': 'database', 'control-db': 'database', 'identity': 'identity',
            'platform': 'application', 'workspace': 'application', 'router': 'application',
            'web': 'application', 'worker': 'application', 'python-build-broker': 'application',
            'proxy': 'proxy', 'browser-session-store': 'browser_session_store',
            'browser-gateway': 'browser_gateway', 'telemetry-collector': 'otel_collector',
            'builder': 'builder', 'operations': 'operations', 'control-bootstrap': 'operations',
            'keycloak-bootstrap': 'operations',
        }
        digests = {role: {'reference': f'registry.invalid/{role}',
            'digests': {'linux/amd64': 'sha256:' + '0' * 64}} for role in set(roles.values())}
        manifest = json.loads(self.release_manifest.read_text())
        manifest['images'] = {('telemetry_collector' if role == 'otel_collector' else role): value
                              for role, value in digests.items()}
        self.release_manifest.write_text(json.dumps(manifest, sort_keys=True) + '\n')
        model = {'name': 'openepm', 'services': {
            service: {'image': digests[role]['reference'] + '@' + digests[role]['digests']['linux/amd64'],
                      'platform': 'linux/amd64'} for service, role in roles.items()}}
        for service, relative, target in (
            ('proxy', 'proxy/traefik.yaml', '/etc/traefik/traefik.yaml'),
            ('telemetry-collector', 'operations/otel-collector.yaml', '/etc/openepm/otel-collector.yaml'),
        ):
            model['services'][service]['volumes'] = [{
                'type': 'bind', 'source': str(self.root / relative), 'target': target,
                'read_only': True, 'bind': {'create_host_path': False},
            }]
        model['services']['proxy']['volumes'].append({
            'type': 'bind', 'source': str(self.root / 'proxy'), 'target': '/var/lib/openepm/proxy',
            'read_only': True, 'bind': {'create_host_path': False},
        })
        self.upgrade_compose_model = self.root / 'resolved-compose.json'
        self.upgrade_compose_model.write_text(json.dumps(model) + '\n')
        original = self.bin/'docker-delegate'
        (self.bin/'docker').rename(original)
        self._program('docker', r'''#!/bin/sh
delegate="$(dirname "$0")/docker-delegate"
observation() {
    python3 - "$TEST_UPGRADE_PROJECT" "$TEST_DOCKER_LOG.observed" "$@" <<'PY'
import json, sys
from pathlib import Path
project, path, *services = sys.argv[1:]
paused = Path(path).with_suffix('.paused')
stopped = set(paused.read_text().splitlines()) if paused.exists() else set()
rows = []
for service in services:
    name, index, state, oneoff = service.split(':')
    identity = f'{int(index):064x}'
    rows.append([project, name, 'exited' if identity in stopped else state, identity, oneoff])
Path(path).write_text(json.dumps(rows))
for row in rows:
    print(json.dumps(row))
PY
}
case "$*" in
  'context show')
    printf '%s\n' 'qualification-context'
    exit 0
    ;;
  'info --format {{.ID}}')
    printf '%s|%s\n' "${DOCKER_CONTEXT:-}" "${DOCKER_HOST:-}" >> "$TEST_DOCKER_LOG.daemon-route"
    phase=${TEST_UPGRADE_DAEMON_CHANGE_AFTER:-}
    if [ -n "$phase" ] && [ -e "$TEST_DOCKER_LOG.$phase" ]; then
        printf '%s\n' 'replacement-daemon'
    else
        printf '%s\n' 'qualification-daemon'
    fi
    exit 0
    ;;
  'compose --project-name '*' config --format json')
    "$delegate" "$@" || exit $?
    python3 - "$TEST_UPGRADE_COMPOSE_MODEL" <<'PY'
import json, os, sys
from pathlib import Path
value = json.loads(Path(sys.argv[1]).read_text())
if 'EPM_OPERATIONS_IMAGE' in os.environ:
    value['services']['operations']['image'] = os.environ['EPM_OPERATIONS_IMAGE']
if 'EPM_CORE_CPU_LIMIT' in os.environ:
    value['services']['web']['cpus'] = os.environ['EPM_CORE_CPU_LIMIT']
print(json.dumps(value))
PY
    exit $?
    ;;
  'compose --project-name '*' config --hash '*)
    "$delegate" "$@" || exit $?
    python3 - "$TEST_UPGRADE_COMPOSE_MODEL" <<'PY'
import json, sys
from pathlib import Path
for service in json.loads(Path(sys.argv[1]).read_text())['services']:
    print(service, '2' * 64)
PY
    exit $?
    ;;
  'container ls --all --no-trunc '*)
    "$delegate" "$@" || :
    [ "${TEST_UPGRADE_QUERY_FAILURE:-0}" = 0 ] || exit 9
    [ "${TEST_STACK_RUNNING:-0}" = 1 ] || exit 0
    if [ -e "$TEST_DOCKER_LOG.started" ]; then
        platform=4
        if [ -e "$TEST_DOCKER_LOG.healthy" ] && [ "${TEST_UPGRADE_REPLACED_DURING_HEALTH:-0}" = 1 ]; then
            platform=77
        fi
        services="db:1:running:False control-db:2:running:False identity:3:running:False platform:$platform:running:False browser-session-store:7:running:False telemetry-collector:8:running:False router:9:running:False web:10:running:False python-build-broker:12:running:False browser-gateway:13:running:False"
        if [ -e "$TEST_DOCKER_LOG.proxy" ]; then
            services="$services proxy:6:running:False"
        fi
        if [ -e "$TEST_DOCKER_LOG.worker" ] && [ "${TEST_UPGRADE_RUNTIME_MISSING_WORKER:-0}" = 0 ]; then
            worker=11
            if [ -e "$TEST_DOCKER_LOG.proxy" ] && [ "${TEST_UPGRADE_REPLACED_DURING_PROXY:-0}" = 1 ]; then
                worker=71
            fi
            services="$services worker:$worker:running:False"
        fi
        if [ -n "${EPM_PG_WORKSPACE_ID:-}" ]; then
            services="$services workspace:5:running:False"
        fi
        observation $services
    elif [ -e "$TEST_DOCKER_LOG.backup" ] && [ -n "${TEST_UPGRADE_AFTER_BACKUP_SERVICES:-}" ]; then
        observation $TEST_UPGRADE_AFTER_BACKUP_SERVICES
    elif [ -e "$TEST_DOCKER_LOG.stopped" ]; then
        observation ${TEST_UPGRADE_STOPPED_SERVICES-db:1:running:False control-db:2:running:False identity:3:running:False}
    else
        observation ${TEST_UPGRADE_SOURCE_SERVICES-db:1:running:False control-db:2:running:False identity:3:running:False platform:4:running:False}
    fi
    exit $?
    ;;
  'container stop --time 15 '*)
    "$delegate" "$@" || :
    [ "${TEST_UPGRADE_STOP_FAILURE:-0}" = 0 ] || exit 9
    shift 4
    printf '%s\n' "$@" >> "$TEST_DOCKER_LOG.paused"
    exit 0
    ;;
  'container inspect --format '*)
    "$delegate" "$@" || :
    case "$4" in
      *NetworkSettings.Networks*)
        case "$5" in
          *000a) host=172.30.0.10 ;;
          *000d) host=172.30.0.13 ;;
          *) exit 9 ;;
        esac
        printf '%s running 2026-11-23T10:00:00Z %064d %s\n' "$5" 1 "$host"
        exit 0
        ;;
      *com.docker.compose.config-hash*)
        shift 4
        python3 - "$TEST_DOCKER_LOG.observed" "$TEST_DOCKER_LOG.started" "$@" <<'PY'
import json, os, sys
from pathlib import Path
path, started, *requested = sys.argv[1:]
restarted = Path(started).exists()
by_id = {row[3]: row for row in json.loads(Path(path).read_text())}
for ident in requested:
    project, service, state, _, oneoff = by_id[ident]
    image = '9' if restarted and service == os.getenv('TEST_UPGRADE_RUNTIME_WRONG_IMAGE') else '1'
    config = '9' if restarted and service == os.getenv('TEST_UPGRADE_RUNTIME_WRONG_CONFIG') else '2'
    mounts = []
    if service in ('db', 'control-db'):
        name = 'fixture-' + service
        if restarted and service == os.getenv('TEST_UPGRADE_RUNTIME_WRONG_VOLUME'):
            name += '-other'
        mounts.append({'Type': 'volume', 'Name': name, 'Destination': '/var/lib/postgresql'})
    if service == 'proxy':
        source = Path(os.environ['TEST_UPGRADE_RENDERED_ROUTE_FILE']).parent
        if os.environ.get('TEST_UPGRADE_PROXY_WRONG_ROUTE_MOUNT') == '1':
            source = source.with_name('other-routes')
        mounts.append({'Type': 'bind', 'Source': str(source),
                       'Destination': '/var/lib/openepm/proxy', 'RW': False})
    at = '2026-11-23T10:00:00Z'
    if (service == 'proxy' and os.getenv('TEST_UPGRADE_PROXY_RESTARTS_DURING_INGRESS') == '1'
            and 'public-ingress-probe ' in Path(os.environ['TEST_DOCKER_LOG']).read_text()):
        at = '2026-11-23T10:00:01Z'
    print(json.dumps([ident, 'sha256:' + image * 64, state, project, service,
                      oneoff, config * 64, mounts, at]))
PY
        exit $?
        ;;
    esac
    printf '%s\n' '"EPM_PG_WORKSPACE_ID=qualification-workspace"'
    exit 0
    ;;
  'network inspect --format '*)
    printf '%064d true %s application\n' 1 "$TEST_UPGRADE_PROJECT"
    exit 0
    ;;
  'exec '*' python -I -c '*)
    printf 'gateway-probe %s\n' "$2" >> "$TEST_DOCKER_LOG"
    printf '%s\n' "${TEST_UPGRADE_GATEWAY_REPLY:-ready}"
    exit 0
    ;;
  'image inspect --format '*)
    "$delegate" "$@" || :
    shift 4
    for reference in "$@"; do
        printf '["sha256:%064d","linux","amd64"]\n' 0 | tr '0' '1'
    done
    exit 0
    ;;
  'volume inspect --format '*)
    shift 4
    phase=${TEST_UPGRADE_NEW_VOLUME_GENERATION_AFTER:-}
    for name in "$@"; do
        created=2026-11-23T09:00:00Z
        if [ "$name" = fixture-db ] && [ -n "$phase" ] && [ -e "$TEST_DOCKER_LOG.$phase" ]; then
            created=2026-11-23T10:00:00Z
        fi
        printf '["%s","%s","local","local","/fixture/volumes/%s/_data"]\n' "$name" "$created" "$name"
    done
    exit 0
    ;;
  'container exec '*" stat -c %d:%i -- "*)
    identity=$3
    shift 7
    phase=${TEST_UPGRADE_NEW_MOUNT_ROOT_AFTER:-}
    inode=${identity##*0}
    if [ "$inode" = 1 ] && [ -n "$phase" ] && [ -e "$TEST_DOCKER_LOG.$phase" ]; then
        inode=90
    fi
    for target in "$@"; do
        printf '16:%s\n' "$inode"
        inode=$((inode+100))
    done
    exit 0
    ;;
  'compose --project-name '*' stop '*)
    "$delegate" "$@" || exit $?
    : > "$TEST_DOCKER_LOG.stopped"
    exit 0
    ;;
  'compose --project-name '*' up -d --wait --wait-timeout 300 db '*)
    : > "$TEST_DOCKER_LOG.started"
    exec "$delegate" "$@"
    ;;
  'compose --project-name '*' up -d --wait --wait-timeout 300 --no-deps worker')
    : > "$TEST_DOCKER_LOG.worker"
    exec "$delegate" "$@"
    ;;
  'compose --project-name '*' up -d --wait --wait-timeout 300 --no-deps proxy')
    : > "$TEST_DOCKER_LOG.proxy"
    exec "$delegate" "$@"
    ;;
  'compose --project-name '*' port proxy 443')
    "$delegate" "$@" || exit $?
    printf '%s\n' '0.0.0.0:443'
    exit 0
    ;;
  *'scripts.check_postgres_mcp_health unsigned-denial')
    "$delegate" "$@" || exit $?
    : > "$TEST_DOCKER_LOG.healthy"
    if [ "${TEST_UPGRADE_RENDERED_ROUTE_DRIFT_PHASE:-}" = health ]; then
        printf '\n# candidate routes changed during internal health\n' >> "$TEST_UPGRADE_RENDERED_ROUTE_FILE"
    fi
    if [ "${TEST_UPGRADE_ASSET_CHANGED_DURING_HEALTH:-0}" = 1 ]; then
        printf '\n# changed while checking health\n' >> "$EPM_RELEASE_ASSETS_DIR/proxy/traefik.yaml"
    fi
    if [ "${TEST_UPGRADE_CONFIG_CHANGED_DURING_HEALTH:-0}" = 1 ]; then
        python3 - "$TEST_UPGRADE_COMPOSE_MODEL" <<'PY'
import json, sys
from pathlib import Path
path = Path(sys.argv[1])
model = json.loads(path.read_text())
model['services']['web']['cpus'] = '7.0'
path.write_text(json.dumps(model))
PY
    fi
    exit 0
    ;;
  *'run --no-deps --rm -T operations /usr/local/bin/openepm-release-upgrade-preflight --target-migration '*)
    "$delegate" "$@" || exit $?
    case "$*" in
      *' --verify-installed')
        printf '%s %s\n' "${TEST_UPGRADE_INSTALLED_LEDGER:-0393 3333333333333333333333333333333333333333333333333333333333333333}" \
            "${TEST_UPGRADE_INSTALLED_DATABASE:-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa}"
        ;;
      *)
        source='0392 2222222222222222222222222222222222222222222222222222222222222222'
        database=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
        if [ -e "$TEST_DOCKER_LOG.stopped" ]; then
            [ "${TEST_LATE_DRAIN_REFUSAL:-0}" = 0 ] || exit 9
            source=${TEST_UPGRADE_STOPPED_LEDGER:-$source}
            database=${TEST_UPGRADE_STOPPED_DATABASE:-$database}
        fi
        printf '%s %s\n' "$source" "$database"
        ;;
    esac
    exit 0
    ;;
  *'run --no-deps --rm -T operations /usr/local/bin/openepm-release-backup --report-manifest-sha256 --expected-source-database '*)
    "$delegate" "$@" || exit $?
    if [ -n "${TEST_UPGRADE_PROXY_FILE:-}" ]; then
        cp "$TEST_UPGRADE_PROXY_FILE" "$TEST_DOCKER_LOG.backed-up-proxy" || exit $?
    fi
    : > "$TEST_DOCKER_LOG.backup"
    if [ -n "${TEST_BACKUP_OUTPUT:-}" ]; then
        printf '%s\n' "$TEST_BACKUP_OUTPUT"
    else
        bundle=openepm-base-20261028T120000Z-123
        env_path=; for arg; do
            if [ "$env_path" = find ]; then env_path=$arg; break; fi
            if [ "$arg" = --env-file ]; then env_path=find; fi
        done
        digest=$(python3 - "$env_path" "$bundle" <<'PY'
import hashlib, sys
from pathlib import Path
env, bundle = sys.argv[1:]
directory = next(line.split('=', 1)[1] for line in Path(env).read_text().splitlines()
                 if line.startswith('EPM_BACKUP_EXPORT_DIR='))
manifest = Path(directory) / bundle / 'manifest.json'
print(hashlib.sha256(manifest.read_bytes()).hexdigest() if manifest.exists() else '0' * 64)
PY
        ) || exit $?
        printf 'bundle=%s manifest_sha256=%s\n' "$bundle" "${TEST_BACKUP_MANIFEST_DIGEST:-$digest}"
    fi
    exit 0
    ;;
  *'run --no-deps --rm -T operations /usr/local/bin/openepm-release-backup --verify-bundle '*)
    "$delegate" "$@" || exit $?
    : > "$TEST_DOCKER_LOG.authenticated"
    if [ "${TEST_UPGRADE_ASSET_CHANGED_AFTER_BACKUP:-0}" = 1 ]; then
        printf '\n# changed after backup verification\n' >> "$EPM_RELEASE_ASSETS_DIR/operations/otel-collector.yaml"
    fi
    exit 0
    ;;
  *'--browser-gateway --issuer '*)
    if [ "${TEST_CANDIDATE_DRIFT:-0}" = 1 ]; then
        printf '\n' >> "$EPM_RELEASE_MANIFEST_FILE"
    fi
    if [ "${TEST_CANDIDATE_CONFIG_DRIFT:-0}" = 1 ]; then
        python3 - "$TEST_UPGRADE_COMPOSE_MODEL" <<'PY'
import json, sys
from pathlib import Path
path = Path(sys.argv[1])
model = json.loads(path.read_text())
model['services']['web']['cpus'] = '7.0'
path.write_text(json.dumps(model))
PY
    fi
    ;;
esac
exec "$delegate" "$@"
''')

    def _run_upgrade(self, **extra):
        for phase in ('stopped', 'backup', 'authenticated', 'started', 'healthy', 'worker', 'proxy', 'observed', 'paused'):
            Path(f'{self.log}.{phase}').unlink(missing_ok=True)
        return self.run_epmctl('upgrade', extra={
            'TEST_UPGRADE_PROJECT': 'openepm',
            'TEST_UPGRADE_RENDERED_ROUTE_FILE': str(self.root / 'proxy/openepm-base.yaml'),
            'TEST_UPGRADE_COMPOSE_MODEL': str(self.upgrade_compose_model), **extra})

    def test_upgrade_preserves_source_routes_until_the_backup_is_authenticated(self):
        self._stub_upgrade_docker()
        bundle = self._bundle()
        (self.root / 'export' / bundle / 'manifest.json').write_text('independent backup manifest\n')
        proxy = self.root / 'proxy' / 'openepm-base.yaml'
        original = b'# serving source configuration\n'
        backup_proxy = Path(f'{self.log}.backed-up-proxy')
        running = {'TEST_STACK_RUNNING': '1', 'TEST_RELEASE_TOOLS': '1',
                   'TEST_UPGRADE_PROXY_FILE': str(proxy)}
        for case, trigger, error in (
            ('initial preflight', {'TEST_DOCKER_FAIL_CONTAINS': 'run --no-deps --rm -T operations '
                 '/usr/local/bin/openepm-release-upgrade-preflight'}, 'upgrade compatibility preflight failed'),
            ('stopped preflight', {'TEST_LATE_DRAIN_REFUSAL': '1'}, 'upgrade preflight failed after quiescence'),
            ('backup authentication', {'TEST_DOCKER_FAIL_CONTAINS': 'openepm-release-backup --verify-bundle'},
                 'pre-upgrade backup authentication failed'),
        ):
            with self.subTest(case=case):
                proxy.write_bytes(original)
                before = proxy.stat()
                failed = self._run_upgrade(**running, **trigger)
                self.assertEqual(69, failed.returncode, failed.stderr)
                self.assertIn(error, failed.stderr)
                self.assertEqual(original, proxy.read_bytes())
                self.assertEqual(before.st_ino, proxy.stat().st_ino)
                self.assertEqual(before.st_mtime_ns, proxy.stat().st_mtime_ns)
        self.assertEqual(original, backup_proxy.read_bytes())

        outcome = self._run_upgrade(**running, TEST_DOCKER_FAIL_CONTAINS='scripts.apply_postgres_migrations')
        self.assertEqual(69, outcome.returncode, outcome.stderr)
        self.assertIn('upgrade migration failed', outcome.stderr)
        self.assertTrue(Path(f'{self.log}.authenticated').exists())
        self.assertEqual(original, backup_proxy.read_bytes())
        self.assertNotEqual(original, proxy.read_bytes())
        self.assertIn('epm.example.invalid', proxy.read_text())

    def test_upgrade_stops_when_the_captured_docker_daemon_changes(self):
        self._stub_upgrade_docker()
        bundle = self._bundle()
        manifest = self.root / 'export' / bundle / 'manifest.json'
        manifest.write_text('independent backup manifest\n')
        for phase in ('backup', 'proxy'):
            with self.subTest(phase=phase):
                self.log.write_text('')
                failed = self._run_upgrade(TEST_STACK_RUNNING='1', TEST_RELEASE_TOOLS='1',
                    TEST_UPGRADE_DAEMON_CHANGE_AFTER=phase, DOCKER_CONTEXT='', DOCKER_HOST='')
                self.assertEqual(69, failed.returncode, failed.stderr)
                self.assertIn('Docker daemon changed', failed.stderr)
                self.assertIn('source_docker_daemon=qualification-daemon', failed.stdout)
                self.assertNotIn('upgrade=complete', failed.stdout)
                calls = self.log.read_text()
                self.assertNotIn('container stop --time', calls)
                if phase == 'backup':
                    self.assertNotIn('scripts.apply_postgres_migrations', calls)

    def test_upgrade_refuses_recreated_database_volume_with_same_name(self):
        self._stub_upgrade_docker()
        bundle = self._bundle()
        (self.root / 'export' / bundle / 'manifest.json').write_text('independent backup manifest\n')
        for setting, phase in (('NEW_MOUNT_ROOT', 'stopped'), ('NEW_VOLUME_GENERATION', 'authenticated'),
                               ('NEW_MOUNT_ROOT', 'started'), ('NEW_VOLUME_GENERATION', 'proxy')):
            with self.subTest(setting=setting, phase=phase):
                self.log.write_text('')
                result = self._run_upgrade(TEST_STACK_RUNNING='1', TEST_RELEASE_TOOLS='1',
                                           **{f'TEST_UPGRADE_{setting}_AFTER': phase})
                self.assertEqual(69, result.returncode, result.stderr)
                self.assertIn('database volumes differ from the source release', result.stderr)
                self.assertNotIn('installed_runtime_sha256=', result.stdout)
                self.assertNotIn('upgrade=complete', result.stdout)
                self.assertEqual(phase == 'proxy', Path(f'{self.log}.proxy').exists())
                calls = self.log.read_text()
                if phase in ('stopped', 'authenticated'):
                    self.assertNotIn('control-bootstrap', calls)
                    self.assertNotIn('scripts.apply_postgres_migrations', calls)
                    self.assertEqual(phase == 'authenticated', Path(f'{self.log}.backup').exists())
                else:
                    stopped = Path(f'{self.log}.paused').read_text().splitlines()
                    self.assertTrue({f'{i:064x}' for i in (1, 2, 3)}.isdisjoint(stopped))
                    if phase == 'proxy':
                        self.assertEqual(f'{6:064x}', stopped[0])

    def test_upgrade_pins_default_context_and_preserves_explicit_docker_selection(self):
        self._stub_upgrade_docker()
        for context, host, selected in (
                ('', '', 'qualification-context|'),
                ('operator-context', 'unix:///fixture.sock', 'operator-context|unix:///fixture.sock'),
                ('', 'unix:///fixture.sock', '|unix:///fixture.sock')):
            with self.subTest(context=context, host=host):
                route = Path(f'{self.log}.daemon-route')
                route.unlink(missing_ok=True)
                result = self._run_upgrade(DOCKER_CONTEXT=context, DOCKER_HOST=host)
                self.assertIn('existing running release', result.stderr)
                self.assertEqual([selected], route.read_text().splitlines())

    def test_upgrade_refuses_database_only_or_ambiguous_source_before_preflight(self):
        self._stub_upgrade_docker()
        durable = 'db:1:running:False control-db:2:running:False identity:3:running:False'
        serving = durable + ' platform:4:running:False'
        for source, expected in (
            (durable, 'existing running release'),
            (serving + ' workspace:5:paused:False', 'interrupted or unstable'),
            (serving + ' worker:5:running:True', 'unexpected active container'),
            (serving + ' retired-listener:5:running:False', 'unexpected active container'),
            (serving + ' platform:5:running:False', 'multiple active service instances'),
        ):
            with self.subTest(source=source):
                if self.log.exists():
                    self.log.write_text('')
                result = self._run_upgrade(TEST_STACK_RUNNING='1', TEST_RELEASE_TOOLS='1',
                                           TEST_UPGRADE_SOURCE_SERVICES=source)
                self.assertEqual(78, result.returncode, result.stderr)
                self.assertIn(expected, result.stderr)
                for command in ('openepm-release-upgrade-preflight', ' stop ', 'openepm-release-backup',
                                'scripts.apply_postgres_migrations'):
                    self.assertNotIn(command, self.log.read_text())

        self.log.write_text('')
        unavailable = self._run_upgrade(TEST_STACK_RUNNING='1', TEST_RELEASE_TOOLS='1',
                                        TEST_UPGRADE_QUERY_FAILURE='1')
        self.assertEqual(69, unavailable.returncode, unavailable.stderr)
        self.assertIn('could not verify the source project container observation', unavailable.stderr)
        self.assertNotIn('openepm-release-upgrade-preflight', self.log.read_text())

    def test_upgrade_preserves_workspace_scope_and_rechecks_the_quiescent_cut(self):
        self._stub_upgrade_docker()
        durable = 'db:1:running:False control-db:2:running:False identity:3:running:False'
        serving = durable + ' platform:4:running:False workspace:5:running:False'
        running = {'TEST_STACK_RUNNING': '1', 'TEST_RELEASE_TOOLS': '1',
                   'TEST_UPGRADE_SOURCE_SERVICES': serving}
        original_env = self.environment.read_text()
        for scope, diagnostic in (('', 'requires EPM_PG_WORKSPACE_ID'),
                                  ('another-workspace', 'scope differs from the running listener')):
            with self.subTest(scope=scope):
                self.environment.write_text(original_env + f'EPM_PG_WORKSPACE_ID={scope}\n')
                if self.log.exists():
                    self.log.write_text('')
                refused = self._run_upgrade(**running)
                self.assertEqual(78, refused.returncode, refused.stderr)
                self.assertIn(diagnostic, refused.stderr)
                self.assertNotIn(' stop ', self.log.read_text())
        self.environment.write_text(original_env + 'EPM_PG_WORKSPACE_ID=qualification-workspace\n')

        for topology in (serving, durable.replace('identity:3:', 'identity:6:')):
            with self.subTest(topology=topology):
                self.log.write_text('')
                refused = self._run_upgrade(**running, TEST_UPGRADE_STOPPED_SERVICES=topology)
                self.assertEqual(69, refused.returncode, refused.stderr)
                self.assertIn('project is not quiescent', refused.stderr)
                calls = self.log.read_text()
                self.assertIn(' stop ', calls)
                self.assertNotIn('openepm-release-backup', calls)
                self.assertNotIn('scripts.apply_postgres_migrations', calls)

        bundle = self._bundle()
        (self.root / 'export' / bundle / 'manifest.json').write_text('independent backup manifest\n')
        self.log.write_text('')
        resumed = self._run_upgrade(**running, TEST_UPGRADE_AFTER_BACKUP_SERVICES=serving)
        self.assertEqual(69, resumed.returncode, resumed.stderr)
        self.assertIn('project is not quiescent', resumed.stderr)
        self.assertIn(f'pre_upgrade_backup_bundle={bundle}', resumed.stdout)
        calls = self.log.read_text()
        self.assertNotIn('control-bootstrap', calls)
        self.assertNotIn('scripts.apply_postgres_migrations', calls)

        self.log.write_text('')
        completed = self._run_upgrade(**running)
        self.assertEqual(0, completed.returncode, completed.stderr)
        self.assertIn('upgrade=complete', completed.stdout)
        stop, pull, start = (next(line for line in self.log.read_text().splitlines() if item in line)
                             for item in (' stop ', ' --profile operations pull', ' up -d --wait --wait-timeout 300 db '))
        for command in (stop, pull, start):
            self.assertIn('--profile workspace', command)
        self.assertTrue(stop.endswith(' workspace'), stop)
        self.assertTrue(start.endswith(' workspace'), start)

    def test_upgrade_requires_running_stack_and_orders_preflight_backup_migration(self):
        self._stub_upgrade_docker()
        missing = self._run_upgrade()
        self.assertEqual(78, missing.returncode)
        self.assertIn('existing running release', missing.stderr)
        result = self._run_upgrade(TEST_STACK_RUNNING='1')
        self.assertEqual(69, result.returncode)
        self.assertIn('qualified openepm-release-upgrade-preflight tool', result.stderr)
        before = len(self.log.read_text())
        refused = self._run_upgrade(
            TEST_STACK_RUNNING='1', TEST_RELEASE_TOOLS='1',
            TEST_DOCKER_FAIL_CONTAINS='run --no-deps --rm -T operations /usr/local/bin/openepm-release-upgrade-preflight',
        )
        self.assertEqual(69, refused.returncode)
        self.assertIn('upgrade compatibility preflight failed', refused.stderr)
        calls = self.log.read_text()[before:]
        self.assertIn('run --no-deps --rm -T operations /usr/local/bin/openepm-release-upgrade-preflight', calls)
        for mutation in ('openepm-release-backup', ' stop ', 'scripts.apply_postgres_migrations'):
            self.assertNotIn(mutation, calls)

        before = len(self.log.read_text())
        running = {'TEST_STACK_RUNNING':'1','TEST_RELEASE_TOOLS':'1'}
        late = self._run_upgrade(**running, TEST_LATE_DRAIN_REFUSAL='1')
        self.assertEqual(69, late.returncode)
        self.assertIn('upgrade preflight failed after quiescence', late.stderr)
        calls = self.log.read_text()[before:]
        gate = ('run --no-deps --rm -T operations /usr/local/bin/openepm-release-upgrade-preflight '
                '--target-migration 0393_fixture.sql --bind-database')
        self.assertEqual(2, calls.count(gate))
        self.assertLess(calls.index(gate), calls.index(' stop '))
        self.assertLess(calls.index(' stop '), calls.rindex(gate))
        for mutation in ('openepm-release-backup','control-bootstrap','scripts.apply_postgres_migrations'):
            self.assertNotIn(mutation, calls)

        bundle = self._bundle()
        export = self.root / 'export'
        backup_manifest = export / bundle / 'manifest.json'
        backup_manifest.unlink()
        progress_keys = ('pre_upgrade_backup_bundle=', 'pre_upgrade_backup_manifest_sha256=',
                         'candidate_release_manifest_sha256=')
        for case, extra in (
            ('missing independent manifest', {}),
            ('ambiguous backup output', {'TEST_BACKUP_OUTPUT': f'bundle={bundle}\nbundle={bundle}'}),
        ):
            with self.subTest(case=case):
                if extra:
                    backup_manifest.write_text('independent backup manifest\n')
                before = len(self.log.read_text())
                invalid = self._run_upgrade(**running, **extra)
                self.assertEqual(69, invalid.returncode, invalid.stderr)
                self.assertIn('pre-upgrade backup', invalid.stderr)
                for key in progress_keys:
                    self.assertNotIn(key, invalid.stdout)
                self.assertNotIn('scripts.apply_postgres_migrations', self.log.read_text()[before:])
        backup_manifest.rename(export / 'different-manifest')
        backup_manifest.symlink_to(export / 'different-manifest')
        symbolic = self._run_upgrade(**running)
        self.assertEqual(69, symbolic.returncode, symbolic.stderr)
        self.assertIn('pre-upgrade backup manifest', symbolic.stderr)
        backup_manifest.unlink()
        (export / 'different-manifest').rename(backup_manifest)

        before = len(self.log.read_text())
        substituted = self._run_upgrade(**running, TEST_BACKUP_MANIFEST_DIGEST='0' * 64)
        self.assertEqual(69, substituted.returncode, substituted.stderr)
        self.assertIn('published backup manifest differs from the pre-upgrade backup receipt', substituted.stderr)
        self.assertNotIn('pre_upgrade_backup=verified', substituted.stdout)
        self.assertNotIn('control-bootstrap', self.log.read_text()[before:])

        expected_receipt = [
            f'pre_upgrade_backup_bundle={bundle}',
            f'pre_upgrade_backup_manifest_sha256={hashlib.sha256(backup_manifest.read_bytes()).hexdigest()}',
            f'candidate_release_manifest_sha256={hashlib.sha256(self.release_manifest.read_bytes()).hexdigest()}',
            'candidate_effective_compose_sha256=' + hashlib.sha256(json.dumps({
                'compose': json.loads(self.upgrade_compose_model.read_text()),
                'pythonAuthoringCatalog': None,
                'releaseAssets': {relative: hashlib.sha256((self.root / relative).read_bytes()).hexdigest()
                                  for relative in ('proxy/openepm-base.yaml.template',
                                                   'proxy/traefik.yaml', 'operations/otel-collector.yaml')},
            }, sort_keys=True, separators=(',', ':')).encode()).hexdigest(),
            'source_project=openepm',
            'source_application_database_sha256=' + 'a' * 64,
            'source_schema_version=0392',
            'source_migration_chain_sha256=' + '2' * 64,
            'candidate_schema_migration=0393_fixture.sql',
        ]
        for stage in ('scripts.apply_postgres_migrations', 'scripts.check_postgres_mcp_health readiness'):
            with self.subTest(stage=stage):
                failed = self._run_upgrade(**running, TEST_DOCKER_FAIL_CONTAINS=stage)
                self.assertEqual(69, failed.returncode, failed.stderr)
                for line in expected_receipt:
                    self.assertEqual(1, failed.stdout.splitlines().count(line))
                self.assertNotIn('upgrade=complete', failed.stdout)

        original_manifest = self.release_manifest.read_bytes()
        before = len(self.log.read_text())
        drifted = self._run_upgrade(**running, TEST_CANDIDATE_DRIFT='1')
        self.assertEqual(69, drifted.returncode, drifted.stderr)
        self.assertIn('candidate release manifest changed', drifted.stderr)
        for line in expected_receipt:
            self.assertIn(line, drifted.stdout.splitlines())
        self.assertNotIn('upgrade=complete', drifted.stdout)
        for mutation in ('control-bootstrap', 'scripts.apply_postgres_migrations'):
            self.assertNotIn(mutation, self.log.read_text()[before:])
        self.release_manifest.write_bytes(original_manifest)

        original_compose_model = self.upgrade_compose_model.read_bytes()
        before = len(self.log.read_text())
        drifted_configuration = self._run_upgrade(**running, TEST_CANDIDATE_CONFIG_DRIFT='1')
        self.assertEqual(69, drifted_configuration.returncode, drifted_configuration.stderr)
        self.assertIn('candidate effective Compose configuration changed', drifted_configuration.stderr)
        for line in expected_receipt:
            self.assertIn(line, drifted_configuration.stdout.splitlines())
        self.assertNotIn('upgrade=complete', drifted_configuration.stdout)
        self.assertNotIn('control-bootstrap', self.log.read_text()[before:])
        self.upgrade_compose_model.write_bytes(original_compose_model)

        before = len(self.log.read_text())
        unauthenticated = self._run_upgrade(**running,
            TEST_DOCKER_FAIL_CONTAINS='openepm-release-backup --verify-bundle')
        self.assertEqual(69, unauthenticated.returncode, unauthenticated.stderr)
        self.assertIn('pre-upgrade backup authentication failed', unauthenticated.stderr)
        self.assertNotIn('pre_upgrade_backup=verified', unauthenticated.stdout)
        for line in expected_receipt:
            self.assertIn(line, unauthenticated.stdout.splitlines())
        for mutation in ('control-bootstrap', 'scripts.apply_postgres_migrations'):
            self.assertNotIn(mutation, self.log.read_text()[before:])

        before = len(self.log.read_text())
        result = self._run_upgrade(**running)
        self.assertEqual(0, result.returncode, result.stderr)
        self.assertIn('upgrade=complete', result.stdout)
        self.assertRegex(result.stdout, r'(?m)^source_runtime_sha256=[0-9a-f]{64}$')
        self.assertRegex(result.stdout, r'(?m)^source_database_volumes_sha256=[0-9a-f]{64}$')
        self.assertRegex(result.stdout, r'(?m)^installed_runtime_sha256=[0-9a-f]{64}$')
        self.assertLess(result.stdout.index('installed_runtime_sha256='), result.stdout.index('upgrade=complete'))
        for line in expected_receipt:
            self.assertEqual(1, result.stdout.splitlines().count(line))
            self.assertLess(result.stdout.index(line), result.stdout.index('upgrade=complete'))
        calls = self.log.read_text()[before:]
        self.assertEqual(3, calls.count(gate))
        quiesce = calls.index(' stop ')
        final_gate = calls.index(gate, quiesce)
        self.assertNotIn('run --rm -T operations ', calls)
        backup = calls.index('run --no-deps --rm -T operations /usr/local/bin/openepm-release-backup')
        self.assertIn('openepm-release-backup --report-manifest-sha256 --expected-source-database '
                      + 'a' * 64, calls)
        authenticated = calls.index(f'openepm-release-backup --verify-bundle {bundle} '
            f'--expected-manifest-sha256 {hashlib.sha256(backup_manifest.read_bytes()).hexdigest()} '
            '--expected-source-schema 0392')
        migrate = calls.index('scripts.apply_postgres_migrations')
        verify = calls.index(gate + ' --verify-installed')
        self.assertLess(calls.index(gate), quiesce)
        self.assertLess(quiesce, final_gate)
        self.assertLess(final_gate, backup)
        self.assertLess(backup, authenticated)
        self.assertLess(authenticated, calls.index('control-bootstrap'))
        self.assertLess(authenticated, migrate)
        self.assertLess(migrate, verify)
        self.assertLess(verify, calls.index('scripts.bootstrap_postgres_service_roles'))
        self.assertIn('--expected-final-migration "$1" --expected-source-ledger "$2" '
                      '--expected-source-database "$3" sh 0393_fixture.sql 0392 '
                      + '2' * 64 + ' ' + 'a' * 64, calls)
        self.assertIn('installed_schema_version=0393', result.stdout.splitlines())
        self.assertIn('installed_migration_chain_sha256=' + '3' * 64, result.stdout.splitlines())
        internal = next(line for line in calls.splitlines() if 'up -d --wait --wait-timeout 300 db ' in line)
        self.assertNotIn('proxy', internal.split(' db ', 1)[1].split())
        self.assertNotIn('worker', internal.split(' db ', 1)[1].split())
        self.assertLess(calls.index(internal), calls.index('scripts.check_postgres_mcp_health liveness'))
        self.assertLess(calls.index('scripts.check_postgres_mcp_health unsigned-denial'),
                        calls.index('up -d --wait --wait-timeout 300 --no-deps worker'))
        self.assertLess(calls.index('up -d --wait --wait-timeout 300 --no-deps worker'),
                        calls.index('up -d --wait --wait-timeout 300 --no-deps proxy'))

        before = len(self.log.read_text())
        changed = self._run_upgrade(**running, TEST_UPGRADE_STOPPED_LEDGER='0392 ' + '4' * 64)
        self.assertEqual(69, changed.returncode, changed.stderr)
        self.assertIn('source migration ledger changed', changed.stderr)
        self.assertNotIn('openepm-release-backup', self.log.read_text()[before:])
        for report, error in (
                ('unexpected-output', 'verification failed'),
                ('0392 ' + '2' * 64, 'installed schema differs')):
            with self.subTest(report=report):
                before = len(self.log.read_text())
                blocked = self._run_upgrade(**running, TEST_UPGRADE_INSTALLED_LEDGER=report)
                self.assertEqual(69, blocked.returncode, blocked.stderr)
                self.assertIn(error, blocked.stderr)
                self.assertNotIn('upgrade=complete', blocked.stdout)
                self.assertNotIn('scripts.bootstrap_postgres_service_roles', self.log.read_text()[before:])

        for phase, diagnostic, forbidden in (
                ('STOPPED', 'source application database changed during quiescence',
                 'openepm-release-backup'),
                ('INSTALLED', 'installed application database differs from the source',
                 'scripts.bootstrap_postgres_service_roles')):
            with self.subTest(phase=phase):
                before = len(self.log.read_text())
                blocked = self._run_upgrade(**running, **{'TEST_UPGRADE_' + phase + '_DATABASE': 'b' * 64})
                self.assertEqual(69, blocked.returncode, blocked.stderr)
                self.assertIn(diagnostic, blocked.stderr)
                self.assertNotIn('upgrade=complete', blocked.stdout)
                self.assertNotIn(forbidden, self.log.read_text()[before:])

    def test_upgrade_refuses_changes_to_release_asset_contents(self):
        self._stub_upgrade_docker()
        bundle = self._bundle()
        (self.root / 'export' / bundle / 'manifest.json').write_text('backup manifest\n')
        source_routes = self.root / 'proxy/openepm-base.yaml'
        source_routes.write_text('# routes of the serving release\n')
        before_routes = source_routes.read_bytes()
        original_model = self.upgrade_compose_model.read_bytes()
        for flag, relative in (
            ('TEST_UPGRADE_ASSET_CHANGED_AFTER_BACKUP', 'operations/otel-collector.yaml'),
            ('TEST_UPGRADE_ASSET_CHANGED_DURING_HEALTH', 'proxy/traefik.yaml'),
        ):
            with self.subTest(flag=flag):
                asset = self.root / relative
                original = asset.read_bytes()
                self.log.write_text('')
                try:
                    refused = self._run_upgrade(TEST_STACK_RUNNING='1', TEST_RELEASE_TOOLS='1',
                                                **{flag: '1'})
                    self.assertNotEqual(original, asset.read_bytes())
                    self.assertEqual(original_model, self.upgrade_compose_model.read_bytes())
                    self.assertEqual(69, refused.returncode, refused.stderr)
                    self.assertIn('candidate effective Compose configuration changed', refused.stderr)
                    self.assertIn(f'pre_upgrade_backup_bundle={bundle}', refused.stdout)
                    self.assertNotIn('upgrade=complete', refused.stdout)
                    self.assertNotIn('installed_runtime_sha256=', refused.stdout)
                    calls = self.log.read_text()
                    self.assertNotIn('--no-deps worker', calls)
                    self.assertNotIn('--no-deps proxy', calls)
                    if flag == 'TEST_UPGRADE_ASSET_CHANGED_AFTER_BACKUP':
                        self.assertNotIn('scripts.apply_postgres_migrations', calls)
                        self.assertNotIn('control-bootstrap', calls)
                        self.assertEqual(before_routes, source_routes.read_bytes())
                        self.assertEqual([], list(source_routes.parent.glob('.openepm-route.*')))
                    else:
                        self.assertIn('scripts.apply_postgres_migrations', calls)
                        self.assertIn('candidate workloads stopped', refused.stderr)
                finally:
                    asset.write_bytes(original)

    def test_upgrade_refuses_ambient_compose_overrides_before_quiescence(self):
        self._stub_upgrade_docker()
        running = {'TEST_STACK_RUNNING': '1', 'TEST_RELEASE_TOOLS': '1'}
        for extra, expected in (
                ({'EPM_OPERATIONS_IMAGE': 'registry.invalid/unverified@sha256:' + '1' * 64},
                 'candidate Compose service image or platform differs'),
                ({'EPM_CORE_CPU_LIMIT': '3.75'}, 'inherited shell settings override')):
            with self.subTest(expected=expected):
                self.log.write_text('')
                result = self._run_upgrade(**running, **extra)
                self.assertEqual(78, result.returncode, result.stderr)
                self.assertIn(expected, result.stderr)
                self.assertNotIn(str(next(iter(extra.values()))), result.stderr)
                self.assertNotIn(' stop ', self.log.read_text())
                self.assertNotIn('openepm-release-upgrade-preflight', self.log.read_text())

    def test_upgrade_withholds_ingress_when_browser_gateway_is_unready(self):
        self._stub_upgrade_docker()
        self._bundle()
        result = self._run_upgrade(TEST_STACK_RUNNING='1', TEST_RELEASE_TOOLS='1',
                                   TEST_UPGRADE_GATEWAY_REPLY='session-store-unavailable')
        self.assertEqual(69, result.returncode, result.stderr)
        self.assertIn('Browser gateway session store is unavailable', result.stderr)
        self.assertIn('candidate workloads stopped', result.stderr)
        self.assertNotIn('upgrade=complete', result.stdout)
        calls = self.log.read_text()
        self.assertIn('gateway-probe', calls)
        self.assertNotIn('--no-deps worker', calls)
        self.assertNotIn('--no-deps proxy', calls)

    def test_upgrade_withholds_success_when_public_routes_fail(self):
        self._stub_upgrade_docker()
        self._bundle()
        result = self._run_upgrade(TEST_STACK_RUNNING='1', TEST_RELEASE_TOOLS='1',
                                   TEST_PUBLIC_INGRESS_FAIL='1')
        self.assertEqual(69, result.returncode, result.stderr)
        self.assertIn('public MCP OAuth metadata differs', result.stderr)
        self.assertIn('candidate workloads stopped', result.stderr)
        self.assertNotIn('installed_runtime_sha256=', result.stdout)
        self.assertNotIn('upgrade=complete', result.stdout)
        calls = self.log.read_text()
        self.assertLess(calls.index('--no-deps proxy'), calls.index(' port proxy 443'))
        self.assertLess(calls.index(' port proxy 443'), calls.index('public-ingress-probe'))

    def test_upgrade_refuses_rendered_route_changes_at_both_activation_boundaries(self):
        self._stub_upgrade_docker()
        bundle = self._bundle()
        model = self.upgrade_compose_model.read_bytes()
        for phase in ('health', 'ingress', 'proxy-mount'):
            with self.subTest(phase=phase):
                self.log.write_text('')
                result = self._run_upgrade(TEST_STACK_RUNNING='1', TEST_RELEASE_TOOLS='1',
                                           TEST_UPGRADE_RENDERED_ROUTE_DRIFT_PHASE=phase,
                                           TEST_UPGRADE_PROXY_WRONG_ROUTE_MOUNT=str(int(phase == 'proxy-mount')))
                self.assertEqual(model, self.upgrade_compose_model.read_bytes())
                self.assertEqual(69, result.returncode, result.stderr)
                diagnostic = ('running proxy route mount differs' if phase == 'proxy-mount'
                              else 'published proxy routes changed')
                self.assertIn(diagnostic, result.stderr)
                self.assertIn('candidate workloads stopped', result.stderr)
                self.assertIn(f'pre_upgrade_backup_bundle={bundle}', result.stdout)
                self.assertNotIn('installed_runtime_sha256=', result.stdout)
                self.assertNotIn('upgrade=complete', result.stdout)
                calls = self.log.read_text()
                if phase == 'health':
                    self.assertNotIn('--no-deps worker', calls)
                    self.assertNotIn('--no-deps proxy', calls)
                elif phase == 'ingress':
                    self.assertIn('public-ingress-probe ', calls)
                    self.assertIn('--no-deps proxy', calls)
                    self.assertRegex(calls, r'container stop --time 15 [0-9a-f]{64}')
                else:
                    self.assertIn('--no-deps proxy', calls)
                    self.assertNotIn('public-ingress-probe ', calls)

    def test_upgrade_rechecks_candidate_after_the_public_ingress_probe(self):
        self._stub_upgrade_docker()
        self._bundle()
        result = self._run_upgrade(TEST_STACK_RUNNING='1', TEST_RELEASE_TOOLS='1',
                                   TEST_UPGRADE_PROXY_RESTARTS_DURING_INGRESS='1')
        self.assertEqual(69, result.returncode, result.stderr)
        self.assertIn('serving release changed during public ingress verification', result.stderr)
        self.assertIn('candidate workloads stopped', result.stderr)
        self.assertNotIn('installed_runtime_sha256=', result.stdout)
        self.assertNotIn('upgrade=complete', result.stdout)

    def test_upgrade_requires_the_exact_running_release_through_health_verification(self):
        self._stub_upgrade_docker()
        running = {'TEST_STACK_RUNNING': '1', 'TEST_RELEASE_TOOLS': '1'}
        bundle = self._bundle()
        (self.root / 'export' / bundle / 'manifest.json').write_text('independent backup manifest\n')
        for field, value, diagnostic in (
                ('WRONG_IMAGE', 'router', 'running router image differs'),
                ('WRONG_CONFIG', 'web', 'running web configuration differs'),
                ('WRONG_VOLUME', 'control-db', 'restarted database volumes differ'),
                ('MISSING_WORKER', '1', 'restarted release service inventory is incomplete'),
                ('REPLACED_DURING_HEALTH', '1', 'restarted services changed during health verification'),
                ('REPLACED_DURING_PROXY', '1', 'previously verified upgrade services changed during activation')):
            with self.subTest(field=field):
                key = 'TEST_UPGRADE_' + (field if field.startswith('REPLACED') else 'RUNTIME_' + field)
                refused = self._run_upgrade(**running, **{key: value})
                self.assertEqual(69, refused.returncode, refused.stderr)
                self.assertIn(diagnostic, refused.stderr)
                self.assertIn(f'pre_upgrade_backup_bundle={bundle}', refused.stdout)
                self.assertNotIn('installed_runtime_sha256=', refused.stdout)
                self.assertNotIn('upgrade=complete', refused.stdout)
                self.assertIn('candidate workloads stopped', refused.stderr)
                stopped = Path(f'{self.log}.paused').read_text().splitlines()
                self.assertTrue({f'{i:064x}' for i in (1, 2, 3)}.isdisjoint(stopped))
                if field == 'REPLACED_DURING_PROXY':
                    self.assertEqual(f'{6:064x}', stopped[0])
                else:
                    self.assertFalse(Path(f'{self.log}.proxy').exists())

    def test_upgrade_refuses_an_internal_host_listener_and_pauses_partial_start(self):
        self._stub_upgrade_docker()
        running = {'TEST_STACK_RUNNING': '1', 'TEST_RELEASE_TOOLS': '1'}
        original_model = self.upgrade_compose_model.read_bytes()
        model = json.loads(original_model)
        model['services']['web']['ports'] = [{'target': 5195, 'published': '5195'}]
        self.upgrade_compose_model.write_text(json.dumps(model))
        exposed = self._run_upgrade(**running)
        self.assertEqual(78, exposed.returncode, exposed.stderr)
        self.assertIn('only the release proxy may publish host listeners', exposed.stderr)
        self.assertNotIn(' stop ', self.log.read_text())
        self.upgrade_compose_model.write_bytes(original_model)

        bundle = self._bundle()
        (self.root / 'export' / bundle / 'manifest.json').write_text('independent backup manifest\n')
        partial = self._run_upgrade(**running, TEST_DOCKER_FAIL_CONTAINS='up -d --wait --wait-timeout 300 db ')
        self.assertEqual(69, partial.returncode, partial.stderr)
        self.assertIn('internal services did not become healthy; candidate workloads stopped', partial.stderr)
        self.assertFalse(Path(f'{self.log}.worker').exists())
        self.assertFalse(Path(f'{self.log}.proxy').exists())
        self.assertNotIn('upgrade=complete', partial.stdout)

        changed = self._run_upgrade(**running, TEST_UPGRADE_CONFIG_CHANGED_DURING_HEALTH='1')
        self.assertEqual(69, changed.returncode, changed.stderr)
        self.assertIn('candidate effective Compose configuration changed', changed.stderr)
        self.assertIn('candidate workloads stopped', changed.stderr)
        self.assertFalse(Path(f'{self.log}.worker').exists())
        self.assertFalse(Path(f'{self.log}.proxy').exists())
        self.upgrade_compose_model.write_bytes(original_model)

        cannot_pause = self._run_upgrade(**running, TEST_UPGRADE_STOP_FAILURE='1',
                                        TEST_UPGRADE_RUNTIME_WRONG_IMAGE='web')
        self.assertEqual(69, cannot_pause.returncode, cannot_pause.stderr)
        self.assertIn('could not verify that candidate workloads stopped; manual recovery required',
                      cannot_pause.stderr)
        self.assertFalse(Path(f'{self.log}.proxy').exists())

    def test_restore_rejects_unbounded_or_malformed_arguments_before_docker(self):
        before = self.log.read_text() if self.log.exists() else ''
        for arguments in (('restore',), ('restore', '../bundle'), ('restore', 'openepm-base-20261028T120000Z-1bad'), ('restore', 'one', 'two')):
            result = self.run_epmctl(*arguments)
            self.assertEqual(64, result.returncode)
        self.assertEqual(before, self.log.read_text() if self.log.exists() else '')

    def test_install_runs_controlled_idempotent_workflow_and_auth_smoke(self):
        result = self.run_epmctl('install')
        self.assertEqual(0, result.returncode, result.stderr)
        calls = self.log.read_text()
        self.assertIn('--profile v2 --profile python-build --profile bundled-identity --profile operations pull\n', calls)
        self.assertIn('scripts.validate_release_manifest --browser-gateway', calls)
        self.assertIn('up -d --wait --wait-timeout 180 db control-db', calls)
        self.assertIn('control-bootstrap', calls)
        self.assertIn('up -d --wait --wait-timeout 300 identity', calls)
        self.assertIn('run --rm -T keycloak-bootstrap', calls)
        self.assertLess(calls.index('control-bootstrap'), calls.index('up -d --wait --wait-timeout 300 identity'))
        self.assertLess(calls.index('up -d --wait --wait-timeout 300 identity'), calls.index('keycloak-bootstrap'))
        self.assertIn('scripts.apply_postgres_migrations', calls)
        self.assertIn('scripts.bootstrap_postgres_service_roles', calls)
        self.assertIn('scripts.bootstrap_postgres_python_coordinator', calls)
        self.assertIn('scripts.bootstrap_postgres_operator', calls)
        self.assertIn('--profile bundled-identity up -d --wait --wait-timeout 300', calls)
        health = [line for line in calls.splitlines() if 'exec -T platform python -m scripts.check_postgres_mcp_health' in line]
        self.assertEqual(3, len(health))
        self.assertTrue(health[0].endswith(' liveness'))
        self.assertTrue(health[1].endswith(' readiness'))
        self.assertTrue(health[2].endswith(' unsigned-denial'))
        self.assertIn('install=complete', result.stdout)
        self.assertIn('liveness=verified', result.stdout)
        self.assertIn('readiness=verified', result.stdout)
        self.assertIn('unsigned_access=denied', result.stdout)
        self.assertTrue((self.root / 'export').is_dir())
        self.assertTrue((self.root / 'run').is_dir())

    def test_install_keeps_readiness_and_unsigned_denial_as_separate_gates(self):
        result = self.run_epmctl('install', extra={'TEST_DOCKER_FAIL_CONTAINS': 'scripts.check_postgres_mcp_health readiness'})
        self.assertEqual(69, result.returncode)
        calls = self.log.read_text()
        self.assertIn('scripts.check_postgres_mcp_health liveness', calls)
        self.assertIn('scripts.check_postgres_mcp_health readiness', calls)
        self.assertNotIn('scripts.check_postgres_mcp_health unsigned-denial', calls)
        self.assertNotIn('unsigned_access=denied', result.stdout)

    def test_host_trust_and_operations_identity_precede_release_supplied_verifier(self):
        untrusted = self.run_epmctl('doctor', extra={'TEST_BOOTSTRAP_FAIL': '1'})
        self.assertEqual(78, untrusted.returncode)
        self.assertIn('bootstrap verification failed', untrusted.stderr)
        calls = self.log.read_text() if self.log.exists() else ''
        self.assertNotIn('scripts.validate_release_manifest', calls)
        self.log.write_text('')
        self.environment.write_text(self.environment.read_text().replace('registry.invalid/operations@', 'registry.invalid/substituted@', 1))
        substituted = self.run_epmctl('doctor', extra={'TEST_BOOTSTRAP_FAIL': '1'})
        self.assertEqual(78, substituted.returncode)
        self.assertIn('bootstrap verification failed', substituted.stderr)
        self.assertNotIn('scripts.validate_release_manifest', self.log.read_text())

    def test_signed_inventory_drift_is_rejected_before_release_supplied_verifier(self):
        inventory = json.loads(self.release_inventory.read_text())
        inventory['profile']['roles'].remove('epm_runtime')
        self.release_inventory.write_text(json.dumps(inventory, sort_keys=True))
        result = self.run_epmctl('doctor', extra={'TEST_BOOTSTRAP_FAIL': '1'})
        self.assertEqual(78, result.returncode)
        self.assertIn('bootstrap verification failed', result.stderr)
        calls = self.log.read_text() if self.log.exists() else ''
        self.assertNotIn('scripts.validate_release_manifest', calls)

    def test_authenticated_trust_sequence_is_persisted_and_prevents_rollback(self):
        accepted = self.run_epmctl('status')
        self.assertEqual(0, accepted.returncode, accepted.stderr)
        self.assertEqual('7\n', self.signing_sequence_state.read_text())
        self.signing_sequence_state.write_text('8\n')
        rollback = self.run_epmctl('status')
        self.assertEqual(78, rollback.returncode)
        self.assertIn('bootstrap verification failed', rollback.stderr)
        self.assertEqual('8\n', self.signing_sequence_state.read_text())

    def test_policy_refresh_preserves_the_current_floor_during_concurrent_validation(self):
        for name in ('openepm_release_status.py', 'openepm_release_inventory.py'):
            (self.release_dir / name).write_bytes((ROOT / 'scripts' / name).read_bytes())
        (self.bin / 'docker').rename(self.bin / 'docker-delegate')
        self._program('docker', r'''#!/bin/sh
delegate="$(dirname "$0")/docker-delegate"
case "$*" in
  'run --rm '*'python -m scripts.validate_release_manifest --manifest '*)
    if [ -n "${TEST_POLICY_ENTERED:-}" ]; then
        "$delegate" "$@" || exit $?
        : > "$TEST_POLICY_ENTERED"
        while [ ! -e "$TEST_POLICY_RESUME" ]; do sleep .02; done
        exit 0
    fi
    ;;
esac
exec "$delegate" "$@"
''')
        for mode in ((), ('--diagnose',)):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory(dir=self.root) as directory:
                work = Path(directory)
                entered, resume, state = (work / name for name in ('entered', 'resume', 'trust-sequence'))
                scope = {'EPM_SIGNING_TRUST_SEQUENCE_STATE_FILE': str(state)}
                command, env = self._epmctl_invocation('status', *mode, extra={
                    **scope, 'TEST_POLICY_ENTERED': str(entered), 'TEST_POLICY_RESUME': str(resume),
                })
                with subprocess.Popen(command, env=env, text=True, stdout=subprocess.PIPE,
                                      stderr=subprocess.PIPE, start_new_session=True) as original:
                    try:
                        deadline = time.monotonic() + 10
                        while not entered.exists() and original.poll() is None and time.monotonic() < deadline:
                            time.sleep(.02)
                        self.assertTrue(entered.exists(), 'the first verification did not reach the held phase')
                        refreshed = self.run_epmctl('status', extra={**scope, 'TEST_BOOTSTRAP_SEQUENCE': '8'})
                        self.assertEqual(0, refreshed.returncode, refreshed.stderr)
                        self.assertEqual('8\n', state.read_text())
                        calls = self.log.read_bytes()
                        resume.touch()
                        _, stderr = original.communicate(timeout=8)
                        self.assertEqual(78, original.returncode, stderr)
                        self.assertIn('trust-policy sequence advanced during release verification', stderr)
                        self.assertEqual('8\n', state.read_text())
                        self.assertEqual(calls, self.log.read_bytes())
                        self.assertFalse(list(work.glob('.trust-sequence-*')))
                    except BaseException:
                        try:
                            os.killpg(original.pid, signal.SIGKILL)
                        except ProcessLookupError:
                            pass
                        raise

    def test_policy_sequence_uses_exact_integers_and_refuses_irregular_state(self):
        self.signing_sequence_state.parent.mkdir()
        large = '10000000000000000000000000000001'
        accepted = self.run_epmctl('status', extra={'TEST_BOOTSTRAP_SEQUENCE': large})
        self.assertEqual(0, accepted.returncode, accepted.stderr)
        self.assertEqual(large + '\n', self.signing_sequence_state.read_text())
        refused = self.run_epmctl('status', extra={'TEST_BOOTSTRAP_SEQUENCE': '10000000000000000000000000000000'})
        self.assertEqual(78, refused.returncode, refused.stderr)
        self.assertIn('bootstrap verification failed', refused.stderr)
        self.assertEqual(large + '\n', self.signing_sequence_state.read_text())

        self.signing_sequence_state.write_text('7\n8\n')
        invalid = self.run_epmctl('status')
        self.assertEqual(78, invalid.returncode, invalid.stderr)
        self.assertIn('stored trust-policy sequence', invalid.stderr)
        self.signing_sequence_state.unlink()
        unrelated = self.root / 'original-sequence'
        unrelated.write_text('7\n')
        self.signing_sequence_state.symlink_to(unrelated)
        symbolic = self.run_epmctl('status')
        self.assertEqual(78, symbolic.returncode, symbolic.stderr)
        self.assertIn('stored trust-policy sequence', symbolic.stderr)
        self.assertEqual('7\n', unrelated.read_text())

    def test_release_channel_sequence_is_mandatory_and_failed_validation_is_not_persisted(self):
        missing = self.run_epmctl('status', extra={
            'EPM_MINIMUM_TRUST_POLICY_SEQUENCE': ''})
        self.assertEqual(78, missing.returncode)
        self.assertIn('approved release channel', missing.stderr)
        failed = self.run_epmctl('status', extra={
            'TEST_DOCKER_FAIL_CONTAINS': 'scripts.validate_release_manifest'})
        self.assertEqual(78, failed.returncode)
        self.assertFalse(self.signing_sequence_state.exists())

    def test_install_rejects_gateway_contract_drift_before_database_start(self):
        result = self.run_epmctl('install', extra={'TEST_DOCKER_FAIL_CONTAINS': 'scripts.validate_release_manifest --browser-gateway'})
        self.assertEqual(78, result.returncode)
        self.assertIn('gateway/session configuration differs', result.stderr)
        calls = self.log.read_text()
        self.assertIn('scripts.validate_release_manifest --browser-gateway', calls)
        self.assertNotIn('up -d --wait --wait-timeout 180 db control-db', calls)

    def test_install_rejects_unbound_keycloak_subject_before_migrations(self):
        result = self.run_epmctl('install', extra={'TEST_KEYCLOAK_BOOTSTRAP_OUTPUT': '{"status":"ok"}'})
        self.assertEqual(69, result.returncode)
        self.assertIn('invalid initial administrator subject', result.stderr)
        calls = self.log.read_text()
        self.assertIn('keycloak-bootstrap', calls)
        self.assertNotIn('scripts.apply_postgres_migrations', calls)

    def test_install_ignores_caller_authored_operator_subject(self):
        with self.environment.open('a') as stream:
            stream.write('EPM_PLATFORM_OPERATOR_SUBJECT=attacker-subject\n')
        result = self.run_epmctl('install')
        self.assertEqual(0, result.returncode, result.stderr)
        calls = self.log.read_text()
        self.assertIn('openepm-bootstrap https://identity.example.invalid/realms/openepm initial-subject-123', calls)
        self.assertNotIn('attacker-subject', calls)

    def test_external_identity_mode_fails_before_installation(self):
        self.set_identity('external')
        result = self.run_epmctl('install')
        self.assertEqual(78, result.returncode)
        self.assertIn('external identity profiles are retired', result.stderr)
        self.assertEqual('info\ncompose version\n', self.log.read_text())

    def test_install_stops_new_services_after_migration_failure_without_deleting_volumes(self):
        result = self.run_epmctl('install', extra={'TEST_DOCKER_FAIL_CONTAINS': 'scripts.apply_postgres_migrations'})
        self.assertEqual(69, result.returncode)
        calls = self.log.read_text()
        self.assertIn(' stop\n', calls)
        self.assertNotIn(' down', calls)
        self.assertNotIn(' -v', '\n'.join((line for line in calls.splitlines() if line.startswith('compose '))))
        self.assertIn('persistent volumes were preserved', result.stderr)

    def test_install_does_not_stop_preexisting_stack_on_failure(self):
        result = self.run_epmctl('install', extra={'TEST_STACK_RUNNING': '1', 'TEST_DOCKER_FAIL_CONTAINS': 'scripts.apply_postgres_migrations'})
        self.assertEqual(69, result.returncode)
        self.assertNotIn(' stop\n', self.log.read_text())
        self.assertIn('existing running stack was left unchanged', result.stderr)

    def test_install_rejects_missing_secret_before_pull(self):
        (self.secrets / 'epm_admin_dsn').unlink()
        result = self.run_epmctl('install')
        self.assertEqual(78, result.returncode)
        self.assertIn('required secret is unavailable', result.stderr)
        self.assertNotIn(' pull\n', self.log.read_text())

    def test_uninstall_removes_containers_but_never_volumes(self):
        result = self.run_epmctl('uninstall')
        self.assertEqual(0, result.returncode, result.stderr)
        calls = self.log.read_text()
        self.assertIn(' stop\n', calls)
        self.assertIn(' rm -f\n', calls)
        self.assertNotIn(' down', calls)
        self.assertNotIn(' -v', '\n'.join((line for line in calls.splitlines() if line.startswith('compose '))))
        self.assertIn('volumes=preserved', result.stdout)

    def test_missing_release_configuration_fails_closed(self):
        result = self.run_epmctl('status', extra={'EPM_RELEASE_COMPOSE_FILE': str(self.root / 'missing')})
        self.assertEqual(result.returncode, 78)
        self.assertIn('release Compose file is unavailable', result.stderr)

    def test_missing_or_symbolic_release_trust_material_fails_closed(self):
        self.signing_root.unlink()
        result = self.run_epmctl('status')
        self.assertEqual(result.returncode, 78)
        self.assertIn('release trust material is unavailable', result.stderr)
        self.signing_root.symlink_to(self.signing_policy)
        result = self.run_epmctl('status')
        self.assertEqual(result.returncode, 78)
        self.assertIn('symbolic', result.stderr)

    def test_mutable_image_reference_fails_closed(self):
        self.environment.write_text(self.environment.read_text().replace('registry.invalid/application@sha256:' + '0' * 64, 'registry.invalid/application:latest'))
        result = self.run_epmctl('status')
        self.assertEqual(result.returncode, 78)
        self.assertIn('immutable image reference', result.stderr)

    def test_manifest_schema_and_example_cover_required_artifacts(self):
        schema = json.loads(SCHEMA.read_text())
        example = json.loads(EXAMPLE.read_text())
        self.assertEqual(schema['properties']['format']['const'], example['format'])
        self.assertEqual(set(schema['required']), set(example))
        self.assertEqual(set(example['architectures']), {'linux/amd64', 'linux/arm64'})
        self.assertEqual(set(example['images']), {'application', 'database', 'operations', 'builder', 'identity', 'proxy', 'browser_gateway', 'browser_session_store', 'telemetry_collector'})
        self.assertEqual(set(example['sdk']), {'package', 'source', 'signing', 'artifacts', 'publicKey'})
        self.assertEqual(set(example['sdk']['artifacts']), {'wheel', 'manifest', 'signature', 'checksums'})
        self.assertEqual('openepm-sdk', example['sdk']['package']['name'])
        operations = (ROOT / 'deploy/operations/Dockerfile').read_text()
        self.assertIn('scripts/build_openepm_sdk_release.py', operations)
        self.assertIn('scripts/build_openepm_sdk_wheel.py', operations)
        self.assertIn('scripts/openepm_signing_trust_policy.py', operations)
        self.assertIn('scripts/openepm_release_policy_contract.py', operations)
        self.assertNotIn('/Users/', SCRIPT.read_text())
        controller = SCRIPT.read_text().lower()
        self.assertNotIn('pip install', controller)
        self.assertNotIn('npm', controller)
        self.assertNotIn('node ', controller)

    def test_release_compose_declares_isolated_components(self):
        source = COMPOSE.read_text()
        identity_source = IDENTITY_COMPOSE.read_text()
        all_sources = source + identity_source
        for service in ('proxy', 'db', 'control-db', 'platform', 'workspace', 'router', 'web', 'worker', 'builder', 'identity', 'operations'):
            self.assertIn(f'  {service}:\n', all_sources)
        self.assertGreaterEqual(source.count('runtime: runsc'), 1)
        self.assertNotIn('../../', source)
        self.assertNotIn('/Users/', source)
        self.assertNotIn('docker.sock', source)
        self.assertNotIn('build:\n', source)
        self.assertIn('application: {internal: true}', source)
        self.assertIn('database: {internal: true}', source)
        self.assertIn('control: {internal: true}', source)
        self.assertIn('  sandbox:\n    internal: true\n    ipam:', source)
        self.assertIn('POSTGRES_PASSWORD_FILE', source)
        self.assertNotIn('POSTGRES_PASSWORD:', source)
        self.assertNotIn('EPM_HUB_', source)
        self.assertNotIn('EPM_IDENTITY_PUBLIC_HOST', source)
        platform = source.split('\n  platform:\n', 1)[1].split('\n  workspace:\n', 1)[0]
        workspace = source.split('\n  workspace:\n', 1)[1].split('\n  router:\n', 1)[0]
        router = source.split('\n  router:\n', 1)[1].split('\n  web:\n', 1)[0]
        web = source.split('\n  web:\n', 1)[1].split('\n  worker:\n', 1)[0]
        for listener in (platform, workspace, router):
            self.assertIn('EPM_PUBLIC_MCP_ORIGIN: https://${EPM_PUBLIC_HOST', listener)
        self.assertIn('EPM_PUBLIC_WEB_ORIGIN: https://${EPM_PUBLIC_HOST', web)

    def test_release_config_requires_immutable_image_shape_without_credentials(self):
        source = ENV_EXAMPLE.read_text()
        image_lines = [line for line in source.splitlines() if '_IMAGE=' in line]
        self.assertEqual(len(image_lines), 9)
        proxy = [line for line in image_lines if line.startswith('EPM_PROXY_IMAGE=')]
        self.assertEqual(proxy, ['EPM_PROXY_IMAGE=docker.io/library/traefik:v3.7.16@sha256:1336e85aaed293bd63d005086e0dd013b04078b26aaeb1c18b26a2f928af7e65'])
        self.assertTrue(all(('@sha256:REPLACE' in line for line in image_lines if line not in proxy)))
        self.assertNotIn('password=', source.lower())
        self.assertNotIn('secret=', source.lower())

    def test_source_package_manifest_is_explicit_and_excludes_private_state(self):
        manifest = json.loads(SOURCE_MANIFEST.read_text())
        self.assertEqual(manifest['status'], 'foundation-unqualified')
        self.assertIn('schema/postgres', manifest['requiredPaths'])
        self.assertIn('requirements-postgres.lock', manifest['requiredPaths'])
        self.assertIn('docs/ENTERPRISE_OPERATIONS_RUNBOOK.md', manifest['requiredPaths'])
        self.assertIn('deploy/python-build', manifest['requiredPaths'])
        self.assertIn('credentials', manifest['excludedClasses'])
        self.assertIn('agent-transcripts', manifest['excludedClasses'])
        self.assertIn('SPDX-SBOM', manifest['generatedArtifactsRequiredAtRelease'])

    def test_launcher_packaging_is_host_only_and_docker_socket_stays_out_of_compose(self):
        unit = LAUNCHER_UNIT.read_text()
        installer = LAUNCHER_INSTALLER.read_text()
        self.assertIn('/usr/bin/python3 /usr/lib/openepm/sandbox-launcher.pyz', unit)
        self.assertIn('Requires=docker.service', unit)
        self.assertIn('ProtectSystem=strict', unit)
        self.assertNotIn('RuntimeDirectory=', unit)
        self.assertIn('ReadWritePaths=/run/openepm-sandbox', unit)
        self.assertIn('sha256sum -c', installer)
        self.assertIn('Docker runsc runtime is unavailable', installer)
        self.assertIn('sandbox-launcher.sock', installer)
        self.assertIn('did not become ready', installer)
        self.assertIn('systemctl restart openepm-sandbox-launcher.service', installer)
        self.assertIn('systemd-tmpfiles --create', installer)
        self.assertNotIn('enable --now openepm-sandbox-launcher.service', installer)
        worker = COMPOSE.read_text().split('  worker:', 1)[1].split('  python-build-broker:', 1)[0]
        self.assertIn('${EPM_SANDBOX_SOCKET_DIR:-/run/openepm-sandbox}:/run/openepm-sandbox:ro', worker)
        self.assertNotIn('sandbox-launcher.sock:/run/openepm/sandbox-launcher.sock', worker)
        self.assertNotIn('docker.sock', COMPOSE.read_text())

    def test_launcher_zipapp_is_deterministic_and_contains_only_explicit_runtime(self):
        import hashlib
        import zipfile
        first = self.root / 'first.pyz'
        second = self.root / 'second.pyz'
        for output in (first, second):
            subprocess.run([os.sys.executable, str(LAUNCHER_BUILDER), '--root', str(ROOT), '--output', str(output)], check=True)
        self.assertEqual(hashlib.sha256(first.read_bytes()).digest(), hashlib.sha256(second.read_bytes()).digest())
        with zipfile.ZipFile(first) as archive:
            names = set(archive.namelist())
        self.assertIn('__main__.py', names)
        self.assertIn('epm_core/python_sandbox_launcher.py', names)
        self.assertIn('scripts/operator_import_path.py', names)
        self.assertNotIn('epm_core/postgres_connection.py', names)
if __name__ == '__main__':
    unittest.main()
