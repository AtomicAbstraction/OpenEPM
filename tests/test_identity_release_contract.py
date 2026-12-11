from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import yaml

from scripts import openepm_release_ingress


ROOT = Path(__file__).parents[1]


class IdentityReleaseContractTests(unittest.TestCase):
    def test_retired_external_identity_profile_has_no_proxy_asset(self):
        self.assertFalse(
            (ROOT / "deploy/proxy/openepm-external.yaml.template").exists())

    def test_image_is_optimized_postgres_and_uses_fixed_wrapper(self):
        source = (ROOT / "deploy/identity/Dockerfile").read_text()
        self.assertIn("KC_DB=postgres", source)
        self.assertLess(source.index("COPY --from=group-claim-provider"),
                        source.index("kc.sh build"))
        runtime = source.split("AS runtime", 1)[1]
        self.assertNotIn("COPY --from=group-claim-provider", runtime)
        self.assertIn('USER 1000:1000', source)
        self.assertIn('ENTRYPOINT ["/opt/openepm/bin/openepm-keycloak-entrypoint"]', source)

    def test_wrapper_rejects_missing_or_insecure_configuration_before_keycloak(self):
        wrapper = ROOT / "deploy/identity/openepm-keycloak-entrypoint.sh"
        result = subprocess.run(["/bin/sh", str(wrapper)], text=True,
                                capture_output=True, check=False)
        self.assertEqual(78, result.returncode)
        self.assertIn("KC_HOSTNAME", result.stderr)

    def test_compose_supplies_only_secret_files_and_private_network(self):
        compose = yaml.safe_load((ROOT / "deploy/release/compose.identity.yaml").read_text())
        identity = compose["services"]["identity"]
        self.assertEqual(["application", "control"], identity["networks"])
        self.assertNotIn("ports", identity)
        self.assertIn("/health/ready", " ".join(identity["healthcheck"]["test"]))
        self.assertEqual("127.0.0.1", identity["environment"]["KC_HTTP_MANAGEMENT_HOST"])
        self.assertEqual("http", identity["environment"]["KC_HTTP_MANAGEMENT_SCHEME"])
        self.assertIn(r"printf '%s\r\n'", identity["healthcheck"]["test"][-1])
        self.assertEqual("https://${EPM_IDENTITY_PUBLIC_HOST:?set the public identity hostname}",
                         identity["environment"]["KC_HOSTNAME"])
        self.assertIn(
            "/opt/keycloak/data:rw,noexec,nosuid,nodev,size=64m,"
            "uid=1000,gid=1000,mode=0700",
            identity["tmpfs"],
        )
        for key in ("KC_DB_URL_FILE", "KC_DB_USERNAME_FILE",
                    "KC_DB_PASSWORD_FILE", "KC_BOOTSTRAP_ADMIN_PASSWORD_FILE",
                    "KC_HTTPS_CERTIFICATE_FILE",
                    "KC_HTTPS_CERTIFICATE_KEY_FILE"):
            self.assertTrue(identity["environment"][key].startswith("/run/secrets/"))
        wrapper=(ROOT/'deploy/identity/openepm-keycloak-entrypoint.sh').read_text()
        self.assertIn('--http-enabled=false',wrapper)
        self.assertIn('--https-port=8443',wrapper)

    def test_bundled_internal_identity_uses_explicit_private_ca(self):
        identity=yaml.safe_load(
            (ROOT/'deploy/release/compose.identity.yaml').read_text())
        services=identity['services']
        for service in ('platform','workspace','router','web'):
            self.assertIn('keycloak_internal_ca_certificate',
                          services[service]['secrets'])
            self.assertEqual('/run/secrets/keycloak_internal_ca_certificate',
                services[service]['environment']['SSL_CERT_FILE'])
        for service in ('keycloak-bootstrap',):
            self.assertIn('keycloak_internal_ca_certificate',
                          services[service]['secrets'])
        self.assertIn('keycloak_internal_ca_certificate', services['proxy']['secrets'])
        for name in ('keycloak_internal_ca_certificate', 'keycloak_internal_tls_certificate', 'keycloak_internal_tls_private_key'):
            self.assertTrue(identity['secrets'][name]['file'].endswith('/' + name))
        self.assertIn('keycloak_internal_tls_certificate',
                      services['identity']['secrets'])
        self.assertIn('keycloak_internal_tls_private_key',
                      services['identity']['secrets'])
        environment=(ROOT/'deploy/release/openepm.env.example').read_text()
        self.assertIn('EPM_KEYCLOAK_DIRECTORY_URL=https://identity:8443',
                      environment)
        self.assertNotIn('EPM_KEYCLOAK_DIRECTORY_URL=http://identity:8080',
                         environment)

    def test_proxy_identity_route_is_exact_host_and_fixed_service(self):
        source = (ROOT / "deploy/proxy/openepm-base.yaml.template").read_text()
        self.assertIn("Host(`__EPM_IDENTITY_PUBLIC_HOST__`)", source)
        rendered = source.replace("__EPM_PUBLIC_HOST__", "epm.example.test").replace(
            "__EPM_IDENTITY_PUBLIC_HOST__", "identity.example.test")
        config = yaml.safe_load(rendered)
        self.assertEqual("identity", config["http"]["routers"]["identity"]["service"])
        identity=config["http"]["services"]["identity"]["loadBalancer"]
        self.assertEqual("https://identity:8443",identity["servers"][0]["url"])
        self.assertEqual('identity-internal',identity['serversTransport'])
        self.assertEqual(['/run/secrets/keycloak_internal_ca_certificate'],
            config['http']['serversTransports']['identity-internal']['rootCAs'])

    def test_personal_mcp_route_preserves_the_path_for_router_authorization(self):
        source = (ROOT / "deploy/proxy/openepm-base.yaml.template").read_text()
        config = yaml.safe_load(source)["http"]
        personal = config["routers"]["application-personal"]
        application = config["routers"]["application"]
        self.assertEqual(
            "Host(`__EPM_PUBLIC_HOST__`) && PathPrefix(`/api/application/mcp/users/`)",
            personal["rule"])
        self.assertGreater(personal["priority"], len(application["rule"]))
        self.assertEqual(personal["entryPoints"], ["websecure"])
        self.assertEqual(personal["tls"], {})
        self.assertEqual(personal["middlewares"], ["security-headers"])
        self.assertEqual(personal["service"], application["service"])
        self.assertEqual(application["middlewares"], ["application-prefix", "security-headers"])

    def test_packaged_proxy_preserves_mcp_challenge_paths_and_routes_oauth_metadata(self):
        source = (ROOT / "deploy/proxy/openepm-base.yaml.template").read_text()
        routers = yaml.safe_load(source)["http"]["routers"]
        for name in ("application", "platform", "workspace"):
            with self.subTest(listener=name):
                canonical = routers[name + "-mcp"]
                self.assertEqual(canonical["rule"],
                    f"Host(`__EPM_PUBLIC_HOST__`) && Path(`/api/{name}/mcp`)")
                self.assertEqual(canonical["service"], routers[name]["service"])
                self.assertEqual(canonical["entryPoints"], ["websecure"])
                self.assertEqual(canonical["tls"], {})
                self.assertEqual(canonical["middlewares"], ["security-headers"])
                self.assertGreater(canonical["priority"], routers[name]["priority"])
                self.assertGreater(routers[name]["priority"], routers["web"]["priority"])
        self.assertGreater(routers["browser-platform"]["priority"], routers["platform"]["priority"])
        self.assertGreater(routers["application-personal"]["priority"], routers["application"]["priority"])
        metadata = routers["mcp-resource-metadata"]
        self.assertEqual(metadata["rule"],
            "Host(`__EPM_PUBLIC_HOST__`) && (Path(`/.well-known/oauth-protected-resource`)"
            " || PathPrefix(`/.well-known/oauth-protected-resource/`))")
        self.assertEqual(metadata["entryPoints"], ["websecure"])
        self.assertEqual(metadata["tls"], {})
        self.assertEqual(metadata["middlewares"], ["security-headers"])
        self.assertGreater(metadata["priority"], routers["web"]["priority"])
        self.assertEqual(metadata["service"], routers["application"]["service"])

    def test_packaged_prefixes_match_complete_segments_before_browser_fallback(self):
        source = (ROOT / "deploy/proxy/openepm-base.yaml.template").read_text()
        routers = yaml.safe_load(source)["http"]["routers"]
        for name, path in (
            ("application", "/api/application"),
            ("workspace", "/api/workspace"),
            ("platform", "/api/platform"),
            ("browser-platform", "/api/platform/browser"),
        ):
            with self.subTest(router=name):
                self.assertEqual(routers[name]["rule"],
                    f"Host(`__EPM_PUBLIC_HOST__`) && (Path(`{path}`) || PathPrefix(`{path}/`))")

    def test_ingress_probe_rejects_the_browser_directory_routed_to_mcp(self):
        class Unauthorized:
            status = 401

            def __init__(self, challenge):
                self.challenge = challenge

            def getheader(self, name):
                return self.challenge if name == "WWW-Authenticate" else None

        with patch.object(openepm_release_ingress, "certificate_context", return_value=(None, b"")), \
                patch.object(openepm_release_ingress, "request", side_effect=(
                    (Unauthorized(None), b""),
                    (Unauthorized("Bearer"), b""),
                )) as request, self.assertRaisesRegex(
                    openepm_release_ingress.IngressCheckError, "Browser authorization boundary"):
            openepm_release_ingress.verify_ingress("127.0.0.1:443", "epm.example.test",
                "https://identity.example.test/realms/openepm", Path("fixture.pem"), "core")
        self.assertEqual([call.args[-1] for call in request.call_args_list],
                         ["/api/session-identity", "/api/applications"])

    def test_public_browser_is_only_reached_through_confidential_gateway(self):
        compose = yaml.safe_load(
            (ROOT / "deploy/release/compose.yaml").read_text())
        gateway = compose["services"]["browser-gateway"]
        store = compose["services"]["browser-session-store"]
        self.assertNotIn("ports", gateway)
        self.assertNotIn("ports", store)
        self.assertEqual(
            ["browser_gateway_config", "browser_gateway_alpha_config",
             "keycloak_web_client_secret"], gateway["secrets"])
        self.assertIn("browser-session-store", gateway["depends_on"])
        self.assertIn("platform", gateway["depends_on"])
        self.assertEqual("999:1000", store["user"])

        source = (ROOT / "deploy/proxy/openepm-base.yaml.template").read_text()
        rendered = source.replace("__EPM_PUBLIC_HOST__", "epm.example.test").replace(
            "__EPM_IDENTITY_PUBLIC_HOST__", "identity.example.test")
        config = yaml.safe_load(rendered)["http"]
        self.assertEqual("browser-gateway", config["routers"]["web"]["service"])
        browser = config["routers"]["browser-platform"]
        self.assertEqual("browser-gateway", browser["service"])
        self.assertGreater(browser["priority"], 0)
        self.assertEqual(
            "http://browser-gateway:4180",
            config["services"]["browser-gateway"]["loadBalancer"]
                ["servers"][0]["url"])

    def test_every_public_epm_listener_receives_exact_oidc_contract(self):
        compose = yaml.safe_load((ROOT / "deploy/release/compose.yaml").read_text())
        expected = {"EPM_OIDC_ISSUER", "EPM_OIDC_JWKS_URL",
                    "EPM_OIDC_AUD_MCP", "EPM_OIDC_AUD_WEB"}
        for service in ("platform", "workspace", "router", "web"):
            self.assertTrue(expected.issubset(
                compose["services"][service]["environment"]))

    def test_worker_readiness_uses_release_secret_files_and_loop_freshness(self):
        compose=yaml.safe_load((ROOT/'deploy/release/compose.yaml').read_text())
        worker=compose['services']['worker']
        self.assertEqual(worker['healthcheck']['test'],
            ['CMD','python','-m','scripts.check_postgres_worker_health'])
        self.assertEqual(worker['environment']['EPM_WORKER_HEARTBEAT_FILE'],
                         '/tmp/openepm-worker-heartbeat')
        for key in ('EPM_PG_WORKER_DSN_FILE','EPM_PG_RUNTIME_DSN_FILE',
                    'EPM_PG_PREVIEW_SECRET_FILE'):
            self.assertTrue(worker['environment'][key].startswith('/run/secrets/'))

    def test_listener_readiness_proves_jwks_roles_and_current_schema(self):
        compose=yaml.safe_load((ROOT/'deploy/release/compose.yaml').read_text())
        probe=(ROOT/'scripts/check_postgres_mcp_health.py').read_text()
        readiness=(ROOT/'epm_core/postgres_listener_readiness.py').read_text()
        self.assertIn('assert_oidc_readiness(audiences)',probe)
        self.assertIn("('mcp', 'EPM_OIDC_AUD_MCP')", probe)
        self.assertIn("('web', 'EPM_OIDC_AUD_WEB')", probe)
        self.assertIn('assert_listener_database_readiness()',probe)
        self.assertIn("('liveness', 'unsigned-denial', 'readiness')",probe)
        self.assertIn("to_regprocedure('epm.current_schema_version()')",
                      readiness)
        self.assertIn('epm.current_schema_version()', readiness)
        for service in ('platform','workspace','router','web'):
            self.assertEqual(compose['services'][service]['healthcheck']['test'],
                ['CMD','python','-m','scripts.check_postgres_mcp_health'])

    def test_release_enables_oidc_and_resolves_dsns_from_secret_files(self):
        compose = yaml.safe_load((ROOT / "deploy/release/compose.yaml").read_text())
        self.assertEqual("oidc", compose["x-oidc-environment"]["EPM_AUTH_MODE"])
        self.assertEqual("${EPM_OIDC_ALLOW_INTERNAL_HTTP_JWKS:-}",
                         compose["x-oidc-environment"]
                         ["EPM_OIDC_ALLOW_INTERNAL_HTTP_JWKS"])
        expected = {
            "workspace": {
                "EPM_PG_LIFECYCLE_DSN_FILE": "/run/secrets/epm_lifecycle_dsn",
                "EPM_PG_SECURITY_DSN_FILE": "/run/secrets/epm_security_dsn",
                "EPM_PG_PREVIEW_SECRET_FILE": "/run/secrets/epm_preview_secret",
            },
            "router": {
                "EPM_PG_ACCESS_DSN_FILE": "/run/secrets/epm_access_dsn",
                "EPM_PG_RUNTIME_DSN_FILE": "/run/secrets/epm_runtime_dsn",
                "EPM_PG_SECURITY_DSN_FILE": "/run/secrets/epm_security_dsn",
                "EPM_PG_PREVIEW_SECRET_FILE": "/run/secrets/epm_preview_secret",
            },
            "web": {
                "EPM_PG_ACCESS_DSN_FILE": "/run/secrets/epm_access_dsn",
                "EPM_PG_RUNTIME_DSN_FILE": "/run/secrets/epm_runtime_dsn",
                "EPM_PG_LIFECYCLE_DSN_FILE": "/run/secrets/epm_lifecycle_dsn",
                "EPM_PG_SECURITY_DSN_FILE": "/run/secrets/epm_security_dsn",
                "EPM_PG_PREVIEW_SECRET_FILE": "/run/secrets/epm_preview_secret",
            },
        }
        for service, values in expected.items():
            environment = compose["services"][service]["environment"]
            for key, value in values.items():
                self.assertEqual(value, environment[key], (service, key))
            for key in ("EPM_PG_ACCESS_DSN", "EPM_PG_RUNTIME_DSN",
                        "EPM_PG_SECURITY_DSN", "EPM_PG_LIFECYCLE_DSN",
                        "EPM_PG_PREVIEW_SECRET_HEX"):
                self.assertNotIn(key, environment, (service, key))
        for secret in ("epm_lifecycle_dsn", "epm_security_dsn"):
            self.assertIn(secret, compose["services"]["web"]["secrets"])

    def test_directory_credential_is_limited_to_bootstrap_and_platform(self):
        core = yaml.safe_load((ROOT / "deploy/release/compose.yaml").read_text())
        identity = yaml.safe_load(
            (ROOT / "deploy/release/compose.identity.yaml").read_text())
        secret = "keycloak_directory_client_secret"
        self.assertIn(secret, core["services"]["platform"]["secrets"])
        self.assertEqual("${EPM_KEYCLOAK_DIRECTORY_URL:-https://identity:8443}",
            core["services"]["platform"]["environment"]
                ["EPM_KEYCLOAK_DIRECTORY_URL"])
        self.assertEqual("/run/secrets/epm_provision_dsn",
            core["services"]["platform"]["environment"]
                ["EPM_PG_PROVISION_DSN_FILE"])
        self.assertNotIn("EPM_PG_PROVISION_DSN",
                         core["services"]["platform"]["environment"])
        for service, value in core["services"].items():
            if service != "platform":
                self.assertNotIn(secret, value.get("secrets", []), service)

    def test_retired_broker_and_mail_secrets_are_absent(self):
        core = yaml.safe_load((ROOT / "deploy/release/compose.yaml").read_text())
        identity = yaml.safe_load(
            (ROOT / "deploy/release/compose.identity.yaml").read_text())
        for secret in ("keycloak_google_client_id", "keycloak_google_client_secret",
                       "keycloak_smtp_password"):
            for service, value in core["services"].items():
                self.assertNotIn(secret, value.get("secrets", []), service)
            for service, value in identity["services"].items():
                self.assertNotIn(secret, value.get("secrets", []), service)
            self.assertNotIn(secret, identity.get("secrets", {}))

    def test_initial_native_password_is_limited_to_identity_bootstrap(self):
        core = yaml.safe_load((ROOT / "deploy/release/compose.yaml").read_text())
        identity = yaml.safe_load(
            (ROOT / "deploy/release/compose.identity.yaml").read_text())
        secret = "keycloak_initial_admin_password"
        for service, value in core["services"].items():
            self.assertNotIn(secret, value.get("secrets", []), service)
        for service, value in identity["services"].items():
            if service == "keycloak-bootstrap":
                self.assertIn(secret, value.get("secrets", []), service)
            else:
                self.assertNotIn(secret, value.get("secrets", []), service)

    def test_web_client_secret_is_limited_to_identity_bootstrap_and_gateway(self):
        core = yaml.safe_load((ROOT / "deploy/release/compose.yaml").read_text())
        identity = yaml.safe_load(
            (ROOT / "deploy/release/compose.identity.yaml").read_text())
        secret = "keycloak_web_client_secret"
        self.assertIn(secret, core["secrets"])
        for service, value in core["services"].items():
            if service == "browser-gateway":
                self.assertIn(secret, value.get("secrets", []), service)
            else:
                self.assertNotIn(secret, value.get("secrets", []), service)
        for service, value in identity["services"].items():
            if service == "keycloak-bootstrap":
                self.assertIn(secret, value.get("secrets", []), service)
            else:
                self.assertNotIn(secret, value.get("secrets", []), service)
        for service in ("keycloak-bootstrap",):
            self.assertIn(secret, identity["services"][service]["secrets"])
        for service, value in identity["services"].items():
            if service != "keycloak-bootstrap":
                self.assertNotIn(secret, value.get("secrets", []), service)


if __name__ == "__main__":
    unittest.main()
