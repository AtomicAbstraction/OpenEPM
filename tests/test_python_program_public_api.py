"""Public Python registry contracts; no authored Python executes here."""
import unittest
from unittest import mock

from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_access import VerifiedIdentity
from epm_core.postgres_capability_contract import filter_catalog
from epm_core.postgres_language_v2 import PostgresLanguageV2
from epm_core.postgres_python_program_repository import (
    ACTIVATE, DEACTIVATE, LIST, READ, SAVE, _current_program_read)
from epm_core.current_python_contract import parse_program_mutation
from epm_core.postgres_python_environments import (
    ApprovedPythonEnvironment, REGISTER, READ as ENVIRONMENT_READ,
    LIST as ENVIRONMENT_LIST, PROFILE_LIST)


SCOPE = ApplicationScope("w", "a")


class PythonProgramPublicApiTests(unittest.TestCase):
    def language(self):
        return PostgresLanguageV2("dsn", identity=VerifiedIdentity(
            "https://issuer.example", "subject"), preview_secret=b"s" * 32)

    def test_catalog_exposes_only_reachable_registry_operations(self):
        catalog = filter_catalog(PostgresLanguageV2.catalog(), [])['functions']
        for function in (SAVE, READ, LIST, ACTIVATE, DEACTIVATE):
            self.assertIn(function, catalog)
            self.assertEqual([], catalog[function]['requiredCapabilities'])
        self.assertIn("python.program.build", catalog)
        self.assertEqual("rule_run",catalog["python.program.build"]["permission"])
        self.assertIn("python.program.run", catalog)
        self.assertEqual("rule_run",catalog["python.program.run"]["permission"])
        self.assertIn(REGISTER,catalog)
        self.assertEqual("admin",catalog[REGISTER]["permission"])
        for function in (ENVIRONMENT_READ,ENVIRONMENT_LIST,PROFILE_LIST):
            self.assertIn(function,catalog)
            self.assertEqual("admin",catalog[function]["permission"])

    def test_parser_rejects_executable_or_unbounded_shapes(self):
        with self.assertRaisesRegex(ValueError, "ARGUMENTS_INVALID"):
            parse_program_mutation({"languageVersion": 2, "function": SAVE,
                "arguments": {"programId": "p", "pythonArgs": ["-c"]}}, SAVE)
        with self.assertRaisesRegex(ValueError, "ARGUMENTS_INVALID"):
            _current_program_read({"languageVersion": 2, "function": LIST,
                "arguments": {"limit": 101}}, LIST)
        self.assertEqual({"programId": "p"}, _current_program_read({
            "languageVersion": 2, "function": READ,
            "arguments": {"programId": "p"}}, READ))

    def test_language_read_dispatches_through_fixed_registry(self):
        service = mock.Mock()
        service.read.return_value = {"programId": "p", "defined": False}
        with mock.patch("epm_core.postgres_language_v2.PostgresPythonPrograms",
                        return_value=service):
            result = self.language().execute_read(SCOPE, {"languageVersion": 2,
                "function": READ, "arguments": {"programId": "p"}})
        self.assertEqual(READ, result["function"])
        service.read.assert_called_once()

    def test_language_mutation_dispatch_never_calls_build_or_run(self):
        service = mock.Mock()
        service.execute.return_value = {"programId": "p", "status": "Saved"}
        with mock.patch("epm_core.postgres_language_v2.PostgresPythonPrograms",
                        return_value=service):
            result = self.language().execute_python_program(SCOPE,
                {"languageVersion": 2, "function": SAVE, "arguments": {}},
                idempotency_key="python-save-1")
        self.assertEqual(SAVE, result["function"])
        service.execute.assert_called_once()

    def test_language_environment_registration_uses_only_approved_profiles(self):
        profile=ApprovedPythonEnvironment("profile-v1","sha256:"+"a"*64,
            {"runtime":"python"})
        language=PostgresLanguageV2("dsn",identity=VerifiedIdentity(
            "https://issuer.example","subject"),preview_secret=b"s"*32,
            approved_python_profiles=(profile,))
        service=mock.Mock();service.execute.return_value={"status":"Active"}
        with mock.patch("epm_core.postgres_language_v2.PostgresPythonEnvironments",
                        return_value=service):
            result=language.execute_python_program(SCOPE,{"languageVersion":2,
                "function":REGISTER,"arguments":{}},
                idempotency_key="environment-register-1")
        self.assertEqual(REGISTER,result["function"])
        service.execute.assert_called_once()
        with self.assertRaisesRegex(ValueError,"CONFIGURATION_UNAVAILABLE"):
            self.language().execute_python_program(SCOPE,{"languageVersion":2,
                "function":REGISTER,"arguments":{}},
                idempotency_key="environment-register-2")

    def test_language_environment_reads_use_deployment_profile_boundary(self):
        profile=ApprovedPythonEnvironment("profile-v1","sha256:"+"a"*64,
            {"environmentId":"builder","environmentVersion":1})
        language=PostgresLanguageV2("dsn",identity=VerifiedIdentity(
            "https://issuer.example","subject"),preview_secret=b"s"*32,
            approved_python_profiles=(profile,))
        service=mock.Mock();service.read.return_value={"profiles":[]}
        program={"languageVersion":2,"function":PROFILE_LIST,"arguments":{}}
        with mock.patch("epm_core.postgres_language_v2.PostgresPythonEnvironments",
                        return_value=service) as constructor:
            result=language.execute_read(SCOPE,program)
        self.assertEqual(PROFILE_LIST,result["function"])
        constructor.assert_called_once_with("dsn",identity=language.identity,
            approved_profiles=(profile,))
        service.read.assert_called_once_with(SCOPE,program)


if __name__ == "__main__":
    unittest.main()
