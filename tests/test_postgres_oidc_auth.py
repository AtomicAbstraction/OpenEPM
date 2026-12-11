"""Self-hosted V2 JWT boundary checks without a database or IdP service."""
import asyncio
import base64
from http.client import IncompleteRead
import json
import os
import time
import threading
import unittest
from unittest import mock

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from epm_core import postgres_auth as auth
from platform_postgres_mcp_http import PostgresAccessGate
from platform_postgres_web_http import PostgresWebApp


class OIDCAccessTests(unittest.TestCase):
    def setUp(self):
        self.private = rsa.generate_private_key(public_exponent=65537,key_size=2048)
        public = self.private.public_key().public_numbers()
        def b64(value):
            return base64.urlsafe_b64encode(value).decode().rstrip('=')
        def integer(value):
            return b64(value.to_bytes((value.bit_length()+7)//8,'big'))
        self.keys={'keys':[{'kty':'RSA','kid':'oidc-test','use':'sig',
                            'alg':'RS256','n':integer(public.n),
                            'e':integer(public.e)}]}
        self.environment=mock.patch.dict(os.environ,{
            'EPM_AUTH_MODE':'oidc',
            'EPM_OIDC_ISSUER':'https://id.example.test/realms/epm',
            'EPM_OIDC_JWKS_URL':'https://id.example.test/realms/epm/certs',
            'EPM_OIDC_AUD_MCP':'open-epm-mcp',
            'EPM_OIDC_AUD_WEB':'open-epm-web'})
        self.environment.start()

    def tearDown(self):
        self.environment.stop()

    def token(self,headers=None,claims=None):
        def encode(value):
            return base64.urlsafe_b64encode(json.dumps(value,
                separators=(',',':')).encode()).decode().rstrip('=')
        now=int(time.time())
        header={'alg':'RS256','kid':'oidc-test','typ':'at+jwt',**(headers or {})}
        claim={'iss':'https://id.example.test/realms/epm',
            'aud':['open-epm-mcp'],'sub':'human-123',
            'preferred_username':'human-user',
            'iat':now,'exp':now+300,**(claims or {})}
        signed=encode(header)+'.'+encode(claim)
        signature=self.private.sign(signed.encode(),padding.PKCS1v15(),
                                    hashes.SHA256())
        return signed+'.'+base64.urlsafe_b64encode(signature).decode().rstrip('=')

    def test_signed_access_token_and_bearer_header(self):
        token=self.token()
        self.assertEqual(auth.access_token({'Authorization':'Bearer '+token}),token)
        with mock.patch.object(auth,'_jwks',return_value=self.keys) as fetch:
            self.assertEqual(auth.verify_access_jwt(token,'mcp'),{
                'issuer':'https://id.example.test/realms/epm',
                'subject':'human-123','loginId':'human-user',
                'groups':(), 'issuedAt': mock.ANY})
            self.assertEqual(fetch.call_args.args[0],
                             'https://id.example.test/realms/epm/certs')

    def test_bundled_keycloak_internal_jwks_is_exact_and_opt_in(self):
        internal = ('http://identity:8080/realms/epm/'
                    'protocol/openid-connect/certs')
        with mock.patch.dict(os.environ, {
                'EPM_OIDC_JWKS_URL': internal,
                'EPM_OIDC_ALLOW_INTERNAL_HTTP_JWKS': '1'}):
            self.assertEqual(auth._config('mcp')[0], internal)
            class Response:
                def __enter__(self): return self
                def __exit__(self, *args): return None
                def read(self, _limit): return json.dumps(self.keys).encode()
            response = Response(); response.keys = self.keys
            opener = mock.Mock(); opener.open.return_value = response
            auth.reset_jwks_cache_for_tests()
            with mock.patch.object(auth, 'build_opener', return_value=opener):
                self.assertEqual(auth._jwks(internal), self.keys)
            self.assertEqual(opener.open.call_args.args[0].full_url, internal)

        rejected = (
            internal.replace('identity:8080', '127.0.0.1:8080'),
            internal.replace('identity:8080', 'identity:8081'),
            internal.replace('/realms/epm/', '/realms/other/'),
            internal + '?redirect=https://attacker.invalid',
        )
        for value in rejected:
            with self.subTest(value=value), mock.patch.dict(os.environ, {
                    'EPM_OIDC_JWKS_URL': value,
                    'EPM_OIDC_ALLOW_INTERNAL_HTTP_JWKS': '1'}), \
                    self.assertRaises(auth.AuthError):
                auth._config('mcp')
        with mock.patch.dict(os.environ, {
                'EPM_OIDC_JWKS_URL': internal,
                'EPM_OIDC_ALLOW_INTERNAL_HTTP_JWKS': ''}), \
                self.assertRaises(auth.AuthError):
            auth._config('mcp')

    def test_signing_key_fetch_retries_bounded_transport_failures(self):
        class Response:
            def __enter__(self): return self
            def __exit__(self, *args): return None
            def read(self, limit):
                self.limit = limit
                return json.dumps(self.keys).encode()

        response = Response(); response.keys = self.keys
        opener = mock.Mock()
        opener.open.side_effect = [OSError('cold one'),
                                   OSError('cold two'), response]
        auth.reset_jwks_cache_for_tests()
        with mock.patch.object(auth, 'build_opener', return_value=opener), \
             mock.patch.object(auth.time, 'sleep') as sleep:
            self.assertEqual(auth._jwks(
                'https://id.example.test/realms/epm/certs'), self.keys)
        self.assertEqual(opener.open.call_count, 3)
        self.assertEqual(sleep.call_count, 2)
        self.assertEqual(response.limit, 131073)
        self.assertTrue(all(call.kwargs['timeout'] == 2
                            for call in opener.open.call_args_list))

    def test_signing_key_fetch_does_not_retry_invalid_documents(self):
        class Response:
            def __enter__(self): return self
            def __exit__(self, *args): return None
            def read(self, limit): return b'{"wrong":[]}'

        opener = mock.Mock(); opener.open.return_value = Response()
        auth.reset_jwks_cache_for_tests()
        with mock.patch.object(auth, 'build_opener', return_value=opener), \
             self.assertRaisesRegex(auth.AuthError,
                                    'Could not verify identity-provider'):
            auth._jwks('https://id.example.test/realms/epm/certs')
        self.assertEqual(opener.open.call_count, 1)

    def test_signing_key_fetch_exhaustion_fails_closed_without_cache(self):
        opener = mock.Mock()
        opener.open.side_effect = [OSError('cold one'),
                                   IncompleteRead(b'partial', 10),
                                   OSError('cold three')]
        auth.reset_jwks_cache_for_tests()
        with mock.patch.object(auth, 'build_opener', return_value=opener), \
             mock.patch.object(auth.time, 'sleep') as sleep, \
             self.assertRaises(auth.AuthError) as raised:
            auth._jwks('https://id.example.test/realms/epm/certs')
        self.assertEqual(raised.exception.status, 503)
        self.assertEqual(opener.open.call_count, 3)
        self.assertEqual(sleep.call_count, 2)
        self.assertEqual(auth._jwks_cache, {})

    def test_signing_key_fetch_is_single_flight_and_failures_are_negative_cached(self):
        class Response:
            def __enter__(self): return self
            def __exit__(self, *args): return None
            def read(self, _limit):
                time.sleep(.05)
                return json.dumps(self.keys).encode()
        response=Response();response.keys=self.keys
        opener=mock.Mock();opener.open.return_value=response
        auth.reset_jwks_cache_for_tests()
        results=[]
        with mock.patch.object(auth,'build_opener',return_value=opener):
            threads=[threading.Thread(target=lambda: results.append(
                auth._jwks('https://id.example.test/keys'))) for _ in range(6)]
            for thread in threads:thread.start()
            for thread in threads:thread.join(2)
        self.assertEqual(results,[self.keys]*6)
        self.assertEqual(opener.open.call_count,1)

        auth.reset_jwks_cache_for_tests()
        failed=mock.Mock();failed.open.side_effect=OSError('unavailable')
        with mock.patch.object(auth,'build_opener',return_value=failed), \
             mock.patch.object(auth.time,'sleep'):
            with self.assertRaises(auth.AuthError):
                auth._jwks('https://id.example.test/failing')
            with self.assertRaises(auth.AuthError):
                auth._jwks('https://id.example.test/failing')
        self.assertEqual(failed.open.call_count,3)

    def test_same_kid_rotation_refreshes_once_and_preserves_valid_admission(self):
        old_private = self.private
        old_keys = self.keys
        self.private = rsa.generate_private_key(public_exponent=65537,
                                                key_size=2048)
        public = self.private.public_key().public_numbers()
        encode = lambda value: base64.urlsafe_b64encode(value).decode().rstrip('=')
        integer = lambda value: encode(value.to_bytes(
            (value.bit_length() + 7) // 8, 'big'))
        rotated = {'keys': [{'kty': 'RSA', 'kid': 'oidc-test', 'use': 'sig',
                             'alg': 'RS256', 'n': integer(public.n),
                             'e': integer(public.e)}]}
        token = self.token()
        with mock.patch.object(auth, '_jwks',
                               side_effect=[old_keys, rotated]) as keys:
            principal = auth.verify_access_jwt(token, 'mcp')
        self.assertEqual('human-123', principal['subject'])
        self.assertEqual([mock.call(
            'https://id.example.test/realms/epm/certs'), mock.call(
            'https://id.example.test/realms/epm/certs', refresh=True)],
            keys.call_args_list)
        self.private = old_private

    def test_caller_supplied_jwks_never_triggers_network_rotation_fallback(self):
        token = self.token()
        with mock.patch.object(auth, '_jwks') as keys, \
                self.assertRaisesRegex(auth.AuthError, 'signature'):
            auth.verify_access_jwt(token, 'mcp', jwks={'keys': [{
                **self.keys['keys'][0], 'n': 'invalid'}]})
        keys.assert_not_called()

    def test_verified_self_binding_omits_email_and_groups(self):
        token=self.token(claims={'openepm_group_ids':['managed-group-id']})
        with mock.patch.object(auth,'_jwks',return_value=self.keys):
            binding=auth.verified_identity_binding(token,'mcp')
        self.assertEqual(binding,{
            'issuer':'https://id.example.test/realms/epm',
            'subject':'human-123',
            'loginIdSha256':__import__('hashlib').sha256(
                b'human-user').hexdigest(),
            'audience':'open-epm-mcp'})
        self.assertNotIn('email',binding)
        self.assertNotIn('groups',binding)
        self.assertNotIn('openepm_group_ids',binding)

    def test_signed_group_claims_are_bounded_and_cannot_be_wildcards(self):
        with mock.patch.object(auth,'_jwks',return_value=self.keys):
            legacy=auth.verify_access_jwt(self.token(
                claims={'groups':['managed-group-id']}),'mcp')
            self.assertEqual(legacy['groups'],())
            principal=auth.verify_access_jwt(self.token(
                claims={'groups':['old-label'],
                    'openepm_group_ids':['planning-id','controllers-id']}),'mcp')
            self.assertEqual(principal['groups'],
                             ('controllers-id','planning-id'))
            for groups in (['*'],['same','same'],[1],[' g'],['a\x00b'],
                           [str(number) for number in range(101)]):
                with self.subTest(groups=groups),self.assertRaises(
                        auth.AuthError):
                    auth.verify_access_jwt(
                        self.token(claims={'openepm_group_ids':groups}),'mcp')

    def test_fail_closed_on_substitution_or_missing_login_identity(self):
        cases=[self.token(headers={'typ':'JWT'}),
               self.token(claims={'aud':'open-epm-web'}),
               self.token(claims={'iss':'https://other.example.test'}),
               self.token(claims={'preferred_username':None}),
               self.token(claims={'exp':int(time.time())-100}),
               self.token(headers={'alg':'none'}),
               self.token(headers={'jku':'https://attacker.example.test/keys'})]
        with mock.patch.object(auth,'_jwks',return_value=self.keys):
            for token in cases:
                with self.subTest(token=token[:20]),self.assertRaises(auth.AuthError):
                    auth.verify_access_jwt(token,'mcp')
        self.assertEqual(auth.access_token({'Authorization':'Basic abc'}),'')
        self.assertEqual(auth.access_token({'Cookie':'session=x'}),'')

    def test_mcp_gate_rejects_missing_duplicate_and_bad_tokens(self):
        from tests.mcp_inline_fixture import dispatch_control
        reached=[]
        async def inner(scope,receive,send):
            reached.append(True)
            await send({'type':'http.response.start','status':200,'headers':[]})
            await send({'type':'http.response.body','body':b'ok'})
        gate=PostgresAccessGate(inner)
        async def call(headers):
            sent=[]
            async def send(message):
                sent.append(message)
            await gate({'type':'http','headers':headers},None,send)
            return sent[0]['status']
        with mock.patch.object(auth,'_jwks',return_value=self.keys), mock.patch(
                'epm_core.postgres_mcp_execution.dispatch_control', side_effect=dispatch_control):
            token=('Bearer '+self.token()).encode()
            self.assertEqual(asyncio.run(call([])),401)
            self.assertEqual(asyncio.run(call([
                (b'authorization',token),(b'authorization',token)])),401)
            self.assertEqual(asyncio.run(call([
                (b'authorization',b'Bearer bad')])),401)
            self.assertEqual(asyncio.run(call([(b'authorization',token)])),200)
        self.assertEqual(len(reached),1)

    def test_configuration_rejects_untrusted_key_url(self):
        with mock.patch.dict(os.environ,{'EPM_OIDC_JWKS_URL':
                'http://id.example.test/certs'}):
            with self.assertRaises(auth.AuthError):
                auth.verify_access_jwt(self.token(),'mcp',jwks=self.keys)
        with mock.patch.dict(os.environ,{'EPM_OIDC_AUD_WEB':
                'open-epm-mcp'}):
            with self.assertRaises(auth.AuthError):
                auth.verify_access_jwt(self.token(),'mcp',jwks=self.keys)

    def test_web_gate_requires_distinct_web_audience(self):
        from tests.mcp_inline_fixture import dispatch_control
        web=PostgresWebApp(object(),public_origin='http://127.0.0.1:5195')
        async def call(headers, path='/api/session-identity'):
            sent=[]
            async def send(message):
                sent.append(message)
            await web({'type':'http','method':'GET','path':path,
                       'headers':headers},None,send)
            return sent[0]['status']
        with mock.patch.object(auth,'_jwks',return_value=self.keys), mock.patch.object(
                web,'_assert_current_browser_session'), mock.patch(
                'epm_core.postgres_mcp_execution.dispatch_control', side_effect=dispatch_control):
            mcp=('Bearer '+self.token()).encode()
            browser=('Bearer '+self.token(claims={
                'aud':['open-epm-web']})).encode()
            self.assertEqual(asyncio.run(call([], '/')),200)
            self.assertEqual(asyncio.run(call([])),401)
            self.assertEqual(asyncio.run(call([(b'authorization',mcp)])),401)
            self.assertEqual(asyncio.run(call([
                (b'authorization',browser),(b'authorization',browser)])),401)
            self.assertEqual(asyncio.run(call([(b'authorization',browser)])),200)

    def test_cloudflare_identity_mode_and_assertion_header_are_rejected(self):
        token=self.token()
        with mock.patch.dict(os.environ,{'EPM_AUTH_MODE':'cloudflare'}):
            with self.assertRaisesRegex(auth.AuthError,
                                        'must be local or oidc'):
                auth.mode()
            self.assertEqual(auth.access_token({
                'Cf-Access-Jwt-Assertion':token}), '')


if __name__=='__main__':
    unittest.main()
