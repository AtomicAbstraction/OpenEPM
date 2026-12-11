import asyncio
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import ssl
import subprocess
import tempfile
import threading
import unittest
from unittest.mock import Mock

from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.types import CallToolRequestParams, CallToolResult, TextContent

from epm_core.application_catalog_projection import CATALOG_CONTINUATION_STALE, CatalogDiscoveryError
from epm_core.mcp_diagnostics import DiagnosticToolError
from epm_core.postgres_capability_contract import assert_public_program_admitted
from epm_core.public_program_diagnostics import ProgramValidationError
from openepm import HttpsMcpTransport, McpTransportError, __version__
from openepm._client_identity import USER_AGENT


class ScriptedTransport(HttpsMcpTransport):
    def __init__(self, responses):
        super().__init__("https://epm.example.test/mcp", lambda: "access-token")
        self.responses = list(responses)
        self.posts = []

    def _post(self, payload, *, expect_body, version):
        self.posts.append((payload, expect_body, version))
        if not self.responses:
            self.fail("unexpected post")
        response = self.responses.pop(0)
        if isinstance(response, Exception):
            raise response
        return response

    @staticmethod
    def fail(message):
        raise AssertionError(message)


def initialized(call_result):
    return [
        {"jsonrpc": "2.0", "id": 1, "result": {
            "supportedVersions": ["2026-07-28"], "capabilities": {}}},
        {"jsonrpc": "2.0", "id": 2, "result": call_result},
    ]


class HttpsMcpTransportTests(unittest.TestCase):
    def test_discovers_once_and_uses_per_request_version_and_identity(self):
        transport = ScriptedTransport(initialized({
            "structuredContent": {"functions": []},
            "content": [{"type": "text", "text": "ignored"}],
            "isError": False}) + [{"jsonrpc": "2.0", "id": 3, "result": {
                "content": [{"type": "text", "text": json.dumps({"ok": True})}],
                "isError": False}}])
        self.assertEqual({"functions": []},
                         transport.call("list_v2_functions", {"workspace_id": "w"}))
        self.assertEqual({"ok": True},
                         transport.call("read_v2_program", {"workspace_id": "w"}))
        self.assertEqual([post[0]["method"] for post in transport.posts], [
            "server/discover", "tools/call", "tools/call"])
        self.assertEqual("list_v2_functions",
                         transport.posts[1][0]["params"]["name"])
        for request, _, version in transport.posts:
            self.assertEqual(version, "2026-07-28")
            self.assertEqual(request["params"]["_meta"], {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientInfo": {"name": "openepm-sdk", "version": __version__},
                "io.modelcontextprotocol/clientCapabilities": {},
            })

    def test_incompatible_or_refused_discovery_never_dispatches_the_tool(self):
        cases = (
            ({"error": {"code": -32022, "data": {
                "requested": "2026-07-28", "supported": ["2099-01-01"]}}}, "MCP_PROTOCOL_UNSUPPORTED"),
            ({"error": {"code": -32020, "message": "private upstream values"}}, "MCP_DISCOVERY_REFUSED"),
            ({"result": {"supportedVersions": ["2025-11-25"]}}, "MCP_DISCOVERY_INVALID"),
        )
        for response, code in cases:
            with self.subTest(code=code):
                transport = ScriptedTransport([{"jsonrpc": "2.0", "id": 1, **response}])
                with self.assertRaises(McpTransportError) as caught:
                    transport.call("submit_v2_program", {"idempotency_key": "original-effect"})
                self.assertEqual(caught.exception.code, code)
                self.assertFalse(caught.exception.request_dispatched)
                self.assertNotIn("private upstream", str(caught.exception))
                self.assertEqual([item[0]["method"] for item in transport.posts], ["server/discover"])

    def test_tool_error_is_not_reported_as_success(self):
        transport = ScriptedTransport(initialized({"isError": True,
            "content": [{"type": "text", "text": "APPLICATION_GRANT_REQUIRED"}]}))
        with self.assertRaisesRegex(McpTransportError, "APPLICATION_GRANT_REQUIRED"):
            transport.call("list_v2_functions", {})

    def test_machine_codes_bind_exact_known_tool_wrapper_or_structured_field(self):
        cases = [
            ({"content": [{"type": "text", "text": "Error executing tool read_v2_program: APPLICATION_GRANT_REQUIRED"}]}, "APPLICATION_GRANT_REQUIRED"),
            ({"content": [{"type": "text", "text": "Error executing tool read_v2_program: APPLICATION_BUSY; private detail"}]}, "APPLICATION_BUSY"),
            ({"structuredContent": {"code": "PYTHON_SOURCE_VALIDATION_FAILED", "message": "private detail"}}, "PYTHON_SOURCE_VALIDATION_FAILED"),
            ({"content": [{"type": "text", "text": "Error executing tool other_tool: APPLICATION_GRANT_REQUIRED"}]}, None),
            ({"content": [{"type": "text", "text": "Bearer private APPLICATION_GRANT_REQUIRED"}]}, None),
            ({"structuredContent": {"code": "Bearer private"}}, None),
        ]
        for result, expected in cases:
            with self.subTest(expected=expected):
                transport = ScriptedTransport(initialized({"isError": True, **result}))
                with self.assertRaises(McpTransportError) as caught:
                    transport.call("read_v2_program", {})
                self.assertEqual(expected, caught.exception.code)

    def test_error_metadata_is_bounded_and_string_remains_compatible(self):
        error = McpTransportError("existing text", code="private text", http_status=True, rpc_code=2**40)
        self.assertEqual("existing text", str(error))
        self.assertIsNone(error.code)
        self.assertIsNone(error.http_status)
        self.assertIsNone(error.rpc_code)

    def test_public_repair_fields_survive_structured_and_text_only_results(self):
        program = {"languageVersion": 2, "function": "metadata.member.list"}
        cases = (
            ({**program, "arguments": {}}, "$.arguments.dimension", "a required field"),
            ({**program, "arguments": {"dimension": "Entity", "limit": "private-input"}},
             "$.arguments.limit", "integer"),
            ({**program, "function": "private-missing-function", "arguments": {}},
             "$.function", "a function from current authorized discovery"),
            ({**program, "languageVersion": 1, "arguments": {"dimension": "Entity"}},
             "$.languageVersion", "integer 2"),
        )
        for invalid, path, expected in cases:
            for text_only in (False, True):
                with self.subTest(path=path, text_only=text_only):
                    with self.assertRaises(ProgramValidationError) as failure:
                        assert_public_program_admitted(invalid)
                    result = DiagnosticToolError(failure.exception.diagnostics).result().model_dump(by_alias=True)
                    if text_only:
                        del result["structuredContent"]
                    transport = ScriptedTransport(initialized(result))
                    with self.assertRaisesRegex(McpTransportError, "^APPLICATION_PROGRAM_INVALID$") as caught:
                        transport.call("read_v2_program", {"program": invalid})
                    details = caught.exception.details
                    self.assertEqual(set(details), {"path", "expected", "recovery"})
                    self.assertEqual((details["path"], details["expected"]), (path, expected))
                    self.assertIn("current", details["recovery"])
                    self.assertNotIn("private", repr(details))
                    self.assertEqual(["server/discover", "tools/call"],
                                     [item[0]["method"] for item in transport.posts])

        stale = CatalogDiscoveryError(CATALOG_CONTINUATION_STALE, "$.discovery.after")
        for text_only in (False, True):
            with self.subTest(catalogue_text_only=text_only):
                result = DiagnosticToolError(stale.diagnostics).result().model_dump(by_alias=True)
                if text_only:
                    del result["structuredContent"]
                transport = ScriptedTransport(initialized(result))
                with self.assertRaises(McpTransportError) as caught:
                    transport.call("list_v2_functions", {"discovery": {"after": {"private": "input"}}})
                self.assertEqual(CATALOG_CONTINUATION_STALE, caught.exception.code)
                self.assertEqual("$.discovery.after", caught.exception.details["path"])
                self.assertIn("without after", caught.exception.details["recovery"])
                self.assertEqual(2, len(transport.posts))

    def test_malformed_repair_fields_do_not_replace_structured_authority_or_echo_text(self):
        diagnostic = ProgramValidationError("structure", function="metadata.member.list",
            path="$.arguments.dimension", keyword="required")
        result = DiagnosticToolError(diagnostic.diagnostics).result().model_dump(by_alias=True)
        authoritative = result["structuredContent"]
        for change in (
                {"format": "wrong"},
                {"function": "metadata.dimension.list"},
                {"expected": "private upstream detail"},
                {"recovery": "private upstream detail"},
                {"path": "$.arguments.private\nvalue"},
                {"path": "$.privateValue"},
                {"extra": "private upstream detail"}):
            payload = {**authoritative, "message": "private upstream detail",
                       "details": {**authoritative["details"], **change}}
            for text_only in (False, True):
                with self.subTest(change=change, text_only=text_only):
                    wire = ({"isError": True, "content": [{"type": "text", "text": json.dumps(payload)}]}
                            if text_only else {**result, "structuredContent": payload})
                    transport = ScriptedTransport(initialized(wire))
                    with self.assertRaises(McpTransportError) as caught:
                        transport.call("read_v2_program", {"program": {"function": "metadata.member.list"}})
                    self.assertEqual("APPLICATION_PROGRAM_INVALID", str(caught.exception))
                    self.assertIsNone(caught.exception.details)
                    self.assertEqual(2, len(transport.posts))

    def test_text_repair_requires_one_bounded_json_block(self):
        diagnostic = ProgramValidationError("structure", function="metadata.member.list",
            path="$.arguments.dimension", keyword="required")
        block, = DiagnosticToolError(diagnostic.diagnostics).result().model_dump(by_alias=True)["content"]
        for content in (
                [{**block, "text": " " * 4097 + block["text"]}],
                [block, {"type": "text", "text": "separate message"}],
                [{**block, "text": "Another message: " + block["text"]}],
        ):
            with self.subTest(blocks=len(content), first_length=len(content[0]["text"])):
                transport = ScriptedTransport(initialized({"isError": True, "content": content}))
                with self.assertRaises(McpTransportError) as caught:
                    transport.call("read_v2_program", {"program": {"function": "metadata.member.list"}})
                self.assertIsNone(caught.exception.code)
                self.assertIsNone(caught.exception.details)
                self.assertEqual(2, len(transport.posts))

    def test_rejects_plaintext_credentials_redirect_prone_urls_and_bad_json(self):
        provider = Mock(return_value="secret")
        for endpoint in ("http://epm.example/mcp", "https://u:p@epm.example/mcp",
                         "https://epm.example/mcp?token=x", "relative/mcp"):
            with self.subTest(endpoint=endpoint), self.assertRaises(ValueError):
                HttpsMcpTransport(endpoint, provider)
        transport = ScriptedTransport([])
        with self.assertRaises(ValueError):
            transport.call("bad tool", {})
        with self.assertRaises(ValueError):
            transport.call("read_v2_program", {"value": float("nan")})
        self.assertEqual([], transport.posts)

    def test_token_is_not_retained_or_rendered(self):
        token = "very-secret-access-token"
        transport = HttpsMcpTransport("https://epm.example/mcp", lambda: token)
        self.assertNotIn(token, repr(transport))
        self.assertNotIn(token, repr(vars(transport)))
        self.assertNotIn("token_provider", repr(transport))

    def test_json_rpc_identity_and_invalid_success_fail_closed(self):
        for identity in (99, True):
            wrong = ScriptedTransport([{"jsonrpc": "2.0", "id": identity, "result": {}}])
            with self.assertRaisesRegex(McpTransportError, "identity mismatch"):
                wrong.call("list_v2_functions", {})
        missing = ScriptedTransport(initialized({"isError": False, "content": []}))
        with self.assertRaisesRegex(McpTransportError, "no structured object"):
            missing.call("list_v2_functions", {})

    def test_real_tls_socket_uses_ca_and_bearer_for_mcp_lifecycle(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); key = root / "key.pem"; certificate = root / "cert.pem"
            subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048",
                "-nodes", "-days", "1", "-subj", "/CN=localhost",
                "-addext", "subjectAltName=DNS:localhost",
                "-keyout", str(key), "-out", str(certificate)], check=True,
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

            mcp_server = MCPServer("error-format-fixture")

            @mcp_server.tool()
            def read_openepm_published_skill(part: str = "manifest", chunk_index: int | None = None) -> dict:
                raise ToolError("OPEN_EPM_SKILL_CHUNK_NOT_ALLOWED_FOR_CONTENT")

            @mcp_server.tool()
            def argument_check(value: int) -> dict:
                return {"value": value}

            @mcp_server.tool()
            def read_v2_program(program: dict) -> CallToolResult:
                try:
                    assert_public_program_admitted(program)
                except ProgramValidationError as error:
                    return DiagnosticToolError(error.diagnostics).result()
                return CallToolResult(content=[TextContent(type="text", text='{"accepted":true}')])

            class Handler(BaseHTTPRequestHandler):
                observed = []
                sessions = 0
                def do_POST(self):
                    length = int(self.headers["Content-Length"])
                    payload = json.loads(self.rfile.read(length))
                    type(self).observed.append((self.path,
                        self.headers.get("Authorization"),
                        self.headers.get("User-Agent"), payload))
                    protocol = self.headers.get("MCP-Protocol-Version")
                    session = self.headers.get("MCP-Session-Id")
                    assigned = None
                    if payload["method"] == "server/discover":
                        if (protocol != "2026-07-28" or session is not None
                                or self.headers.get("Mcp-Method") != "server/discover"):
                            self.send_error(422); return
                        if self.path == "/plain-legacy":
                            self.send_error(400); return
                        raw = json.dumps({"jsonrpc": "2.0", "id": payload["id"], "error": {
                            "code": -32022, "data": {"requested": "2026-07-28",
                            "supported": ["2025-06-18", "2025-03-26"]}}}).encode()
                        self.send_response(400)
                        self.end_headers(); self.wfile.write(raw); return
                    if payload["method"] != "initialize" and (
                            protocol != "2025-03-26" or session != f"test-session-{type(self).sessions}"):
                        self.send_error(422); return
                    if payload["method"] == "initialize":
                        offered = "2025-11-25" if self.path == "/plain-legacy" else "2025-06-18"
                        if payload["params"]["protocolVersion"] != offered or session is not None:
                            self.send_error(422); return
                        type(self).sessions += 1
                        assigned = f"test-session-{type(self).sessions}"
                        result = {"jsonrpc": "2.0", "id": payload["id"], "result": {
                            "protocolVersion": "2025-03-26", "capabilities": {},
                            "serverInfo": {"name": "fixture", "version": "1"}}}
                    elif payload["method"] == "notifications/initialized":
                        self.send_response(202); self.end_headers(); return
                    elif payload["params"]["name"] == "submit_v2_program":
                        self.send_response(404); self.end_headers(); return
                    elif payload["params"]["name"] == "http_failure":
                        self.send_response(503); self.end_headers()
                        self.wfile.write(b"gateway Bearer private-secret diagnostic")
                        return
                    elif payload["params"]["name"] == "protocol_failure":
                        result = {"jsonrpc": "2.0", "id": payload["id"], "error": {
                            "code": -32602, "message": "private-secret protocol diagnostic"}}
                    elif payload["params"]["name"] != "list_v2_functions":
                        response = asyncio.run(mcp_server._handle_call_tool(None,
                            CallToolRequestParams(**payload["params"])))
                        wire_result = response.model_dump(by_alias=True, exclude_none=True)
                        if payload["params"]["name"] == "read_v2_program":
                            # The legacy result keeps the serialized TextContent copy.
                            wire_result.pop("structuredContent", None)
                        result = {"jsonrpc": "2.0", "id": payload["id"],
                            "result": wire_result}
                    else:
                        result = {"jsonrpc": "2.0", "id": payload["id"], "result": {
                            "isError": False, "structuredContent": {"ok": True},
                            "content": [{"type": "text", "text": "{}"}]}}
                    raw = json.dumps(result).encode()
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(raw)))
                    if assigned is not None:
                        self.send_header("MCP-Session-Id", assigned)
                    self.end_headers(); self.wfile.write(raw)
                def log_message(self, *unused): pass

            try:
                server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
            except PermissionError as error:
                self.skipTest(f"loopback sockets unavailable in this sandbox: {error}")
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            context.load_cert_chain(certificate, key)
            server.socket = context.wrap_socket(server.socket, server_side=True)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                endpoint = f"https://localhost:{server.server_port}/mcp"
                with self.assertRaises(McpTransportError):
                    HttpsMcpTransport(endpoint, lambda: "signed-token").call(
                        "list_v2_functions", {})
                result = HttpsMcpTransport(endpoint, lambda: "signed-token",
                    ca_file=str(certificate)).call("list_v2_functions", {})
                self.assertEqual({"ok": True}, result)
                self.assertEqual(4, len(Handler.observed))
                self.assertTrue(all(path == "/mcp" and auth == "Bearer signed-token"
                                    and agent == USER_AGENT
                                    for path, auth, agent, _ in Handler.observed))
                self.assertEqual("OpenEPM-SDK/" + __version__, USER_AGENT)
                self.assertEqual({"name": "openepm-sdk", "version": __version__},
                    Handler.observed[1][3]["params"]["clientInfo"])
                self.assertEqual(["server/discover", "initialize", "notifications/initialized", "tools/call"],
                    [payload["method"] for _, _, _, payload in Handler.observed])
                transport = HttpsMcpTransport(endpoint, lambda: "signed-token", ca_file=str(certificate))
                for tool, arguments, code, status, rpc_code in [
                    ("read_openepm_published_skill", {"part": "content", "chunk_index": 0}, "OPEN_EPM_SKILL_CHUNK_NOT_ALLOWED_FOR_CONTENT", None, None),
                    ("argument_check", {"value": "private-secret"}, "MCP_TOOL_ARGUMENTS_INVALID", None, None),
                    ("unknown_tool", {}, "MCP_TOOL_NOT_FOUND", None, None),
                    ("http_failure", {}, "MCP_HTTP_ERROR", 503, None),
                    ("protocol_failure", {}, "MCP_JSON_RPC_ERROR", None, -32602),
                ]:
                    with self.subTest(tool=tool), self.assertRaises(McpTransportError) as caught:
                        transport.call(tool, arguments)
                    self.assertEqual(code, caught.exception.code)
                    self.assertEqual(status, caught.exception.http_status)
                    self.assertEqual(rpc_code, caught.exception.rpc_code)
                    if status:
                        self.assertNotIn("private-secret", str(caught.exception))
                offset = len(Handler.observed)
                with self.assertRaises(McpTransportError) as expired:
                    transport.call("submit_v2_program", {"idempotency_key": "original-admission"})
                self.assertEqual(expired.exception.code, "MCP_SESSION_EXPIRED")
                self.assertTrue(expired.exception.request_dispatched)
                self.assertEqual(len(Handler.observed) - offset, 1)
                self.assertEqual({"ok": True}, transport.call("list_v2_functions", {}))
                self.assertEqual([(payload["method"], payload["params"].get("name"))
                                  for _, _, _, payload in Handler.observed[offset:]], [
                    ("tools/call", "submit_v2_program"), ("server/discover", None),
                    ("initialize", None), ("notifications/initialized", None),
                    ("tools/call", "list_v2_functions")])
                oldest = HttpsMcpTransport(endpoint.removesuffix("/mcp") + "/plain-legacy",
                    lambda: "signed-token", ca_file=str(certificate))
                self.assertEqual({"ok": True}, oldest.call("list_v2_functions", {}))
                malformed = {"languageVersion": 2, "function": "metadata.member.list", "arguments": {}}
                offset = len(Handler.observed)
                with self.assertRaisesRegex(McpTransportError, "^APPLICATION_PROGRAM_INVALID$") as repair:
                    oldest.call("read_v2_program", {"program": malformed})
                self.assertEqual("$.arguments.dimension", repair.exception.details["path"])
                self.assertEqual(1, len(Handler.observed) - offset)
                corrected = {**malformed, "arguments": {"dimension": "Entity"}}
                self.assertEqual({"accepted": True}, oldest.call("read_v2_program", {"program": corrected}))
                self.assertEqual(2, len(Handler.observed) - offset)
            finally:
                server.shutdown(); thread.join(timeout=5); server.server_close()


if __name__ == "__main__":
    unittest.main()
