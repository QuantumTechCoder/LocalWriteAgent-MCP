from concurrent.futures import ThreadPoolExecutor
import json
import unittest

from fastapi.testclient import TestClient

from relay.app import app, MCP_TOOLS, MCP_TOOLS_SHA256, OPENCODE_TOOLS, OPENCODE_TESTS_TOOL


def rpc(method, params=None):
    return {"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}}


class OpenCodeConnectorTests(unittest.TestCase):
    def test_legacy_and_opencode_lists_are_separate(self):
        with TestClient(app) as client:
            legacy = client.post("/mcp", json=rpc("tools/list")).json()
            extension = client.post("/mcp/opencode", json=rpc("tools/list")).json()
            self.assertEqual(legacy["result"]["tools"], MCP_TOOLS)
            self.assertEqual(extension["result"]["tools"], [*OPENCODE_TOOLS, OPENCODE_TESTS_TOOL])
            wrong = client.post("/mcp", json=rpc("tools/call", {"name": "opencode_health"})).json()
            self.assertEqual(wrong["error"]["code"], -32602)

    def test_health_is_forwarded_only_to_an_opted_in_tunnel(self):
        with TestClient(app) as client:
            key = "TESTKEY123"
            headers = {"Authorization": f"Bearer {key}"}
            call = rpc("tools/call", {"name": "opencode_health", "arguments": {"session_key": key}})
            with client.websocket_connect("/connect", headers=headers) as ws:
                self.assertEqual(ws.receive_json()["params"]["sha256"], MCP_TOOLS_SHA256)
                disabled = client.post("/mcp/opencode", json=call).json()
                self.assertEqual(json.loads(disabled["result"]["content"][0]["text"])["code"], "OPENCODE_DISABLED")

            headers["X-LocalWriteAgent-OpenCode"] = "1"
            with client.websocket_connect("/connect", headers=headers) as ws, ThreadPoolExecutor() as pool:
                manifest = ws.receive_json()
                self.assertEqual(manifest["params"]["sha256"], MCP_TOOLS_SHA256)
                self.assertEqual(manifest["params"]["opencode_tools"], OPENCODE_TOOLS)
                response = pool.submit(client.post, "/mcp/opencode", json=call)
                forwarded = ws.receive_json()
                self.assertEqual(forwarded["params"]["name"], "opencode_health")
                result = {"content": [{"type": "text", "text": '{"enabled":true}'}]}
                ws.send_json({"jsonrpc": "2.0", "id": forwarded["id"], "result": result})
                self.assertEqual(response.result(timeout=5).json()["result"], result)

    def test_manual_tests_require_the_new_tunnel_capability(self):
        key = "TESTKEY123"
        headers = {"Authorization": f"Bearer {key}", "X-LocalWriteAgent-OpenCode": "1"}
        call = rpc("tools/call", {"name": "opencode_run_tests", "arguments": {"session_key": key, "session_id": "ses_fixture"}})
        with TestClient(app) as client:
            with client.websocket_connect("/connect", headers=headers) as ws:
                self.assertNotIn("opencode_tests", ws.receive_json()["params"])
                disabled = client.post("/mcp/opencode", json=call).json()
                self.assertTrue(disabled["result"]["isError"])

            headers["X-LocalWriteAgent-OpenCode-Tests"] = "1"
            with client.websocket_connect("/connect", headers=headers) as ws, ThreadPoolExecutor() as pool:
                manifest = ws.receive_json()["params"]
                self.assertEqual(manifest["opencode_tools"], OPENCODE_TOOLS)
                self.assertEqual(manifest["opencode_tests"], OPENCODE_TESTS_TOOL)
                response = pool.submit(client.post, "/mcp/opencode", json=call)
                forwarded = ws.receive_json()
                self.assertEqual(forwarded["params"]["name"], "opencode_run_tests")
                result = {"content": [{"type": "text", "text": '{"status":"PENDING"}'}]}
                ws.send_json({"jsonrpc": "2.0", "id": forwarded["id"], "result": result})
                self.assertEqual(response.result(timeout=5).json()["result"], result)
