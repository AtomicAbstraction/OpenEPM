"""Opt-in signed business smoke for a disposable PostgreSQL Compose stack.

Run only with EPM_TEST_COMPOSE_DISPOSABLE=1. This creates a new Compose project,
private temporary credentials and a local HTTPS OIDC fixture, then removes them.
It never addresses an existing application or database.
"""
from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
import base64
from hashlib import sha256
from decimal import Decimal
import json
import os
from pathlib import Path
import re
import secrets
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.x509.oid import NameOID
try:
    import httpx
except ModuleNotFoundError:
    import httpx2 as httpx
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
COMPOSE = ROOT / 'deploy/postgres/compose.yaml'
SERVICES = ('db', 'platform', 'workspace', 'router', 'web', 'worker')


def _redact_diagnostic(value: str, secrets_: tuple[str, ...]) -> str:
    result = value
    for secret in secrets_:
        if secret:
            result = result.replace(secret, '<redacted>')
    result = re.sub(r'(?i)(password=)[^\s;&]+', r'\1<redacted>', result)
    result = re.sub(r'(?i)(bearer\s+)[A-Za-z0-9._~+/=-]+',
                    r'\1<redacted>', result)
    result = re.sub(r'(?i)(postgres(?:ql)?://[^:/\s]+:)[^@\s]+@',
                    r'\1<redacted>@', result)
    return result[-12000:]


def _docker_visible_temp_root() -> Path:
    """Place bind-mounted secrets beside the shared Git common directory.

    A worktree may live under a host-only temporary root that the Docker VM
    cannot bind mount.  The common repository root is the established shared
    location and contains no retained credential material after cleanup.
    """
    raw = Path(subprocess.check_output(
        ['git', 'rev-parse', '--git-common-dir'], cwd=ROOT,
        text=True).strip())
    common = (raw if raw.is_absolute() else ROOT / raw).resolve()
    parent = common.parent
    if not common.is_dir() or not parent.is_dir():
        raise RuntimeError('DOCKER_VISIBLE_TEMP_ROOT_UNAVAILABLE')
    return parent


_RECOVERY_BIND_SCRIPTS = {
    'restore': 'restore_postgres_physical.sh',
    'export': 'export_postgres_recovery_bundle.sh',
    'import': 'import_postgres_recovery_bundle.sh',
}


def _prepare_recovery_bind(directory: Path, operation: str) -> Path:
    """Copy one recovery entrypoint beside Docker-visible test secrets.

    Docker Desktop cannot bind a script directly from every temporary
    worktree (notably ``/private/tmp``).  A missing bind source is materialized
    as a directory, which makes the recovery entrypoint fail with exit 126.
    The disposable qualifier therefore copies the reviewed script into its
    already Docker-visible, auto-cleaned credential directory and overrides
    only that bind source.
    """
    name = _RECOVERY_BIND_SCRIPTS.get(operation)
    if name is None:
        raise ValueError('RECOVERY_SCRIPT_OPERATION_INVALID')
    source = ROOT / 'scripts' / name
    if not source.is_file():
        raise RuntimeError('RECOVERY_SCRIPT_UNAVAILABLE')
    target = directory / name
    content = source.read_bytes()
    if target.exists():
        if not target.is_file() or target.read_bytes() != content:
            raise RuntimeError('RECOVERY_SCRIPT_BIND_CONFLICT')
        return target
    target.write_bytes(content)
    target.chmod(0o444)
    return target


def _prepare_restore_bind(directory: Path) -> Path:
    """Compatibility wrapper for focused tests and older callers."""
    return _prepare_recovery_bind(directory, 'restore')


def _b64(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).decode().rstrip('=')


def _cmd(argv: list[str], *, quiet: bool = True) -> str:
    result = subprocess.run(argv, cwd=ROOT, text=True,
                            stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE)
    if result.returncode:
        raise RuntimeError(f'{argv[0]} command failed ({result.returncode}): '
                           f'{(result.stderr or result.stdout)[-3000:]}')
    if not quiet and result.stdout.strip():
        print(result.stdout.strip())
    return result.stdout.strip()


def _program(function: str, arguments: dict) -> dict:
    return {'languageVersion': 2, 'function': function,
            'arguments': arguments}


def _step_acquisition_program(policy_revision: int) -> dict:
    return _program('consolidation.acquisition.step.measure.inspect', {
        'policyId': 'ifrs-acquisition',
        'effectiveOn': '2026-06-30',
        'selections': {'nciAcquisitionMeasurement': 'fair_value'},
        'expectedPolicyRevision': policy_revision,
        'relationshipId': 'parent-subsidiary',
        'scenarioId': 'Actual', 'yearId': 'Y26', 'periodId': 'P1',
        'priorControlConfirmed': False, 'controlConfirmed': True,
        'priorInterestPercent': '25',
        'additionalInterestPercent': '75',
        'finalOwnershipPercent': '100',
        'priorInterestCarryingAmount': '258',
        'priorInterestFairValue': '300',
        'considerationTransferred': '900',
        'identifiableNetAssets': '1000'})



def _period_nci_program(policy_revision: int, basis_kind='net_assets_at_period_end') -> dict:
    return _program('consolidation.nci.period.measure.inspect', {
        'policyId':'compose-period-nci','effectiveOn':'2026-06-30',
        'selections':{'periodNciAttribution':'pro_rata_full_method',
            'negativeBasisTreatment':'allow_signed_attribution'},
        'expectedPolicyRevision':policy_revision,'relationshipId':'parent-subsidiary',
        'scenarioId':'Actual','yearId':'Y26','periodId':'P1','method':'Full',
        'controlConfirmed':True,'basisKind':basis_kind,'basisEligibilityConfirmed':True,
        'basisAmount':'100','ownershipPercent':'100'})


def _keys(directory: Path) -> tuple[rsa.RSAPrivateKey, Path, Path, Path, dict]:
    private = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    ca_private = rsa.generate_private_key(public_exponent=65537,
                                          key_size=2048)
    server_private = rsa.generate_private_key(public_exponent=65537,
                                              key_size=2048)
    ca_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,
                                            'Disposable Open EPM test CA')])
    server_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,
                                                'host.docker.internal')])
    now = datetime.now(timezone.utc)
    ca_certificate = (x509.CertificateBuilder().subject_name(ca_name)
        .issuer_name(ca_name).public_key(ca_private.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=1))
        .not_valid_after(now + timedelta(days=1))
        .add_extension(x509.BasicConstraints(ca=True, path_length=0),
                       critical=True)
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(
            ca_private.public_key()), critical=False)
        .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(
            ca_private.public_key()), critical=False)
        .add_extension(x509.KeyUsage(
            digital_signature=True, content_commitment=False,
            key_encipherment=False, data_encipherment=False,
            key_agreement=False, key_cert_sign=True, crl_sign=True,
            encipher_only=False, decipher_only=False), critical=True)
        .sign(ca_private, hashes.SHA256()))
    certificate = (x509.CertificateBuilder().subject_name(server_name)
        .issuer_name(ca_name).public_key(server_private.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=1))
        .not_valid_after(now + timedelta(days=1))
        .add_extension(x509.BasicConstraints(ca=False, path_length=None),
                       critical=True)
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(
            server_private.public_key()), critical=False)
        .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(
            ca_private.public_key()), critical=False)
        .add_extension(x509.KeyUsage(
            digital_signature=True, content_commitment=False,
            key_encipherment=True, data_encipherment=False,
            key_agreement=False, key_cert_sign=False, crl_sign=False,
            encipher_only=False, decipher_only=False), critical=True)
        .add_extension(x509.SubjectAlternativeName([
            x509.DNSName('host.docker.internal')]), critical=False)
        .sign(ca_private, hashes.SHA256()))
    ca_path = directory / 'oidc-ca.pem'
    cert_path = directory / 'oidc-server.pem'
    key_path = directory / 'oidc-server-key.pem'
    ca_path.write_bytes(ca_certificate.public_bytes(
        serialization.Encoding.PEM))
    cert_path.write_bytes(certificate.public_bytes(
        serialization.Encoding.PEM))
    key_path.write_bytes(server_private.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption()))
    key_path.chmod(0o600)
    public = private.public_key().public_numbers()
    jwks = {'keys': [{'kid': 'disposable-oidc', 'kty': 'RSA',
                      'use': 'sig', 'alg': 'RS256',
                      'n': _b64(public.n.to_bytes((public.n.bit_length()+7)//8,
                                                  'big')),
                      'e': _b64(public.e.to_bytes((public.e.bit_length()+7)//8,
                                                  'big'))}]}
    return private, ca_path, cert_path, key_path, jwks


def _serve_keys(cert_path: Path, key_path: Path, jwks: dict
                ) -> ThreadingHTTPServer:
    body = json.dumps(jwks, separators=(',', ':')).encode()
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path != '/jwks.json':
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        def log_message(self, *_args):
            pass
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(cert_path, key_path)
    class KeyServer(ThreadingHTTPServer):
        def get_request(self):
            connection, address = super().get_request()
            try:
                connection.settimeout(5)
                return context.wrap_socket(connection, server_side=True,
                    do_handshake_on_connect=False), address
            except BaseException:
                connection.close()
                raise

        def process_request_thread(self, request, client_address):
            # TLS negotiation must run in the request thread. Wrapping the
            # listening socket performs negotiation in accept(), where one
            # stalled peer can block every isolated authentication process.
            try:
                request.do_handshake()
            except OSError:
                self.shutdown_request(request)
                return
            super().process_request_thread(request, client_address)

    server = KeyServer(('0.0.0.0', 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def _token(private: rsa.RSAPrivateKey, issuer: str, audience: str,
           subject: str, *, group_ids: tuple[str, ...] = ()) -> str:
    now = int(time.time())
    header = _b64(json.dumps({'alg': 'RS256', 'typ': 'at+jwt',
                              'kid': 'disposable-oidc'},
                             separators=(',', ':')).encode())
    claims = {'iss': issuer, 'aud': audience, 'sub': subject,
              'email': f'{subject}@example.test',
              'preferred_username': 'compose-qualifier',
              'iat': now, 'exp': now + 600}
    if group_ids:
        claims['openepm_group_ids'] = list(group_ids)
    claim = _b64(json.dumps(claims, separators=(',', ':')).encode())
    signed = f'{header}.{claim}'
    signature = private.sign(signed.encode(), padding.PKCS1v15(),
                             hashes.SHA256())
    return signed + '.' + _b64(signature)


def _available_ports(ports=(5192,5193,5194,5195)) -> None:
    for port in ports:
        with socket.socket() as sock:
            if sock.connect_ex(('127.0.0.1', port)) == 0:
                raise RuntimeError(f'Port {port} is already in use')


def _docker_key_probe(cert_path: Path, url: str, image: str) -> None:
    _cmd(['docker', 'run', '--rm',
          '-v', f'{cert_path}:/tmp/oidc-cert.pem:ro',
          '-e', 'SSL_CERT_FILE=/tmp/oidc-cert.pem',
          image, 'python', '-c',
          'import pathlib,ssl,sys,urllib.request; '
          'p=pathlib.Path("/tmp/oidc-cert.pem"); '
          'assert p.is_file(),"CA bind mount is not a file"; '
          'c=ssl.create_default_context(cafile=str(p)); '
          'assert urllib.request.urlopen(sys.argv[1],timeout=5,context=c).status==200; '
          'assert urllib.request.urlopen(sys.argv[1],timeout=5).status==200, '
          'ssl.get_default_verify_paths()',
          url], quiet=False)


def _response(value) -> dict:
    if value.is_error:
        raise RuntimeError(f'MCP tool failed: {value.content}')
    return value.structured_content or json.loads(value.content[0].text)


@asynccontextmanager
async def _client(port: int, token: str, *, timeout: float = 30):
    url = f'http://127.0.0.1:{port}/mcp'
    async with httpx.AsyncClient(
            headers={'Authorization': f'Bearer {token}'},
            timeout=timeout) as http:
        async with streamable_http_client(url, http_client=http) as streams:
            async with ClientSession(streams[0], streams[1]) as client:
                await client.initialize()
                yield client


async def _call(client: ClientSession, name: str, arguments: dict) -> dict:
    return _response(await client.call_tool(name, arguments))


async def _business(issuer: str, private: rsa.RSAPrivateKey,
                    workspace_id: str, application_id: str) -> dict:
    token = _token(private, issuer, 'epm-disposable-mcp', 'operator')
    async with _client(5193, token) as platform:
        workspace = await _call(platform, 'execute_v2_platform_program', {
            'program': _program('platform.workspace.create', {
                'workspaceId': workspace_id, 'name': 'Disposable qualification'}),
            'idempotency_key': 'compose-workspace-create'})
        assert workspace['workspaceId'] == workspace_id
    async with _client(5192, token) as lifecycle:
        application = await _call(lifecycle,
            'execute_v2_workspace_program', {
                'program': _program('workspace.application.create', {
                    'applicationId': application_id,
                    'name': 'Disposable planning qualification',
                    'kind': 'blank'}),
                'idempotency_key': 'compose-application-create'})
        assert application['applicationId'] == application_id
    scope = {'workspace_id': workspace_id,
             'application_id': application_id}
    async with _client(5194, token) as router:
        catalog = await _call(router, 'list_v2_functions', scope)
        assert 'rules.expression.list' in catalog['functions']
        for revision, function, arguments in (
            (0, 'metadata.dimension.create', {
                'dimensionId': 'Scenario', 'name': 'Scenario',
                'modelRole': 'Scenario'}),
            (1, 'metadata.member.create', {
                'dimensionId': 'Scenario', 'memberId': 'Actual',
                'name': 'Actual'})):
            await _call(router, 'execute_v2_metadata_program', {
                **scope, 'program': _program(function, {
                    **arguments, 'expectedMetadataRevision': revision}),
                'idempotency_key': f'compose-metadata-{revision}'})
        numeric = _program('facts.numeric.batch', {'mutations': [{
            'coordinate': {'Scenario': 'Actual'}, 'op': 'set',
            'value': {'type': 'AmountLiteral', 'decimal': '12.50000001'},
            'expectedChangeId': ''}]})
        preview = await _call(router, 'preview_v2_program', {
            **scope, 'program': numeric})
        queued = await _call(router, 'submit_v2_program', {
            **scope, 'program': numeric,
            'preview_token': preview['previewToken'],
            'idempotency_key': 'compose-numeric-job'})
        await _published(router, scope, queued['jobId'])
        cube = await _call(router, 'read_v2_program', {
            **scope, 'program': _program('facts.cube.scan', {
                'members': {'Scenario': 'Actual'}, 'limit': 10})})
        assert cube['result']['rows'][0]['amount'] == '12.50000001'
        rule_id = 'compose.member.rule'
        saved_rule = await _call(router,
            'execute_v2_expression_rule_program', {
            **scope, 'program': _program('rules.expression.save', {
                'ruleId': rule_id, 'expectedStateToken': None,
                'calculation': {
                    'sourceMembers': {'Scenario': {
                        'type': 'MemberParameter', 'name': 'Source'}},
                    'parameters': {'Source': {'type': 'member',
                        'dimensionId': 'Scenario',
                        'sampleMemberId': 'Actual'}},
                    'expression': {'op': 'SourceAmount'},
                    'resultKey': 'compose.member.result'},
                'expectedMetadataRevision': 2,
                'expectedPolicyRevision': 0}),
            'idempotency_key': 'compose-rule-save'})
        await _call(router, 'execute_v2_expression_rule_program', {
            **scope, 'program': _program('rules.expression.activate', {
                'ruleId': rule_id,
                'expectedStateToken': saved_rule['result']['stateToken'],
                'expectedMetadataRevision': 2,
                'expectedPolicyRevision': 0}),
            'idempotency_key': 'compose-rule-publish'})
        listed = await _call(router, 'read_v2_program', {
            **scope, 'program': _program('rules.expression.list', {})})
        assert [row['ruleId'] for row in listed['result']['rows']] == [rule_id]
        run = _program('rules.expression.run', {
            'ruleId': rule_id, 'bindings': {'Source': 'Actual'}})
        review = await _call(router, 'preview_v2_program', {
            **scope, 'program': run})
        job = await _call(router, 'submit_v2_program', {
            **scope, 'program': run,
            'preview_token': review['previewToken'],
            'idempotency_key': 'compose-rule-job'})
        await _published(router, scope, job['jobId'])
        calculated = await _call(router, 'read_v2_program', {
            **scope, 'program': _program('facts.calculation.scan', {
                'resultKey': 'compose.member.result'})})
        assert calculated['result']['rows'][0]['amount'] == '12.50000001'
        assert calculated['result']['savedRule']['bindings'] == {
            'Source': 'Actual'}
        return {'workspaceId': workspace_id,
                'applicationId': application_id,
                'sourceAmount': cube['result']['rows'][0]['amount'],
                'ruleAmount': calculated['result']['rows'][0]['amount']}


async def _after_router_restart(issuer: str, private: rsa.RSAPrivateKey,
                                workspace_id: str, application_id: str,
                                driver_application_id: str,
                                policy_application_id: str) -> None:
    token = _token(private, issuer, 'epm-disposable-mcp', 'operator')
    scope = {'workspace_id': workspace_id,
             'application_id': application_id}
    async with _client(5194, token) as router:
        listed = await _call(router, 'read_v2_program', {
            **scope, 'program': _program('rules.expression.list', {})})
        assert [row['ruleId'] for row in listed['result']['rows']] == [
            'compose.member.rule']
        result = await _call(router, 'read_v2_program', {
            **scope, 'program': _program('facts.calculation.scan', {
                'resultKey': 'compose.member.result'})})
        assert result['result']['rows'][0]['amount'] == '12.50000001'
        driver = await _call(router, 'read_v2_program', {
            'workspace_id': workspace_id,
            'application_id': driver_application_id,
            'program': _program('facts.calculation.scan', {
                'resultKey': 'compose.driver.result'})})
        assert driver['result']['rows'][0]['amount'] == '25.00000000'
        assert driver['result']['rows'][0]['sourceLookupLineage'][0][
            'sourceAmount'] == '0.25000000'
        policy_scope = {'workspace_id': workspace_id,
                        'application_id': policy_application_id}
        reviewed = await _call(router, 'read_v2_program', {
            **policy_scope, 'program': _program(
                'consolidation.policy.draft.acquisition.cases.review.read', {
                    'bundleOperationId': 'compose-policy-case-bundle'})})
        detail = reviewed['result']
        assert detail['status'] == 'ReviewerAttestedUnapproved'
        assert detail['reviewer']['subjectId'] == 'compose-policy-reviewer'
        assert detail['sourceActor']['subjectId'] == 'operator'
        assert detail['qualificationRefVerified'] is False
        assert detail['accountingExecutionSupported'] is False
        current_settings=await _call(router,'read_v2_program',{**policy_scope,'program':_program('currency.settings.read',{})})
        step = await _call(router, 'read_v2_program', {
            **policy_scope, 'program': _step_acquisition_program(current_settings['result']['policyRevision'])})
        assert step['result']['goodwillCandidate'] == '200.00000000'
        assert step['result'][
            'remeasurementGainOrLossCandidate'] == '42.00000000'
        assert step['result']['publicationSupported'] is False
        step_bundle = await _call(router, 'read_v2_program', {
            **policy_scope, 'program': _program(
                'consolidation.policy.draft.acquisition.cases.read', {
                    'operationId': 'compose-policy-step-bundle'})})
        assert step_bundle['result']['caseCount'] == 1
        assert step_bundle['result']['cases'][0]['actual'][
            'remeasurementGainOrLossCandidate'] == '42.00000000'
        assert step_bundle['result']['cases'][0][
            'capturedContentCoverage'] == 'ExactCapturedBytes'
        assert step_bundle['result']['cases'][0][
            'sourceLocatorCoverage'] == 'AllValuesVerified'
        assert len(step_bundle['result']['cases'][0][
            'sourceValueVerification']) == 7
        assert step_bundle['result']['accountingExecutionSupported'] is False
        artifact = await _call(router, 'read_v2_program', {
            **policy_scope, 'program': _program(
                'consolidation.policy.source.artifact.content.read', {
                    'artifactId': 'compose-policy-step-artifact'})})
        content = base64.b64decode(artifact['result']['contentBase64'])
        assert sha256(content).hexdigest() == artifact['result'][
            'contentSha256']
        assert artifact['result']['sourceOriginVerified'] is False
        inspection = await _call(router, 'read_v2_program', {
            **policy_scope, 'program': _program(
                'consolidation.policy.draft.acquisition.cases.evidence.inspect', {
                    'bundleOperationId': 'compose-policy-step-bundle'})})
        assert inspection['result']['uncapturedAmountCaseIds'] == []
        assert inspection['result']['unverifiedLocatorCaseIds'] == []
        assert 'SOURCE_AUTHENTICITY_UNVERIFIED' in inspection['result'][
            'blockingReasons']
        assert inspection['result']['activationEligible'] is False
        pdf_bundle=await _call(router,'read_v2_program',{
            **policy_scope,'program':_program(
                'consolidation.policy.draft.acquisition.cases.read',{
                    'operationId':'compose-policy-step-pdf-bundle'})})
        pdf_case=pdf_bundle['result']['cases'][0]
        assert pdf_case['sourceLocatorCoverage']=='AllValuesVerified'
        assert len(pdf_case['sourceValueVerification'])==7
        assert all(item['verifier']=='client-pdf-source-value-v1'
                   for item in pdf_case['sourceValueVerification'])
        assert all(item['extractionTrust']=='ClientSuppliedUnreviewed'
                   for item in pdf_case['sourceValueVerification'])
        pdf_page=await _call(router,'read_v2_program',{
            **policy_scope,'program':_program(
                'consolidation.policy.source.artifact.client_pdf.page.read',{
                    'artifactId':'compose-policy-pdf-artifact',
                    'extractionArtifactId':
                        'compose-policy-pdf-extraction','page':1})})
        assert pdf_page['result']['pageTextSha256']==pdf_case[
            'sourceValueVerification'][0]['valueLocator']['pageTextSha256']
        approval=await _call(router,'read_v2_program',{
            **policy_scope,'program':_program(
                'consolidation.policy.acquisition.approval.read',{
                    'approvalId':'compose-policy-owner-approval'})})
        assert approval['result']['status']=='WorkspaceApproved'
        assert approval['result']['activeVariantCount']==1
        assert approval['result']['accountingExecutionSupported'] is False
        activated=await _call(router,'read_v2_program',{
            **policy_scope,'program':_program(
                'consolidation.policy.acquisition.activation.read',{
                    'eventId':'compose-policy-reactivate'})})
        assert activated['result']['eventStatus']=='Active'
        assert activated['result']['isCurrentActivation'] is True
        binding=activated['result']['manifest']['policyBinding']
        current=await _call(router,'read_v2_program',{
            **policy_scope,'program':_program(
                'consolidation.policy.acquisition.activation.current.read',{
                    'policyId':binding['policyId'],'policyVersion':binding['policyVersion'],
                    'candidateFunction':binding['candidateFunction'],
                    'selections':binding['selections']})})
        assert current['result']['currentEventId']=='compose-policy-reactivate'
        resolved=await _call(router,'read_v2_program',{
            **policy_scope,'program':_program(
                'consolidation.policy.acquisition.activation.resolve',{
                    'policyId':binding['policyId'],
                    'policyVersion':binding['policyVersion'],
                    'candidateFunction':binding['candidateFunction'],
                    'selections':binding['selections'],'effectiveOn':'2026-03-01',
                    'expectedPolicyRevision':current['result']['policyRevision']})})
        assert resolved['result']['activationId']=='compose-policy-reactivate'


async def _typed_driver_business(issuer: str, private: rsa.RSAPrivateKey,
                                 workspace_id: str) -> dict:
    """Exercise the current typed driver compiler through packaged MCP/worker."""
    token = _token(private, issuer, 'epm-disposable-mcp', 'operator')
    application_id = 'signed-driver-' + secrets.token_hex(4)
    async with _client(5192, token) as lifecycle:
        created = await _call(lifecycle, 'execute_v2_workspace_program', {
            'program': _program('workspace.application.create', {
                'applicationId': application_id,
                'name': 'Disposable typed-driver qualification',
                'kind': 'blank'}),
            'idempotency_key': 'compose-driver-application-create'})
        assert created['applicationId'] == application_id
    scope = {'workspace_id': workspace_id,
             'application_id': application_id}
    async with _client(5194, token) as router:
        catalog = await _call(router, 'list_v2_functions', scope)
        assert 'metadata.member.numeric-kind.set' in catalog['functions']
        assert 'metadata.dimension.status.set' in catalog['functions']
        for revision, function, arguments in (
            (0, 'metadata.dimension.create', {
                'dimensionId': 'Unused', 'name': 'Unused',
                'modelRole': 'Custom'}),
            (1, 'metadata.dimension.status.set', {
                'dimensionId': 'Unused', 'status': 'Inactive'}),
            (2, 'metadata.dimension.create', {
                'dimensionId': 'Metric', 'name': 'Metric',
                'modelRole': 'Custom'}),
            (3, 'metadata.member.create', {
                'dimensionId': 'Metric', 'memberId': 'Base',
                'name': 'Base'}),
            (4, 'metadata.member.create', {
                'dimensionId': 'Metric', 'memberId': 'Rate',
                'name': 'Rate'}),
            (5, 'metadata.member.numeric-kind.set', {
                'dimensionId': 'Metric', 'memberId': 'Rate',
                'numericValueKind': 'ratio'})):
            await _call(router, 'execute_v2_metadata_program', {
                **scope, 'program': _program(function, {
                    **arguments, 'expectedMetadataRevision': revision}),
                'idempotency_key': f'compose-driver-metadata-{revision}'})
        dimensions = await _call(router, 'read_v2_program', {
            **scope, 'program': _program('metadata.dimension.list', {})})
        assert next(row['status'] for row in dimensions['result']['rows']
                    if row['dimension_id'] == 'Unused') == 'Inactive'
        member = await _call(router, 'read_v2_program', {
            **scope, 'program': _program('metadata.member.resolve', {
                'dimension': 'Metric', 'reference': 'Rate'})})
        assert member['result']['numeric_value_kind'] == 'ratio'
        raw = _program('facts.numeric.batch', {'mutations': [
            {'coordinate': {'Metric': 'Base'}, 'op': 'set',
             'value': {'type': 'AmountLiteral', 'decimal': '100'},
             'expectedChangeId': ''},
            {'coordinate': {'Metric': 'Rate'}, 'op': 'set',
             'value': {'type': 'AmountLiteral', 'decimal': '0.25'},
             'expectedChangeId': ''}]})
        preview = await _call(router, 'preview_v2_program', {
            **scope, 'program': raw})
        job = await _call(router, 'submit_v2_program', {
            **scope, 'program': raw,
            'preview_token': preview['previewToken'],
            'idempotency_key': 'compose-driver-raw'})
        await _published(router, scope, job['jobId'])
        expression = _program('facts.expression.calculate', {
            'sourceMembers': {'Metric': 'Base'},
            'expression': {'op': 'Multiply',
                'left': {'op': 'SourceAmount'},
                'right': {'op': 'SourceValue',
                    'memberOverrides': {'Metric': 'Rate'},
                    'measureDimensionId': 'Metric',
                    'valueType': 'ratio'}},
            'resultKey': 'compose.driver.result'})
        mismatch = _program('facts.expression.calculate', {
            **expression['arguments'],
            'expression': {'op': 'Add',
                'left': {'op': 'SourceAmount'},
                'right': {**expression['arguments']['expression']['right'],
                          'valueType': 'amount'}}})
        rejected = await router.call_tool('preview_v2_program', {
            **scope, 'program': mismatch})
        assert rejected.is_error
        assert 'EXPRESSION_MEASURE_NUMERIC_KIND_MISMATCH' in str(
            rejected.content)
        review = await _call(router, 'preview_v2_program', {
            **scope, 'program': expression})
        published = await _call(router, 'submit_v2_program', {
            **scope, 'program': expression,
            'preview_token': review['previewToken'],
            'idempotency_key': 'compose-driver-expression'})
        await _published(router, scope, published['jobId'])
        result = await _call(router, 'read_v2_program', {
            **scope, 'program': _program('facts.calculation.scan', {
                'resultKey': 'compose.driver.result'})})
        row = result['result']['rows'][0]
        assert row['amount'] == '25.00000000'
        assert row['sourceLookupLineage'][0]['sourceAmount'] == '0.25000000'
        assert row['sourceLookupLineage'][0]['sourceMembers'] == {
            'Metric': 'Rate'}
        return {'applicationId': application_id,
                'publishedAmount': row['amount'],
                'driverAmount': row['sourceLookupLineage'][0]['sourceAmount']}


async def _period_governance_business(issuer,private,workspace_id,application_id,bundle,*,basis_kind='net_assets_at_period_end',account_member='NetAssets',effective_on='2026-06-30',time_basis='as_of_period_end',source_kind='published_translated_full_contribution',currency_member='EUR',view_member='YTD'):
    """Three signed principals bind captured values, basis and explicit activation."""
    # Exercise public wire names without importing the server implementation.
    REVIEW='consolidation.policy.draft.period_nci.cases.review.record'
    APPROVE='consolidation.policy.period_nci.approval.record'
    ACTIVATE='consolidation.policy.period_nci.activate'
    WITHDRAW='consolidation.policy.period_nci.withdraw'
    RESOLVE='consolidation.policy.period_nci.activation.resolve'
    CURRENT='consolidation.policy.period_nci.activation.current.read'
    scope={'workspace_id':workspace_id,'application_id':application_id}
    operator=_token(private,issuer,'epm-disposable-mcp','operator')
    reviewer_token=_token(private,issuer,'epm-disposable-mcp','period-policy-reviewer')
    approver_token=_token(private,issuer,'epm-disposable-mcp','period-policy-approver')
    async with _client(5194,operator) as router:
        await _call(router,'set_v2_application_access',{**scope,'program':_program('security.application.access.set',{
            'subjectId':'period-policy-reviewer','action':'grant','role':'Administrator'}),'idempotency_key':'compose-period-reviewer-'+application_id})
        state=(await _call(router,'read_v2_program',{**scope,'program':_program('application.capabilities.read',{})}))['result']
        amounts=[item for item in bundle['evaluation']['cases'] if item['actual']['outcome']=='Amounts']
        if not amounts:raise AssertionError('Period governance fixture has no Amounts cases: '+repr(bundle['evaluation']['cases']))
        document={item['caseId']:{field:item['candidate']['arguments'][field] for field in ('basisAmount','ownershipPercent')} for item in amounts}
        content=json.dumps(document,sort_keys=True).encode()
        artifact=(await _call(router,'capture_v2_policy_source_artifact',{**scope,'program':_program(
            'consolidation.policy.source.artifact.capture',{'sourceRef':amounts[0]['sourceRefs'][0],
                'sourceVersion':'fixture-period-v1','mediaType':'application/json','contentBase64':base64.b64encode(content).decode(),
                'expectedSha256':sha256(content).hexdigest(),'expectedPolicyRevision':state['policyRevision'],
                'expectedCommitRevision':state['commitRevision']}),'idempotency_key':'compose-period-source-proof'}))['result']
    async with _client(5192,operator) as workspace:
        await _call(workspace,'set_v2_workspace_access',{'program':_program('security.workspace.access.set',{
            'subjectId':'period-policy-approver','action':'grant','role':'Administrator'}),'idempotency_key':'compose-period-owner'})
    async def write(client,function,args,key):
        state=(await _call(client,'read_v2_program',{**scope,'program':_program('application.capabilities.read',{})}))['result']
        program=_program(function,{**args,'expectedPolicyRevision':state['policyRevision'],'expectedCommitRevision':state['commitRevision']})
        result=(await _call(client,'execute_v2_period_nci_policy_program',{**scope,'program':program,'idempotency_key':key}))['result']
        return result,program
    evidence=[{'caseId':item['caseId'],'field':field,'artifactId':artifact['artifactId'],
        'valueLocator':{'kind':'JsonPointer','pointer':'/'+item['caseId']+'/'+field}}
        for item in amounts for field in ('basisAmount','ownershipPercent')]
    review_args={'bundleOperationId':bundle['operationId'],'expectedEvaluationDigest':bundle['evaluation']['evaluationDigest'],
        'basisKind':basis_kind,'decision':'Attest','qualificationRef':'fixture:period-review-unverified',
        'sourceValueEvidence':evidence,'rationale':'Independent signed numeric fixture review; no professional certification claim'}
    async with _client(5194,reviewer_token) as reviewer:
        catalog=await _call(reviewer,'list_v2_functions',scope)
        assert APPROVE not in catalog['functions']
        review,_=await write(reviewer,REVIEW,review_args,'compose-period-independent-review')
        assert review['sourceValuesVerifiedFromCapturedBytes'] and len(review['sourceValueEvidence'])==4
        assert review['machineVerifiedProfessionalQualification'] is False and review['sourceAuthenticityVerified'] is False
    approval_args={'bundleOperationId':bundle['operationId'],'expectedReviewOperationId':review['operationId'],
        'expectedEvaluationDigest':bundle['evaluation']['evaluationDigest'],'basisKind':basis_kind,
        'sourceProvenanceConfirmed':True,'reviewerQualificationConfirmed':True,'accountingJudgmentConfirmed':True,
        'approvalEvidenceArtifactIds':[artifact['artifactId']],'rationale':'Explicit separate signed owner confirmation of this bounded fixture variant'}
    async with _client(5194,operator) as source:
        state=(await _call(source,'read_v2_program',{**scope,'program':_program('application.capabilities.read',{})}))['result']
        denied=await source.call_tool('execute_v2_period_nci_policy_program',{**scope,'program':_program(APPROVE,{
            **approval_args,'expectedPolicyRevision':state['policyRevision'],'expectedCommitRevision':state['commitRevision']}),
            'idempotency_key':'compose-period-source-cannot-approve'})
        assert denied.is_error and 'PERIOD_POLICY_DISTINCT_APPROVER_REQUIRED' in str(denied.content)
    async with _client(5194,approver_token) as approver:
        catalog=await _call(approver,'list_v2_functions',scope)
        assert APPROVE in catalog['functions']
        approval,approval_program=await write(approver,APPROVE,approval_args,'compose-period-owner-approval')
        assert approval['policyBinding']['basisKind']==basis_kind
        replay=(await _call(approver,'execute_v2_period_nci_policy_program',{**scope,'program':approval_program,
            'idempotency_key':'compose-period-owner-approval'}))['result']
        assert replay==approval and approval['operationalPublicationSupported'] is False
        current=(await _call(approver,'read_v2_program',{**scope,'program':_program(CURRENT,{'variantKey':approval['variantKey']})}))['result']
        assert current['defined'] is False
        activate={'approvalId':approval['operationId'],'expectedApprovalDigest':approval['approvalDigest'],
            'expectedPolicyBindingDigest':approval['policyBindingDigest'],'expectedActiveEventId':'',
            'effectiveFrom':'2026-01-01','effectiveBefore':'2027-01-01','reason':'Explicit signed owner activation of bounded period policy'}
        activated,_=await write(approver,ACTIVATE,activate,'compose-period-activate')
        withdrawn,_=await write(approver,WITHDRAW,{'variantKey':approval['variantKey'],
            'expectedActivationId':activated['operationId'],'expectedActiveEventId':activated['operationId'],
            'reason':'Explicit signed withdrawal preserves the prior policy event'},'compose-period-withdraw')
        renewed,_=await write(approver,ACTIVATE,{**activate,'expectedActiveEventId':withdrawn['operationId']},'compose-period-reactivate')
        state=(await _call(approver,'read_v2_program',{**scope,'program':_program('application.capabilities.read',{})}))['result']
        resolved=(await _call(approver,'read_v2_program',{**scope,'program':_program(RESOLVE,{
            'variantKey':approval['variantKey'],'effectiveOn':effective_on,'expectedPolicyRevision':state['policyRevision']})}))['result']
        assert resolved['activationId']==renewed['operationId'] and resolved['operationalPublicationSupported'] is False
    async with _client(5194,approver_token) as approver:
        state=(await _call(approver,'read_v2_program',{**scope,'program':_program('application.capabilities.read',{})}))['result']
        metadata=(await _call(approver,'read_v2_program',{**scope,'program':_program('metadata.dimension.list',{})}))['result']
        definition_program=_program('consolidation.nci.period.basis.define',{
            'variantKey':approval['variantKey'],'activationId':renewed['operationId'],'effectiveOn':effective_on,
            'basisKind':basis_kind,'accountMemberId':account_member,'currencyMemberId':currency_member,'viewMemberId':view_member,
            'timeBasis':time_basis,'sourceKind':source_kind,
            'evidenceArtifactIds':[artifact['artifactId']],'rationale':'Signed owner declaration of this synthetic '+basis_kind+' account',
            'expectedMetadataRevision':metadata['metadataRevision'],'expectedPolicyRevision':state['policyRevision'],
            'expectedCommitRevision':state['commitRevision']})
        definition=(await _call(approver,'execute_v2_period_nci_basis_program',{**scope,'program':definition_program,
            'idempotency_key':'compose-period-basis-definition'}))['result']
        replay=(await _call(approver,'execute_v2_period_nci_basis_program',{**scope,'program':definition_program,
            'idempotency_key':'compose-period-basis-definition'}))['result']
        assert replay==definition and definition['publicationSupported'] is False
    return {'basisDefinitionId':definition['operationId'],'basisDefinitionDigest':definition['definitionDigest'],
        'reviewId':review['operationId'],'approvalId':approval['operationId'],'activationId':renewed['operationId'],
        'variantKey':approval['variantKey'],'basisKind':basis_kind,'capturedValuesVerified':4,
        'distinctSourceReviewerApprover':True,'operationalPublicationSupported':False}


async def _local_nci_business(issuer,private,workspace_id,*,composed=False,company=False,propagated=False,certified=False,compose=None):
    """Signed local monetary basis without Value, View, ICP or FX settings."""
    token=_token(private,issuer,'epm-disposable-mcp','operator')
    application_id=('signed-certified-nci-' if certified else 'signed-propagated-nci-' if propagated else 'signed-company-nci-' if company else 'signed-composed-nci-' if composed else 'signed-local-nci-')+secrets.token_hex(4)
    async with _client(5192,token) as lifecycle:
        await _call(lifecycle,'execute_v2_workspace_program',{'program':_program('workspace.application.create',{
            'applicationId':application_id,'name':'Disposable propagated NCI qualification' if propagated else 'Disposable company NCI qualification' if company else 'Disposable composed NCI qualification' if composed else 'Disposable local NCI qualification','kind':'blank',
            'enabledCapabilities':['financial_consolidation']}),'idempotency_key':'compose-propagated-nci-create' if propagated else 'compose-company-nci-create' if company else 'compose-composed-nci-create' if composed else 'compose-local-nci-create'})
    scope={'workspace_id':workspace_id,'application_id':application_id}
    async with _client(5194,token) as router:
        metadata=[('metadata.dimension.create',{'dimensionId':role.lower(),'name':role,'modelRole':role})
            for role in ('Scenario','Year','Period','Entity','Account','Currency')]
        metadata.extend(('metadata.member.create',{'dimensionId':axis,'memberId':member,'name':member}) for axis,member in [
            ('scenario','Actual'),('year','Y26'),('period','Jan'),('period','Feb'),('entity','Parent'),('entity','Child'),*([('entity','ChildB')] if company else []),*([('entity','Grand'),('entity','Top')] if propagated else []),
            ('account','NetAssets'),('account','Offset'),('account','CompositeBasis'),('account','NciLocal'),('account','OwnerLocal'),('currency','GBP')])
        metadata.extend(('financial.account.type.set',{'accountMemberId':account,'accountType':'BALANCE'})
            for account in ('NetAssets','Offset','CompositeBasis','NciLocal','OwnerLocal'))
        metadata.extend(('financial.entity.currency.set',{'entityMemberId':entity,'currencyMemberId':'GBP'}) for entity in ('Parent','Child')+(('ChildB',) if company else ())+ (('Grand','Top') if propagated else ()))
        metadata.append(('metadata.relationship.create',{'dimensionId':'entity','relationshipId':'local-edge','parentMemberId':'Parent','childMemberId':'Child'}))
        if company:metadata.append(('metadata.relationship.create',{'dimensionId':'entity','relationshipId':'second-edge','parentMemberId':'Parent','childMemberId':'ChildB'}))
        if propagated:
            metadata.extend(('metadata.relationship.create',{'dimensionId':'entity','relationshipId':edge,
                'parentMemberId':parent,'childMemberId':child}) for edge,parent,child in
                [('outer-edge','Grand','Parent'),('top-edge','Top','Grand')])
        decisions=[{'relationshipId':'local-edge','method':'Full','controlConfirmed':True}]+([{'relationshipId':'second-edge','method':'Full','controlConfirmed':True}] if company else [])
        revision=0
        for function,args in metadata:
            await _call(router,'execute_v2_metadata_program',{**scope,'program':_program(function,{**args,'expectedMetadataRevision':revision}),
                'idempotency_key':'compose-local-meta-'+str(revision)})
            revision+=1
        for period,ordinal,start,end in [('Jan',1,'2026-01-01','2026-02-01'),('Feb',2,'2026-02-01','2026-03-01')]:
            await _call(router,'execute_v2_calendar_program',{**scope,'program':_program('metadata.calendar.period.set',{
                'yearId':'Y26','periodId':period,'ordinal':ordinal,'startsOn':start,'endsBefore':end,
                'expectedChangeId':'','expectedMetadataRevision':revision}),'idempotency_key':'compose-local-calendar-'+period})
            revision+=1
        ownership_changes={};ownership_revision=0
        for account,value in ((('POWN','80'),('PCON','100'),('PCTRL','100'),('Active','1'),('Method','1')) if certified else (('POWN','80'),)):
            applied=(await _call(router,'execute_v2_ownership_program',{**scope,'program':_program('consolidation.ownership.value.set',{
                'relationshipId':'local-edge','scenarioId':'Actual','yearId':'Y26','periodId':'Feb','account':account,'op':'Set',
                'value':{'type':'AmountLiteral','decimal':value},'expectedChangeId':'','expectedMetadataRevision':revision,
                'expectedPolicyRevision':ownership_revision}),'idempotency_key':'compose-local-own-'+account.lower()}))['result']
            ownership_changes[account]=applied['changeId'];ownership_revision=applied['policyRevision']
        if company:
            await _call(router,'execute_v2_ownership_program',{**scope,'program':_program('consolidation.ownership.value.set',{
                'relationshipId':'second-edge','scenarioId':'Actual','yearId':'Y26','periodId':'Feb','account':'POWN','op':'Set',
                'value':{'type':'AmountLiteral','decimal':'60'},'expectedChangeId':'','expectedMetadataRevision':revision,
                'expectedPolicyRevision':1}),'idempotency_key':'compose-company-pown'})
        if propagated:
            for policy,(edge,value) in enumerate([('outer-edge','80'),('top-edge','70')],start=2):
                await _call(router,'execute_v2_ownership_program',{**scope,'program':_program('consolidation.ownership.value.set',{
                    'relationshipId':edge,'scenarioId':'Actual','yearId':'Y26','periodId':'Feb','account':'POWN','op':'Set',
                    'value':{'type':'AmountLiteral','decimal':value},'expectedChangeId':'','expectedMetadataRevision':revision,
                    'expectedPolicyRevision':policy}),'idempotency_key':'compose-propagated-pown-'+edge})
        draft=(await _call(router,'create_v2_policy_draft',{**scope,'program':_program('consolidation.policy.draft.create',{
            'policyId':'local-nci-policy','version':1,'family':'IFRS','effectiveFrom':'2026-01-01','effectiveBefore':'2027-01-01',
            'requiredElections':[{'name':'periodNciAttribution','choices':['pro_rata_full_method','weighted_period_changes']},
                {'name':'negativeBasisTreatment','choices':['allow_signed_attribution','limit_to_opening_nci']}]+
                ([{'name':'lowerCompanyNciTreatment','choices':['carry_lower_nci_allocate_owner_basis','no_lower_interests']}] if propagated else []),
            'sourceRefs':['synthetic:packaged-local-nci'],'expectedPolicyRevision':ownership_revision + (3 if propagated else 1 if company else 0)}),'idempotency_key':'compose-local-draft'}))['result']
        candidate=_program('consolidation.nci.period.measure.inspect',{'policyId':'local-nci-policy','effectiveOn':'2026-02-28',
            'selections':{'periodNciAttribution':'pro_rata_full_method','negativeBasisTreatment':'allow_signed_attribution',
                **({'lowerCompanyNciTreatment':'carry_lower_nci_allocate_owner_basis'} if propagated else {})},
            'expectedPolicyRevision':draft['policyRevision'],'relationshipId':'local-edge','scenarioId':'Actual','yearId':'Y26','periodId':'Feb',
            'method':'Full','controlConfirmed':True,'basisKind':'net_assets_at_period_end','basisEligibilityConfirmed':True,'basisAmount':'100','ownershipPercent':'80'})
        positive={'caseId':'positive','candidate':candidate,'expected':{'outcome':'Amounts','candidateNciShare':'20','candidateControllingShare':'80'},
            'sourceRefs':['synthetic:packaged-local-captured-values']}
        negative=json.loads(json.dumps(positive));negative['caseId']='negative';negative['candidate']['arguments']['basisAmount']='-100'
        negative['expected'].update(candidateNciShare='-20',candidateControllingShare='-80')
        rejected=json.loads(json.dumps(positive));rejected['caseId']='unsupported';rejected['candidate']['arguments']['method']='Equity'
        rejected['expected']={'outcome':'Rejected','errorCode':'PERIOD_NCI_SCOPE_UNSUPPORTED'}
        bundle=(await _call(router,'record_v2_policy_period_nci_cases',{**scope,'program':_program('consolidation.policy.draft.period_nci.cases.record',{
            'cases':[positive,negative,rejected],'expectedPolicyRevision':draft['policyRevision'],'expectedCommitRevision':draft['committedRevision']}),
            'idempotency_key':'compose-local-cases'}))['result']
    governed=await _period_governance_business(issuer,private,workspace_id,application_id,bundle,
        effective_on='2026-02-28',source_kind='published_certified_full_contribution' if certified else 'published_local_full_contribution',currency_member='GBP',view_member=None)
    async with _client(5194,token) as router:
        counter=0
        async def publish(program):
            nonlocal counter
            counter+=1
            preview=await _call(router,'preview_v2_program',{**scope,'program':program})
            accepted=await _call(router,'submit_v2_program',{**scope,'program':program,'preview_token':preview['previewToken'],
                'idempotency_key':'compose-local-job-'+str(counter)})
            await _published(router,scope,accepted['jobId'])
            if program['function']=='facts.numeric.batch':return accepted
            result_key=(program['arguments']['certificate']['resultKey']
                if program['function']=='consolidation.full.contribute.certified'
                else program['arguments']['resultKey'])
            return (await _call(router,'read_v2_program',{**scope,'program':_program('facts.calculation.read',{'resultKey':result_key})}))['result']
        base={'scenario':'Actual','year':'Y26','period':'Feb','account':'NetAssets'}
        histories=[];change=''
        for value,expected in [('100',{'NciLocal':'20.00000000','OwnerLocal':'80.00000000'}),
                ('-100',{'NciLocal':'-20.00000000','OwnerLocal':'-80.00000000'}),('0',{'NciLocal':'0.00000000','OwnerLocal':'0.00000000'})]:
            mutations=[{'coordinate':{**base,'entity':'Child'},'op':'set','value':{'type':'AmountLiteral','decimal':value},'expectedChangeId':change}]
            if not change and propagated:
                mutations.extend({'coordinate':{**base,'entity':entity},'op':'set',
                    'value':{'type':'AmountLiteral','decimal':value},'expectedChangeId':''} for entity,value in [('Grand','2'),('Top','3')])
            if not change and company:mutations.append({'coordinate':{**base,'entity':'ChildB'},'op':'set','value':{'type':'AmountLiteral','decimal':'200'},'expectedChangeId':''})
            if not change:mutations.append({'coordinate':{**base,'entity':'Parent'},'op':'set','value':{'type':'AmountLiteral','decimal':'7'},'expectedChangeId':''})
            await publish(_program('facts.numeric.batch',{'mutations':mutations}))
            source=(await _call(router,'read_v2_program',{**scope,'program':_program('facts.cube.scan',{'members':{'entity':'Child'},'limit':10})}))['result']
            change=source['rows'][0]['changeId']
            if certified:
                state=(await _call(router,'read_v2_program',{**scope,'program':_program('application.capabilities.read',{})}))['result']
                from epm_core.postgres_jobs import _canonical_digest
                policy_digest=_canonical_digest({'policyId':'local-nci-policy','version':1,'family':'IFRS',
                    'effectiveFrom':'2026-01-01','effectiveBefore':'2027-01-01',
                    'requiredElections':draft['manifest']['requiredElections'] if 'manifest' in draft else [
                        {'name':'periodNciAttribution','choices':['pro_rata_full_method','weighted_period_changes']},
                        {'name':'negativeBasisTreatment','choices':['allow_signed_attribution','limit_to_opening_nci']}],
                    'sourceRefs':['synthetic:packaged-local-nci'],'createdRevision':draft['committedRevision']})
                method=(await _call(router,'read_v2_program',{**scope,'program':_program(
                    'consolidation.ownership.method.preview',{'parentEntityId':'Parent','scenarioId':'Actual',
                    'yearId':'Y26','periodId':'Feb','effectiveOn':'2026-02-28','policyId':'local-nci-policy',
                    'policyVersion':1,'policyDigest':policy_digest,'expectedMetadataRevision':revision,
                    'expectedPolicyRevision':state['policyRevision'],'expectedCommitRevision':state['commitRevision'],
                    'decisions':[{'relationshipId':'local-edge','method':'Full','controlConfirmed':True,
                        'expectedChangeIds':ownership_changes}]})}))['result']
                source_row=source['rows'][0]
                certificate={'version':1,'function':'consolidation.method.contribute','method':'Full',
                    'sourceProfile':'raw_child_numeric_v1','relationshipId':'local-edge','scenarioId':'Actual',
                    'yearId':'Y26','periodId':'Feb','sourceMembers':source_row['members'],
                    'targetMembers':{**source_row['members'],'entity':'Parent'},'sourceChangeId':source_row['changeId'],
                    'sourceAmount':source_row['amount'],'methodPreviewDigest':method['previewDigest'],
                    'methodPreviewCommitRevision':state['commitRevision'],'policy':{'policyId':'local-nci-policy',
                    'version':1,'digest':policy_digest,'family':'IFRS','effectiveOn':'2026-02-28',
                    'effectiveFrom':'2026-01-01','effectiveBefore':'2027-01-01'},
                    'ownership':method['placements'][0]['ownership'],
                    'coefficient':{'type':'RatioLiteral','decimal':'1','source':'FullMethodFixedOne'},
                    'resultKey':'compose.certified.full','expectedPublicationRevision':0,
                    'inputGrain':'certified_child_full_coordinate','outputGrain':'parent_full_coordinate',
                    'rounding':'half-even-final-8','accountingPolicyStatus':'Unreviewed'}
                full=await publish(_program('consolidation.full.contribute.certified',{'certificate':certificate}))
            else:
                full=await publish(_program('consolidation.full.aggregate',{'parentMembers':{**base,'entity':'Parent'},
                    'decisions':decisions,'scenarioId':'Actual','yearId':'Y26','periodId':'Feb',
                    'includeParentSource':True,'sourceLayer':'raw_functional',
                    'currencyAlignedConfirmed':True,'resultKey':'compose.local.full'}))
            state=(await _call(router,'read_v2_program',{**scope,'program':_program('application.capabilities.read',{})}))['result']
            args={'definitionId':governed['basisDefinitionId'],'expectedDefinitionDigest':governed['basisDefinitionDigest'],
                'source':{key:full[key] for key in ('resultKey','generationId','publishedRevision')},'relationshipId':'local-edge',
                'parentMembers':{**base,'entity':'Parent'},'expectedPolicyRevision':state['policyRevision'],
                'targetAccounts':{'nci':'NciLocal','controlling':'OwnerLocal'},'resultKey':'compose.local.attribution'}
            split=await publish(_program('consolidation.nci.period.publish',args))
            assert {row['members']['account']:row['amount'] for row in split['rows']}==expected
            assert split['periodNciSourceStatus']['matchesAtRead']
            assert split['periodNciContext']['sourceEvidence']['basisCoreVersion']==(
                'period-nci-certified-full-basis-v4' if certified else 'period-nci-local-published-basis-v2')
            histories.append({'amounts':expected})
            if certified:
                evidence=split['periodNciContext']['sourceEvidence']
                assert evidence['contribution']['relationshipId']=='local-edge'
                assert evidence['contribution']['amount']=='100.00000000'
                assert evidence['contribution']['pown']=='80.00000000'
                reconciliation_state=(await _call(router,'read_v2_program',{**scope,
                    'program':_program('application.capabilities.read',{})}))['result']
                revision_status=split['inputRevisionStatus']
                assert revision_status['matchesAtRead'] is True
                observed=revision_status['observed']
                reconciliation=_program('consolidation.statement.reconciliation.preview',{
                    'equationId':'certified-full-to-nci-equation',
                    'sources':[
                        {key:full[key] for key in ('resultKey','generationId','publishedRevision')},
                        {key:split[key] for key in ('resultKey','generationId','publishedRevision')}],
                    'terms':[
                        {'sourceIndex':0,'sectionId':'certified-full-section',
                            'accountMemberId':'NetAssets','members':{**base,'entity':'Parent'},'sign':-1},
                        {'sourceIndex':1,'sectionId':'period-nci-section',
                            'accountMemberId':'NciLocal','members':{**base,'entity':'Parent','account':'NciLocal'},'sign':1},
                        {'sourceIndex':1,'sectionId':'period-nci-section',
                            'accountMemberId':'OwnerLocal','members':{**base,'entity':'Parent','account':'OwnerLocal'},'sign':1}],
                    'expectedMetadataRevision':observed['metadata'],
                    'expectedDataRevision':observed['data'],
                    'expectedPolicyRevision':observed['policy'],
                    'expectedCommitRevision':revision_status['observedCommitRevision']})
                before_reconciliation=dict(reconciliation_state)
                try:
                    balanced=(await _call(router,'read_v2_program',{**scope,
                        'program':reconciliation}))['result']
                except Exception:
                    if compose is not None:
                        print(compose('logs','--no-color','--tail','120','router'))
                    raise
                replay=(await _call(router,'read_v2_program',{**scope,
                    'program':reconciliation}))['result']
                after_reconciliation=(await _call(router,'read_v2_program',{**scope,
                    'program':_program('application.capabilities.read',{})}))['result']
                assert balanced==replay and balanced['reconciled'] is True
                assert balanced['signedTotal']=='0.00000000'
                assert balanced['accountingPolicyStatus']=='Unreviewed'
                assert balanced['structuralOnly'] is True
                assert balanced['closeCertified'] is False and balanced['periodLocked'] is False
                assert len(balanced['lineageDigest'])==64 and len(balanced['terms'])==3
                assert before_reconciliation==after_reconciliation
                stale_reconciliation=json.loads(json.dumps(reconciliation))
                stale_reconciliation['arguments']['sources'][0]['publishedRevision']-=1
                denied=await router.call_tool('read_v2_program',{**scope,
                    'program':stale_reconciliation})
                assert denied.is_error and 'STALE_STATEMENT_RECONCILIATION_SOURCE' in str(denied.content)
                histories[-1].update(structuralReconciliation=True,
                    structuralReconciliationReplay=True,
                    structuralReconciliationStaleSourceDenied=True,
                    structuralReconciliationNoRevisionEffect=True,
                    structuralReconciliationLineageDigest=balanced['lineageDigest'])
                close_program=_program('consolidation.period.close.request',{
                    'scopeMembers':{'scenario':'Actual','year':'Y26','period':'Feb'},
                    'reconciliationProgram':reconciliation,
                    'expectedReconciliationDigest':balanced['lineageDigest'],
                    'reason':'Close the exact structurally reconciled synthetic period'})
                close_preview=await _call(router,'preview_v2_program',{**scope,'program':close_program})
                closed=await _call(router,'submit_v2_program',{**scope,'program':close_program,
                    'preview_token':close_preview['previewToken'],'idempotency_key':'compose-certified-period-close'})
                close_replay=await _call(router,'submit_v2_program',{**scope,'program':close_program,
                    'preview_token':close_preview['previewToken'],'idempotency_key':'compose-certified-period-close'})
                assert close_replay==closed and closed['status']=='Closed'
                close_read=(await _call(router,'read_v2_program',{**scope,'program':_program(
                    'consolidation.period.close.read',{'closeId':closed['closeId']})}))['result']
                assert close_read['status']=='Closed' and len(close_read['events'])==1
                blocked_write=_program('facts.numeric.batch',{'mutations':[{'coordinate':{**base,'entity':'Child'},
                    'op':'set','value':{'type':'AmountLiteral','decimal':value},'expectedChangeId':change}]})
                denied=await router.call_tool('preview_v2_program',{**scope,'program':blocked_write})
                assert denied.is_error and 'PLANNING_SLICE_LOCKED' in str(denied.content)
                reopen_program=_program('consolidation.period.close.reopen',{'closeId':closed['closeId'],
                    'expectedStateToken':closed['stateToken'],
                    'reason':'Explicit synthetic close qualification reopen'})
                reopen_preview=await _call(router,'preview_v2_program',{**scope,'program':reopen_program})
                reopened=await _call(router,'submit_v2_program',{**scope,'program':reopen_program,
                    'preview_token':reopen_preview['previewToken'],'idempotency_key':'compose-certified-period-reopen'})
                reopen_replay=await _call(router,'submit_v2_program',{**scope,'program':reopen_program,
                    'preview_token':reopen_preview['previewToken'],'idempotency_key':'compose-certified-period-reopen'})
                assert reopen_replay==reopened and reopened['status']=='Reopened'
                close_read=(await _call(router,'read_v2_program',{**scope,'program':_program(
                    'consolidation.period.close.read',{'closeId':closed['closeId']})}))['result']
                assert close_read['status']=='Reopened' and len(close_read['events'])==2
                after_close_state=(await _call(router,'read_v2_program',{**scope,
                    'program':_program('application.capabilities.read',{})}))['result']
                assert after_close_state['policyRevision']==reconciliation_state['policyRevision']
                histories[-1].update(financialPeriodClose=True,financialPeriodCloseReplay=True,
                    financialPeriodWriterBlocked=True,financialPeriodReopen=True,
                    financialPeriodReopenReplay=True,financialPeriodCloseId=closed['closeId'])
                withdrawal=_program('consolidation.nci.period.withdraw',{
                    'resultKey':args['resultKey'],
                    'resultStateToken':split['resultStateToken'],
                    'reason':'Explicit fixture withdrawal replaces the current certified Full result'})
                preview=await _call(router,'preview_v2_program',{**scope,'program':withdrawal})
                accepted=await _call(router,'submit_v2_program',{**scope,'program':withdrawal,
                    'preview_token':preview['previewToken'],'idempotency_key':'compose-certified-nci-withdraw'})
                replay=await _call(router,'submit_v2_program',{**scope,'program':withdrawal,
                    'preview_token':preview['previewToken'],'idempotency_key':'compose-certified-nci-withdraw'})
                assert replay['jobId']==accepted['jobId']
                await _published(router,scope,accepted['jobId'])
                current=(await _call(router,'read_v2_program',{**scope,
                    'program':_program('facts.calculation.read',{
                        'resultKey':args['resultKey']})}))['result']
                assert current['rows']==[]
                assert current['resultStateToken']!=split['resultStateToken']
                histories[-1].update(withdrawalJobId=accepted['jobId'],withdrawalReplay=True,
                    currentWithdrawalRead=True)
                if compose is not None:
                    locked_args={**args,'resultKey':'compose.certified.locked'}
                    locked_program=_program('consolidation.nci.period.publish',locked_args)
                    locked_preview=await _call(router,'preview_v2_program',{**scope,'program':locked_program})
                    lock_id=secrets.token_hex(16)
                    sql=("INSERT INTO epm.cube_write_scope_lock "
                        "(workspace_id,application_id,lock_id,issuer,subject_id,idempotency_key,request_digest,scope_members,scope_all,status,version,reason,locked_revision) VALUES "
                        f"('{workspace_id}','{application_id}','{lock_id}','{issuer}','operator','certified-nci-lock','{'f'*64}',"
                        "'{\"account\":\"NciLocal\"}'::jsonb,false,'Locked',1,'Certified NCI lock-after-preview fixture',1)")
                    compose('exec','-T','db','psql','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1','-c',sql)
                    denied=await router.call_tool('submit_v2_program',{**scope,'program':locked_program,
                        'preview_token':locked_preview['previewToken'],'idempotency_key':'compose-certified-nci-locked'})
                    assert denied.is_error and 'PLANNING_SLICE_LOCKED' in str(denied.content)
                    compose('exec','-T','db','psql','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1','-c',
                        f"DELETE FROM epm.cube_write_scope_lock WHERE workspace_id='{workspace_id}' AND application_id='{application_id}' AND lock_id='{lock_id}'")
                    partial=compose('exec','-T','db','psql','-U','postgres','-d','postgres','-Atc',
                        "SELECT (SELECT count(*) FROM epm.calculation_publication WHERE result_key='compose.certified.locked')+"
                        f"(SELECT count(*) FROM epm.calculation_generation WHERE workspace_id='{workspace_id}' AND application_id='{application_id}' AND result_key='compose.certified.locked')+"
                        f"(SELECT count(*) FROM epm.calculation_result r JOIN epm.calculation_generation g USING(workspace_id,application_id,generation_id) WHERE g.workspace_id='{workspace_id}' AND g.application_id='{application_id}' AND g.result_key='compose.certified.locked')+"
                        f"(SELECT count(*) FROM epm.operation_receipt r JOIN epm.job j ON j.workspace_id=r.workspace_id AND j.application_id=r.application_id AND j.job_id=r.operation_id WHERE j.workspace_id='{workspace_id}' AND j.application_id='{application_id}' AND j.normalized_program->>'resultKey'='compose.certified.locked')")
                    assert partial=='0';histories[-1]['lockAfterPreviewDeniedAtomic']=True

                    def effects(result_key):
                        return json.loads(compose('exec','-T','db','psql','-U','postgres','-d','postgres','-Atc',
                            "SELECT json_build_object('publication',(SELECT count(*) FROM epm.calculation_publication "
                            f"WHERE workspace_id='{workspace_id}' AND application_id='{application_id}' AND result_key='{result_key}'),"
                            "'generation',(SELECT count(*) FROM epm.calculation_generation "
                            f"WHERE workspace_id='{workspace_id}' AND application_id='{application_id}' AND result_key='{result_key}'),"
                            "'result',(SELECT count(*) FROM epm.calculation_result r JOIN epm.calculation_generation g USING(workspace_id,application_id,generation_id) "
                            f"WHERE g.workspace_id='{workspace_id}' AND g.application_id='{application_id}' AND g.result_key='{result_key}'),"
                            "'receipt',(SELECT count(*) FROM epm.operation_receipt r JOIN epm.job j ON j.workspace_id=r.workspace_id AND j.application_id=r.application_id AND j.job_id=r.operation_id "
                            f"WHERE j.workspace_id='{workspace_id}' AND j.application_id='{application_id}' AND j.normalized_program->>'resultKey'='{result_key}'))"))

                    stale_source={**args,'resultKey':'compose.certified.stale.source',
                        'source':{**args['source'],'publishedRevision':args['source']['publishedRevision']-1}}
                    rejected=await router.call_tool('preview_v2_program',{**scope,
                        'program':_program('consolidation.nci.period.publish',stale_source)})
                    assert rejected.is_error and 'STALE_PUBLISHED_INPUT' in str(rejected.content)
                    assert effects(stale_source['resultKey'])=={'publication':0,'generation':0,'result':0,'receipt':0}
                    histories[-1]['staleSourceDeniedAtomic']=True

                    grant_subject='certified-nci-revoked-admin'
                    await _call(router,'set_v2_application_access',{**scope,'program':_program(
                        'security.application.access.set',{'subjectId':grant_subject,'action':'grant','role':'Administrator'}),
                        'idempotency_key':'compose-certified-nci-grant'})
                    grant_program=_program('consolidation.nci.period.publish',
                        {**args,'resultKey':'compose.certified.revoked.grant'})
                    grant_token=_token(private,issuer,'epm-disposable-mcp',grant_subject)
                    async with _client(5194,grant_token) as revoked_admin:
                        grant_preview=await _call(revoked_admin,'preview_v2_program',{**scope,'program':grant_program})
                    await _call(router,'set_v2_application_access',{**scope,'program':_program(
                        'security.application.access.set',{'subjectId':grant_subject,'action':'revoke','role':None}),
                        'idempotency_key':'compose-certified-nci-revoke'})
                    async with _client(5194,grant_token) as revoked_admin:
                        rejected=await revoked_admin.call_tool('submit_v2_program',{**scope,'program':grant_program,
                            'preview_token':grant_preview['previewToken'],'idempotency_key':'compose-certified-nci-revoked'})
                        assert rejected.is_error and 'APPLICATION_GRANT_REQUIRED' in str(rejected.content)
                    assert effects('compose.certified.revoked.grant')=={'publication':0,'generation':0,'result':0,'receipt':0}
                    histories[-1]['grantRevocationDeniedAtomic']=True

                    pointer_args={**args,'resultKey':'compose.certified.pointer.race'}
                    pointer_program=_program('consolidation.nci.period.publish',pointer_args)
                    first_preview=await _call(router,'preview_v2_program',{**scope,'program':pointer_program})
                    second_preview=await _call(router,'preview_v2_program',{**scope,'program':pointer_program})
                    first=await _call(router,'submit_v2_program',{**scope,'program':pointer_program,
                        'preview_token':first_preview['previewToken'],'idempotency_key':'compose-certified-nci-pointer-first'})
                    await _published(router,scope,first['jobId'])
                    stale=await router.call_tool('submit_v2_program',{**scope,'program':pointer_program,
                        'preview_token':second_preview['previewToken'],'idempotency_key':'compose-certified-nci-pointer-stale'})
                    replay=await router.call_tool('submit_v2_program',{**scope,'program':pointer_program,
                        'preview_token':second_preview['previewToken'],'idempotency_key':'compose-certified-nci-pointer-stale'})
                    assert stale.is_error and replay.is_error
                    assert 'STALE_PUBLICATION_POINTER' in str(stale.content)
                    assert 'STALE_PUBLICATION_POINTER' in str(replay.content)
                    stale_effects=effects(pointer_args['resultKey'])
                    assert stale_effects=={'publication':1,'generation':1,'result':2,'receipt':1}
                    histories[-1].update(stalePointerDeniedAtomic=True,stalePointerReplay=True)

                    capability_program=_program('consolidation.nci.period.publish',
                        {**args,'resultKey':'compose.certified.revoked.capability'})
                    capability_preview=await _call(router,'preview_v2_program',{**scope,'program':capability_program})
                    disable=_program('application.capabilities.configure',{'enabledCapabilities':[],
                        'expectedCapabilityRevision':0,'reason':'Disable certified NCI after sealed preview'})
                    disable_preview=await _call(router,'preview_v2_program',{**scope,'program':disable})
                    disabled=await _call(router,'submit_v2_program',{**scope,'program':disable,
                        'preview_token':disable_preview['previewToken'],'idempotency_key':'compose-certified-nci-disable'})
                    rejected=await router.call_tool('submit_v2_program',{**scope,'program':capability_program,
                        'preview_token':capability_preview['previewToken'],'idempotency_key':'compose-certified-nci-capability-denied'})
                    assert rejected.is_error and ('APPLICATION_CAPABILITY_DISABLED' in str(rejected.content)
                        or 'STALE_OR_MISMATCHED_V2_PREVIEW' in str(rejected.content))
                    assert effects('compose.certified.revoked.capability')=={'publication':0,'generation':0,'result':0,'receipt':0}

                    generic='certified-nci-independent-fpa'
                    async with _client(5192,token) as lifecycle:
                        await _call(lifecycle,'execute_v2_workspace_program',{'program':_program(
                            'workspace.application.create',{'applicationId':generic,'name':'Independent generic FP&A',
                            'kind':'blank'}),'idempotency_key':'compose-certified-nci-independent-app'})
                    generic_scope={'workspace_id':workspace_id,'application_id':generic}
                    generic_catalog=await _call(router,'list_v2_functions',generic_scope)
                    assert 'consolidation.nci.period.publish' not in generic_catalog['functions']
                    await _call(router,'execute_v2_metadata_program',{**generic_scope,'program':_program(
                        'metadata.dimension.create',{'dimensionId':'generic-axis','name':'Generic axis',
                        'modelRole':'Custom','expectedMetadataRevision':0}),
                        'idempotency_key':'compose-certified-nci-independent-progress'})
                    enable=_program('application.capabilities.configure',{
                        'enabledCapabilities':['financial_consolidation'],
                        'expectedCapabilityRevision':disabled['capabilityRevision'],
                        'reason':'Resume certified NCI fault qualification'})
                    enable_preview=await _call(router,'preview_v2_program',{**scope,'program':enable})
                    await _call(router,'submit_v2_program',{**scope,'program':enable,
                        'preview_token':enable_preview['previewToken'],'idempotency_key':'compose-certified-nci-enable'})
                    histories[-1].update(capabilityRevocationDeniedAtomic=True,
                        independentDisabledAppProgress=True)

                break
        if composed:
            approver_token=_token(private,issuer,'epm-disposable-mcp','period-policy-approver')
            async with _client(5194,approver_token) as approver:
                async def define(account,parts=None):
                    state=(await _call(approver,'read_v2_program',{**scope,'program':_program('application.capabilities.read',{})}))['result']
                    return (await _call(approver,'execute_v2_period_nci_basis_program',{**scope,'program':_program('consolidation.nci.period.basis.define',{
                        'variantKey':governed['variantKey'],'activationId':governed['activationId'],'effectiveOn':'2026-02-28',
                        'basisKind':'net_assets_at_period_end','accountMemberId':account,'currencyMemberId':'GBP','viewMemberId':None,
                        'timeBasis':'as_of_period_end','sourceKind':'published_composed_full_contribution' if parts else 'published_local_full_contribution',
                        **({'components':parts} if parts else {}),'evidenceArtifactIds':['compose-period-source-proof'],
                        'rationale':'Explicit signed account composition for synthetic net assets',
                        'expectedMetadataRevision':revision,'expectedPolicyRevision':state['policyRevision'],'expectedCommitRevision':state['commitRevision']}),
                        'idempotency_key':'compose-composition-definition-'+account}))['result']
                offset=await define('Offset')
                definition=await define('CompositeBasis',[
                    {'definitionId':governed['basisDefinitionId'],'expectedDefinitionDigest':governed['basisDefinitionDigest'],'sign':1},
                    {'definitionId':offset['operationId'],'expectedDefinitionDigest':offset['definitionDigest'],'sign':-1}])
            histories=[]
            for assets,liabilities,expected in [('100','60',{'NciLocal':'8.00000000','OwnerLocal':'32.00000000'}),
                    ('-100','-60',{'NciLocal':'-8.00000000','OwnerLocal':'-32.00000000'}),('0','0',{'NciLocal':'0.00000000','OwnerLocal':'0.00000000'})]:
                source=(await _call(router,'read_v2_program',{**scope,'program':_program('facts.cube.scan',{'members':{'entity':'Child'},'limit':10})}))['result']
                changes={row['members']['account']:row['changeId'] for row in source['rows']}
                mutations=[{'coordinate':{**base,'entity':'Child','account':account},'op':'set',
                    'value':{'type':'AmountLiteral','decimal':value},'expectedChangeId':changes.get(account,'')}
                    for account,value in [('NetAssets',assets),('Offset',liabilities)]]
                if company:
                    second=(await _call(router,'read_v2_program',{**scope,'program':_program('facts.cube.scan',{'members':{'entity':'ChildB'},'limit':10})}))['result']
                    second_changes={row['members']['account']:row['changeId'] for row in second['rows']}
                    for account,value in [('NetAssets','200' if assets=='100' else '-200' if assets=='-100' else '0'),
                            ('Offset','80' if assets=='100' else '-80' if assets=='-100' else '0')]:
                        mutations.append({'coordinate':{**base,'entity':'ChildB','account':account},'op':'set',
                            'value':{'type':'AmountLiteral','decimal':value},'expectedChangeId':second_changes.get(account,'')})
                if propagated and not changes.get('Offset'):
                    mutations.extend({'coordinate':{**base,'entity':entity,'account':'Offset'},'op':'set',
                        'value':{'type':'AmountLiteral','decimal':'1'},'expectedChangeId':''} for entity in ('Grand','Top'))
                if not changes.get('Offset'):mutations.append({'coordinate':{**base,'entity':'Parent','account':'Offset'},'op':'set',
                    'value':{'type':'AmountLiteral','decimal':'3'},'expectedChangeId':''})
                await publish(_program('facts.numeric.batch',{'mutations':mutations}))
                sources=[]
                for account,definition_id in [('NetAssets',governed['basisDefinitionId']),('Offset',offset['operationId'])]:
                    full=await publish(_program('consolidation.full.aggregate',{'parentMembers':{**base,'entity':'Parent','account':account},
                        'decisions':decisions,
                        'scenarioId':'Actual','yearId':'Y26','periodId':'Feb','includeParentSource':True,'sourceLayer':'raw_functional',
                        'currencyAlignedConfirmed':True,'resultKey':'compose.composed.full.'+account}))
                    sources.append({'definitionId':definition_id,'source':{key:full[key] for key in ('resultKey','generationId','publishedRevision')}})
                state=(await _call(router,'read_v2_program',{**scope,'program':_program('application.capabilities.read',{})}))['result']
                args={'definitionId':definition['operationId'],'expectedDefinitionDigest':definition['definitionDigest'],'sources':sources,
                    'relationshipId':'local-edge','parentMembers':{**base,'entity':'Parent','account':'CompositeBasis'},
                    'expectedPolicyRevision':state['policyRevision'],'targetAccounts':{'nci':'NciLocal','controlling':'OwnerLocal'},'resultKey':'compose.composed.attribution'}
                if company:
                    args.pop('relationshipId')
                    args.update(decisions=decisions,includeParentSource=True,resultKey='compose.company.attribution')
                    company_args={key:value for key,value in args.items() if key not in ('targetAccounts','resultKey')}
                    proof=(await _call(router,'read_v2_program',{**scope,'program':_program('consolidation.nci.company.source.inspect',company_args)}))['result']
                    assert proof['relationshipCount']==2 and proof['ownParentBasisAmount']=='4.00000000'
                    expected=({'NciLocal':'56.00000000','OwnerLocal':'108.00000000'} if assets=='100' else
                        {'NciLocal':'-56.00000000','OwnerLocal':'-100.00000000'} if assets=='-100' else {'NciLocal':'0.00000000','OwnerLocal':'4.00000000'})
                split=await publish(_program('consolidation.nci.period.publish',args))
                assert {row['members']['account']:row['amount'] for row in split['rows']}==expected
                assert split['periodNciSourceStatus']['matchesAtRead']
                proof=split['periodNciContext']['sourceEvidence']
                assert (proof['companyCoreVersion']=='company-nci-direct-full-source-v1' if company else proof['basisCoreVersion']=='period-nci-composed-published-basis-v3') and len(proof['components'])==2
                if propagated:
                    lower_sources=sources
                    for entity,edge in [('Grand','outer-edge'),('Top','top-edge')]:
                        next_sources=[]
                        for account,definition_id in [('NetAssets',governed['basisDefinitionId']),('Offset',offset['operationId'])]:
                            source_pin=next(item['source'] for item in lower_sources if item['definitionId']==definition_id)
                            gross=await publish(_program('consolidation.full.aggregate',{'parentMembers':{**base,'entity':entity,'account':account},
                                'decisions':[{'relationshipId':edge,'method':'Full','controlConfirmed':True}],
                                'scenarioId':'Actual','yearId':'Y26','periodId':'Feb','includeParentSource':True,'sourceLayer':'raw_functional',
                                'currencyAlignedConfirmed':True,'publishedChildren':[{'relationshipId':edge,**source_pin}],
                                'resultKey':'compose.propagated.full.'+entity+'.'+account}))
                            next_sources.append({'definitionId':definition_id,'source':{key:gross[key] for key in ('resultKey','generationId','publishedRevision')}})
                        lower_pin={key:split[key] for key in ('resultKey','generationId','publishedRevision')}
                        args={**args,'parentMembers':{**base,'entity':entity,'account':'CompositeBasis'},'sources':next_sources,
                            'decisions':[{'relationshipId':edge,'method':'Full','controlConfirmed':True}],
                            'lowerCompanies':[{'relationshipId':edge,'presentation':lower_pin}],
                            'resultKey':'compose.propagated.attribution.'+entity}
                        split=await publish(_program('consolidation.nci.period.publish',args))
                        expected=({'NciLocal':'77.60000000','OwnerLocal':'87.40000000'} if assets=='100' else
                            {'NciLocal':'-76.00000000','OwnerLocal':'-79.00000000'} if assets=='-100' else
                            {'NciLocal':'0.80000000','OwnerLocal':'4.20000000'}) if entity=='Grand' else (
                            {'NciLocal':'103.82000000','OwnerLocal':'63.18000000'} if assets=='100' else
                            {'NciLocal':'-99.70000000','OwnerLocal':'-53.30000000'} if assets=='-100' else
                            {'NciLocal':'2.06000000','OwnerLocal':'4.94000000'})
                        assert {row['members']['account']:row['amount'] for row in split['rows']}==expected
                        assert split['periodNciSourceStatus']['matchesAtRead']
                        assert split['periodNciContext']['sourceEvidence']['companyCoreVersion']=='company-nci-propagated-full-source-v2'
                        lower_sources=next_sources
                histories.append({'amounts':expected})
        await _call(router,'set_v2_application_access',{**scope,'program':_program('security.application.access.set',{
            'subjectId':'local-nci-reader','action':'grant','role':'Reader'}),'idempotency_key':'compose-local-reader-grant-'+application_id})
        return {'applicationId':application_id,'governance':governed,'histories':histories,
            'resultKey':'compose.propagated.attribution.Top' if propagated else 'compose.company.attribution' if company else 'compose.composed.attribution' if composed else 'compose.local.attribution','currentProgramArguments':args,
            'noValueViewIcp':True,'sourceLayer':'raw_functional','composed':composed,'company':company,'propagated':propagated}


async def _local_nci_restart(issuer,private,workspace_id,result):
    scope={'workspace_id':workspace_id,'application_id':result['applicationId']}
    token=_token(private,issuer,'epm-disposable-mcp','local-nci-reader')
    async with _client(5194,token) as reader:
        current=(await _call(reader,'read_v2_program',{**scope,'program':_program('facts.calculation.read',{'resultKey':result['resultKey']})}))['result']
        assert current['periodNciSourceStatus']['matchesAtRead'] and len(current['rows'])==2
        assert {row['members']['account']:row['amount'] for row in current['rows']}==result['histories'][-1]['amounts']
        denied=await reader.call_tool('preview_v2_program',{**scope,'program':_program('consolidation.nci.period.publish',result['currentProgramArguments'])})
        assert denied.is_error and 'APPLICATION_GRANT_REQUIRED' in str(denied.content)
        result['readerRestartVerified']=True


async def _profit_ytd_business(issuer,private,workspace_id):
    """Actual PVA profit uses a separate policy/basis/application from snapshots."""
    token=_token(private,issuer,'epm-disposable-mcp','operator')
    application_id='signed-profit-ytd-'+secrets.token_hex(4)
    async with _client(5192,token) as lifecycle:
        await _call(lifecycle,'execute_v2_workspace_program',{'program':_program('workspace.application.create',{
            'applicationId':application_id,'name':'Disposable profit YTD qualification','kind':'blank',
            'enabledCapabilities':['financial_consolidation']}),'idempotency_key':'compose-profit-ytd-create'})
    scope={'workspace_id':workspace_id,'application_id':application_id}
    async with _client(5194,token) as router:
        revision=0
        metadata=[('metadata.dimension.create',{'dimensionId':role.lower(),'name':role,'modelRole':role})
            for role in ('Scenario','Year','Period','Entity','Account','Currency','Value','View','ICP')]
        metadata.extend(('metadata.dimension.create',{'dimensionId':axis,'name':axis,'modelRole':'Custom'}) for axis in ('rate-from','rate-to'))
        metadata.extend(('metadata.member.create',{'dimensionId':axis,'memberId':member,'name':name}) for axis,member,name in [
            ('scenario','Actual','Actual'),('year','Y26','2026'),('period','Jan','January'),('period','Feb','February'),
            ('entity','Parent','Parent'),('entity','Child','Child'),('entity','NoEntity','None'),
            ('account','Profit','Period profit'),('account','NciProfit','NCI profit'),('account','OwnerProfit','Owner profit'),
            ('account','Rate','FX Spot Rate'),('currency','GBP','GBP'),('currency','EUR','EUR'),
            ('value','Local','Entity Currency'),('value','EURValue','[EUR]'),('view','YTD','YTD'),('icp','NoICP','None'),
            ('rate-from','FromGBP','GBP'),('rate-from','FromEUR','EUR'),('rate-to','ToGBP','GBP'),('rate-to','ToEUR','EUR')])
        metadata.extend(('financial.account.type.set',{'accountMemberId':account,'accountType':kind})
            for account,kind in [('Profit','FLOW'),('NciProfit','FLOW'),('OwnerProfit','FLOW'),('Rate','CURRENCYRATE')])
        metadata.extend(('financial.entity.currency.set',{'entityMemberId':entity,'currencyMemberId':currency})
            for entity,currency in [('Parent','EUR'),('Child','GBP'),('NoEntity','GBP')])
        metadata.append(('metadata.relationship.create',{'dimensionId':'entity','relationshipId':'profit-edge','parentMemberId':'Parent','childMemberId':'Child'}))
        for function,args in metadata:
            await _call(router,'execute_v2_metadata_program',{**scope,'program':_program(function,{**args,'expectedMetadataRevision':revision}),
                'idempotency_key':'compose-profit-meta-'+str(revision)})
            revision+=1
        for period,ordinal,start,end in [('Jan',1,'2026-01-01','2026-02-01'),('Feb',2,'2026-02-01','2026-03-01')]:
            await _call(router,'execute_v2_calendar_program',{**scope,'program':_program('metadata.calendar.period.set',{
                'yearId':'Y26','periodId':period,'ordinal':ordinal,'startsOn':start,'endsBefore':end,
                'expectedChangeId':'','expectedMetadataRevision':revision}),'idempotency_key':'compose-profit-calendar-'+period})
            revision+=1
        await _call(router,'execute_v2_metadata_program',{**scope,'program':_program('currency.settings.save',{
            'applicationCurrencyMemberId':'EUR','balanceRateAccountMemberId':'Rate','flowRateAccountMemberId':'Rate',
            'fromCurrencyDimensionId':'rate-from','toCurrencyDimensionId':'rate-to','entityNoneMemberId':'NoEntity',
            'entityCurrencyValueMemberId':'Local','ytdViewMemberId':'YTD','icpNoneMemberId':'NoICP','balanceMethod':'VAL','flowMethod':'PVA',
            'expectedMetadataRevision':revision,'expectedPolicyRevision':0}),'idempotency_key':'compose-profit-settings'})
        policy=1
        for period in ('Jan','Feb'):
            for account,value in [('POWN','80'),('PCON','100'),('Active','1')]:
                await _call(router,'execute_v2_ownership_program',{**scope,'program':_program('consolidation.ownership.value.set',{
                    'relationshipId':'profit-edge','scenarioId':'Actual','yearId':'Y26','periodId':period,'account':account,'op':'Set',
                    'value':{'type':'AmountLiteral','decimal':value},'expectedChangeId':'','expectedMetadataRevision':revision,
                    'expectedPolicyRevision':policy}),'idempotency_key':'compose-profit-own-'+period+'-'+account})
                policy+=1
        draft=(await _call(router,'create_v2_policy_draft',{**scope,'program':_program('consolidation.policy.draft.create',{
            'policyId':'profit-ytd-usgaap','version':1,'family':'US_GAAP','effectiveFrom':'2026-01-01','effectiveBefore':'2027-01-01',
            'requiredElections':[{'name':'periodNciAttribution','choices':['pro_rata_full_method','weighted_period_changes']},
                {'name':'negativeBasisTreatment','choices':['allow_signed_attribution','limit_to_opening_nci']}],
            'sourceRefs':['synthetic:packaged-profit-ytd-unverified'],'expectedPolicyRevision':policy}),
            'idempotency_key':'compose-profit-draft'}))['result']
        candidate=_program('consolidation.nci.period.measure.inspect',{'policyId':'profit-ytd-usgaap','effectiveOn':'2026-02-28',
            'selections':{'periodNciAttribution':'pro_rata_full_method','negativeBasisTreatment':'allow_signed_attribution'},
            'expectedPolicyRevision':draft['policyRevision'],'relationshipId':'profit-edge','scenarioId':'Actual','yearId':'Y26','periodId':'Feb',
            'method':'Full','controlConfirmed':True,'basisKind':'period_profit_ytd','basisEligibilityConfirmed':True,'basisAmount':'182','ownershipPercent':'80'})
        positive={'caseId':'profit','candidate':candidate,'expected':{'outcome':'Amounts','candidateNciShare':'36.4','candidateControllingShare':'145.6'},
            'sourceRefs':['synthetic:packaged-profit-captured-values']}
        loss=json.loads(json.dumps(positive));loss['caseId']='loss';loss['candidate']['arguments']['basisAmount']='-182'
        loss['expected'].update(candidateNciShare='-36.4',candidateControllingShare='-145.6')
        rejected=json.loads(json.dumps(positive));rejected['caseId']='unsupported';rejected['candidate']['arguments']['method']='Equity'
        rejected['expected']={'outcome':'Rejected','errorCode':'PERIOD_NCI_SCOPE_UNSUPPORTED'}
        bundle=(await _call(router,'record_v2_policy_period_nci_cases',{**scope,'program':_program('consolidation.policy.draft.period_nci.cases.record',{
            'cases':[positive,loss,rejected],'expectedPolicyRevision':draft['policyRevision'],'expectedCommitRevision':draft['committedRevision']}),
            'idempotency_key':'compose-profit-cases'}))['result']
    governed=await _period_governance_business(issuer,private,workspace_id,application_id,bundle,
        basis_kind='period_profit_ytd',account_member='Profit',effective_on='2026-02-28',time_basis='year_to_date')
    async with _client(5194,token) as router:
        counter=0
        async def publish(program):
            nonlocal counter
            counter+=1
            preview=await _call(router,'preview_v2_program',{**scope,'program':program})
            accepted=await _call(router,'submit_v2_program',{**scope,'program':program,'preview_token':preview['previewToken'],
                'idempotency_key':'compose-profit-job-'+str(counter)})
            await _published(router,scope,accepted['jobId'])
            if program['function']=='facts.numeric.batch':return accepted
            return (await _call(router,'read_v2_program',{**scope,'program':_program('facts.calculation.read',{'resultKey':program['arguments']['resultKey']})}))['result']
        base={'scenario':'Actual','year':'Y26','period':'Feb','entity':'Child','account':'Profit','value':'Local',
            'view':'YTD','icp':'NoICP','rate-from':'FromGBP','rate-to':'ToGBP'}
        def point(entity,period):return {**base,'entity':entity,'period':period}
        def rate(period):return {**point('NoEntity',period),'account':'Rate','rate-to':'ToEUR'}
        await publish(_program('facts.numeric.batch',{'mutations':[{'coordinate':members,'op':'set','value':{'type':'AmountLiteral','decimal':value},
            'expectedChangeId':''} for members,value in [(point('Child','Jan'),'100'),(point('Child','Feb'),'160'),
            (point('Parent','Jan'),'10'),(point('Parent','Feb'),'20'),(rate('Jan'),'1.1'),(rate('Feb'),'1.2')]]}))
        def pin(result):return {key:result[key] for key in ('resultKey','generationId','publishedRevision')}
        parent={**base,'entity':'Parent','value':'EURValue'}
        async def chain():
            child=await publish(_program('currency.translation.publish',{'coordinate':base,'fromCurrencyMemberId':'GBP','toCurrencyMemberId':'EUR',
                'rateKind':'flow','method':'PVA','targetValueMemberId':'EURValue','resultKey':'compose.profit.child.fx'}))
            own=await publish(_program('currency.translation.publish',{'coordinate':point('Parent','Feb'),'fromCurrencyMemberId':'EUR','toCurrencyMemberId':'EUR',
                'rateKind':'flow','method':'PVA','targetValueMemberId':'EURValue','resultKey':'compose.profit.parent.fx'}))
            full=await publish(_program('consolidation.full.translated.aggregate',{'parentMembers':parent,'targetCurrencyMemberId':'EUR',
                'scenarioId':'Actual','yearId':'Y26','periodId':'Feb','decisions':[{'relationshipId':'profit-edge','method':'Full','controlConfirmed':True,**pin(child)}],
                'parentTranslation':pin(own),'resultKey':'compose.profit.full'}))
            return child,full
        histories=[]
        async def split(full,expected):
            state=(await _call(router,'read_v2_program',{**scope,'program':_program('application.capabilities.read',{})}))['result']
            args={'definitionId':governed['basisDefinitionId'],'expectedDefinitionDigest':governed['basisDefinitionDigest'],
                'source':pin(full),'relationshipId':'profit-edge','parentMembers':parent,'expectedPolicyRevision':state['policyRevision'],
                'targetAccounts':{'nci':'NciProfit','controlling':'OwnerProfit'},'resultKey':'compose.profit.attribution'}
            result=await publish(_program('consolidation.nci.period.publish',args))
            assert {row['members']['account']:row['amount'] for row in result['rows']}==expected
            assert result['periodNciSourceStatus']['matchesAtRead']
            histories.append({'amounts':expected})
            return args
        child,full=await chain();assert child['rows'][0]['amount']=='182.00000000' and full['rows'][0]['amount']=='202.00000000'
        args=await split(full,{'NciProfit':'36.40000000','OwnerProfit':'145.60000000'})
        for values,expected_basis,expected in [([('Jan','101')],'181.90000000',{'NciProfit':'36.38000000','OwnerProfit':'145.52000000'}),
                ([('Jan','-100'),('Feb','-160')],'-182.00000000',{'NciProfit':'-36.40000000','OwnerProfit':'-145.60000000'}),
                ([('Jan','0'),('Feb','0')],'0.00000000',{'NciProfit':'0.00000000','OwnerProfit':'0.00000000'})]:
            source=(await _call(router,'read_v2_program',{**scope,'program':_program('facts.cube.scan',{'members':{'account':'Profit','entity':'Child'},'limit':10})}))['result']
            changes={row['members']['period']:row['changeId'] for row in source['rows']}
            await publish(_program('facts.numeric.batch',{'mutations':[{'coordinate':point('Child',period),'op':'set',
                'value':{'type':'AmountLiteral','decimal':value},'expectedChangeId':changes[period]} for period,value in values]}))
            old=(await _call(router,'read_v2_program',{**scope,'program':_program('facts.calculation.read',{'resultKey':'compose.profit.attribution'})}))['result']
            assert old['periodNciSourceStatus']['matchesAtRead'] is False
            child,full=await chain();assert child['rows'][0]['amount']==expected_basis
            args=await split(full,expected)
        await _call(router,'set_v2_application_access',{**scope,'program':_program('security.application.access.set',{
            'subjectId':'profit-ytd-reader','action':'grant','role':'Reader'}),'idempotency_key':'compose-profit-reader-grant'})
        return {'applicationId':application_id,'basisKind':'period_profit_ytd','policyFamily':'US_GAAP','governance':governed,
            'resultKey':'compose.profit.attribution','histories':histories,'currentProgramArguments':args,
            'positiveBasis':'182.00000000','priorCorrectionBasis':'181.90000000','negativeBasis':'-182.00000000','presentZero':True}


async def _profit_ytd_restart(issuer,private,workspace_id,result):
    scope={'workspace_id':workspace_id,'application_id':result['applicationId']}
    token=_token(private,issuer,'epm-disposable-mcp','profit-ytd-reader')
    async with _client(5194,token) as reader:
        current=(await _call(reader,'read_v2_program',{**scope,'program':_program('facts.calculation.read',{'resultKey':result['resultKey']})}))['result']
        assert current['periodNciSourceStatus']['matchesAtRead'] and current['inputRevisionStatus']['matchesAtRead']
        assert len(current['rows'])==2 and all(row['amount']=='0.00000000' for row in current['rows'])
        source=current['periodNciContext']['sourceEvidence'];assert [row['periodId'] for row in source['periodSources']]==['Jan','Feb']
        denied=await reader.call_tool('preview_v2_program',{**scope,'program':_program('consolidation.nci.period.publish',result['currentProgramArguments'])})
        assert denied.is_error and 'APPLICATION_GRANT_REQUIRED' in str(denied.content)
        result['readerRestartVerified']=True


async def _acquisition_journal_business(issuer,private,workspace_id,application_id,other_application_id):
    """Approved step variant -> operational facts -> packaged worker -> correction."""
    token=_token(private,issuer,'epm-disposable-mcp','operator')
    scope={'workspace_id':workspace_id,'application_id':application_id}
    async with _client(5194,token) as router:
        listed=await _call(router,'read_v2_program',{**scope,
            'program':_program('metadata.dimension.list',{})})
        revision=listed['result']['metadataRevision']
        metadata=[('metadata.dimension.create',{'dimensionId':role.lower(),'name':role,'modelRole':role})
            for role in ('Account','Currency','Value','View','ICP')]
        account_types={'NciAttribution':'BALANCE','OwnerAttribution':'BALANCE','NetAssets':'BALANCE','Goodwill':'ASSET','Investment':'ASSET','Gain':'REVENUE',
            'Consideration':'ASSET','PriorPercent':'FLOW','AdditionalPercent':'FLOW',
            'PriorCarry':'ASSET','PriorFair':'ASSET','PriorOCI':'BALANCE'}
        metadata.append(('metadata.member.create',{'dimensionId':'currency','memberId':'CU','name':'CU'}))
        for account,kind in account_types.items():
            metadata.extend((('metadata.member.create',{'dimensionId':'account','memberId':account,'name':account}),
                ('financial.account.type.set',{'accountMemberId':account,'accountType':kind})))
        for entity in ('Parent','Subsidiary'):
            metadata.append(('financial.entity.currency.set',{'entityMemberId':entity,'currencyMemberId':'CU'}))
        for axis in ('rate-from','rate-to'):
            metadata.append(('metadata.dimension.create',{'dimensionId':axis,'name':axis,'modelRole':'Custom'}))
        for axis,member,name in (('view','YTD','YTD'),('value','Local','Entity Currency'),
                ('value','EURValue','[EUR]'),('value','GBPValue','[GBP]'),('icp','ICPNone','None'),
                ('currency','EUR','EUR'),('currency','GBP','GBP'),
                ('rate-from','FromCU','CU'),('rate-from','FromEUR','EUR'),('rate-from','FromGBP','GBP'),
                ('rate-to','ToCU','CU'),('rate-to','ToEUR','EUR'),('rate-to','ToGBP','GBP'),
                ('entity','RateEntity','None'),('entity','FXParent','FXParent'),('entity','FXTop','FXTop'),
                ('account','Rate','FX Spot Rate')):
            metadata.append(('metadata.member.create',{'dimensionId':axis,'memberId':member,'name':name}))
        metadata.append(('financial.account.type.set',{'accountMemberId':'Rate','accountType':'CURRENCYRATE'}))
        for entity,currency in (('RateEntity','CU'),('FXParent','EUR'),('FXTop','GBP')):
            metadata.append(('financial.entity.currency.set',{'entityMemberId':entity,'currencyMemberId':currency}))
        for edge,parent,child in (('fx-upper','FXParent','Parent'),('fx-root','FXTop','FXParent')):
            metadata.append(('metadata.relationship.create',{'dimensionId':'entity','relationshipId':edge,
                'parentMemberId':parent,'childMemberId':child}))
        for month in range(1,6):
            metadata.append(('metadata.member.create',{'dimensionId':'period','memberId':'Pre'+str(month),'name':'Pre'+str(month)}))
        for function,args in metadata:
            await _call(router,'execute_v2_metadata_program',{**scope,'program':_program(function,
                {**args,'expectedMetadataRevision':revision}),'idempotency_key':f'compose-acq-meta-{revision}'})
            revision+=1
        for month in range(1,6):
            await _call(router,'execute_v2_calendar_program',{**scope,'program':_program('metadata.calendar.period.set',{
                'yearId':'Y26','periodId':'Pre'+str(month),'ordinal':month,
                'startsOn':f'2026-{month:02d}-01','endsBefore':f'2026-{month+1:02d}-01',
                'expectedChangeId':'','expectedMetadataRevision':revision}),
                'idempotency_key':'compose-acq-fx-calendar-'+str(month)})
            revision+=1
        policy=(await _call(router,'read_v2_program',{**scope,'program':_program('currency.settings.read',{})}))['result']['policyRevision']
        for edge in ('fx-upper','fx-root'):
            ownership=await _call(router,'execute_v2_ownership_program',{**scope,'program':_program('consolidation.ownership.value.set',{
                'relationshipId':edge,'scenarioId':'Actual','yearId':'Y26','periodId':'P1','account':'POWN','op':'Set',
                'value':{'type':'AmountLiteral','decimal':'100'},'expectedChangeId':'',
                'expectedMetadataRevision':revision,'expectedPolicyRevision':policy}),
                'idempotency_key':'compose-acq-fx-pown-'+edge})
            policy=ownership['result']['policyRevision']
        await _call(router,'execute_v2_metadata_program',{**scope,'program':_program('currency.settings.save',{
            'applicationCurrencyMemberId':'CU','balanceRateAccountMemberId':'Rate','flowRateAccountMemberId':'Rate',
            'fromCurrencyDimensionId':'rate-from','toCurrencyDimensionId':'rate-to','entityNoneMemberId':'RateEntity',
            'entityCurrencyValueMemberId':'Local','ytdViewMemberId':'YTD','icpNoneMemberId':'ICPNone',
            'balanceMethod':'VAL','flowMethod':'PVA','expectedMetadataRevision':revision,'expectedPolicyRevision':policy}),
            'idempotency_key':'compose-acq-fx-settings'})
        current_policy=(await _call(router,'read_v2_program',{**scope,
            'program':_program('currency.settings.read',{})}))['result']['policyRevision']
        period_draft=await _call(router,'create_v2_policy_draft',{**scope,
            'program':_program('consolidation.policy.draft.create',{
                'policyId':'compose-period-nci','version':1,'family':'IFRS',
                'effectiveFrom':'2026-01-01','effectiveBefore':'2027-01-01',
                'requiredElections':[
                    {'name':'periodNciAttribution','choices':['pro_rata_full_method','weighted_period_changes']},
                    {'name':'negativeBasisTreatment','choices':['allow_signed_attribution','limit_to_opening_nci']}],
                'sourceRefs':['synthetic:packaged-period-nci-candidate'],
                'expectedPolicyRevision':current_policy}),
            'idempotency_key':'compose-period-nci-draft'})
        candidate=(await _call(router,'read_v2_program',{**scope,
            'program':_period_nci_program(period_draft['result']['policyRevision'])}))['result']
        assert candidate['candidateNciShare']=='0.00000000'
        assert candidate['candidateControllingShare']=='100.00000000'
        assert candidate['reviewStatus']=='DraftUnreviewed'
        assert candidate['basisEligibility']=='CallerConfirmedUnverified'
        assert candidate['publicationSupported'] is False
        denied=await router.call_tool('read_v2_program',{**scope,
            'program':_period_nci_program(period_draft['result']['policyRevision'],'period_profit_ytd')})
        assert denied.is_error and 'PERIOD_NCI_POWN_UNAVAILABLE' in str(denied.content)
        base_case={'caseId':'snapshot','candidate':_period_nci_program(period_draft['result']['policyRevision']),
            'expected':{'outcome':'Amounts','candidateNciShare':'0','candidateControllingShare':'100'},
            'sourceRefs':['synthetic:period-nci-technical-case']}
        loss_case=json.loads(json.dumps(base_case));loss_case['caseId']='loss'
        loss_case['candidate']['arguments']['basisAmount']='-100'
        loss_case['expected']['candidateControllingShare']='-100'
        rejected_case=json.loads(json.dumps(base_case));rejected_case['caseId']='missing-prior-ownership'
        rejected_case['candidate']=_period_nci_program(period_draft['result']['policyRevision'],'period_profit_ytd')
        rejected_case['expected']={'outcome':'Rejected','errorCode':'PERIOD_NCI_POWN_UNAVAILABLE'}
        cases=[base_case,loss_case,rejected_case]
        evaluated=(await _call(router,'read_v2_program',{**scope,'program':_program(
            'consolidation.policy.draft.period_nci.cases.evaluate',{'cases':cases,
                'expectedPolicyRevision':period_draft['result']['policyRevision']})}))['result']
        assert evaluated['caseCount']==3 and evaluated['allMatched'] and evaluated['policyDomain']=='period_nci'
        assert evaluated['accountingApprovalSupported'] is False and evaluated['operationalBasisVerified'] is False
        case_program=_program('consolidation.policy.draft.period_nci.cases.record',{'cases':cases,
            'expectedPolicyRevision':period_draft['result']['policyRevision'],
            'expectedCommitRevision':period_draft['result']['committedRevision']})
        period_cases=await _call(router,'record_v2_policy_period_nci_cases',{**scope,'program':case_program,
            'idempotency_key':'compose-period-nci-technical-cases'})
        assert period_cases['result']['evaluation']['evaluationDigest']==evaluated['evaluationDigest']
        replay=await _call(router,'record_v2_policy_period_nci_cases',{**scope,'program':case_program,
            'idempotency_key':'compose-period-nci-technical-cases'})
        assert replay==period_cases
        wrong_domain=await router.call_tool('record_v2_policy_acquisition_cases',{**scope,
            'program':case_program,'idempotency_key':'compose-period-wrong-domain'})
        assert wrong_domain.is_error and 'POLICY_CASE_RECORD_PROGRAM_INVALID' in str(wrong_domain.content)
        wrong_read=await router.call_tool('read_v2_program',{**scope,'program':_program(
            'consolidation.policy.draft.acquisition.cases.read',{'operationId':'compose-period-nci-technical-cases'})})
        assert wrong_read.is_error and 'POLICY_CASE_RECORD_UNAVAILABLE' in str(wrong_read.content)
        period_governance=await _period_governance_business(issuer,private,workspace_id,application_id,period_cases['result'])
        def point(account,entity='Parent'):
            return {'scenario':'Actual','year':'Y26','period':'P1','entity':entity,'account':account,
                'view':'YTD','value':'Local','icp':'ICPNone','rate-from':'FromCU','rate-to':'ToCU'}
        source_accounts={'considerationTransferred':('Consideration','900'),
            'identifiableNetAssets':('NetAssets','-1000'),'priorInterestPercent':('PriorPercent','25'),
            'additionalInterestPercent':('AdditionalPercent','75'),
            'priorInterestCarryingAmount':('PriorCarry','258'),
            'priorInterestFairValue':('PriorFair','300'),'priorOciBalance':('PriorOCI','0')}
        raw=_program('facts.numeric.batch',{'mutations':[
            {'coordinate':point(account,'Subsidiary' if field=='identifiableNetAssets' else 'Parent'),
             'op':'set','value':{'type':'AmountLiteral','decimal':amount},'expectedChangeId':''}
            for field,(account,amount) in {**source_accounts,'bookInvestment':('Investment','1158')}.items()]})
        raw['arguments']['mutations'].extend({'coordinate':{**point('Rate','RateEntity'),'rate-from':source,'rate-to':target},
            'op':'set','value':{'type':'AmountLiteral','decimal':amount},'expectedChangeId':''}
            for source,target,amount in (('FromCU','ToEUR','1.2'),('FromEUR','ToGBP','1.5')))
        for month in range(1,6):
            for coordinate,amount in (({**point('Gain'),'period':'Pre'+str(month)},'0'),
                    ({**point('Rate','RateEntity'),'period':'Pre'+str(month),'rate-from':'FromCU','rate-to':'ToEUR'},'1.1')):
                raw['arguments']['mutations'].append({'coordinate':coordinate,'op':'set',
                    'value':{'type':'AmountLiteral','decimal':amount},'expectedChangeId':''})
        preview=await _call(router,'preview_v2_program',{**scope,'program':raw})
        job=await _call(router,'submit_v2_program',{**scope,'program':raw,
            'preview_token':preview['previewToken'],'idempotency_key':'compose-acq-operational-source'})
        await _published(router,scope,job['jobId'])
        facts=await _call(router,'read_v2_program',{**scope,
            'program':_program('facts.cube.scan',{'members':{},'limit':50})})
        changes={row['members']['account']:row['changeId'] for row in facts['result']['rows']}
        program=_program('consolidation.acquisition.journal.publish',{
            'acquisitionKey':'compose-operational-step-001','policyId':'ifrs-acquisition','policyVersion':1,
            'candidateFunction':'consolidation.acquisition.step.measure.inspect',
            'selections':{'nciAcquisitionMeasurement':'fair_value'},'effectiveOn':'2026-06-30',
            'activationId':'compose-policy-reactivate','relationshipId':'parent-subsidiary',
            'targetMembers':{key:value for key,value in point('Goodwill').items() if key!='account'},
            'currencyMemberId':'CU','sources':{field:{
                'members':point(account,'Subsidiary' if field=='identifiableNetAssets' else 'Parent'),
                'expectedChangeId':changes[account]} for field,(account,_) in source_accounts.items()},
            'accounts':{'netAssetsOffset':'NetAssets','goodwill':'Goodwill',
                'investmentOffset':'Investment','remeasurementGainOrLoss':'Gain'},
            'expectedInvestmentChangeId':changes['Investment'],'controlConfirmed':True,
            'priorControlConfirmed':False,'fairValueBasisConfirmed':True,
            'reason':'Packaged approved step-acquisition operational investment offset'})
        preview=await _call(router,'preview_v2_program',{**scope,'program':program})
        assert [line['signedAmount'] for line in preview['lines']]==[
            '1000.00000000','200.00000000','-1158.00000000','-42.00000000']
        job=await _call(router,'submit_v2_program',{**scope,'program':program,
            'preview_token':preview['previewToken'],'idempotency_key':'compose-acq-journal-post'})
        await _published(router,scope,job['jobId'])
        read=_program('consolidation.acquisition.journal.read',{'journalId':job['jobId']})
        posted=(await _call(router,'read_v2_program',{**scope,'program':read}))['result']
        assert posted['policyActivationCurrent'] and posted['rawSourceChangeIdsCurrent']
        async def aggregate(account,key,layer='raw_plus_acquisition_journal'):
            full_program=_program('consolidation.full.aggregate',{
                'parentMembers':point(account),'decisions':[{'relationshipId':'parent-subsidiary',
                    'method':'Full','controlConfirmed':True}],
                'scenarioId':'Actual','yearId':'Y26','periodId':'P1','includeParentSource':True,
                'sourceLayer':layer,'currencyAlignedConfirmed':True,'resultKey':key})
            proposed=await _call(router,'preview_v2_program',{**scope,'program':full_program})
            queued=await _call(router,'submit_v2_program',{**scope,'program':full_program,
                'preview_token':proposed['previewToken'],'idempotency_key':key})
            await _published(router,scope,queued['jobId'])
            return await _call(router,'read_v2_program',{**scope,
                'program':_program('facts.calculation.read',{'resultKey':key})})
        for account,expected in (('Goodwill','200.00000000'),('NetAssets','0.00000000'),
                ('Investment','0.00000000'),('Gain','-42.00000000')):
            combined=await aggregate(account,'compose.acq.full.'+account.lower())
            assert combined['result']['rows'][0]['amount']==expected
            assert combined['result']['aggregateContext']['sourceLayer']=='raw_plus_acquisition_journal'
        async def calculated(p):
            proposed=await _call(router,'preview_v2_program',{**scope,'program':p})
            queued=await _call(router,'submit_v2_program',{**scope,'program':p,'preview_token':proposed['previewToken'],
                'idempotency_key':p['arguments']['resultKey']})
            await _published(router,scope,queued['jobId'])
            return (await _call(router,'read_v2_program',{**scope,'program':_program('facts.calculation.read',{
                'resultKey':p['arguments']['resultKey']})}))['result']
        def pin(result):
            return {key:result[key] for key in ('resultKey','generationId','publishedRevision')}
        fx_results={}
        async def own_pva(key,layer,expected,current=False):
            result=await calculated(_program('currency.translation.publish',{
                'coordinate':point('Gain'),'sourceLayer':layer,'fromCurrencyMemberId':'CU','toCurrencyMemberId':'EUR',
                'rateKind':'flow','method':'PVA','targetValueMemberId':'EURValue','resultKey':key}))
            assert result['rows'][0]['amount']==expected
            periods=result['translationContext']['periods']
            assert len(periods)==6 and all(p['sourceAmount']=='0.00000000' for p in periods[:-1])
            assert periods[-1]['ownSource']['acquisitionLines']
            assert result['inputRevisionStatus']['matchesAtRead'] is True
            fx_results[key]={'amount':expected,'current':current}
        async def fx_chain(prefix,layer,lower,expected):
            source=point('Goodwill')
            for index,(entity,edge,from_currency,to_currency,amount) in enumerate((
                    ('FXParent','fx-upper','CU','EUR',expected[0]),('FXTop','fx-root','EUR','GBP',expected[1]))):
                bridge=await calculated(_program('currency.calculation.translation.publish',{
                    'sourceMembers':source,'sourceLayer':layer,'sourceBasis':'local_full' if index==0 else 'translated_full',
                    'fromCurrencyMemberId':from_currency,'toCurrencyMemberId':to_currency,
                    'rateKind':'balance','method':'VAL','targetValueMemberId':to_currency+'Value',
                    'periodPins':[{'periodId':'P1',**pin(lower)}],'resultKey':prefix+'.'+to_currency.lower()+'.fx'}))
                assert bridge['rows'][0]['amount']==amount
                assert bridge['publishedCalculationTranslationStatus']['matchesAtRead'] is True
                source={**point('Goodwill',entity),'value':to_currency+'Value'}
                lower=await calculated(_program('consolidation.full.translated.aggregate',{
                    'parentMembers':source,'targetCurrencyMemberId':to_currency,'scenarioId':'Actual','yearId':'Y26','periodId':'P1',
                    'decisions':[{'relationshipId':edge,'method':'Full','controlConfirmed':True,**pin(bridge)}],
                    'parentTranslation':None,'sourceLayer':layer,'resultKey':prefix+'.'+to_currency.lower()+'.full'}))
                assert lower['rows'][0]['amount']==amount
                assert lower['publishedTranslationStatus']['matchesAtRead'] is True
                for result in (bridge,lower): fx_results[result['resultKey']]={'amount':amount,'current':False}
        lower=(await _call(router,'read_v2_program',{**scope,'program':_program('facts.calculation.read',{
            'resultKey':'compose.acq.full.goodwill'})}))['result']
        await fx_chain('compose.acq.raw','raw_plus_acquisition_journal',lower,('240.00000000','360.00000000'))
        await own_pva('compose.acq.raw.pva','raw_plus_acquisition_journal','-50.40000000')
        revisions=(await _call(router,'read_v2_program',{**scope,'program':read}))['result']['revisionVector']
        await _call(router,'execute_v2_journal_program',{**scope,'program':_program('consolidation.journal.post',{
            'reason':'Packaged balanced manual adjustment before acquisition-aware FX',
            'lines':[{'members':point(account),'amount':{'type':'AmountLiteral','decimal':amount},'sourceRef':'compose-manual-fx'}
                for account,amount in (('Goodwill','5'),('Gain','-5'))],
            'expectedMetadataRevision':revisions['metadata_revision'],'expectedDataRevision':revisions['data_revision'],
            'expectedPolicyRevision':revisions['policy_revision']}),'idempotency_key':'compose-acq-manual-fx'})
        layer='raw_plus_manual_journal_plus_acquisition_journal'
        lower=(await aggregate('Goodwill','compose.acq.manual.local',layer))['result']
        assert lower['rows'][0]['amount']=='205.00000000'
        await fx_chain('compose.acq.manual',layer,lower,('246.00000000','369.00000000'))
        await own_pva('compose.acq.manual.pva',layer,'-56.40000000')
        # A parent-only manual journal has no raw cell. Its explicit own FX
        # generation must be pinned into Full, not silently omitted.
        revisions=(await _call(router,'read_v2_program',{**scope,'program':read}))['result']['revisionVector']
        await _call(router,'execute_v2_journal_program',{**scope,'program':_program('consolidation.journal.post',{
            'reason':'Own-parent manual source without raw data',
            'lines':[{'members':point(account,'FXParent'),'amount':{'type':'AmountLiteral','decimal':amount},'sourceRef':'compose-own-parent'}
                for account,amount in (('Goodwill','5'),('Gain','-5'))],
            'expectedMetadataRevision':revisions['metadata_revision'],'expectedDataRevision':revisions['data_revision'],
            'expectedPolicyRevision':revisions['policy_revision']}),'idempotency_key':'compose-acq-own-parent-journal'})
        lower=(await aggregate('Goodwill','compose.acq.own.local',layer))['result']
        child_fx=await calculated(_program('currency.calculation.translation.publish',{
            'sourceMembers':point('Goodwill'),'sourceLayer':layer,'sourceBasis':'local_full',
            'fromCurrencyMemberId':'CU','toCurrencyMemberId':'EUR','rateKind':'balance','method':'VAL',
            'targetValueMemberId':'EURValue','periodPins':[{'periodId':'P1',**pin(lower)}],'resultKey':'compose.acq.own.child.fx'}))
        own_fx=await calculated(_program('currency.translation.publish',{
            'coordinate':point('Goodwill','FXParent'),'sourceLayer':layer,'fromCurrencyMemberId':'EUR','toCurrencyMemberId':'EUR',
            'rateKind':'balance','method':'VAL','targetValueMemberId':'EURValue','resultKey':'compose.acq.own.parent.fx'}))
        assert own_fx['rows'][0]['amount']=='5.00000000'
        assert own_fx['translationContext']['periods'][0]['ownSource']['rawAmount'] is None
        parent_pov={**point('Goodwill','FXParent'),'value':'EURValue'}
        complete=await calculated(_program('consolidation.full.translated.aggregate',{
            'parentMembers':parent_pov,'targetCurrencyMemberId':'EUR','scenarioId':'Actual','yearId':'Y26','periodId':'P1',
            'decisions':[{'relationshipId':'fx-upper','method':'Full','controlConfirmed':True,**pin(child_fx)}],
            'parentTranslation':pin(own_fx),'sourceLayer':layer,'ownSourcePolicy':'explicit_layered_fx_v1',
            'resultKey':'compose.acq.own.parent.full'}))
        assert complete['rows'][0]['amount']=='251.00000000'
        assert complete['publishedTranslationStatus']['matchesAtRead'] is True
        gbp=await calculated(_program('currency.calculation.translation.publish',{
            'sourceMembers':parent_pov,'sourceLayer':layer,'sourceBasis':'translated_full','fromCurrencyMemberId':'EUR',
            'toCurrencyMemberId':'GBP','rateKind':'balance','method':'VAL','targetValueMemberId':'GBPValue',
            'periodPins':[{'periodId':'P1',**pin(complete)}],'resultKey':'compose.acq.own.gbp.fx'}))
        assert gbp['rows'][0]['amount']=='376.50000000'
        assert gbp['publishedCalculationTranslationStatus']['matchesAtRead'] is True
        for result,amount in ((child_fx,'246.00000000'),(own_fx,'5.00000000'),(complete,'251.00000000'),(gbp,'376.50000000')):
            fx_results[result['resultKey']]={'amount':amount,'current':False}
        denied=await router.call_tool('read_v2_program',{'workspace_id':workspace_id,
            'application_id':other_application_id,'program':read})
        assert denied.is_error and 'ACQUISITION_JOURNAL_UNAVAILABLE' in str(denied.content)
        await _call(router,'set_v2_application_access',{**scope,'program':_program(
            'security.application.access.set',{'subjectId':'acquisition-reader','action':'grant','role':'Reader'}),
            'idempotency_key':'compose-acq-reader-grant'})
        revisions=(await _call(router,'read_v2_program',{**scope,'program':read}))['result']['revisionVector']
        reverse=_program('consolidation.acquisition.journal.reverse',{'journalId':job['jobId'],
            'reason':'Exact packaged correction of the step-acquisition offset',
            'expectedMetadataRevision':revisions['metadata_revision'],
            'expectedDataRevision':revisions['data_revision'],'expectedPolicyRevision':revisions['policy_revision']})
        async with _client(5194,_token(private,issuer,'epm-disposable-mcp','acquisition-reader')) as reader:
            catalog=await _call(reader,'list_v2_functions',scope)
            assert 'consolidation.acquisition.journal.read' in catalog['functions']
            assert 'consolidation.acquisition.journal.publish' not in catalog['functions']
            observed=await _call(reader,'read_v2_program',{**scope,'program':read})
            assert observed['result']['journalId']==job['jobId']
            forbidden=await reader.call_tool('execute_v2_journal_program',{
                **scope,'program':reverse,'idempotency_key':'compose-acq-reader-reverse-denied'})
            assert forbidden.is_error and 'APPLICATION_GRANT_REQUIRED' in str(forbidden.content)
        # Disabling new consolidation work must preserve exact correction.
        disable=_program('application.capabilities.configure',{'enabledCapabilities':[],
            'expectedCapabilityRevision':0,'reason':'Correct historical acquisition while specialization is disabled'})
        proposed=await _call(router,'preview_v2_program',{**scope,'program':disable})
        disabled=await _call(router,'submit_v2_program',{**scope,'program':disable,
            'preview_token':proposed['previewToken'],'idempotency_key':'compose-acq-capability-disable'})
        hidden=await _call(router,'list_v2_functions',scope)
        assert 'consolidation.acquisition.journal.publish' not in hidden['functions']
        assert 'consolidation.acquisition.journal.reverse' in hidden['functions']
        denied=await router.call_tool('read_v2_program',{**scope,
            'program':_period_nci_program(disabled['policyRevision'])})
        assert denied.is_error and 'APPLICATION_CAPABILITY_DISABLED' in str(denied.content)
        reverse['arguments']['expectedPolicyRevision']=disabled['policyRevision']
        correction=await _call(router,'execute_v2_journal_program',{
            **scope,'program':reverse,'idempotency_key':'compose-acq-journal-reverse'})
        assert correction['result']['reversalOf']==job['jobId']
        replay=await _call(router,'execute_v2_journal_program',{
            **scope,'program':reverse,'idempotency_key':'compose-acq-journal-reverse'})
        assert replay==correction
        enable=_program('application.capabilities.configure',{'enabledCapabilities':['financial_consolidation'],
            'expectedCapabilityRevision':1,'reason':'Resume explicit financial calculations after exact correction'})
        proposed=await _call(router,'preview_v2_program',{**scope,'program':enable})
        enabled=await _call(router,'submit_v2_program',{**scope,'program':enable,
            'preview_token':proposed['previewToken'],'idempotency_key':'compose-acq-capability-enable'})
        assert enabled['capabilityRevision']==2
        after_full=await aggregate('Goodwill','compose.acq.full.corrected.goodwill')
        assert after_full['result']['rows'][0]['amount']=='0.00000000'
        assert after_full['result']['inputRevisionStatus']['matchesAtRead'] is True
        await fx_chain('compose.acq.corrected','raw_plus_acquisition_journal',after_full['result'],('0.00000000','0.00000000'))
        await own_pva('compose.acq.corrected.pva','raw_plus_manual_journal_plus_acquisition_journal','-6.00000000',True)
        for key in fx_results:
            if key.startswith('compose.acq.corrected.'): fx_results[key]['current']=True
        balance_args={'members':point('Goodwill'),'currencyDimensionId':'currency','currencyMemberId':'CU'}
        for snapshot,expected in ((posted['committedRevision'],'200.00000000'),(None,'0.00000000')):
            args=balance_args if snapshot is None else {**balance_args,'snapshotRevision':snapshot}
            actual=await _call(router,'read_v2_program',{**scope,
                'program':_program('consolidation.acquisition.journal.balance.read',args)})
            assert actual['result']['adjustmentAmount']==expected
        # Validate an actual negative basis from a current published Full
        # contribution after the prior acquisition's exact correction.
        netassets=(await aggregate('NetAssets','compose.period.basis.local'))['result']
        translated=await calculated(_program('currency.calculation.translation.publish',{
            'sourceMembers':point('NetAssets'),'sourceLayer':'raw_plus_acquisition_journal','sourceBasis':'local_full',
            'fromCurrencyMemberId':'CU','toCurrencyMemberId':'EUR','rateKind':'balance','method':'VAL',
            'targetValueMemberId':'EURValue','periodPins':[{'periodId':'P1',**pin(netassets)}],
            'resultKey':'compose.period.basis.fx'}))
        basis_parent={**point('NetAssets','FXParent'),'value':'EURValue'}
        basis_full=await calculated(_program('consolidation.full.translated.aggregate',{
            'parentMembers':basis_parent,'targetCurrencyMemberId':'EUR','scenarioId':'Actual','yearId':'Y26','periodId':'P1',
            'decisions':[{'relationshipId':'fx-upper','method':'Full','controlConfirmed':True,**pin(translated)}],
            'parentTranslation':None,'sourceLayer':'raw_plus_acquisition_journal','resultKey':'compose.period.basis.full'}))
        assert basis_full['rows'][0]['amount']=='-1200.00000000'
        state=(await _call(router,'read_v2_program',{**scope,'program':_program('application.capabilities.read',{})}))['result']
        source_args={'definitionId':period_governance['basisDefinitionId'],
            'expectedDefinitionDigest':period_governance['basisDefinitionDigest'],'source':pin(basis_full),
            'relationshipId':'fx-upper','parentMembers':basis_parent,'expectedPolicyRevision':state['policyRevision']}
        basis=(await _call(router,'read_v2_program',{**scope,'program':_program('consolidation.nci.period.source.inspect',source_args)}))['result']
        assert basis['basisAmount']=='-1200.00000000' and basis['candidateNciShare']=='0.00000000'
        assert basis['candidateControllingShare']=='-1200.00000000' and basis['operationalSourceValidated']
        assert basis['publicationSupported'] is False and basis['independentAccountingCertification'] is False
        period_governance['sourceInspectionArguments']=source_args
        period_governance['validatedBasisAmount']=basis['basisAmount']
        period_governance['operationalSourceValidated']=True
        attribution_program=_program('consolidation.nci.period.publish',{**source_args,
            'targetAccounts':{'nci':'NciAttribution','controlling':'OwnerAttribution'},'resultKey':'compose.period.attribution'})
        proposed=await _call(router,'preview_v2_program',{**scope,'program':attribution_program})
        assert {row['role']:row['amount'] for row in proposed['rows']}=={'nci':'0.00000000','controlling':'-1200.00000000'}
        accepted=await _call(router,'submit_v2_program',{**scope,'program':attribution_program,'preview_token':proposed['previewToken'],
            'idempotency_key':'compose-period-attribution-first'})
        replay=await _call(router,'submit_v2_program',{**scope,'program':attribution_program,'preview_token':proposed['previewToken'],
            'idempotency_key':'compose-period-attribution-first'})
        assert replay['jobId']==accepted['jobId']
        await _published(router,scope,accepted['jobId'])
        first=(await _call(router,'read_v2_program',{**scope,'program':_program('facts.calculation.read',{'resultKey':'compose.period.attribution'})}))['result']
        assert {row['members']['account']:row['amount'] for row in first['rows']}=={'NciAttribution':'0.00000000','OwnerAttribution':'-1200.00000000'}
        assert first['periodNciSourceStatus']['matchesAtRead']
        withdrawal=_program('consolidation.nci.period.withdraw',{'resultKey':'compose.period.attribution',
            'resultStateToken':first['resultStateToken'],
            'reason':'Exact signed withdrawal of the current attribution split'})
        proposed=await _call(router,'preview_v2_program',{**scope,'program':withdrawal})
        accepted=await _call(router,'submit_v2_program',{**scope,'program':withdrawal,'preview_token':proposed['previewToken'],
            'idempotency_key':'compose-period-attribution-withdraw'})
        await _published(router,scope,accepted['jobId'])
        tombstone=(await _call(router,'read_v2_program',{**scope,'program':_program('facts.calculation.read',{'resultKey':'compose.period.attribution'})}))['result']
        assert tombstone['rows']==[] and tombstone['periodNciContext']['status']=='Withdrawn'
        proposed=await _call(router,'preview_v2_program',{**scope,'program':attribution_program})
        accepted=await _call(router,'submit_v2_program',{**scope,'program':attribution_program,'preview_token':proposed['previewToken'],
            'idempotency_key':'compose-period-attribution-republish'})
        await _published(router,scope,accepted['jobId'])
        final=(await _call(router,'read_v2_program',{**scope,'program':_program('facts.calculation.read',{'resultKey':'compose.period.attribution'})}))['result']
        assert final['periodNciSourceStatus']['matchesAtRead'] and len(final['rows'])==2
        period_governance['attribution']={'resultKey':'compose.period.attribution',
            'currentResultStateToken':final['resultStateToken'],
            'nci':'0.00000000','controlling':'-1200.00000000',
            'presentZeroVerified':True}
        return {'applicationId':application_id,'journalId':job['jobId'],
            'reversalId':correction['result']['journalId'],'goodwill':'200.00000000',
            'remeasurementGain':'42.00000000','postedRevision':posted['committedRevision'],
            'goodwillMembers':point('Goodwill'),'fxResults':fx_results,'exactCorrectionWhileDisabled':True,
            'periodNciCases':{'caseCount':3,'allMatched':True,'policyDomain':'period_nci','accountingApprovalSupported':False},
            'periodNciGovernance':period_governance,
            'periodNciCandidate':{'basisKind':'net_assets_at_period_end',
                'nci':'0.00000000','controlling':'100.00000000',
                'basisEligibility':'CallerConfirmedUnverified','publicationSupported':False,
                'incompleteYtdRejected':True}}


async def _acquisition_journal_restart(issuer,private,workspace_id,result):
    scope={'workspace_id':workspace_id,'application_id':result['applicationId']}
    async with _client(5194,_token(private,issuer,'epm-disposable-mcp','acquisition-reader')) as reader:
        history=await _call(reader,'read_v2_program',{**scope,'program':_program(
            'consolidation.acquisition.journal.read',{'journalId':result['journalId']})})
        assert history['result']['status']=='Reversed'
        assert history['result']['reversedBy']==result['reversalId']
        assert history['result']['rawSourceChangeIdsCurrent'] is True
        assert history['result']['policyActivationCurrent'] is True
        historical=await _call(reader,'read_v2_program',{**scope,'program':_program(
            'consolidation.acquisition.journal.balance.read',{'members':{
                **result['goodwillMembers']},
                'currencyDimensionId':'currency','currencyMemberId':'CU','snapshotRevision':result['postedRevision']})})
        assert historical['result']['adjustmentAmount']=='200.00000000'
        for key,expected,current in (('compose.acq.full.goodwill','200.00000000',False),
                ('compose.acq.full.corrected.goodwill','0.00000000',True)):
            full=await _call(reader,'read_v2_program',{**scope,
                'program':_program('facts.calculation.read',{'resultKey':key})})
            assert full['result']['rows'][0]['amount']==expected
            assert full['result']['inputRevisionStatus']['matchesAtRead'] is current
        period_cases=(await _call(reader,'read_v2_program',{**scope,'program':_program(
            'consolidation.policy.draft.period_nci.cases.read',{'operationId':'compose-period-nci-technical-cases'})}))['result']
        assert period_cases['policyDomain']=='period_nci' and period_cases['evaluation']['caseCount']==3
        assert period_cases['evaluation']['allMatched'] and period_cases['publicationSupported'] is False
        assert period_cases['reviewStatus']=='TechnicalUnreviewed'
        result['periodNciCases']['readerRestartVerified']=True
        REVIEW_READ='consolidation.policy.draft.period_nci.cases.review.read'
        APPROVAL_READ='consolidation.policy.period_nci.approval.read'
        ACTIVATION_READ='consolidation.policy.period_nci.activation.read'
        CURRENT='consolidation.policy.period_nci.activation.current.read'
        RESOLVE='consolidation.policy.period_nci.activation.resolve'
        governance=result['periodNciGovernance']
        for function,operation_id in ((REVIEW_READ,governance['reviewId']),(APPROVAL_READ,governance['approvalId']),
                (ACTIVATION_READ,governance['activationId'])):
            event=(await _call(reader,'read_v2_program',{**scope,'program':_program(function,{'operationId':operation_id})}))['result']
            assert event['policyDomain']=='period_nci' and event['operationalPublicationSupported'] is False
        current=(await _call(reader,'read_v2_program',{**scope,'program':_program(CURRENT,{'variantKey':governance['variantKey']})}))['result']
        assert current['event']['operationId']==governance['activationId'] and current['capabilityEnabled']
        resolved=(await _call(reader,'read_v2_program',{**scope,'program':_program(RESOLVE,{'variantKey':governance['variantKey'],
            'effectiveOn':'2026-06-30','expectedPolicyRevision':current['policyRevision']})}))['result']
        assert resolved['policyBinding']['basisKind']=='net_assets_at_period_end' and resolved['operationalPublicationSupported'] is False
        governance['readerRestartVerified']=True
        definition=(await _call(reader,'read_v2_program',{**scope,'program':_program('consolidation.nci.period.basis.read',{
            'definitionId':governance['basisDefinitionId']})}))['result']
        assert definition['definition']['definitionDigest']==governance['basisDefinitionDigest'] and definition['revocation'] is None
        validated=(await _call(reader,'read_v2_program',{**scope,'program':_program('consolidation.nci.period.source.inspect',
            governance['sourceInspectionArguments'])}))['result']
        assert validated['basisAmount']=='-1200.00000000' and validated['operationalSourceValidated']
        assert validated['publicationSupported'] is False
        governance['sourceRestartVerified']=True
        attribution=governance['attribution']
        live=(await _call(reader,'read_v2_program',{**scope,'program':_program('facts.calculation.read',{'resultKey':attribution['resultKey']})}))['result']
        assert live['resultStateToken']==attribution['currentResultStateToken']
        assert live['periodNciSourceStatus']['matchesAtRead'] and live['inputRevisionStatus']['matchesAtRead']
        assert {row['members']['account']:row['amount'] for row in live['rows']}=={'NciAttribution':'0.00000000','OwnerAttribution':'-1200.00000000'}
        scanned=(await _call(reader,'read_v2_program',{**scope,'program':_program('facts.calculation.scan',{
            'resultKey':attribution['resultKey'],'limit':1})}))['result']
        assert scanned['hasMore'] and scanned['periodNciSourceStatus']['matchesAtRead']
        denied=await reader.call_tool('preview_v2_program',{**scope,'program':_program('consolidation.nci.period.withdraw',{
            'resultKey':attribution['resultKey'],
            'resultStateToken':live['resultStateToken'],
            'reason':'Reader must not withdraw accounting results'})})
        assert denied.is_error and 'APPLICATION_GRANT_REQUIRED' in str(denied.content)
        attribution['readerRestartVerified']=True
        # A fresh Reader can inspect the candidate after process restart, but
        # the six-period YTD variant still cannot invent missing prior POWN.
        settings=(await _call(reader,'read_v2_program',{**scope,
            'program':_program('currency.settings.read',{})}))['result']
        candidate=(await _call(reader,'read_v2_program',{**scope,
            'program':_period_nci_program(settings['policyRevision'])}))['result']
        assert candidate['candidateNciShare']=='0.00000000'
        assert candidate['candidateControllingShare']=='100.00000000'
        assert candidate['publicationSupported'] is False
        assert candidate['basisEligibility']=='CallerConfirmedUnverified'
        unchanged=(await _call(reader,'read_v2_program',{**scope,
            'program':_program('currency.settings.read',{})}))['result']
        assert unchanged['policyRevision']==settings['policyRevision']
        denied=await reader.call_tool('read_v2_program',{**scope,
            'program':_period_nci_program(settings['policyRevision'],'period_profit_ytd')})
        assert denied.is_error and 'PERIOD_NCI_POWN_UNAVAILABLE' in str(denied.content)
        for key,expected in result['fxResults'].items():
            readback=(await _call(reader,'read_v2_program',{**scope,'program':_program('facts.calculation.read',{'resultKey':key})}))['result']
            assert readback['rows'][0]['amount']==expected['amount']
            assert readback['inputRevisionStatus']['matchesAtRead'] is expected['current']
            if readback['function']!='currency.translation.publish':
                status='publishedCalculationTranslationStatus' if key.endswith('.fx') else 'publishedTranslationStatus'
                assert readback[status]['matchesAtRead'] is expected['current']


async def _capability_business(issuer,private,workspace_id,planning_application_id):
    """Real signed default-core app, opt-in, disable, retained audit/history."""
    token=_token(private,issuer,'epm-disposable-mcp','operator')
    application_id='signed-capability-'+secrets.token_hex(4)
    async with _client(5192,token) as lifecycle:
        created=await _call(lifecycle,'execute_v2_workspace_program',{
            'program':_program('workspace.application.create',{'applicationId':application_id,
                'name':'Disposable capability boundary','kind':'blank'}),
            'idempotency_key':'compose-capability-create'})
        assert created['enabledCapabilities']==[]
    scope={'workspace_id':workspace_id,'application_id':application_id}
    async with _client(5194,token) as router:
        catalog=await _call(router,'list_v2_functions',scope)
        assert catalog['enabledCapabilities']==[] and catalog['capabilityRevision']==0
        planning_before=(await _call(router,'read_v2_program',{'workspace_id':workspace_id,
            'application_id':planning_application_id,'program':_program('application.capabilities.read',{})}))['result']
        assert 'consolidation.policy.draft.create' not in catalog['functions']
        assert 'currency.translation.publish' in catalog['functions']
        draft=_program('consolidation.policy.draft.create',{'policyId':'capability-policy','version':1,
            'family':'CUSTOM','effectiveFrom':'2026-01-01','effectiveBefore':'2027-01-01',
            'requiredElections':[],'sourceRefs':['synthetic:capability-boundary'],'expectedPolicyRevision':0})
        denied=await router.call_tool('create_v2_policy_draft',{**scope,'program':draft,'idempotency_key':'compose-capability-denied'})
        assert denied.is_error and 'APPLICATION_CAPABILITY_DISABLED' in str(denied.content)
        async def configure(enabled,revision,key):
            program=_program('application.capabilities.configure',{'enabledCapabilities':enabled,
                'expectedCapabilityRevision':revision,'reason':'Packaged optional-consolidation qualification'})
            preview=await _call(router,'preview_v2_program',{**scope,'program':program})
            changed=await _call(router,'submit_v2_program',{**scope,'program':program,
                'preview_token':preview['previewToken'],'idempotency_key':key})
            return program,changed
        _,enabled=await configure(['financial_consolidation'],0,'compose-capability-enable')
        assert enabled['capabilityRevision']==1 and enabled['policyRevision']==1
        catalog=await _call(router,'list_v2_functions',scope)
        assert 'consolidation.policy.draft.create' in catalog['functions']
        draft['arguments']['expectedPolicyRevision']=1
        recorded=await _call(router,'create_v2_policy_draft',{**scope,'program':draft,'idempotency_key':'compose-capability-draft'})
        assert recorded['result']['policyRevision']==2
        disable,disabled=await configure([],1,'compose-capability-disable')
        assert disabled['capabilityRevision']==2 and disabled['policyRevision']==3
        replay=await _call(router,'submit_v2_program',{**scope,'program':disable,
            'preview_token':'expired-retry','idempotency_key':'compose-capability-disable'})
        assert replay==disabled
        retained=(await _call(router,'read_v2_program',{**scope,'program':_program(
            'consolidation.policy.draft.effective.read',{'policyId':'capability-policy','effectiveOn':'2026-06-30'})}))['result']
        assert retained['defined'] and retained['status']=='Draft'
        history=(await _call(router,'read_v2_program',{**scope,'program':_program('application.capabilities.history.read',{'limit':1})}))['result']
        assert history['hasMore'] and history['rows'][0]['operationId']=='compose-capability-enable'
        second=(await _call(router,'read_v2_program',{**scope,'program':_program('application.capabilities.history.read',{
            'afterRevision':history['nextAfterRevision'],'limit':1})}))['result']
        assert not second['hasMore'] and second['rows'][0]['operationId']=='compose-capability-disable'
        assert second['rows'][0]['before']['enabledCapabilities']==['financial_consolidation']
        other=(await _call(router,'read_v2_program',{'workspace_id':workspace_id,'application_id':planning_application_id,
            'program':_program('application.capabilities.read',{})}))['result']
        assert other==planning_before and other['enabledCapabilities']==[] and other['capabilityRevision']==0
        await _call(router,'set_v2_application_access',{**scope,'program':_program('security.application.access.set',{
            'subjectId':'capability-reader','action':'grant','role':'Reader'}),'idempotency_key':'compose-capability-reader'})
    return {'applicationId':application_id,'enabledCapabilities':[],'capabilityRevision':2,'policyRevision':3,
        'historyReceipts':2,'defaultCoreVerified':True,'disabledExecutionRejected':True,
        'independentPlanningUnchanged':True,'configurationReplayVerified':True}


async def _capability_restart(issuer,private,workspace_id,result):
    scope={'workspace_id':workspace_id,'application_id':result['applicationId']}
    async with _client(5194,_token(private,issuer,'epm-disposable-mcp','capability-reader')) as reader:
        current=(await _call(reader,'read_v2_program',{**scope,'program':_program('application.capabilities.read',{})}))['result']
        assert current['enabledCapabilities']==[] and current['capabilityRevision']==2 and current['policyRevision']==3
        catalog=await _call(reader,'list_v2_functions',scope)
        assert 'application.capabilities.configure' not in catalog['functions']
        assert 'consolidation.nci.period.measure.inspect' not in catalog['functions']
        assert 'consolidation.policy.draft.effective.read' in catalog['functions']
        denied=await reader.call_tool('read_v2_program',{**scope,'program':_period_nci_program(3)})
        assert denied.is_error and 'APPLICATION_CAPABILITY_DISABLED' in str(denied.content)
        history=(await _call(reader,'read_v2_program',{**scope,'program':_program('application.capabilities.history.read',{})}))['result']
        assert [row['operationId'] for row in history['rows']]==['compose-capability-enable','compose-capability-disable']
        retained=(await _call(reader,'read_v2_program',{**scope,'program':_program(
            'consolidation.policy.draft.effective.read',{'policyId':'capability-policy','effectiveOn':'2026-06-30'})}))['result']
        assert retained['defined'] and retained['status']=='Draft'
    result['readerRestartVerified']=True


async def _policy_case_review_business(issuer: str,
                                       private: rsa.RSAPrivateKey,
                                       workspace_id: str) -> dict:
    """Qualify signed, distinct-subject case review in a disposable app."""
    operator = _token(private, issuer, 'epm-disposable-mcp', 'operator')
    application_id = 'signed-policy-' + secrets.token_hex(4)
    async with _client(5192, operator) as lifecycle:
        created = await _call(lifecycle, 'execute_v2_workspace_program', {
            'program': _program('workspace.application.create', {
                'applicationId': application_id,
                'name': 'Disposable policy review qualification',
                'kind': 'blank','enabledCapabilities':['financial_consolidation']}),
            'idempotency_key': 'compose-policy-application-create'})
        assert created['applicationId'] == application_id
    scope = {'workspace_id': workspace_id,
             'application_id': application_id}
    async with _client(5194, operator) as router:
        catalog = await _call(router, 'list_v2_functions', scope)
        for function in (
                'consolidation.policy.draft.acquisition.cases.record',
                'consolidation.policy.draft.acquisition.cases.review.record',
                'consolidation.policy.draft.acquisition.cases.review.read',
                'consolidation.policy.draft.acquisition.cases.evidence.inspect',
                'consolidation.policy.source.artifact.capture',
                'consolidation.policy.source.artifact.content.read'):
            assert function in catalog['functions']
        revision = 0
        metadata = [("metadata.dimension.create", {
            'dimensionId': role.lower(), 'name': role, 'modelRole': role})
            for role in ('Scenario', 'Year', 'Period', 'Entity')]
        metadata.extend(('metadata.member.create', {
            'dimensionId': axis, 'memberId': member, 'name': member})
            for axis, member in (('scenario', 'Actual'), ('year', 'Y26'),
                ('period', 'P1'), ('entity', 'Parent'),
                ('entity', 'Subsidiary')))
        metadata.append(('metadata.relationship.create', {
            'dimensionId': 'entity',
            'relationshipId': 'parent-subsidiary',
            'parentMemberId': 'Parent', 'childMemberId': 'Subsidiary'}))
        for function, arguments in metadata:
            await _call(router, 'execute_v2_metadata_program', {
                **scope, 'program': _program(function, {
                    **arguments, 'expectedMetadataRevision': revision}),
                'idempotency_key': f'compose-policy-metadata-{revision}'})
            revision += 1
        await _call(router, 'execute_v2_calendar_program', {
            **scope, 'program': _program('metadata.calendar.period.set', {
                'yearId': 'Y26', 'periodId': 'P1', 'ordinal': 6,
                'startsOn': '2026-06-01', 'endsBefore': '2026-07-01',
                'expectedChangeId': '',
                'expectedMetadataRevision': revision}),
            'idempotency_key': 'compose-policy-calendar'})
        revision += 1
        await _call(router, 'execute_v2_ownership_program', {
            **scope, 'program': _program('consolidation.ownership.value.set', {
                'relationshipId': 'parent-subsidiary',
                'scenarioId': 'Actual', 'yearId': 'Y26', 'periodId': 'P1',
                'account': 'POWN', 'op': 'Set',
                'value': {'type': 'AmountLiteral', 'decimal': '80'},
                'expectedChangeId': '',
                'expectedMetadataRevision': revision,
                'expectedPolicyRevision': 0}),
            'idempotency_key': 'compose-policy-ownership'})
        await _call(router, 'create_v2_policy_draft', {
            **scope, 'program': _program('consolidation.policy.draft.create', {
                'policyId': 'ifrs-acquisition', 'version': 1,
                'family': 'IFRS', 'effectiveFrom': '2026-01-01',
                'effectiveBefore': '2027-01-01',
                'requiredElections': [{
                    'name': 'nciAcquisitionMeasurement',
                    'choices': ['fair_value', 'proportionate_share']}],
                'sourceRefs': ['synthetic:compose-review-source'],
                'expectedPolicyRevision': 1}),
            'idempotency_key': 'compose-policy-draft'})
        candidate = _program('consolidation.acquisition.nci.measure.inspect', {
            'policyId': 'ifrs-acquisition', 'effectiveOn': '2026-06-30',
            'selections': {'nciAcquisitionMeasurement':
                           'proportionate_share'},
            'expectedPolicyRevision': 2,
            'acquisitionType': 'single_step',
            'nciInstrumentClass':
                'present_ownership_proportionate_liquidation',
            'controlConfirmed': True,
            'relationshipId': 'parent-subsidiary',
            'scenarioId': 'Actual', 'yearId': 'Y26', 'periodId': 'P1',
            'ownershipPercent': '80.00000000',
            'considerationTransferred': '350.00000000',
            'identifiableNetAssets': '400.00000000',
            'nciFairValue': None})
        bundle = await _call(router, 'record_v2_policy_acquisition_cases', {
            **scope, 'program': _program(
                'consolidation.policy.draft.acquisition.cases.record', {
                    'cases': [{'caseId': 'compose-proportionate',
                        'candidate': candidate,
                        'expected': {'outcome': 'Amounts',
                            'nciAtAcquisition': '80',
                            'goodwillCandidate': '30'},
                        'sourceRefs': ['synthetic:compose-case'],
                        'sourceValueEvidence': [{
                            'field': field, 'value': candidate['arguments'][field],
                            'sourceRef': 'synthetic:compose-case',
                            'documentSha256': 'a'*64,
                            'locator': f'Synthetic fixture field {field}'}
                            for field in ('ownershipPercent',
                                          'considerationTransferred',
                                          'identifiableNetAssets')]}],
                    'expectedPolicyRevision': 2,
                    'expectedCommitRevision': revision + 2}),
            'idempotency_key': 'compose-policy-case-bundle'})
        case = bundle['result']
        assert case['caseCount'] == 1
        assert case['accountingExecutionSupported'] is False
        stored_case = await _call(router, 'read_v2_program', {
            **scope, 'program': _program(
                'consolidation.policy.draft.acquisition.cases.read', {
                    'operationId': 'compose-policy-case-bundle'})})
        bound = stored_case['result']['cases'][0]
        assert bound['sourceValueCoverage'] == 'ExactInputsBound'
        assert bound['sourceAuthenticityVerified'] is False
        assert len(bound['sourceValueEvidence']) == 3
        denied = await router.call_tool(
            'review_v2_policy_acquisition_cases', {
                **scope, 'program': _program(
                    'consolidation.policy.draft.acquisition.cases.review.record', {
                        'bundleOperationId': 'compose-policy-case-bundle',
                        'expectedEvaluationDigest': case['evaluationDigest'],
                        'expectedPolicyRevision': case['policyRevision'],
                        'expectedCommitRevision': case['committedRevision'],
                        'decision': 'Attest',
                        'sourceValuesChecked': True,
                        'controlAssessmentChecked': True,
                        'qualificationRef': 'synthetic:compose-reviewer-claim',
                        'reviewEvidenceRefs': ['synthetic:compose-review'],
                        'rationale': 'Synthetic signed deployment qualification.'}),
                'idempotency_key': 'compose-policy-self-review'})
        assert denied.is_error
        assert 'POLICY_CASE_SELF_REVIEW_FORBIDDEN' in str(denied.content)
        await _call(router, 'set_v2_application_access', {
            **scope, 'program': _program('security.application.access.set', {
                'subjectId': 'compose-policy-reviewer',
                'action': 'grant', 'role': 'Administrator'}),
            'idempotency_key': 'compose-policy-reviewer-grant'})
    reviewer = _token(private, issuer, 'epm-disposable-mcp',
                      'compose-policy-reviewer')
    async with _client(5194, reviewer) as router:
        review_program = _program(
            'consolidation.policy.draft.acquisition.cases.review.record', {
                'bundleOperationId': 'compose-policy-case-bundle',
                'expectedEvaluationDigest': case['evaluationDigest'],
                'expectedPolicyRevision': case['policyRevision'],
                'expectedCommitRevision': case['committedRevision'],
                'decision': 'Attest', 'sourceValuesChecked': True,
                'controlAssessmentChecked': True,
                'qualificationRef': 'synthetic:compose-reviewer-claim',
                'reviewEvidenceRefs': ['synthetic:compose-review'],
                'rationale': 'Synthetic signed deployment qualification.'})
        reviewed = await _call(router,
            'review_v2_policy_acquisition_cases', {
                **scope, 'program': review_program,
                'idempotency_key': 'compose-policy-review'})
        replayed = await _call(router,
            'review_v2_policy_acquisition_cases', {
                **scope, 'program': review_program,
                'idempotency_key': 'compose-policy-review'})
        assert reviewed == replayed
        assert reviewed['result']['status'] == 'ReviewerAttestedUnapproved'
        assert reviewed['result']['accountingExecutionSupported'] is False
    async with _client(5194, operator) as router:
        await _call(router, 'execute_v2_ownership_program', {
            **scope, 'program': _program('consolidation.ownership.value.set', {
                'relationshipId': 'parent-subsidiary',
                'scenarioId': 'Actual', 'yearId': 'Y26', 'periodId': 'P1',
                'account': 'POWN', 'op': 'Set',
                'value': {'type': 'AmountLiteral', 'decimal': '100'},
                'expectedChangeId': bound['lineage'][
                    'ownershipSource']['changeId'],
                'expectedMetadataRevision': revision,
                'expectedPolicyRevision': 4}),
            'idempotency_key': 'compose-policy-step-ownership'})
        probe = await _call(router, 'read_v2_program', {
            **scope, 'program': _step_acquisition_program(5)})
        artifact_bytes = json.dumps({
            'priorInterestPercent': '25',
            'additionalInterestPercent': '75',
            'finalOwnershipPercent': '100',
            'priorInterestCarryingAmount': '258',
            'priorInterestFairValue': '300',
            'considerationTransferred': '900',
            'identifiableNetAssets': '1000'},
            sort_keys=True,separators=(',',':')).encode()
        artifact_hash = sha256(artifact_bytes).hexdigest()
        artifact_ref = 'internal:compose-step-source-v1'
        captured = await _call(router,
            'capture_v2_policy_source_artifact', {
                **scope, 'program': _program(
                    'consolidation.policy.source.artifact.capture', {
                        'sourceRef': artifact_ref,
                        'sourceVersion': 'v1',
                        'mediaType': 'application/json',
                        'contentBase64': base64.b64encode(
                            artifact_bytes).decode(),
                        'expectedSha256': artifact_hash,
                        'expectedPolicyRevision': 5,
                        'expectedCommitRevision': probe['result'][
                            'observedCommitRevision']}),
                'idempotency_key': 'compose-policy-step-artifact'})
        assert captured['result']['captureIntegrityVerified'] is True
        assert captured['result']['sourceOriginVerified'] is False
        step = _step_acquisition_program(6)
        candidate = await _call(router, 'read_v2_program', {
            **scope, 'program': step})
        assert candidate['result']['goodwillCandidate'] == '200.00000000'
        recorded_step = await _call(router,
            'record_v2_policy_acquisition_cases', {
                **scope, 'program': _program(
                    'consolidation.policy.draft.acquisition.cases.record', {
                        'cases': [{'caseId': 'compose-step-acquisition',
                            'candidate': step,
                            'expected': {'outcome': 'Amounts',
                                'remeasurementGainOrLossCandidate': '42',
                                'goodwillCandidate': '200'},
                            'sourceRefs': [artifact_ref],
                            'sourceValueEvidence': [{
                                'field': field,
                                'value': step['arguments'][field],
                                'sourceRef': artifact_ref,
                                'documentSha256': artifact_hash,
                                'locator': 'captured JSON field '+field,
                                'artifactId': 'compose-policy-step-artifact',
                                'valueLocator': {'kind':'JsonPointer',
                                                 'pointer':'/'+field}}
                                for field in (
                                    'priorInterestPercent',
                                    'additionalInterestPercent',
                                    'finalOwnershipPercent',
                                    'priorInterestCarryingAmount',
                                    'priorInterestFairValue',
                                    'considerationTransferred',
                                    'identifiableNetAssets')]}],
                        'expectedPolicyRevision': 6,
                        'expectedCommitRevision': candidate['result'][
                            'observedCommitRevision']}),
                'idempotency_key': 'compose-policy-step-bundle'})
        assert recorded_step['result']['caseCount'] == 1
        assert recorded_step['result']['accountingExecutionSupported'] is False
        from tests.pdf_source_fixture import text_pdf,client_extraction
        tokens={field:('1,000' if field=='identifiableNetAssets' else
                       str(int(Decimal(step['arguments'][field]))))
                for field in ('priorInterestPercent','additionalInterestPercent',
                    'finalOwnershipPercent','priorInterestCarryingAmount',
                    'priorInterestFairValue','considerationTransferred',
                    'identifiableNetAssets')}
        pdf_bytes=text_pdf([field+' '+token for field,token in tokens.items()])
        pdf_text='\n'.join(field+' '+token for field,token in tokens.items())
        pdf_extraction=client_extraction(pdf_bytes,
            'compose-policy-pdf-artifact',[pdf_text])
        pdf_ref='internal:compose-step-pdf-v1'
        pdf_hash=sha256(pdf_bytes).hexdigest()
        pdf_capture=await _call(router,'capture_v2_policy_source_artifact',{
            **scope,'program':_program(
                'consolidation.policy.source.artifact.capture',{
                    'sourceRef':pdf_ref,'sourceVersion':'v1',
                    'mediaType':'application/pdf',
                    'contentBase64':base64.b64encode(pdf_bytes).decode(),
                    'expectedSha256':pdf_hash,
                    'clientPdfExtraction':{
                        'artifactId':'compose-policy-pdf-extraction',
                        'contentBase64':base64.b64encode(
                            pdf_extraction).decode(),
                        'expectedSha256':sha256(pdf_extraction).hexdigest()},
                    'expectedPolicyRevision':7,
                    'expectedCommitRevision':recorded_step['result'][
                        'committedRevision']}),
            'idempotency_key':'compose-policy-pdf-artifact'})
        pdf_page=(await _call(router,'read_v2_program',{
            **scope,'program':_program(
                'consolidation.policy.source.artifact.client_pdf.page.read',{
                    'artifactId':'compose-policy-pdf-artifact',
                    'extractionArtifactId':
                        'compose-policy-pdf-extraction','page':1})}))['result']
        def location(field):
            token=tokens[field]
            start=pdf_page['pageText'].index(field+' '+token)+len(field)+1
            return {'kind':'ClientPdfTextSpan',
                'pdfArtifactId':'compose-policy-pdf-artifact',
                'pdfContentSha256':pdf_hash,'page':1,
                'extractionArtifactId':'compose-policy-pdf-extraction',
                'extractionSha256':sha256(pdf_extraction).hexdigest(),
                'pageTextSha256':pdf_page['pageTextSha256'],
                'extractionSchemaVersion':pdf_page['schemaVersion'],
                'start':start,'end':start+len(token),
                'numberFormat':('CommaGroupedDecimal' if
                    field=='identifiableNetAssets' else 'PlainDecimal')}
        pdf_step=_step_acquisition_program(8)
        pdf_bundle=await _call(router,'record_v2_policy_acquisition_cases',{
            **scope,'program':_program(
                'consolidation.policy.draft.acquisition.cases.record',{
                    'cases':[{'caseId':'compose-pdf-step',
                        'candidate':pdf_step,'expected':{'outcome':'Amounts',
                            'remeasurementGainOrLossCandidate':'42',
                            'goodwillCandidate':'200'},'sourceRefs':[pdf_ref],
                        'sourceValueEvidence':[{
                            'field':field,'value':pdf_step['arguments'][field],
                            'sourceRef':pdf_ref,
                            'documentSha256':pdf_hash,
                            'locator':'captured PDF field '+field,
                            'artifactId':'compose-policy-pdf-artifact',
                            'valueLocator':location(field)} for field in tokens]}],
                    'expectedPolicyRevision':8,
                    'expectedCommitRevision':pdf_capture['result'][
                        'committedRevision']}),
            'idempotency_key':'compose-policy-step-pdf-bundle'})
        assert pdf_bundle['result']['accountingExecutionSupported'] is False
    async with _client(5194,reviewer) as router:
        pdf_review=await _call(router,'review_v2_policy_acquisition_cases',{
            **scope,'program':_program(
                'consolidation.policy.draft.acquisition.cases.review.record',{
                    'bundleOperationId':'compose-policy-step-pdf-bundle',
                    'expectedEvaluationDigest':pdf_bundle['result']['evaluationDigest'],
                    'expectedPolicyRevision':pdf_bundle['result']['policyRevision'],
                    'expectedCommitRevision':pdf_bundle['result']['committedRevision'],
                    'decision':'Attest','sourceValuesChecked':True,
                    'controlAssessmentChecked':True,
                    'qualificationRef':'internal:compose-fixture-reviewer-claim',
                    'reviewEvidenceRefs':['internal:compose-fixture-review'],
                    'rationale':'Disposable technical review fixture, no real accounting sign-off.'}),
            'idempotency_key':'compose-policy-pdf-review'})
    async with _client(5192,operator) as lifecycle:
        await _call(lifecycle,'set_v2_workspace_access',{
            'program':_program('security.workspace.access.set',{
                'subjectId':'compose-policy-approver','action':'grant',
                'role':'Administrator'}),
            'idempotency_key':'compose-policy-approver-grant'})
    approval_program=_program('consolidation.policy.acquisition.approval.record',{
        'bundleOperationId':'compose-policy-step-pdf-bundle',
        'expectedReviewOperationId':'compose-policy-pdf-review',
        'expectedEvaluationDigest':pdf_bundle['result']['evaluationDigest'],
        'expectedPolicyRevision':pdf_review['result']['policyRevision'],
        'expectedCommitRevision':pdf_review['result']['committedRevision'],
        'sourceProvenanceConfirmed':True,'reviewerQualificationConfirmed':True,
        'accountingJudgmentConfirmed':True,
        'approvalEvidenceArtifactIds':['compose-policy-pdf-artifact'],
        'rationale':'Disposable workspace approval fixture, not production qualification.'})
    approver_token=_token(private,issuer,'epm-disposable-mcp','compose-policy-approver')
    async with _client(5194,approver_token) as router:
        approved=await _call(router,'approve_v2_policy_acquisition_cases',{
            **scope,'program':approval_program,
            'idempotency_key':'compose-policy-owner-approval'})
        replayed=await _call(router,'approve_v2_policy_acquisition_cases',{
            **scope,'program':approval_program,
            'idempotency_key':'compose-policy-owner-approval'})
        assert approved==replayed
        assert approved['result']['status']=='WorkspaceApprovedPendingActivation'
        assert approved['result']['accountingExecutionSupported'] is False
        activation_program=_program('consolidation.policy.acquisition.activate',{
            'approvalId':'compose-policy-owner-approval',
            'expectedApprovalDigest':approved['result']['approvalDigest'],
            'policyBindingDigest':approved['result']['policyBindingDigests'][0],
            'effectiveFrom':'2026-01-01','effectiveBefore':'2027-01-01',
            'expectedActiveEventId':'',
            'expectedPolicyRevision':approved['result']['policyRevision'],
            'expectedCommitRevision':approved['result']['committedRevision'],
            'reason':'Explicit disposable operational interval under reviewed owner approval.'})
        active=await _call(router,'execute_v2_policy_activation',{
            **scope,'program':activation_program,
            'idempotency_key':'compose-policy-activate'})
        replayed=await _call(router,'execute_v2_policy_activation',{
            **scope,'program':activation_program,
            'idempotency_key':'compose-policy-activate'})
        assert active==replayed
        withdrawn=await _call(router,'execute_v2_policy_activation',{
            **scope,'program':_program('consolidation.policy.acquisition.withdraw',{
                'variantKey':active['result']['variantKey'],
                'expectedActivationId':active['result']['activationId'],
                'expectedActiveEventId':active['result']['eventId'],
                'expectedPolicyRevision':active['result']['policyRevision'],
                'expectedCommitRevision':active['result']['committedRevision'],
                'reason':'Disposable withdrawal must retain history and require explicit reactivation.'}),
            'idempotency_key':'compose-policy-withdraw'})
        binding=approved['result']['manifest']['policyBindings'][0]
        resolve_program=_program('consolidation.policy.acquisition.activation.resolve',{
            'policyId':binding['policyId'],'policyVersion':binding['policyVersion'],
            'candidateFunction':binding['candidateFunction'],'selections':binding['selections'],
            'effectiveOn':'2026-03-01',
            'expectedPolicyRevision':withdrawn['result']['policyRevision']})
        denied=await router.call_tool('read_v2_program',{
            **scope,'program':resolve_program})
        assert denied.is_error
        assert 'POLICY_VARIANT_NOT_ACTIVE' in str(denied.content)
        current=await _call(router,'read_v2_program',{
            **scope,'program':_program(
                'consolidation.policy.acquisition.activation.current.read',{
                    'policyId':binding['policyId'],'policyVersion':binding['policyVersion'],
                    'candidateFunction':binding['candidateFunction'],
                    'selections':binding['selections']})})
        assert current['result']['status']=='Withdrawn'
        reactivated=await _call(router,'execute_v2_policy_activation',{
            **scope,'program':_program('consolidation.policy.acquisition.activate',{
                **activation_program['arguments'],
                'expectedActiveEventId':current['result']['currentEventId'],
                'expectedPolicyRevision':current['result']['policyRevision'],
                'expectedCommitRevision':current['result']['commitRevision']}),
            'idempotency_key':'compose-policy-reactivate'})
        assert reactivated['result']['status']=='Active'
        assert reactivated['result']['accountingExecutionSupported'] is False
    return {'applicationId': application_id,
            'bundleOperationId': 'compose-policy-case-bundle',
            'evaluationDigest': case['evaluationDigest'],
            'reviewStatus': reviewed['result']['status'],
            'activationId':reactivated['result']['activationId'],
            'policyActivationStatus':reactivated['result']['status']}


async def _capacity(issuer: str, private: rsa.RSAPrivateKey,
                    workspace_id: str, application_id: str,
                    identities: int, reads_per_identity: int,
                    writes: int) -> dict:
    """Grant and exercise distinct signed readers against the packaged router."""
    scope = {'workspace_id': workspace_id,
             'application_id': application_id}
    operator = _token(private, issuer, 'epm-disposable-mcp', 'operator')
    subjects = [f'capacity-reader-{index:03d}'
                for index in range(identities)]
    async with _client(5194, operator, timeout=90) as admin:
        for index, subject in enumerate(subjects):
            granted = await _call(admin, 'set_v2_application_access', {
                **scope,
                'program': _program('security.application.access.set', {
                    'subjectId': subject, 'action': 'grant', 'role': 'Reader'}),
                'idempotency_key': f'compose-capacity-reader-{index:03d}'})
            if not granted['result']['changed']:
                raise RuntimeError(f'Grant did not change for {subject}')
            if (index + 1) % 50 == 0 or index + 1 == identities:
                print(f'Capacity readers granted: {index + 1}/{identities}',
                      flush=True)
    ready = 0
    all_ready = asyncio.Event()
    latencies: list[float] = []
    read_intervals: list[tuple[float, float]] = []
    write_interval: list[float] = []
    begun = time.perf_counter()

    async def read_as(subject: str) -> None:
        nonlocal ready
        signed = _token(private, issuer, 'epm-disposable-mcp', subject)
        async with _client(5194, signed, timeout=120) as reader:
            ready += 1
            if ready == identities:
                all_ready.set()
                print(f'Capacity sessions ready: {ready}', flush=True)
            await all_ready.wait()
            for _ in range(reads_per_identity):
                started = time.perf_counter()
                result = await _call(reader, 'read_v2_program', {
                    **scope,
                    'program': _program('facts.calculation.scan', {
                        'resultKey': 'compose.member.result'})})
                finished = time.perf_counter()
                if result['result']['rows'][0]['amount'] != '12.50000001':
                    raise RuntimeError(f'Wrong published result for {subject}')
                latencies.append(finished - started)
                read_intervals.append((started, finished))

    async def publish_updates() -> None:
        await all_ready.wait()
        async with _client(5194, operator, timeout=120) as admin:
            write_interval.append(time.perf_counter())
            for index in range(writes):
                cube = await _call(admin, 'read_v2_program', {
                    **scope, 'program': _program('facts.cube.scan', {
                        'members': {'Scenario': 'Actual'}, 'limit': 10})})
                source = cube['result']['rows'][0]
                value = f'12.{50_000_002 + index:08d}'
                program = _program('facts.numeric.batch', {'mutations': [{
                    'coordinate': {'Scenario': 'Actual'}, 'op': 'set',
                    'value': {'type': 'AmountLiteral', 'decimal': value},
                    'expectedChangeId': source['changeId']}]})
                preview = await _call(admin, 'preview_v2_program', {
                    **scope, 'program': program})
                queued = await _call(admin, 'submit_v2_program', {
                    **scope, 'program': program,
                    'preview_token': preview['previewToken'],
                    'idempotency_key': f'compose-mixed-write-{index:03d}'})
                await _published(admin, scope, queued['jobId'])
            write_interval.append(time.perf_counter())

    async with asyncio.timeout(240):
        async with asyncio.TaskGroup() as group:
            for subject in subjects:
                group.create_task(read_as(subject))
            if writes:
                group.create_task(publish_updates())
    if len(latencies) != identities * reads_per_identity:
        raise RuntimeError('Not every independent identity returned a result')
    ordered = sorted(latencies)
    result = {'signedIdentities': identities,
              'readsPerIdentity': reads_per_identity,
              'readCount': len(latencies),
              'publishedWrites': writes,
              'readP95Seconds': round(ordered[(95 * len(ordered) + 99)//100 - 1], 3),
              'wholeSeconds': round(time.perf_counter() - begun, 3)}
    if writes:
        overlap = sum(end > write_interval[0] and start < write_interval[1]
                      for start, end in read_intervals)
        if overlap == 0:
            raise RuntimeError('No published-result read overlapped a write')
        result['readsOverlappingWrites'] = overlap
        async with _client(5194, operator) as admin:
            cube = await _call(admin, 'read_v2_program', {
                **scope, 'program': _program('facts.cube.scan', {
                    'members': {'Scenario': 'Actual'}, 'limit': 10})})
            current = cube['result']['rows'][0]['amount']
            expected = f'12.{50_000_001 + writes:08d}'
            if current != expected:
                raise RuntimeError('Last source write was not published')
            calculated = await _call(admin, 'read_v2_program', {
                **scope, 'program': _program('facts.calculation.scan', {
                    'resultKey': 'compose.member.result'})})
            if (calculated['result']['rows'][0]['amount'] != '12.50000001'
                    or calculated['result']['inputRevisionStatus']['matchesAtRead']):
                raise RuntimeError('Published generation did not retain stale history')
            result['latestSourceAmount'] = current
            result['historicalCalculationStale'] = True
    return result


async def _published(client: ClientSession, scope: dict, job_id: str) -> None:
    state = None
    for _ in range(100):
        state = await _call(client, 'read_v2_job', {
            **scope, 'job_id': job_id})
        if state['status'] == 'published':
            return
        if state['status'] in ('failed', 'cancelled', 'needs_inspection'):
            raise RuntimeError(f'Packaged worker job failed: {state}')
        await asyncio.sleep(.2)
    raise RuntimeError(
        f'Packaged worker did not publish within 20 seconds; last state: {state}')


def main() -> None:
    if os.environ.get('EPM_TEST_COMPOSE_DISPOSABLE') != '1':
        raise SystemExit('Set EPM_TEST_COMPOSE_DISPOSABLE=1 for isolated run')
    capacity_raw = os.environ.get('EPM_TEST_COMPOSE_CAPACITY_IDENTITIES', '0')
    if (not capacity_raw.isdecimal()
            or not 0 <= int(capacity_raw) <= 300):
        raise SystemExit('EPM_TEST_COMPOSE_CAPACITY_IDENTITIES must be 0–300')
    capacity_identities = int(capacity_raw)
    populated_layout_only = os.environ.get(
        'EPM_TEST_SIGNED_POPULATED_LAYOUT_ONLY') == '1'
    populated_layout_restart_only = os.environ.get(
        'EPM_TEST_SIGNED_POPULATED_LAYOUT_RESTART_ONLY') == '1'
    populated_layout_added_axis_only = os.environ.get(
        'EPM_TEST_SIGNED_POPULATED_LAYOUT_ADDED_AXIS_ONLY') == '1'
    if populated_layout_only or populated_layout_restart_only or populated_layout_added_axis_only:
        raise SystemExit('Current layout qualification requires the governed real-Keycloak harness: '
                         'EPM_TEST_REAL_OIDC_LAYOUT=1; optional EPM_TEST_REAL_OIDC_LAYOUT_ADDED_AXIS=1')
    metadata_guards_only = os.environ.get(
        'EPM_TEST_SIGNED_METADATA_GUARDS_ONLY') == '1'
    recursive_rollup_only = os.environ.get(
        'EPM_TEST_SIGNED_RECURSIVE_ROLLUP_ONLY') == '1'
    transfer_only = os.environ.get(
        'EPM_TEST_SIGNED_TRANSFER_ONLY') == '1'
    transfer_recovery_only = os.environ.get(
        'EPM_TEST_SIGNED_TRANSFER_RECOVERY_ONLY') == '1'
    certified_nci_only = os.environ.get(
        'EPM_TEST_SIGNED_CERTIFIED_NCI_ONLY') == '1'
    v29_expression_only = os.environ.get(
        'EPM_TEST_SIGNED_V29_EXPRESSION_ONLY') == '1'
    v31_source_limit_only = os.environ.get(
        'EPM_TEST_SIGNED_V31_SOURCE_LIMIT_ONLY') == '1'
    lost_ack_only = os.environ.get(
        'EPM_TEST_SIGNED_LOST_ACK_ONLY') == '1'
    programmable_samples_only = os.environ.get(
        'EPM_TEST_SIGNED_PROGRAMMABLE_SAMPLES_ONLY') == '1'
    programmable_samples_recovery = os.environ.get(
        'EPM_TEST_SIGNED_PROGRAMMABLE_SAMPLES_RECOVERY') == '1'
    if programmable_samples_recovery and not programmable_samples_only:
        raise SystemExit('Programmable-sample recovery requires '
                         'EPM_TEST_SIGNED_PROGRAMMABLE_SAMPLES_ONLY=1')
    if sum((populated_layout_only, populated_layout_restart_only,
            populated_layout_added_axis_only,
            metadata_guards_only, recursive_rollup_only,
            transfer_only, transfer_recovery_only,certified_nci_only,
            v29_expression_only, v31_source_limit_only,
            lost_ack_only, programmable_samples_only)) > 1:
        raise SystemExit('Select only one signed stated-scope qualifier')
    stated_scope_only = (populated_layout_only
                         or metadata_guards_only
                         or recursive_rollup_only
                         or transfer_only or certified_nci_only
                         or v29_expression_only or v31_source_limit_only
                         or lost_ack_only
                         or (programmable_samples_only
                             and not programmable_samples_recovery))
    reads_raw = os.environ.get('EPM_TEST_COMPOSE_READS_PER_IDENTITY', '1')
    writes_raw = os.environ.get('EPM_TEST_COMPOSE_PUBLISHED_WRITES', '0')
    if (not reads_raw.isdecimal() or not 1 <= int(reads_raw) <= 20
            or not writes_raw.isdecimal() or not 0 <= int(writes_raw) <= 10
            or (capacity_identities == 0 and
                (int(reads_raw) != 1 or int(writes_raw) != 0))):
        raise SystemExit('Capacity reads must be 1–20, writes 0–10, and '
                         'both require a positive identity count')
    reads_per_identity, published_writes = int(reads_raw), int(writes_raw)
    application_image = os.environ.get('EPM_TEST_COMPOSE_APPLICATION_IMAGE_ID', '')
    database_image = os.environ.get('EPM_TEST_COMPOSE_DATABASE_IMAGE_ID', '')
    schema163_fresh_baseline = os.environ.get(
        'EPM_TEST_SCHEMA163_FRESH_BASELINE') == '1'
    reuse_images = bool(application_image or database_image)
    if schema163_fresh_baseline and not reuse_images:
        raise SystemExit('Schema-163 baseline qualification requires exact image IDs')
    if reuse_images:
        for image in (application_image, database_image):
            if not re.fullmatch(r'sha256:[0-9a-f]{64}', image):
                raise SystemExit('Both exact local image IDs are required for artifact reuse')
            if _cmd(['docker','image','inspect',image,'--format','{{.Id}}']) != image:
                raise SystemExit('Qualified image ID is unavailable')
    application_rule_ports=(5292,5293,5294,5295)
    rule_ports_profile = programmable_samples_only or lost_ack_only
    _available_ports(application_rule_ports if rule_ports_profile else
                     (5192,5193,5194,5195))
    project_name = 'epm-signed-' + secrets.token_hex(4)
    workspace_id = 'signed-w-' + secrets.token_hex(4)
    application_id = 'signed-a-' + secrets.token_hex(4)
    # Bind-mounted credentials must be created in the shared common-repository
    # root, not a possibly host-only worktree such as /private/tmp.
    with tempfile.TemporaryDirectory(prefix='.epm-compose-signed-',
                                     dir=_docker_visible_temp_root()) as path:
        directory = Path(path).resolve()
        private, ca_path, cert_path, key_path, jwks = _keys(directory)
        recovery_binds = {operation:_prepare_recovery_bind(
            directory, operation) for operation in _RECOVERY_BIND_SCRIPTS}
        server = _serve_keys(cert_path, key_path, jwks)
        issuer = f'https://host.docker.internal:{server.server_port}'
        override = directory / 'compose-override.json'
        override_services = {
            name: {'environment': {'SSL_CERT_FILE': '/run/test-ca/cert.pem'},
                   'volumes': [f'{ca_path}:/run/test-ca/cert.pem:ro']}
            for name in ('platform', 'workspace', 'router', 'web')}
        override_services['recovery-init'] = {'volumes': [
            f'{recovery_binds["restore"]}:/usr/local/bin/openepm-restore:ro']}
        override_services['backup-export'] = {'volumes': [
            f'{recovery_binds["export"]}:/usr/local/bin/openepm-export:ro']}
        override_services['backup-import'] = {'volumes': [
            f'{recovery_binds["import"]}:/usr/local/bin/openepm-import:ro']}
        override.write_text(json.dumps({'services': override_services}))
        application_rule_port_override = directory / 'compose-rule-ports.yaml'
        if rule_ports_profile:
            application_rule_port_override.write_text("""services:
  workspace:
    ports: !override ["127.0.0.1:5292:5192"]
  platform:
    ports: !override ["127.0.0.1:5293:5193"]
  router:
    ports: !override ["127.0.0.1:5294:5194"]
  web:
    ports: !override ["127.0.0.1:5295:5195"]
""")
        tmpfs_override = directory / 'compose-layout-tmpfs.yaml'
        if stated_scope_only:
            # This stated-scope qualifier needs no restart/restore evidence.
            # Replace (rather than merge) the database volumes so constrained
            # shared Docker storage cannot affect its disposable data.
            tmpfs_override.write_text("""services:
  db:
    volumes: !override
      - type: tmpfs
        target: /var/lib/postgresql
        tmpfs:
          mode: 1023
""")
        values = {
            name: secrets.token_urlsafe(32) for name in (
                'EPM_POSTGRES_PASSWORD', 'EPM_PG_RUNTIME_PASSWORD',
                'EPM_PG_ACCESS_PASSWORD', 'EPM_PG_WORKER_PASSWORD',
                'EPM_PG_LIFECYCLE_PASSWORD', 'EPM_PG_PROVISION_PASSWORD',
                'EPM_PG_SECURITY_PASSWORD')}
        values.update({
            'EPM_PG_PREVIEW_SECRET_HEX': secrets.token_hex(32),
            'EPM_AUTH_MODE': 'oidc',
            'EPM_OIDC_ISSUER': issuer,
            'EPM_OIDC_JWKS_URL': issuer + '/jwks.json',
            'EPM_OIDC_AUD_MCP': 'epm-disposable-mcp',
            'EPM_OIDC_AUD_WEB': 'epm-disposable-web',
            'EPM_PUBLIC_WEB_ORIGIN': ('http://127.0.0.1:5295'
                if rule_ports_profile else 'http://127.0.0.1:5195'),
            'EPM_PUBLIC_MCP_ORIGIN': ('http://127.0.0.1:5294'
                if rule_ports_profile else 'http://127.0.0.1:5194'),
            'EPM_PLATFORM_OPERATOR_ISSUER': issuer,
            'EPM_PLATFORM_OPERATOR_SUBJECT': 'operator',
            'EPM_PG_WORKSPACE_ID': workspace_id})
        env_path = directory / 'compose.env'
        env_path.write_text(''.join(f'{key}={value}\n'
                                    for key, value in values.items()))
        env_path.chmod(0o600)
        base = ['docker-compose', '-p', project_name,
                '-f', str(COMPOSE), '-f', str(override),
                '--env-file', str(env_path)]
        if rule_ports_profile:
            base[base.index('--env-file'):base.index('--env-file')] = [
                '-f',str(application_rule_port_override)]
        if stated_scope_only:
            base[base.index('--env-file'):base.index('--env-file')] = [
                '-f', str(tmpfs_override)]
        artifact_run = _cmd
        def compose(*args: str) -> str:
            return artifact_run(base + list(args))
        def wait_healthy(service: str) -> None:
            container_id = compose('ps', '-q', service)
            if not container_id:
                raise RuntimeError(f'{service} did not start')
            for _ in range(240):
                health = _cmd(['docker', 'inspect', '-f',
                               '{{.State.Health.Status}}', container_id])
                if health == 'healthy':
                    return
                if health == 'unhealthy':
                    break
                time.sleep(.5)
            state = _cmd(['docker', 'inspect', '-f',
                '{{.State.Status}} running={{.State.Running}} '
                'exit={{.State.ExitCode}} oom={{.State.OOMKilled}} '
                'error={{.State.Error}} health={{if .State.Health}}'
                '{{.State.Health.Status}} streak='
                '{{.State.Health.FailingStreak}}{{else}}none streak=0{{end}}',
                container_id])
            try:
                logs = compose('logs', '--no-color', '--tail', '100', service)
            except Exception as log_error:
                logs = 'diagnostic-log-capture-failed:' + type(log_error).__name__
            diagnostic_secrets = tuple(value for key, value in values.items()
                if 'PASSWORD' in key or 'SECRET' in key)
            state = _redact_diagnostic(state, diagnostic_secrets)
            logs = _redact_diagnostic(logs, diagnostic_secrets)
            raise RuntimeError(f'{service} did not become healthy; '
                               f'state={state}; logs={logs}')
        try:
            compose('config', '--quiet')
            if not reuse_images:
                compose('--profile','setup','build','db','migrate')
                application_image = _cmd(['docker','image','inspect','openepm-postgres-v2:local',
                    '--format','{{.Id}}'])
                database_image = _cmd(['docker','image','inspect','openepm-postgres-db:local',
                    '--format','{{.Id}}'])
            from tests.qualified_artifact_fixture import freeze, frozen_runner, observed_images
            service_images = freeze(base,directory,application_image,database_image,run=_cmd)
            artifact_run = frozen_runner(_cmd)
            _docker_key_probe(ca_path, issuer + '/jwks.json', application_image)
            compose('--profile', 'setup', 'up', '-d', 'db')
            if schema163_fresh_baseline:
                image_binding = _cmd(['docker','image','inspect',application_image,
                    '--format','{{index .Config.Labels "org.openepm.qualification"}} '
                    '{{index .Config.Labels "org.openepm.source.commit"}}'])
                qualification, source_commit = image_binding.split()
                if (qualification != 'schema163-public-parity'
                        or not re.fullmatch(r'[0-9a-f]{40}', source_commit)):
                    raise RuntimeError('SCHEMA163_BASELINE_IMAGE_BINDING_INVALID')
                compose('--profile','setup','run','--rm',
                    '-e','EPM_SCHEMA163_PUBLIC_PARITY_DISPOSABLE=1',
                    '-e','EPM_SCHEMA163_SIGNED_RECOVERY_DISPOSABLE=1',
                    'migrate','python','-m','scripts.initialize_schema163_public_parity',
                    '--mode','fresh-baseline-164','--artifact','/qualification/artifact.json',
                    '--migrations','/qualification/migrations','--source-commit',source_commit,
                    '--expected-database','postgres','--allow-signed-recovery-postgres')
            else:
                compose('--profile', 'setup', 'run', '--rm', 'migrate')
            compose('--profile', 'setup', 'run', '--rm', 'bootstrap-roles')
            compose('--profile', 'setup', 'run', '--rm', 'bootstrap-operator')
            running_services = (SERVICES if (recursive_rollup_only or
                                v29_expression_only or
                                v31_source_limit_only or
                                rule_ports_profile) else
                                ('db', 'platform', 'workspace', 'router')
                                if ((stated_scope_only and not certified_nci_only) or
                                    populated_layout_restart_only or
                                    populated_layout_added_axis_only or
                                    transfer_recovery_only) else SERVICES)
            compose('--profile', 'v2', '--profile', 'workspace', 'up', '-d',
                    *running_services)
            for service in running_services:
                wait_healthy(service)
            migrations = int(compose('exec', '-T', 'db', 'psql', '-U',
                'postgres', '-d', 'postgres', '-Atc',
                'SELECT count(*) FROM epm.schema_migration'))
            expected_migrations = len(list(
                (ROOT / 'schema/postgres').glob('*.sql')))
            if stated_scope_only:
                newest = compose('exec', '-T', 'db', 'psql', '-U',
                    'postgres', '-d', 'postgres', '-Atc',
                    'SELECT max(version) FROM epm.schema_migration')
                expected_newest = max(
                    path.name[:4]
                    for path in (ROOT / 'schema/postgres').glob('*.sql'))
                tail_matches = (int(newest) >= 116 if transfer_only
                                else int(newest) == int(expected_newest))
                if not tail_matches:
                    raise RuntimeError(
                        'Signed stated-scope qualifier migration tail differs '
                        f'from source: observed {newest}, expected '
                        f'{expected_newest}')
            elif (not transfer_recovery_only and
                  not populated_layout_restart_only and
                  not populated_layout_added_axis_only and
                  migrations != expected_migrations):
                raise RuntimeError('Packaged migration count differs from source')
            elif transfer_recovery_only and migrations < 117:
                raise RuntimeError('Transfer recovery requires migrations through 0117')
            elif populated_layout_restart_only and migrations < 116:
                raise RuntimeError('Layout restart requires migrations through 0116')
            elif populated_layout_added_axis_only and migrations < 146:
                raise RuntimeError(
                    'Added-axis layout restart requires migrations through 0146')
            if populated_layout_only or populated_layout_added_axis_only:
                from tests.populated_layout_signed_mcp_fixture import qualify
                api = {'client': _client, 'call': _call, 'token': _token,
                       'program': _program, 'compose': compose}
                result = asyncio.run(qualify(
                    issuer, private, workspace_id, **api,
                    added_axis=populated_layout_added_axis_only))
                print(json.dumps({'status': 'passed', 'migrations': migrations,
                    'healthyServices': list(running_services),
                    'scope': ('signed-populated-layout-added-axis-only'
                              if populated_layout_added_axis_only else
                              'signed-populated-layout-only'),
                    'qualification': result}, sort_keys=True))
                return
            if v29_expression_only:
                from tests.user_authored_consolidation_expression_mcp_fixture import (
                    qualify as qualify_v29_user_expression)
                ordered_api={'client':_client,'call':_call,'token':_token,
                    'program':_program}
                operator_token=_token(private,issuer,'epm-disposable-mcp','operator')
                async def create_v29_workspace():
                    async with _client(5193,operator_token) as platform:
                        return await _call(platform,'execute_v2_platform_program',{
                            'program':_program('platform.workspace.create',{
                                'workspaceId':workspace_id,
                                'name':'Disposable v29 qualification'}),
                            'idempotency_key':'compose-v29-workspace'})
                asyncio.run(create_v29_workspace())
                try:
                    result=asyncio.run(qualify_v29_user_expression(
                        issuer,private,workspace_id,compose=compose,
                        **ordered_api,published=_published))
                except Exception as error:
                    logs=compose('logs','--no-color','--tail','120','worker')
                    diagnostic_secrets=tuple(value for key,value in values.items()
                        if 'PASSWORD' in key or 'SECRET' in key)
                    raise RuntimeError('SIGNED_V29_QUALIFICATION_FAILED: '
                        +_redact_diagnostic(logs,diagnostic_secrets)) from error
                print(json.dumps({'status':'passed','migrations':migrations,
                    'scope':'signed-v29-expression-only',
                    'qualification':result},sort_keys=True))
                return
            if v31_source_limit_only:
                from tests.expression_multi_axis_reduction_mcp_fixture import (
                    qualify_source_limit,
                    source_limit_readback)
                ordered_api={'client':_client,'call':_call,'token':_token,
                    'program':_program}
                operator_token=_token(private,issuer,'epm-disposable-mcp','operator')
                async def create_v31_workspace():
                    async with _client(5193,operator_token) as platform:
                        return await _call(platform,'execute_v2_platform_program',{
                            'program':_program('platform.workspace.create',{
                                'workspaceId':workspace_id,
                                'name':'Disposable v31 qualification'}),
                            'idempotency_key':'compose-v31-workspace'})
                asyncio.run(create_v31_workspace())
                result=asyncio.run(qualify_source_limit(
                    issuer,private,workspace_id,**ordered_api,
                    published=_published))
                compose('restart','router')
                wait_healthy('router')
                result.update(asyncio.run(source_limit_readback(
                    issuer,private,workspace_id,result,**ordered_api)))
                print(json.dumps({'status':'passed','migrations':migrations,
                    'healthyServices':list(running_services),
                    'scope':'signed-v31-source-limit-only',
                    'identityProvider':'local-signed-jwt-not-keycloak',
                    'qualification':result},sort_keys=True))
                return
            if lost_ack_only:
                from tests.lost_ack_mcp_fixture import (
                    qualify as qualify_lost_ack,
                    readback as lost_ack_readback)
                ordered_api={'client':_client,'call':_call,'token':_token,
                    'program':_program}
                operator_token=_token(
                    private,issuer,'epm-disposable-mcp','operator')
                async def create_lost_ack_workspace():
                    async with _client(
                            application_rule_ports[1],operator_token) as platform:
                        return await _call(platform,
                            'execute_v2_platform_program',{
                                'program':_program(
                                    'platform.workspace.create',{
                                        'workspaceId':workspace_id,
                                        'name':'Disposable lost-ack qualification'}),
                                'idempotency_key':'compose-lost-ack-workspace'})
                asyncio.run(create_lost_ack_workspace())
                result=asyncio.run(qualify_lost_ack(
                    issuer,private,workspace_id,compose=compose,
                    **ordered_api,published=_published,ports={
                        'workspace':application_rule_ports[0],
                        'router':application_rule_ports[2]}))
                compose('restart','router')
                wait_healthy('router')
                asyncio.run(lost_ack_readback(
                    issuer,private,workspace_id,result,**ordered_api,
                    ports={'router':application_rule_ports[2]}))
                print(json.dumps({'status':'passed','migrations':migrations,
                    'healthyServices':list(running_services),
                    'scope':'signed-lost-ack-only',
                    'identityProvider':'local-signed-jwt-not-keycloak',
                    'qualification':result},sort_keys=True))
                return
            if programmable_samples_only:
                from tests.programmable_uat_sample_mcp_fixture import (
                    qualify as qualify_programmable_samples,
                    readback as programmable_samples_readback)
                ordered_api={'client':_client,'call':_call,'token':_token,
                    'program':_program}
                operator_token=_token(
                    private,issuer,'epm-disposable-mcp','operator')
                async def create_programmable_samples_workspace():
                    async with _client(
                            application_rule_ports[1],operator_token) as platform:
                        return await _call(platform,
                            'execute_v2_platform_program',{
                                'program':_program(
                                    'platform.workspace.create',{
                                        'workspaceId':workspace_id,
                                        'name':'Disposable programmable samples'}),
                                'idempotency_key':
                                    'compose-programmable-samples-workspace'})
                asyncio.run(create_programmable_samples_workspace())
                result=asyncio.run(qualify_programmable_samples(
                    issuer,private,workspace_id,
                    ports={'workspace':application_rule_ports[0],
                           'router':application_rule_ports[2]},**ordered_api))
                compose('restart','router')
                wait_healthy('router')
                asyncio.run(programmable_samples_readback(
                    issuer,private,workspace_id,result,
                    ports={'router':application_rule_ports[2]},**ordered_api))
                if programmable_samples_recovery:
                    from tests.runtime_recovery_fixture import (
                        qualify as qualify_recovery)
                    async def recovered_programmable_samples_readback():
                        await programmable_samples_readback(
                            issuer,private,workspace_id,result,
                            ports={'router':application_rule_ports[2]},
                            **ordered_api)
                    result['runtimeRecovery']=qualify_recovery(
                        base=base,compose=compose,values=values,
                        directory=directory,
                        readback=recovered_programmable_samples_readback,
                        run=artifact_run,service_images=service_images)
                print(json.dumps({'status':'passed',
                    'migrations':migrations,
                    'healthyServices':list(running_services),
                    'scope':'signed-programmable-samples-only',
                    'identityProvider':'local-signed-jwt-not-keycloak',
                    'qualification':result},sort_keys=True))
                return
            if populated_layout_restart_only:
                from tests.populated_layout_signed_mcp_fixture import qualify
                api = {'client': _client, 'call': _call, 'token': _token,
                       'program': _program, 'compose': compose}
                result = asyncio.run(qualify(
                    issuer, private, workspace_id, **api))
                print(json.dumps({'status': 'passed',
                    'migrations': migrations,
                    'healthyServices': list(running_services),
                    'scope': 'signed-populated-layout-persistent-restart',
                    'identityProvider': 'local-signed-jwt-not-keycloak',
                    'qualification': result}, sort_keys=True))
                return
            if metadata_guards_only:
                from tests.metadata_dependency_guards_signed_mcp_fixture import qualify
                api = {'client': _client, 'call': _call, 'token': _token,
                       'program': _program}
                result = asyncio.run(qualify(
                    issuer, private, workspace_id, **api))
                print(json.dumps({'status': 'passed', 'migrations': migrations,
                    'healthyServices': list(running_services),
                    'scope': 'signed-metadata-dependency-guards-only',
                    'qualification': result}, sort_keys=True))
                return
            if recursive_rollup_only:
                from tests.recursive_placement_signed_mcp_fixture import qualify
                api={'client':_client,'call':_call,'token':_token,
                     'program':_program,'compose':compose}
                result=asyncio.run(qualify(
                    issuer,private,workspace_id,**api))
                print(json.dumps({'status':'passed','migrations':migrations,
                    'healthyServices':list(running_services),
                    'scope':'signed-recursive-placement-rollup-only',
                    'identityProvider':'local-signed-jwt-not-keycloak',
                    'qualification':result},sort_keys=True))
                return
            if certified_nci_only:
                token=_token(private,issuer,'epm-disposable-mcp','operator')
                async def create_workspace():
                    async with _client(5193,token) as platform:
                        return await _call(platform,'execute_v2_platform_program',{
                            'program':_program('platform.workspace.create',{
                                'workspaceId':workspace_id,'name':'Disposable certified NCI qualification'}),
                            'idempotency_key':'compose-certified-nci-workspace'})
                asyncio.run(create_workspace())
                result=asyncio.run(_local_nci_business(
                    issuer,private,workspace_id,certified=True,compose=compose))
                print(json.dumps({'status':'passed','migrations':migrations,
                    'healthyServices':list(running_services),
                    'scope':'signed-certified-full-period-nci-only',
                    'identityProvider':'local-signed-jwt-not-keycloak',
                    'qualification':result},sort_keys=True))
                return
            if transfer_only:
                from tests.transfer_orchestration_signed_mcp_fixture import qualify
                api = {'client': _client, 'call': _call, 'token': _token,
                       'program': _program, 'compose': compose}
                result = asyncio.run(qualify(
                    issuer, private, workspace_id, **api))
                print(json.dumps({'status': 'passed', 'migrations': migrations,
                    'healthyServices': list(running_services),
                    'scope': 'signed-transfer-orchestration-only',
                    'identityProvider': 'local-signed-jwt-not-keycloak',
                    'qualification': result}, sort_keys=True))
                return
            if transfer_recovery_only:
                from tests.transfer_orchestration_signed_mcp_fixture import (
                    qualify, recovery_readback)
                api = {'client': _client, 'call': _call, 'token': _token,
                       'program': _program, 'compose': compose}
                result = asyncio.run(qualify(
                    issuer, private, workspace_id, **api))
                compose('restart', 'db', 'router', 'workspace')
                for service in ('db', 'router', 'workspace'):
                    wait_healthy(service)
                read_api = {'client': _client, 'call': _call,
                            'token': _token, 'program': _program}
                asyncio.run(recovery_readback(
                    issuer, private, workspace_id, result, **read_api))
                from tests.runtime_recovery_fixture import qualify as recover
                deployed_versions = compose('exec', '-T', 'db', 'psql', '-U',
                    'postgres', '-d', 'postgres', '-Atc',
                    'SELECT version FROM epm.schema_migration ORDER BY version').splitlines()
                recovery = recover(
                    base=base, compose=compose, values=values,
                    directory=directory,
                    readback=lambda: recovery_readback(
                        issuer, private, workspace_id, result, **read_api),
                    run=artifact_run, service_images=service_images,
                    expected_versions=deployed_versions)
                print(json.dumps({'status': 'passed',
                    'migrations': migrations,
                    'scope': 'signed-transfer-recovery-only',
                    'identityProvider': 'local-signed-jwt-not-keycloak',
                    'qualification': result,
                    'serviceRestartReadback': True,
                    'runtimeRecovery': recovery}, sort_keys=True))
                return
            from scripts.check_delivered_runtime import audit_image
            runtime_audit={'application':audit_image(
                application_image or 'openepm-postgres-v2:local','app'),
                'database':audit_image(database_image or 'openepm-postgres-db:local','db')}
            result = asyncio.run(_business(issuer, private,
                                           workspace_id, application_id))
            result['runtimeRetirement']=runtime_audit
            result['artifactImages']={'frozenBeforeSetup':True,'configuredServices':service_images,
                'runningServices':observed_images(compose,(*SERVICES,'backup-volume-init'),
                    service_images,run=artifact_run)}
            result['typedDriver'] = asyncio.run(_typed_driver_business(
                issuer, private, workspace_id))
            from tests.numeric_sequence_mcp_fixture import qualify as qualify_ordered, readback as ordered_readback
            ordered_api={'client':_client,'call':_call,'token':_token,'program':_program}
            def provenance_native_read(code, *arguments):
                # Portable recovery runs a second owned project while the
                # source router is stopped. Inspect the actual public reader,
                # pin its ownership/image, and use its scoped runtime DSN.
                identities = artifact_run(['docker', 'ps', '--filter', 'publish=5194',
                    '--filter', 'label=com.docker.compose.service=router',
                    '--format', '{{.ID}}']).splitlines()
                if len(identities) != 1:
                    raise AssertionError('Expected one live qualified provenance reader')
                identity = identities[0]
                labels = json.loads(artifact_run(['docker', 'inspect', '-f',
                    '{{json .Config.Labels}}', identity]))
                if (labels.get('com.docker.compose.project') not in
                        (project_name, project_name + '-portable')
                        or labels.get('com.docker.compose.service') != 'router'):
                    raise AssertionError('Provenance reader is outside the owned projects')
                if artifact_run(['docker', 'inspect', '-f', '{{.Image}}', identity]) != service_images['router']:
                    raise AssertionError('Provenance reader differs from frozen artifact')
                return artifact_run(['docker', 'exec', '-i', identity,
                    'python', '-c', code, *arguments])
            from tests.generic_provenance_mcp_fixture import qualify as qualify_generic_provenance, readback as generic_provenance_readback
            result['genericProvenance']=asyncio.run(qualify_generic_provenance(
                issuer,private,workspace_id,**ordered_api,native_read=provenance_native_read))
            from tests.fact_reconstruction_mcp_fixture import qualify as qualify_fact_reconstruction, readback as fact_reconstruction_readback
            result['factReconstruction']=asyncio.run(qualify_fact_reconstruction(
                issuer,private,workspace_id,**ordered_api,published=_published,compose=compose))
            from tests.projection_cleanup_mcp_fixture import qualify as qualify_projection_cleanup, readback as projection_cleanup_readback, physical_readback as projection_cleanup_physical_readback
            result['projectionCleanup']=asyncio.run(qualify_projection_cleanup(
                issuer,private,workspace_id,result['factReconstruction'],**ordered_api,published=_published,compose=compose))
            from tests.projection_generation_mcp_fixture import qualify as qualify_projection_generation, readback as projection_generation_readback
            result['projectionGeneration']=asyncio.run(qualify_projection_generation(
                issuer,private,workspace_id,result['factReconstruction'],**ordered_api,
                compose=compose,native_read=provenance_native_read))
            from tests.coordinate_layout_mcp_fixture import qualify as qualify_coordinate_layout, readback as coordinate_layout_readback
            result['coordinateLayout']=asyncio.run(qualify_coordinate_layout(
                issuer,private,workspace_id,**ordered_api,published=_published,compose=compose))
            from tests.raw_snapshot_mcp_fixture import qualify as qualify_raw_snapshot, readback as raw_snapshot_readback
            result['rawSnapshot']=asyncio.run(qualify_raw_snapshot(
                issuer,private,workspace_id,**ordered_api,published=_published,compose=compose))
            from tests.text_json_bulk_mcp_fixture import qualify as qualify_text_json_bulk,readback as text_json_bulk_readback
            result['textJsonBulk']=asyncio.run(qualify_text_json_bulk(
                issuer,private,workspace_id,**ordered_api,published=_published,compose=compose))
            from tests.numeric_bulk_mcp_fixture import qualify as qualify_numeric_bulk,readback as numeric_bulk_readback
            result['numericBulk']=asyncio.run(qualify_numeric_bulk(
                issuer,private,workspace_id,**ordered_api,published=_published,compose=compose))
            from tests.generic_publication_mcp_fixture import qualify as qualify_generic_publication,readback as generic_publication_readback
            result['genericPublication']=asyncio.run(qualify_generic_publication(
                issuer,private,workspace_id,**ordered_api))
            from tests.cube_selection_mcp_fixture import qualify as qualify_cube_selection,readback as cube_selection_readback
            result['cubeSelection']=asyncio.run(qualify_cube_selection(
                issuer,private,workspace_id,**ordered_api,published=_published))
            from tests.numeric_iteration_mcp_fixture import qualify as qualify_iteration,readback as iteration_readback
            result['numericIteration']=asyncio.run(qualify_iteration(
                issuer,private,workspace_id,compose=compose,**ordered_api,published=_published))
            from tests.user_authored_consolidation_expression_mcp_fixture import qualify as qualify_v29_user_expression
            result['userAuthoredV29Expression']=asyncio.run(
                qualify_v29_user_expression(issuer,private,workspace_id,
                    compose=compose,**ordered_api,published=_published))
            from tests.expression_multi_axis_member_set_mcp_fixture import qualify as qualify_v30_multi_axis, readback as v30_multi_axis_readback
            result['multiAxisV30Expression']=asyncio.run(
                qualify_v30_multi_axis(issuer,private,workspace_id,
                    compose=compose,**ordered_api,published=_published))
            from tests.expression_multi_axis_reduction_mcp_fixture import qualify as qualify_v31_reduction, readback as v31_reduction_readback
            result['multiAxisV31Reduction']=asyncio.run(
                qualify_v31_reduction(issuer,private,workspace_id,
                    compose=compose,**ordered_api,published=_published))
            from tests.lost_ack_mcp_fixture import qualify as qualify_lost_ack,readback as lost_ack_readback
            result['lostAcknowledgement']=asyncio.run(qualify_lost_ack(
                issuer,private,workspace_id,compose=compose,**ordered_api,published=_published))
            result['orderedNumeric']=asyncio.run(qualify_ordered(issuer,private,workspace_id,
                **ordered_api,published=_published))
            result['orderedExpressions']=asyncio.run(qualify_ordered(issuer,private,workspace_id,
                **ordered_api,published=_published,expressions=True))
            result['capabilities'] = asyncio.run(_capability_business(
                issuer,private,workspace_id,application_id))
            result['policyCaseReview'] = asyncio.run(
                _policy_case_review_business(issuer, private, workspace_id))
            result['acquisitionJournal'] = asyncio.run(_acquisition_journal_business(
                issuer,private,workspace_id,result['policyCaseReview']['applicationId'],application_id))
            result['profitYtd']=asyncio.run(_profit_ytd_business(issuer,private,workspace_id))
            result['localNci']=asyncio.run(_local_nci_business(issuer,private,workspace_id))
            result['composedNci']=asyncio.run(_local_nci_business(issuer,private,workspace_id,composed=True))
            result['companyNci']=asyncio.run(_local_nci_business(issuer,private,workspace_id,composed=True,company=True))
            result['propagatedNci']=asyncio.run(_local_nci_business(issuer,private,workspace_id,composed=True,company=True,propagated=True))
            from tests.processing_lock_mcp_fixture import qualify as qualify_lock_budget
            result['processingLockBudget']=asyncio.run(qualify_lock_budget(
                issuer,private,workspace_id,result['orderedExpressions'],compose=compose,
                **ordered_api,published=_published))
            from tests.mcp_execution_mcp_fixture import qualify as qualify_execution, readback as execution_readback
            result['mcpExecution']=asyncio.run(qualify_execution(
                issuer,private,workspace_id,compose=compose,**ordered_api))
            from tests.web_execution_http_fixture import qualify as qualify_web_execution
            result['webExecution']=asyncio.run(qualify_web_execution(
                issuer,private,workspace_id,result['mcpExecution']['applicationId'],
                compose=compose,token=_token,program=ordered_api['program']))
            from tests.admin_health_packaged_fixture import qualify as qualify_admin_health
            result['adminHealth']=qualify_admin_health(compose=compose)
            compose('restart', 'router')
            wait_healthy('router')
            asyncio.run(generic_provenance_readback(issuer,private,workspace_id,result['genericProvenance'],**ordered_api,native_read=provenance_native_read))
            result['genericProvenance']['routerRestartReadback']=True
            asyncio.run(fact_reconstruction_readback(issuer,private,workspace_id,result['factReconstruction'],**ordered_api))
            result['factReconstruction']['routerRestartReadback']=True
            asyncio.run(projection_cleanup_readback(issuer,private,workspace_id,result['projectionCleanup'],**ordered_api,compose=compose))
            result['projectionCleanup']['routerRestartReadback']=True
            asyncio.run(projection_generation_readback(issuer,private,workspace_id,result['projectionGeneration'],**ordered_api,native_read=provenance_native_read))
            result['projectionGeneration']['routerRestartReadback']=True
            asyncio.run(coordinate_layout_readback(issuer,private,workspace_id,result['coordinateLayout'],**ordered_api))
            result['coordinateLayout']['routerRestartReadback']=True
            asyncio.run(raw_snapshot_readback(issuer,private,workspace_id,result['rawSnapshot'],**ordered_api))
            result['rawSnapshot']['routerRestartReadback']=True
            asyncio.run(text_json_bulk_readback(issuer,private,workspace_id,result['textJsonBulk'],**ordered_api))
            result['textJsonBulk']['routerRestartReadback']=True
            asyncio.run(numeric_bulk_readback(issuer,private,workspace_id,result['numericBulk'],**ordered_api))
            result['numericBulk']['routerRestartReadback']=True
            asyncio.run(generic_publication_readback(issuer,private,workspace_id,result['genericPublication'],**ordered_api))
            result['genericPublication']['routerRestartReadback']=True
            asyncio.run(cube_selection_readback(issuer,private,workspace_id,result['cubeSelection'],**ordered_api))
            result['cubeSelection']['routerRestartReadback']=True
            asyncio.run(iteration_readback(issuer,private,workspace_id,result['numericIteration'],**ordered_api))
            result['numericIteration']['routerRestartReadback']=True
            result['multiAxisV30Expression'].update(asyncio.run(
                v30_multi_axis_readback(issuer,private,workspace_id,
                    result['multiAxisV30Expression'],**ordered_api)))
            result['multiAxisV31Reduction'].update(asyncio.run(
                v31_reduction_readback(issuer,private,workspace_id,
                    result['multiAxisV31Reduction'],**ordered_api)))
            asyncio.run(lost_ack_readback(issuer,private,workspace_id,result['lostAcknowledgement'],**ordered_api))
            result['lostAcknowledgement']['routerRestartReadback']=True
            asyncio.run(execution_readback(issuer,private,workspace_id,result['mcpExecution'],**ordered_api))
            result['mcpExecution']['routerRestartReadback']=True
            asyncio.run(ordered_readback(issuer,private,workspace_id,result['orderedNumeric'],**ordered_api))
            result['orderedNumeric']['routerRestartReadback']=True
            asyncio.run(ordered_readback(issuer,private,workspace_id,result['orderedExpressions'],**ordered_api))
            result['orderedExpressions']['routerRestartReadback']=True
            asyncio.run(_after_router_restart(
                issuer, private, workspace_id, application_id,
                result['typedDriver']['applicationId'],
                result['policyCaseReview']['applicationId']))
            asyncio.run(_acquisition_journal_restart(issuer,private,workspace_id,result['acquisitionJournal']))
            asyncio.run(_capability_restart(issuer,private,workspace_id,result['capabilities']))
            asyncio.run(_profit_ytd_restart(issuer,private,workspace_id,result['profitYtd']))
            asyncio.run(_local_nci_restart(issuer,private,workspace_id,result['localNci']))
            asyncio.run(_local_nci_restart(issuer,private,workspace_id,result['composedNci']))
            asyncio.run(_local_nci_restart(issuer,private,workspace_id,result['companyNci']))
            asyncio.run(_local_nci_restart(issuer,private,workspace_id,result['propagatedNci']))
            result['acquisitionJournal']['periodNciCandidate']['readerRestartVerified']=True
            from tests.runtime_recovery_fixture import qualify as qualify_recovery
            async def recovered_application_readback():
                await generic_provenance_readback(issuer,private,workspace_id,result['genericProvenance'],**ordered_api,native_read=provenance_native_read)
                result['genericProvenance']['restoredReadbackCount']=result['genericProvenance'].get('restoredReadbackCount',0)+1
                await fact_reconstruction_readback(issuer,private,workspace_id,result['factReconstruction'],**ordered_api)
                await projection_cleanup_readback(issuer,private,workspace_id,result['projectionCleanup'],**ordered_api,compose=None)
                result['projectionCleanup']['restoredReadbackCount']=result['projectionCleanup'].get('restoredReadbackCount',0)+1
                await projection_generation_readback(issuer,private,workspace_id,result['projectionGeneration'],**ordered_api,native_read=provenance_native_read)
                result['projectionGeneration']['restoredReadbackCount']=result['projectionGeneration'].get('restoredReadbackCount',0)+1
                await coordinate_layout_readback(issuer,private,workspace_id,result['coordinateLayout'],**ordered_api)
                await raw_snapshot_readback(issuer,private,workspace_id,result['rawSnapshot'],**ordered_api)
                await text_json_bulk_readback(issuer,private,workspace_id,result['textJsonBulk'],**ordered_api)
                await numeric_bulk_readback(issuer,private,workspace_id,result['numericBulk'],**ordered_api)
                await generic_publication_readback(issuer,private,workspace_id,result['genericPublication'],**ordered_api)
                await cube_selection_readback(issuer,private,workspace_id,result['cubeSelection'],**ordered_api)
                await iteration_readback(issuer,private,workspace_id,result['numericIteration'],**ordered_api)
                await lost_ack_readback(issuer,private,workspace_id,result['lostAcknowledgement'],**ordered_api)
                await execution_readback(issuer,private,workspace_id,result['mcpExecution'],**ordered_api)
                await ordered_readback(issuer,private,workspace_id,result['orderedNumeric'],**ordered_api)
                await ordered_readback(issuer,private,workspace_id,result['orderedExpressions'],**ordered_api)
                await _after_router_restart(issuer,private,workspace_id,application_id,
                    result['typedDriver']['applicationId'],result['policyCaseReview']['applicationId'])
                await _acquisition_journal_restart(issuer,private,workspace_id,result['acquisitionJournal'])
                await _profit_ytd_restart(issuer,private,workspace_id,result['profitYtd'])
                for name in ('localNci','composedNci','companyNci','propagatedNci'):
                    await _local_nci_restart(issuer,private,workspace_id,result[name])
            # Capacity runs retain the source router; recovery changes only
            # disposable routing and is qualified by the ordinary default run.
            if not capacity_identities:
                result['runtimeRecovery']=qualify_recovery(base=base,compose=compose,values=values,
                    directory=directory,readback=recovered_application_readback,run=artifact_run,service_images=service_images,
                    technical_readback=lambda factory,service:projection_cleanup_physical_readback(factory,service,workspace_id,result['projectionCleanup']))
            if capacity_identities:
                result['capacity'] = asyncio.run(_capacity(
                    issuer, private, workspace_id, application_id,
                    capacity_identities, reads_per_identity,
                    published_writes))
            mcp_token = _token(private, issuer,
                               'epm-disposable-mcp', 'operator')
            web_token = _token(private, issuer,
                               'epm-disposable-web', 'operator')
            with httpx.Client(timeout=10) as http:
                assert http.get('http://127.0.0.1:5195/').status_code == 401
                assert http.get('http://127.0.0.1:5195/', headers={
                    'Authorization': f'Bearer {mcp_token}'}).status_code == 401
                assert http.get('http://127.0.0.1:5195/', headers={
                    'Authorization': f'Bearer {web_token}'}).status_code == 200
            print(json.dumps({'status': 'passed',
                              'migrations': migrations,
                              'routerRestartReadback': True,
                              'healthyServices': list(SERVICES),
                              **result}, sort_keys=True))
        finally:
            try:
                # Include stopped recovery services: a narrower profile set
                # skips their containers and leaves volumes mounted.
                compose('--profile', '*', 'down', '-v', '--remove-orphans')
            finally:
                server.shutdown()
                server.server_close()


if __name__ == '__main__':
    main()
