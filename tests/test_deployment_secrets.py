from pathlib import Path
import tempfile
import unittest

from epm_core.deployment_secrets import configured_hex_bytes, configured_text


class DeploymentSecretTests(unittest.TestCase):
    def test_reads_direct_development_value(self):
        self.assertEqual("dsn", configured_text(
            {"DIRECT": "dsn"}, "DIRECT", "FILE"))

    def test_reads_regular_secret_file_and_strips_terminal_whitespace(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "secret"
            path.write_text("dsn\n")
            self.assertEqual("dsn", configured_text(
                {"FILE": str(path)}, "DIRECT", "FILE"))

    def test_rejects_ambiguous_missing_symlink_and_oversized_values(self):
        with self.assertRaisesRegex(ValueError, "AMBIGUOUS"):
            configured_text({"DIRECT": "a", "FILE": "/secret"},
                            "DIRECT", "FILE")
        with self.assertRaisesRegex(ValueError, "NOT_CONFIGURED"):
            configured_text({}, "DIRECT", "FILE")
        with tempfile.TemporaryDirectory() as temporary:
            source = Path(temporary) / "source"
            source.write_text("secret")
            link = Path(temporary) / "link"
            link.symlink_to(source)
            with self.assertRaisesRegex(ValueError, "UNAVAILABLE"):
                configured_text({"FILE": str(link)}, "DIRECT", "FILE")
        with self.assertRaisesRegex(ValueError, "INVALID"):
            configured_text({"DIRECT": "too-long"}, "DIRECT", "FILE",
                            maximum=3)

    def test_hex_secret_reads_direct_or_file_and_rejects_short_or_invalid(self):
        value = "ab" * 32
        self.assertEqual(bytes.fromhex(value), configured_hex_bytes(
            {"DIRECT": value}, "DIRECT", "FILE"))
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "secret"
            path.write_text(value + "\n")
            self.assertEqual(bytes.fromhex(value), configured_hex_bytes(
                {"FILE": str(path)}, "DIRECT", "FILE"))
        with self.assertRaisesRegex(ValueError, "HEX_INVALID"):
            configured_hex_bytes({"DIRECT": "00" * 8}, "DIRECT", "FILE")
        with self.assertRaisesRegex(ValueError, "HEX_INVALID"):
            configured_hex_bytes({"DIRECT": "not-hex"}, "DIRECT", "FILE")


if __name__ == "__main__":
    unittest.main()
