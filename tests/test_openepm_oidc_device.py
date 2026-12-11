from __future__ import annotations

from base64 import urlsafe_b64encode
from hashlib import sha256
from http.client import BadStatusLine, IncompleteRead
import io
import json
import unittest
from unittest.mock import Mock
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs

from openepm._client_identity import USER_AGENT

from openepm.oidc import OidcDeviceError, OidcDeviceTokenProvider


class FakeProvider(OidcDeviceTokenProvider):
    def __init__(self, responses, now):
        self.responses = list(responses)
        self.requests = []
        self.sleeps = []
        self.revocations = []
        self.revocation_statuses = []
        super().__init__("https://identity.example.test/realms/openepm",
            clock=lambda: now[0], sleeper=self.sleeps.append)

    def _post_form(self, endpoint, values):
        self.requests.append((endpoint, values))
        return self.responses.pop(0)

    def _post_revoke(self, refresh_token):
        self.revocations.append(refresh_token)
        status = self.revocation_statuses.pop(0) if self.revocation_statuses else 200
        if isinstance(status, Exception):
            raise status
        return status


class OidcDeviceTokenProviderTests(unittest.TestCase):
    def device(self, **changes):
        value = {"device_code": "device-secret", "user_code": "ABCD-EFGH",
            "verification_uri": "https://identity.example.test/device",
            "verification_uri_complete":
                "https://identity.example.test/device?user_code=ABCD-EFGH",
            "expires_in": 600, "interval": 3}
        value.update(changes)
        return value

    def tokens(self, access="access-one", refresh="refresh-one", **changes):
        value = {"access_token": access, "refresh_token": refresh,
                 "token_type": "Bearer", "expires_in": 300}
        value.update(changes)
        return value

    def test_device_login_polls_and_refreshes_without_persisting_credentials(self):
        now = [1000.0]
        provider = FakeProvider([
            (200, self.device()),
            (400, {"error": "authorization_pending"}),
            (400, {"error": "slow_down"}),
            (200, self.tokens()),
            (200, self.tokens("access-two", "refresh-two")),
        ], now)
        prompt = provider.begin()
        self.assertEqual(("ABCD-EFGH", 3), (prompt.user_code, prompt.interval))
        self.assertNotIn("device-secret", repr(prompt))
        provider.await_token()
        self.assertEqual([3, 8], provider.sleeps)
        polls = [values for _, values in provider.requests
                 if values.get("grant_type") == "urn:ietf:params:oauth:grant-type:device_code"]
        self.assertEqual(3, len(polls))
        self.assertTrue(all(values == polls[0] for values in polls))
        self.assertRegex(polls[0]["code_verifier"], r"^[A-Za-z0-9_-]{43}$")
        self.assertIsNone(provider._device_verifier)
        self.assertEqual("access-one", provider())
        now[0] += 280
        self.assertEqual("access-two", provider())
        self.assertEqual("refresh_token", provider.requests[-1][1]["grant_type"])
        self.assertEqual("refresh-one", provider.requests[-1][1]["refresh_token"])
        provider.revoke()
        self.assertEqual(["refresh-two"], provider.revocations)
        with self.assertRaisesRegex(OidcDeviceError, "authorization is required"):
            provider()

    def test_device_poll_refresh_and_revoke_requests_share_truthful_sdk_identity(self):
        now = [1000.0]
        provider = OidcDeviceTokenProvider(
            "https://identity.example.test/realms/openepm",
            clock=lambda: now[0], sleeper=lambda delay: now.__setitem__(0, now[0] + delay))

        def response(status, value):
            result = io.BytesIO(json.dumps(value).encode() if value is not None else b"")
            result.status = status
            return result

        pending = HTTPError(provider._token_endpoint, 400, "pending", {},
            io.BytesIO(b'{"error":"authorization_pending"}'))
        provider._opener = Mock()
        provider._opener.open.side_effect = [
            response(200, self.device()), pending, response(200, self.tokens()),
            response(200, self.tokens("access-two", "refresh-two")), response(204, None)]
        provider.begin()
        provider.await_token()
        self.assertEqual("access-one", provider())
        now[0] += 280
        self.assertEqual("access-two", provider())
        provider.revoke()
        calls = provider._opener.open.call_args_list
        self.assertEqual(5, len(calls))
        requests = [call.args[0] for call in calls]
        self.assertEqual([provider._device_endpoint, provider._token_endpoint,
            provider._token_endpoint, provider._token_endpoint,
            provider._revocation_endpoint], [request.full_url for request in requests])
        self.assertTrue(all(request.get_method() == "POST" for request in requests))
        self.assertTrue(all(request.get_header("User-agent") == USER_AGENT
                            for request in requests))
        self.assertEqual("OpenEPM-SDK/0.1.0", USER_AGENT)
        self.assertTrue(all(request.get_header("Content-type") ==
            "application/x-www-form-urlencoded" for request in requests))
        self.assertTrue(all(request.get_header("Authorization") is None
                            for request in requests))
        self.assertTrue(all(call.kwargs == {"timeout": 10.0} for call in calls))
        forms = [parse_qs(request.data.decode("ascii")) for request in requests]
        self.assertTrue(all(form["client_id"] == ["openepm-mcp"] for form in forms))
        self.assertEqual(["openid profile"], forms[0]["scope"])
        verifier = forms[1]["code_verifier"][0]
        self.assertRegex(verifier, r"^[A-Za-z0-9_-]{43}$")
        challenge = urlsafe_b64encode(sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode("ascii")
        self.assertEqual([challenge], forms[0]["code_challenge"])
        self.assertEqual(["S256"], forms[0]["code_challenge_method"])
        self.assertNotIn("code_verifier", forms[0])
        self.assertNotIn("code_challenge", forms[1])
        for form in forms[3:]:
            self.assertTrue({"code_verifier", "code_challenge", "code_challenge_method"}.isdisjoint(form))
        self.assertIsNone(provider._device_code)
        self.assertIsNone(provider._device_verifier)
        self.assertEqual(["urn:ietf:params:oauth:grant-type:device_code"],
                         forms[1]["grant_type"])
        self.assertEqual(forms[1], forms[2])
        self.assertEqual(["refresh_token"], forms[3]["grant_type"])
        self.assertEqual(["refresh-one"], forms[3]["refresh_token"])
        self.assertEqual(["refresh-two"], forms[4]["token"])
        self.assertEqual(["refresh_token"], forms[4]["token_type_hint"])
        with self.assertRaisesRegex(OidcDeviceError, "authorization is required"):
            provider()

    def test_pkce_is_unique_per_begin_and_terminal_states_clear_pending_credentials(self):
        now = [1000.0]
        provider = FakeProvider([(200, self.device()), (200, self.device())], now)
        provider.begin()
        first = provider._device_verifier
        provider.begin()
        second = provider._device_verifier
        self.assertNotEqual(first, second)
        self.assertNotEqual(provider.requests[0][1]["code_challenge"],
                            provider.requests[1][1]["code_challenge"])
        provider.close()
        self.assertIsNone(provider._device_code)
        self.assertIsNone(provider._device_verifier)
        self.assertEqual(0.0, provider._device_expires_at)

        for status, response in ((400, {"error": "access_denied"}),
                (400, {"error": "expired_token"}),
                (400, {"error": "invalid_grant"}),
                (200, self.tokens(refresh=None))):
            with self.subTest(status=status, response=response):
                provider = FakeProvider([(200, self.device()), (status, response)], now)
                provider.begin()
                with self.assertRaises(OidcDeviceError):
                    provider.await_token()
                self.assertIsNone(provider._device_code)
                self.assertIsNone(provider._device_verifier)
                self.assertEqual(0.0, provider._device_expires_at)

        provider = FakeProvider([(200, self.device())], now)
        provider.begin()
        now[0] += 601
        with self.assertRaisesRegex(OidcDeviceError, "expired"):
            provider.await_token()
        self.assertIsNone(provider._device_code)
        self.assertIsNone(provider._device_verifier)
        provider = FakeProvider([(200, self.device())], now)
        provider.begin()
        provider.revoke()
        self.assertIsNone(provider._device_code)
        self.assertIsNone(provider._device_verifier)

    def test_failed_or_malformed_begin_never_retains_a_verifier(self):
        for response in ((400, {"error": "invalid_request"}),
                         (200, self.device(expires_in=10))):
            with self.subTest(response=response):
                provider = FakeProvider([(200, self.device()), response], [1000.0])
                provider.begin()
                with self.assertRaises(OidcDeviceError):
                    provider.begin()
                self.assertIsNone(provider._device_code)
                self.assertIsNone(provider._device_verifier)
                self.assertEqual(0.0, provider._device_expires_at)

        provider = OidcDeviceTokenProvider("https://identity.example.test/realms/openepm")
        valid = io.BytesIO(json.dumps(self.device()).encode())
        valid.status = 200
        provider._opener = Mock()
        provider._opener.open.side_effect = [valid, URLError("fixture unavailable")]
        provider.begin()
        with self.assertRaisesRegex(OidcDeviceError, "endpoint is unavailable"):
            provider.begin()
        self.assertIsNone(provider._device_code)
        self.assertIsNone(provider._device_verifier)
        self.assertEqual(0.0, provider._device_expires_at)

    def test_device_poll_network_failure_preserves_same_verifier_for_retry(self):
        now = [1000.0]
        sleeps = []

        def sleep(delay):
            sleeps.append(delay)
            now[0] += delay

        provider = OidcDeviceTokenProvider(
            "https://identity.example.test/realms/openepm",
            clock=lambda: now[0], sleeper=sleep)
        device = io.BytesIO(json.dumps(self.device()).encode())
        device.status = 200
        tokens = io.BytesIO(json.dumps(self.tokens()).encode())
        tokens.status = 200
        provider._opener = Mock()
        provider._opener.open.side_effect = [device, URLError("fixture unavailable"), tokens]
        provider.begin()
        verifier = provider._device_verifier
        with self.assertRaisesRegex(OidcDeviceError, "endpoint is unavailable"):
            provider.await_token()
        self.assertEqual(verifier, provider._device_verifier)
        self.assertIsNotNone(provider._device_code)
        self.assertEqual(6, provider._interval)
        self.assertEqual(1006.0, provider._device_retry_not_before)
        provider.await_token()
        self.assertEqual([6.0], sleeps)
        self.assertEqual(0.0, provider._device_retry_not_before)
        first, second = provider._opener.open.call_args_list[1:]
        self.assertEqual(first.args[0].data, second.args[0].data)
        self.assertEqual([verifier], parse_qs(first.args[0].data.decode())["code_verifier"])
        self.assertIsNone(provider._device_code)
        self.assertIsNone(provider._device_verifier)
        self.assertEqual("access-one", provider())

    def test_malformed_successful_poll_response_clears_pending_credentials(self):
        for raw in (b'{invalid', b'[]', b'x' * 65537):
            with self.subTest(response_bytes=len(raw)):
                provider = OidcDeviceTokenProvider(
                    "https://identity.example.test/realms/openepm", clock=lambda: 1000.0)
                device = io.BytesIO(json.dumps(self.device()).encode())
                device.status = 200
                malformed = io.BytesIO(raw)
                malformed.status = 200
                provider._opener = Mock()
                provider._opener.open.side_effect = [device, malformed]
                provider.begin()
                with self.assertRaises(OidcDeviceError):
                    provider.await_token()
                self.assertTrue(malformed.closed)
                self.assertIsNone(provider._device_code)
                self.assertIsNone(provider._device_verifier)
                self.assertEqual(0.0, provider._device_expires_at)

    def test_poll_response_read_network_failures_retry_but_protocol_errors_terminate(self):
        failures = (TimeoutError("fixture timeout"), URLError("fixture unavailable"),
                    OSError("fixture disconnected"), IncompleteRead(b"partial", 10),
                    BadStatusLine("fixture invalid status"))
        for failure in failures:
            with self.subTest(failure=type(failure).__name__):
                now = [1000.0]
                sleeps = []

                def sleep(delay):
                    sleeps.append(delay)
                    now[0] += delay

                provider = OidcDeviceTokenProvider(
                    "https://identity.example.test/realms/openepm",
                    clock=lambda: now[0], sleeper=sleep)
                device = io.BytesIO(json.dumps(self.device()).encode())
                device.status = 200
                broken = Mock(status=200)
                broken.read.side_effect = failure
                tokens = io.BytesIO(json.dumps(self.tokens()).encode())
                tokens.status = 200
                provider._opener = Mock()
                provider._opener.open.side_effect = [device, broken, tokens]
                provider.begin()
                verifier = provider._device_verifier
                with self.assertRaises(OidcDeviceError):
                    provider.await_token()
                broken.close.assert_called_once_with()
                if isinstance(failure, BadStatusLine):
                    self.assertIsNone(provider._device_code)
                    self.assertIsNone(provider._device_verifier)
                    continue
                self.assertIsNotNone(provider._device_code)
                self.assertEqual(verifier, provider._device_verifier)
                provider.await_token()
                self.assertEqual([6.0], sleeps)
                self.assertEqual(0.0, provider._device_retry_not_before)
                first, second = provider._opener.open.call_args_list[1:]
                self.assertEqual(first.args[0].data, second.args[0].data)
                self.assertIsNone(provider._device_code)
                self.assertIsNone(provider._device_verifier)
                self.assertEqual("access-one", provider())

    def test_repeated_slow_down_persists_increased_interval_across_caller_retry(self):
        now = [1000.0]
        sleeps = []

        def sleep(delay):
            sleeps.append(delay)
            now[0] += delay

        provider = OidcDeviceTokenProvider(
            "https://identity.example.test/realms/openepm",
            clock=lambda: now[0], sleeper=sleep)
        device = io.BytesIO(json.dumps(self.device(interval=30)).encode())
        device.status = 200
        tokens = io.BytesIO(json.dumps(self.tokens()).encode())
        tokens.status = 200

        def pending(error):
            return HTTPError(provider._token_endpoint, 400, error, {},
                io.BytesIO(json.dumps({"error": error}).encode()))

        provider._opener = Mock()
        provider._opener.open.side_effect = [device, pending("slow_down"),
            pending("slow_down"), URLError("fixture unavailable"),
            pending("authorization_pending"), URLError("fixture unavailable again"), tokens]
        provider.begin()
        with self.assertRaisesRegex(OidcDeviceError, "endpoint is unavailable"):
            provider.await_token()
        self.assertEqual([35, 40], sleeps)
        self.assertEqual(80, provider._interval)
        self.assertEqual(1155.0, provider._device_retry_not_before)
        # Caller retry observes network backoff on the already increased
        # issuer interval while preserving the exact pending PKCE exchange.
        with self.assertRaisesRegex(OidcDeviceError, "endpoint is unavailable"):
            provider.await_token()
        self.assertEqual([35, 40, 80.0, 80], sleeps)
        self.assertEqual(160, provider._interval)
        self.assertEqual(1395.0, provider._device_retry_not_before)
        provider.await_token()
        self.assertEqual([35, 40, 80.0, 80, 160.0], sleeps)
        polls = [call.args[0].data for call in provider._opener.open.call_args_list[1:]]
        self.assertEqual(6, len(polls))
        self.assertTrue(all(form == polls[0] for form in polls))
        self.assertEqual("access-one", provider())

    def test_caller_retry_waits_only_remaining_network_delay(self):
        for elapsed, expected_sleeps in ((2, [4.0]), (10, [])):
            with self.subTest(elapsed=elapsed):
                now = [1000.0]
                sleeps = []

                def sleep(delay):
                    sleeps.append(delay)
                    now[0] += delay

                provider = OidcDeviceTokenProvider(
                    "https://identity.example.test/realms/openepm",
                    clock=lambda: now[0], sleeper=sleep)
                device = io.BytesIO(json.dumps(self.device()).encode())
                device.status = 200
                tokens = io.BytesIO(json.dumps(self.tokens()).encode())
                tokens.status = 200
                provider._opener = Mock()
                provider._opener.open.side_effect = [device, URLError("fixture unavailable"), tokens]
                provider.begin()
                with self.assertRaisesRegex(OidcDeviceError, "endpoint is unavailable"):
                    provider.await_token()
                now[0] += elapsed
                provider.await_token()
                self.assertEqual(expected_sleeps, sleeps)
                self.assertEqual(3, provider._opener.open.call_count)
                self.assertEqual(0.0, provider._device_retry_not_before)

    def test_network_retry_expiry_does_not_make_another_token_request(self):
        now = [1000.0]
        sleeps = []

        def sleep(delay):
            sleeps.append(delay)
            now[0] += delay

        provider = OidcDeviceTokenProvider(
            "https://identity.example.test/realms/openepm",
            clock=lambda: now[0], sleeper=sleep)
        device = io.BytesIO(json.dumps(self.device(interval=30, expires_in=30)).encode())
        device.status = 200
        provider._opener = Mock()
        provider._opener.open.side_effect = [device, URLError("fixture unavailable")]
        provider.begin()
        with self.assertRaisesRegex(OidcDeviceError, "endpoint is unavailable"):
            provider.await_token()
        self.assertEqual(60, provider._interval)
        self.assertEqual(1030.0, provider._device_retry_not_before)
        with self.assertRaisesRegex(OidcDeviceError, "authorization expired"):
            provider.await_token()
        self.assertEqual([30.0], sleeps)
        self.assertEqual(2, provider._opener.open.call_count)
        self.assertIsNone(provider._device_code)
        self.assertIsNone(provider._device_verifier)
        self.assertEqual(0.0, provider._device_retry_not_before)

    def test_device_poll_requires_both_pending_code_and_verifier(self):
        for missing in ("_device_code", "_device_verifier"):
            with self.subTest(missing=missing):
                provider = FakeProvider([(200, self.device())], [1000.0])
                provider.begin()
                setattr(provider, missing, None)
                with self.assertRaisesRegex(OidcDeviceError, "has not started"):
                    provider.await_token()
                self.assertEqual(1, len(provider.requests))
                provider.close()

    def test_denial_and_refresh_failure_clear_sensitive_state(self):
        now = [1000.0]
        denied = FakeProvider([(200, self.device()),
                               (400, {"error": "access_denied"})], now)
        denied.begin()
        with self.assertRaisesRegex(OidcDeviceError, "was denied"):
            denied.await_token()

        provider = FakeProvider([(200, self.device()),
            (200, self.tokens()), (400, {"error": "invalid_grant"})], now)
        provider.begin(); provider.await_token(); now[0] += 280
        with self.assertRaisesRegex(OidcDeviceError, "refresh failed"):
            provider()
        with self.assertRaisesRegex(OidcDeviceError, "authorization is required"):
            provider()

    def test_refresh_diagnostics_are_allowlisted_and_no_token_is_not_revocation(self):
        for oauth_error in ("invalid_grant", "private-token-user@example.test", {"secret": 1}):
            with self.subTest(oauth_error=oauth_error):
                now = [1000.0]
                provider = FakeProvider([(200, self.device()), (200, self.tokens()),
                    (400, {"error": oauth_error, "error_description": "private secret"})], now)
                self.assertFalse(provider.revoke())
                provider.begin()
                provider.await_token()
                now[0] += 280
                with self.assertRaises(OidcDeviceError) as failure:
                    provider()
                expected = {"phase": "refresh", "failure": "protocol_error", "httpStatus": 400}
                if oauth_error == "invalid_grant":
                    expected["oauthError"] = "invalid_grant"
                self.assertEqual(expected, failure.exception.diagnostics())
                self.assertNotIn("private", str(failure.exception))
                self.assertFalse(provider.revoke())
                self.assertEqual([], provider.revocations)
                self.assertIsNone(provider._refresh_token)
                self.assertIsNone(provider._access_token)
                self.assertEqual(3, len(provider.requests))
                provider.close()

    def test_revoke_returns_true_only_for_an_actual_accepted_request(self):
        provider = FakeProvider([(200, self.device()), (200, self.tokens())], [1000.0])
        provider.begin()
        provider.await_token()
        provider.revocation_statuses.append(204)
        self.assertIs(True, provider.revoke())
        self.assertIs(False, provider.revoke())
        self.assertEqual(["refresh-one"], provider.revocations)

    def test_protocol_errors_keep_safe_phase_and_http_status(self):
        denied = FakeProvider([(403, {"error": "unauthorized_client",
            "error_description": "private identity"})], [1000.0])
        with self.assertRaises(OidcDeviceError) as failure:
            denied.begin()
        self.assertEqual({"phase": "device_authorization", "failure": "protocol_error",
            "httpStatus": 403, "oauthError": "unauthorized_client"}, failure.exception.diagnostics())
        provider = FakeProvider([(200, self.device()),
            (400, {"error": "access_denied", "error_description": "private identity"})], [1000.0])
        provider.begin()
        with self.assertRaises(OidcDeviceError) as failure:
            provider.await_token()
        self.assertEqual({"phase": "device_token", "failure": "protocol_error",
            "httpStatus": 400, "oauthError": "access_denied"}, failure.exception.diagnostics())
        self.assertIsNone(provider._device_code)
        self.assertIsNone(provider._device_verifier)

    def test_refresh_network_and_invalid_response_diagnostics_without_retry(self):
        for reply, expected in ((URLError("private address"), {"failure": "transport"}),
                (b"private-not-json", {"failure": "invalid_response", "httpStatus": 502}),
                (b'{"number":' + b'9' * 5000 + b'}',
                 {"failure": "invalid_response", "httpStatus": 502})):
            with self.subTest(expected=expected):
                now = [1000.0]
                provider = FakeProvider([(200, self.device()), (200, self.tokens())], now)
                provider.begin()
                provider.await_token()
                now[0] += 280
                provider._post_form = OidcDeviceTokenProvider._post_form.__get__(provider)
                provider._opener = Mock()
                if isinstance(reply, Exception):
                    provider._opener.open.side_effect = reply
                else:
                    response = io.BytesIO(reply)
                    response.status = 502
                    provider._opener.open.return_value = response
                with self.assertRaises(OidcDeviceError) as failure:
                    provider()
                self.assertEqual({"phase": "refresh", **expected}, failure.exception.diagnostics())
                self.assertEqual(1, provider._opener.open.call_count)
                # The uncertain request is never retried. Only explicit logout
                # may use the inaccessible-to-output retained refresh credential.
                self.assertEqual("refresh-one", provider._refresh_token)
                self.assertTrue(provider.revoke())
                self.assertEqual(["refresh-one"], provider.revocations)
                provider.close()

    def test_revocation_response_read_failure_is_safe_and_keeps_retry_credential(self):
        provider = FakeProvider([(200, self.device()), (200, self.tokens())], [1000.0])
        provider.begin()
        provider.await_token()
        provider._post_revoke = OidcDeviceTokenProvider._post_revoke.__get__(provider)
        response = Mock(status=200)
        response.read.side_effect = IncompleteRead(b"private body", 20)
        provider._opener = Mock()
        provider._opener.open.return_value = response
        with self.assertRaises(OidcDeviceError) as failure:
            provider.revoke()
        self.assertEqual({"phase": "revocation", "failure": "transport", "httpStatus": 200},
                         failure.exception.diagnostics())
        self.assertIsNone(provider._access_token)
        self.assertEqual("refresh-one", provider._refresh_token)
        response.close.assert_called_once()
        provider.close()
        self.assertIsNone(provider._refresh_token)

    def test_revocation_close_failure_has_safe_diagnostics_and_never_confirms(self):
        provider = FakeProvider([(200, self.device()), (200, self.tokens())], [1000.0])
        provider.begin()
        provider.await_token()
        provider._post_revoke = OidcDeviceTokenProvider._post_revoke.__get__(provider)
        response = Mock(status=204)
        response.read.return_value = b""
        response.close.side_effect = OSError("private network detail")
        provider._opener = Mock()
        provider._opener.open.return_value = response
        with self.assertRaises(OidcDeviceError) as failure:
            provider.revoke()
        self.assertEqual({"phase": "revocation", "failure": "transport", "httpStatus": 204},
                         failure.exception.diagnostics())
        self.assertEqual(1, provider._opener.open.call_count)
        self.assertIsNone(provider._access_token)
        self.assertTrue(provider._revocation_pending)
        provider.close()
        self.assertIsNone(provider._refresh_token)

    def test_failed_revocation_fails_closed_and_can_be_retried_exactly(self):
        now = [1000.0]
        provider = FakeProvider([(200, self.device()),
                                 (200, self.tokens())], now)
        provider.begin()
        provider.await_token()
        provider.revocation_statuses.extend((
            OidcDeviceError("OIDC session revocation failed"), 503, 204))

        with self.assertRaisesRegex(OidcDeviceError, "revocation failed"):
            provider.revoke()
        with self.assertRaisesRegex(OidcDeviceError, "authorization is required"):
            provider()
        with self.assertRaisesRegex(OidcDeviceError, "revocation must be retried"):
            provider.begin()

        with self.assertRaisesRegex(OidcDeviceError, "revocation failed"):
            provider.revoke()
        provider.revoke()
        self.assertEqual(["refresh-one"] * 3, provider.revocations)
        with self.assertRaisesRegex(OidcDeviceError, "authorization is required"):
            provider()
        provider.responses.append((200, self.device()))
        provider.begin()

    def test_malformed_responses_and_unsafe_configuration_fail_closed(self):
        for issuer in ("http://identity.example.test/realms/openepm",
                       "https://user@identity.example.test/realms/openepm",
                       "https://identity.example.test/realms/openepm?x=1"):
            with self.subTest(issuer=issuer), self.assertRaises(ValueError):
                OidcDeviceTokenProvider(issuer)
        now = [1000.0]
        for changes in ({"verification_uri": "http://identity.test/device"},
                        {"expires_in": 10}, {"interval": 60},
                        {"device_code": "bad\nvalue"}):
            with self.subTest(changes=changes):
                provider = FakeProvider([(200, self.device(**changes))], now)
                with self.assertRaises(OidcDeviceError):
                    provider.begin()
        provider = FakeProvider([(200, self.device()), (200, self.tokens(
            refresh=None))], now)
        provider.begin()
        with self.assertRaisesRegex(OidcDeviceError, "credential"):
            provider.await_token()


if __name__ == "__main__":
    unittest.main()
