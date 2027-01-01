import asyncio
import collections
import gc
import hashlib
import json
import logging
import os
import re
import time
import uuid
from typing import Any, Dict, Optional, Tuple

import gradio as gr
from fastapi import FastAPI, Request, Response, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse

# Hugging Face ZeroGPU keepalive import & decorator
try:
    import spaces
except ImportError:
    class spaces:
        @staticmethod
        def GPU(func=None, **kwargs):
            if func is None:
                return lambda f: f
            return func

# Configure logging (Strict zero-knowledge: never log file contents, tool arguments, or raw keys)
logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("LocalWriteAgent-Relay")

KEY_REGEX = re.compile(r"^[A-Z0-9]{10}$")
REQUEST_TIMEOUT_SECONDS = 45.0
HEARTBEAT_INTERVAL_SECONDS = 25.0
SESSION_TTL_SECONDS = 8 * 3600.0  # 8 hours maximum session lifetime (C1)
MAX_CONCURRENT_TUNNELS = 50       # Prevent resource exhaustion (M2)
MAX_REQUEST_BODY_BYTES = 10 * 1024 * 1024  # 10 MB maximum request payload (M1)

START_TIME = time.time()
LAST_ACTIVITY_TIME = time.time()


# ---------------------------------------------------------------------------
# Zero-Knowledge Key Hashing & Real Client IP Extraction
# ---------------------------------------------------------------------------
def hash_key(key: str) -> str:
    """Cryptographic one-way hash prefix for safe zero-knowledge logging (C1, M3, M4)"""
    if not key:
        return "anonymous"
    return hashlib.sha256(key.encode("utf-8")).hexdigest()[:8]


def get_client_ip(headers: Dict[str, str], fallback: str) -> str:
    """Extract real client IP through reverse proxies (HF Spaces, Cloudflare) (H3)"""
    # 1. X-Forwarded-For: leftmost IP is client
    xff = headers.get("x-forwarded-for", "")
    if xff:
        client_ip = xff.split(",")[0].strip()
        if client_ip:
            return client_ip
    # 2. CF-Connecting-IP
    cf_ip = headers.get("cf-connecting-ip", "")
    if cf_ip:
        return cf_ip.strip()
    return fallback or "unknown"


# ---------------------------------------------------------------------------
# Zero-Knowledge Bounded Log Buffer & RAM Cleaner
# ---------------------------------------------------------------------------
class SanitizedLogBuffer:
    """
    In-memory bounded ring buffer for live operational logs.
    Strict zero-knowledge policy: Never stores payloads, file paths, arguments, diffs, or raw keys.
    Caps at 100 entries max to prevent memory leakage.
    """
    def __init__(self, maxlen: int = 100):
        self._buffer = collections.deque(maxlen=maxlen)

    def add(self, event_type: str, message: str, meta: Optional[Dict[str, Any]] = None) -> None:
        global LAST_ACTIVITY_TIME
        LAST_ACTIVITY_TIME = time.time()

        clean_meta = {}
        if meta:
            for k, v in meta.items():
                if k in ("tool", "session_hash", "duration_ms", "status", "error_code"):
                    clean_meta[k] = v

        entry = {
            "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "type": event_type,
            "message": message,
            "meta": clean_meta,
        }
        self._buffer.append(entry)

    def get_all(self) -> list:
        return list(self._buffer)

    def clear(self) -> None:
        self._buffer.clear()
        gc.collect()


log_buffer = SanitizedLogBuffer(maxlen=100)


# ---------------------------------------------------------------------------
# In-Memory Session Registry with Entropy Validation & TTL
# ---------------------------------------------------------------------------
class SessionRegistry:
    def __init__(self):
        self._sessions: Dict[str, WebSocket] = {}
        self._metadata: Dict[str, Dict[str, Any]] = {}

    def is_valid_key(self, key: str) -> bool:
        """Validate format and require at least 8 distinct characters (entropy check) (C1)"""
        if not KEY_REGEX.match(key):
            return False
        return len(set(key)) >= 8

    def register(
        self, key: str, ws: WebSocket, remote_ip: str, opencode: bool = False, opencode_tests: bool = False,
    ) -> Tuple[bool, str, int]:
        if not self.is_valid_key(key):
            return False, "Invalid key format or low entropy. Key must be 10 uppercase alphanumeric chars with >= 8 distinct characters.", 4000

        if len(self._sessions) >= MAX_CONCURRENT_TUNNELS:
            return False, "Relay capacity reached (maximum active tunnels). Please retry later.", 4008

        if key in self._sessions:
            return False, "Session key already in use by another active connection.", 4009

        now = time.time()
        mcp_cli_tools_cache.pop(key, None)
        self._sessions[key] = ws
        self._metadata[key] = {
            "connected_at": now,
            "remote_ip": remote_ip,
            "last_active": now,
            "last_pong": now,
            "opencode": opencode,
            "opencode_tests": opencode and opencode_tests,
        }
        return True, "", 1000

    def unregister(self, key: str, ws: Optional[WebSocket] = None) -> bool:
        if ws is not None and self._sessions.get(key) is not ws:
            return False
        self._sessions.pop(key, None)
        self._metadata.pop(key, None)
        return True

    def get(self, key: str) -> Optional[WebSocket]:
        return self._sessions.get(key)

    def has(self, key: str) -> bool:
        return key in self._sessions

    def supports_opencode(self, key: str, tool_name: str) -> bool:
        capability = "opencode_tests" if tool_name == "opencode_run_tests" else "opencode"
        return self._metadata.get(key, {}).get(capability, False)

    def count(self) -> int:
        return len(self._sessions)

    def get_all_keys(self) -> list:
        return list(self._sessions.keys())

    def update_pong(self, key: str) -> None:
        if key in self._metadata:
            self._metadata[key]["last_pong"] = time.time()
            self._metadata[key]["last_active"] = time.time()

    def get_last_pong(self, key: str) -> float:
        meta = self._metadata.get(key)
        return meta["last_pong"] if meta else 0.0

    def get_connected_at(self, key: str) -> float:
        meta = self._metadata.get(key)
        return meta["connected_at"] if meta else 0.0


session_registry = SessionRegistry()


# ---------------------------------------------------------------------------
# Rate Limiter (Brute-Force Protection for Invalid Session Keys)
# ---------------------------------------------------------------------------
class RateLimiter:
    def __init__(self, max_attempts: int = 20, window_seconds: float = 300.0):
        self.max_attempts = max_attempts
        self.window_seconds = window_seconds
        self._attempts: Dict[str, list] = {}
        self._blocked_until: Dict[str, float] = {}

    def is_blocked(self, ip: str) -> bool:
        now = time.time()
        blocked = self._blocked_until.get(ip, 0.0)
        if blocked > now:
            return True
        if ip in self._attempts:
            self._attempts[ip] = [t for t in self._attempts[ip] if now - t < self.window_seconds]
            if not self._attempts[ip]:
                del self._attempts[ip]
        return False

    def record_failed(self, ip: str) -> bool:
        now = time.time()
        if ip not in self._attempts:
            self._attempts[ip] = []
        self._attempts[ip] = [t for t in self._attempts[ip] if now - t < self.window_seconds]
        self._attempts[ip].append(now)

        if len(self._attempts[ip]) >= self.max_attempts:
            self._blocked_until[ip] = now + self.window_seconds
            return True
        return False

    def reset(self, ip: str) -> None:
        self._attempts.pop(ip, None)
        self._blocked_until.pop(ip, None)


rate_limiter = RateLimiter()


# ---------------------------------------------------------------------------
# In-Memory RPC Dispatcher with Active Cancellation on Timeout
# ---------------------------------------------------------------------------
class RpcDispatcher:
    def __init__(self):
        self._pending: Dict[str, Tuple[asyncio.Future, str, str, float]] = {}

    async def dispatch_tool(self, session_key: str, tool_name: str, args: Dict[str, Any]) -> Dict[str, Any]:
        ws = session_registry.get(session_key)
        s_hash = hash_key(session_key)

        if not ws:
            return {
                "isError": True,
                "content": [
                    {
                        "type": "text",
                        "text": f"[Relay] No active local agent connected with session key. Please ensure your local CLI listener is running.",
                    }
                ],
            }

        req_id = str(uuid.uuid4())
        start_time = time.time()

        # Zero-knowledge: log only metadata and hash, never args or file contents
        logger.info(f"[MCP -> Agent] Dispatching tool '{tool_name}' (reqId: {req_id}, session_hash: {s_hash})")
        log_buffer.add("dispatch", f"Dispatched tool '{tool_name}'", {"tool": tool_name, "session_hash": s_hash})

        rpc_payload = {
            "jsonrpc": "2.0",
            "id": req_id,
            "method": "tools/call",
            "params": {
                "name": tool_name,
                "arguments": args,
            },
        }

        loop = asyncio.get_running_loop()
        future = loop.create_future()
        self._pending[req_id] = (future, session_key, tool_name, start_time)

        try:
            await ws.send_text(json.dumps(rpc_payload))
            result = await asyncio.wait_for(future, timeout=REQUEST_TIMEOUT_SECONDS)
            return result
        except asyncio.TimeoutError:
            self._pending.pop(req_id, None)
            logger.warning(f"[Relay] Timeout (45s) for tool '{tool_name}' (reqId: {req_id}, session_hash: {s_hash})")
            log_buffer.add("timeout", f"Timeout (45s) for tool '{tool_name}'", {"tool": tool_name, "status": "timeout"})

            # CANCEL REQUEST ON AGENT (H2): Prevent fail-open pending execution
            try:
                cancel_payload = {"jsonrpc": "2.0", "method": "tools/cancel", "params": {"id": req_id}}
                await ws.send_text(json.dumps(cancel_payload))
            except Exception as ce:
                logger.debug(f"[Relay] Failed to send cancellation notice: {ce}")

            return {
                "isError": True,
                "content": [
                    {
                        "type": "text",
                        "text": f"[Relay] Request timed out waiting for local agent response (45s). If an interactive diff prompt appeared in your terminal, it was not answered in time.",
                    }
                ],
            }
        except Exception as e:
            self._pending.pop(req_id, None)
            logger.error(f"[Relay] Error sending to agent: {e}")
            log_buffer.add("error", f"Error dispatching tool '{tool_name}'", {"tool": tool_name, "status": "error"})
            return {
                "isError": True,
                "content": [{"type": "text", "text": f"[Relay] Failed to forward request over tunnel: {str(e)}"}],
            }

    async def dispatch_raw(self, session_key: str, method: str, params: Dict[str, Any]) -> Dict[str, Any]:
        ws = session_registry.get(session_key)
        if not ws:
            raise RuntimeError("No active tunnel")
        req_id = str(uuid.uuid4())
        loop = asyncio.get_running_loop()
        future: asyncio.Future = loop.create_future()
        self._pending[req_id] = (future, session_key, method, time.time())
        try:
            await ws.send_text(json.dumps({"jsonrpc": "2.0", "id": req_id, "method": method, "params": params}))
            return await asyncio.wait_for(future, timeout=10.0)
        except Exception:
            self._pending.pop(req_id, None)
            raise

    def handle_message(self, data: str, session_key: str) -> None:
        try:
            payload = json.loads(data)
        except Exception:
            logger.warning(f"[Relay] Invalid JSON received from session_hash '{hash_key(session_key)}'")
            return

        # Application-level pong response (M9)
        if payload.get("method") == "pong":
            session_registry.update_pong(session_key)
            return

        # Emergency hot-reset revocation from local CLI
        if payload.get("method") == "relay/revoke_key":
            s_hash = hash_key(session_key)
            revoke_session_key_immediately(session_key)
            log_buffer.add("revoke", "Session key emergency-revoked by local CLI", {"session_hash": s_hash})
            logger.info(f"[WSS] Emergency key revocation for session_hash '{s_hash}'")
            return

        req_id = str(payload.get("id"))
        pending = self._pending.get(req_id)
        if pending is None or pending[1] != session_key:
            return

        future, s_key, tool_name, start_time = self._pending.pop(req_id)
        duration_ms = int((time.time() - start_time) * 1000)
        s_hash = hash_key(session_key)

        logger.info(f"[Agent -> MCP] Received result for '{tool_name}' in {duration_ms}ms (reqId: {req_id})")

        if "error" in payload:
            err = payload["error"]
            log_buffer.add("complete", f"Tool '{tool_name}' failed with agent error", {"tool": tool_name, "status": "error", "error_code": err.get("code", -1)})
            future.set_result({
                "isError": True,
                "content": [{"type": "text", "text": f"[Agent Error {err.get('code', -1)}] {err.get('message', 'Unknown error')}"}],
            })
            return

        result = payload.get("result", {})
        log_buffer.add("complete", f"Tool '{tool_name}' completed in {duration_ms}ms", {"tool": tool_name, "status": "success", "duration_ms": duration_ms})
        future.set_result(result)

    def abort_session_requests(self, session_key: str, reason: str) -> None:
        for req_id in list(self._pending.keys()):
            future, s_key, tool_name, _ = self._pending[req_id]
            if s_key == session_key:
                del self._pending[req_id]
                if not future.done():
                    future.set_result({
                        "isError": True,
                        "content": [{"type": "text", "text": f"[Relay] Local agent disconnected while processing '{tool_name}' ({reason})."}],
                    })


dispatcher = RpcDispatcher()

# ---------------------------------------------------------------------------
# MCP Tool Definitions (JSON-Schema)
# ---------------------------------------------------------------------------
MCP_TOOLS = [
    {
        "name": "list_tree",
        "description": "List files and folders in a directory tree up to max_depth. Automatically excludes vendor/build folders (node_modules, .git, dist, etc.). Safe traversal inside CWD; asks developer permission outside CWD.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "session_key": {
                    "type": "string",
                    "description": "The 10-character alphanumeric session key displayed by your local mcp-listener CLI agent",
                },
                "dir_path": {
                    "type": "string",
                    "description": "Relative path within CWD (or absolute path) to list. Defaults to '.'",
                },
                "max_depth": {
                    "type": "integer",
                    "description": "Maximum folder traversal depth (default: 3)",
                },
            },
            "required": ["session_key"],
        },
    },
    {
        "name": "read_file",
        "description": "Read the text contents of a file. Supports optional 1-indexed start_line and end_line range (files > 5MB require line ranges). Sensitive files (.env, *.pem, id_rsa, credentials) always prompt for approval.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "session_key": {"type": "string", "description": "10-character session key from local agent"},
                "file_path": {"type": "string", "description": "Relative or absolute path of the file to read"},
                "start_line": {"type": "integer", "description": "Optional 1-based start line number (inclusive)"},
                "end_line": {"type": "integer", "description": "Optional 1-based end line number (inclusive)"},
            },
            "required": ["session_key", "file_path"],
        },
    },
    {
        "name": "write_file",
        "description": "Create or overwrite a file with specified content atomically. In default safe mode, prompts user with a color diff before writing.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "session_key": {"type": "string", "description": "10-character session key from local agent"},
                "file_path": {"type": "string", "description": "Path of file to write"},
                "content": {"type": "string", "description": "Full text content to write"},
            },
            "required": ["session_key", "file_path", "content"],
        },
    },
    {
        "name": "patch_file",
        "description": "Token-efficient search-and-replace edit for large files. Replaces the single exact occurrence of target_text with replacement_text atomically. Prompts with a contextual diff before applying.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "session_key": {"type": "string", "description": "10-character session key from local agent"},
                "file_path": {"type": "string", "description": "Path of file to patch"},
                "target_text": {"type": "string", "description": "Exact text to find and replace (must match uniquely)"},
                "replacement_text": {"type": "string", "description": "New content to insert"},
            },
            "required": ["session_key", "file_path", "target_text", "replacement_text"],
        },
    },
    {
        "name": "delete_file",
        "description": "Delete a file from the file system. Always requires explicit interactive confirmation in the user's terminal.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "session_key": {"type": "string", "description": "10-character session key from local agent"},
                "file_path": {"type": "string", "description": "Path of file to delete"},
            },
            "required": ["session_key", "file_path"],
        },
    },
    {
        "name": "request_folder_access",
        "description": "Explicitly request the developer to grant read, write, or both access to a folder outside the current working directory, presenting a reason to the user in their terminal.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "session_key": {"type": "string", "description": "10-character session key from local agent"},
                "folder_path": {"type": "string", "description": "External folder path to access"},
                "access_type": {"type": "string", "enum": ["read", "write", "both"], "description": "read, write, or both"},
                "reason": {"type": "string", "description": "Clear explanation shown to developer"},
            },
            "required": ["session_key", "folder_path", "access_type", "reason"],
        },
    },
]

MCP_TOOLS_SHA256 = hashlib.sha256(
    json.dumps(MCP_TOOLS, sort_keys=True, separators=(",", ":")).encode("utf-8")
).hexdigest()

def opencode_tool(
    name: str, description: str, pageable: bool = False,
    session_fields: Optional[Dict[str, Any]] = None, required: Tuple[str, ...] = (),
) -> dict:
    properties = {
        "session_key": {"type": "string", "description": "10-character session key from local agent"},
    }
    if pageable:
        properties["cursor"] = {"type": "string", "description": "Cursor returned by the previous discovery call"}
    required_fields = ["session_key"]
    if session_fields is not None:
        properties["opencode_token"] = {"type": "string", "description": "Separate local OpenCode connector token"}
        properties.update(session_fields)
        required_fields.extend(("opencode_token", *required))
    return {
        "name": name,
        "description": description,
        "inputSchema": {
            "type": "object",
            "properties": properties,
            "required": required_fields,
        },
    }


OPENCODE_SESSION_ID = {"type": "string", "description": "OpenCode session ID"}
OPENCODE_TASK_ID = {"type": "string"}

OPENCODE_TOOLS = [
    opencode_tool("opencode_health", "Check the local OpenCode installation and server status."),
    opencode_tool("opencode_list_agents", "List discoverable agents from the local OpenCode server.", pageable=True),
    opencode_tool("opencode_list_models", "List enabled chat models from the local OpenCode server.", pageable=True),
    opencode_tool("opencode_create_session", "Create an OpenCode session bound to an approved directory.",
                  session_fields={
                      "working_dir": {"type": "string", "description": "Absolute local workspace path"},
                      "title": {"type": "string"}, "agent": {"type": "string"},
                      "provider": {"type": "string"}, "model": {"type": "string"},
                  }, required=("working_dir",)),
    opencode_tool("opencode_list_sessions", "List sessions owned by the current local connection.", pageable=True,
                  session_fields={"status": {"type": "string", "enum": ["active", "closed", "all"]}}),
    opencode_tool("opencode_get_session", "Get metadata and usage for an owned session.",
                  session_fields={"session_id": OPENCODE_SESSION_ID}, required=("session_id",)),
    opencode_tool("opencode_close_session", "Archive or explicitly delete an owned OpenCode session.",
                  session_fields={"session_id": OPENCODE_SESSION_ID, "mode": {"type": "string", "enum": ["archive", "delete"]}},
                  required=("session_id",)),
    opencode_tool("opencode_run_task", "Queue a task in an isolated Docker workspace.",
                  session_fields={
                      "session_id": OPENCODE_SESSION_ID, "description": {"type": "string"}, "plan": {"type": "string"},
                      "acceptance_criteria": {"type": "array", "items": {"type": "string"}},
                      "constraints": {"type": "array", "items": {"type": "string"}},
                      "agent": {"type": "string"}, "provider": {"type": "string"}, "model": {"type": "string"},
                      "idempotency_key": {"type": "string"},
                      "budget": {"type": "object", "properties": {
                          "max_tokens": {"type": "integer"}, "max_cost_usd": {"type": "number"},
                      }},
                  }, required=("session_id", "description")),
    opencode_tool("opencode_get_status", "Check an owned task status.",
                  session_fields={"task_id": OPENCODE_TASK_ID}, required=("task_id",)),
    opencode_tool("opencode_get_progress", "Read incremental progress for an owned task.",
                  session_fields={"task_id": OPENCODE_TASK_ID, "since_seq": {"type": "integer"}, "limit": {"type": "integer"}},
                  required=("task_id",)),
    opencode_tool("opencode_abort_task", "Request cancellation of an owned task.",
                  session_fields={"task_id": OPENCODE_TASK_ID}, required=("task_id",)),
    opencode_tool("opencode_get_result", "Read the summary of a finished owned task.",
                  session_fields={"task_id": OPENCODE_TASK_ID}, required=("task_id",)),
    opencode_tool("opencode_get_logs", "Read redacted test output for an owned task.", pageable=True,
                  session_fields={"task_id": OPENCODE_TASK_ID}, required=("task_id",)),
    opencode_tool("opencode_get_diff", "Read the isolated diff for an owned task or session.", pageable=True,
                  session_fields={"session_id": OPENCODE_SESSION_ID, "task_id": OPENCODE_TASK_ID}),
    opencode_tool("opencode_get_usage", "Read token usage for an owned session or task.",
                  session_fields={"session_id": OPENCODE_SESSION_ID, "task_id": OPENCODE_TASK_ID}),
    opencode_tool("opencode_retry_task", "Queue a new attempt for a failed or cancelled task.",
                  session_fields={"task_id": OPENCODE_TASK_ID, "extra_instructions": {"type": "string"},
                                  "allow_partial_changes": {"type": "boolean"}}, required=("task_id",)),
    opencode_tool("opencode_compact_context", "Request native compaction for an idle Docker session.",
                  session_fields={"session_id": OPENCODE_SESSION_ID}, required=("session_id",)),
]
OPENCODE_TESTS_TOOL = opencode_tool(
    "opencode_run_tests", "Queue locally configured checks in an offline Docker copy without using a model.",
    session_fields={"session_id": OPENCODE_SESSION_ID}, required=("session_id",),
)
PUBLIC_TOOLS = [*MCP_TOOLS, *OPENCODE_TOOLS, OPENCODE_TESTS_TOOL]
PUBLIC_TOOLS_SHA256 = hashlib.sha256(
    json.dumps(PUBLIC_TOOLS, sort_keys=True, separators=(",", ":")).encode("utf-8")
).hexdigest()
TOOL_NAMES = {tool["name"] for tool in PUBLIC_TOOLS}
OPENCODE_TOOL_NAMES = {tool["name"] for tool in [*OPENCODE_TOOLS, OPENCODE_TESTS_TOOL]}

# ---------------------------------------------------------------------------
# MCP Session Storage (Streamable HTTP spec compliance) (H5)
# ---------------------------------------------------------------------------
mcp_sessions: Dict[str, float] = {}
mcp_session_keys: Dict[str, str] = {}
mcp_cli_tools_cache: Dict[str, Dict[str, Any]] = {}


def revoke_session_key_immediately(session_key: str, ws: Optional[WebSocket] = None) -> None:
    """Immediately invalidate a session key across tunnel registry, MCP bindings, cache, and pending RPCs."""
    if not session_registry.unregister(session_key, ws):
        return
    mcp_cli_tools_cache.pop(session_key, None)
    for sid in [k for k, v in mcp_session_keys.items() if v == session_key]:
        mcp_session_keys.pop(sid, None)
    dispatcher.abort_session_requests(session_key, "Session key was revoked or disconnected.")

# ---------------------------------------------------------------------------
# FastAPI Application & Security Configuration
# ---------------------------------------------------------------------------
# Disable public OpenAPI / Swagger docs in production (M8)
app = FastAPI(title="LocalWriteAgent-MCP Relay", docs_url=None, redoc_url=None, openapi_url=None)

# CORS hardening: allow_credentials=False per security requirements (H4)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "https://claude.ai",
        "http://localhost:3000",
        "http://localhost:5173",
        "http://127.0.0.1:3000",
        "http://127.0.0.1:5173",
    ],
    allow_origin_regex=r"https://([a-zA-Z0-9-]+\.)?(claude\.ai|hf\.space)",
    allow_credentials=False,
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["*"],
)


@app.on_event("startup")
async def startup_event():
    # Background periodic maintenance loop:
    # 1. Cleans idle log buffer & forces GC when no tunnels active
    # 2. Terminates expired sessions exceeding TTL (8h) (C1)
    # 3. Cleans stale MCP session tokens
    async def maintenance_loop():
        while True:
            await asyncio.sleep(60.0)
            now = time.time()

            # 1. Idle log buffer clean
            if session_registry.count() == 0 and (now - LAST_ACTIVITY_TIME) > 180.0:
                if len(log_buffer.get_all()) > 0:
                    log_buffer.clear()
                    logger.info("[Memory] Cleared idle log buffer and invoked garbage collector (0 active tunnels).")

            # 2. Session TTL check (C1)
            for key in session_registry.get_all_keys():
                connected_at = session_registry.get_connected_at(key)
                if (now - connected_at) > SESSION_TTL_SECONDS:
                    ws = session_registry.get(key)
                    if ws:
                        try:
                            await ws.close(code=4001, reason="Session lifetime expired (8h TTL). Please reconnect.")
                        except Exception:
                            pass
                    revoke_session_key_immediately(key)
                    logger.info(f"[TTL] Expired session_hash '{hash_key(key)}' after 8 hours.")

            # 3. Clean MCP sessions older than 24h
            for sid in list(mcp_sessions.keys()):
                if (now - mcp_sessions[sid]) > 86400.0:
                    mcp_sessions.pop(sid, None)
                    mcp_session_keys.pop(sid, None)

    asyncio.create_task(maintenance_loop())


@app.get("/health")
async def health_check():
    return {
        "status": "ok",
        "service": "LocalWriteAgent-MCP Relay",
        "active_tunnels": session_registry.count(),
        "uptime_seconds": int(time.time() - START_TIME),
        "log_entries": len(log_buffer.get_all()),
    }


@app.get("/logs")
async def get_logs():
    """
    Public live operational log endpoint.
    Zero-knowledge guarantee: strictly logs metadata only (no user code, no file paths, no arguments, no raw keys).
    """
    return {
        "status": "ok",
        "service": "LocalWriteAgent-MCP Relay",
        "privacy": "Zero-Knowledge: Payload and codebase data are never recorded",
        "active_tunnels": session_registry.count(),
        "uptime_seconds": int(time.time() - START_TIME),
        "count": len(log_buffer.get_all()),
        "logs": log_buffer.get_all(),
    }


@app.get("/logs/stream")
async def stream_logs():
    """Live SSE stream for real-time operational logs"""
    async def event_generator():
        last_index = 0
        while True:
            all_logs = log_buffer.get_all()
            if len(all_logs) > last_index:
                new_items = all_logs[last_index:]
                last_index = len(all_logs)
                for item in new_items:
                    yield f"data: {json.dumps(item)}\n\n"
            elif len(all_logs) < last_index:
                last_index = len(all_logs)
            await asyncio.sleep(1.0)

    return StreamingResponse(event_generator(), media_type="text/event-stream")


@app.websocket("/connect")
async def websocket_tunnel(websocket: WebSocket):
    headers = {k.lower(): v for k, v in websocket.headers.items()}
    client_ip = get_client_ip(headers, websocket.client.host if websocket.client else "unknown")

    # Extract session key:
    # 1. Authorization: Bearer <KEY> (C1 primary)
    # 2. Sec-WebSocket-Protocol (C1 secondary)
    # 3. Query parameter ?key= (backward compatibility fallback)
    key = ""
    auth_header = headers.get("authorization", "")
    if auth_header.startswith("Bearer "):
        key = auth_header.split(" ", 1)[1].strip().upper()
    elif "sec-websocket-protocol" in headers:
        proto = headers.get("sec-websocket-protocol", "").strip().upper()
        if KEY_REGEX.match(proto):
            key = proto

    if not key:
        query_params = dict(websocket.query_params)
        key = query_params.get("key", "").upper()

    s_hash = hash_key(key)

    if not session_registry.is_valid_key(key):
        logger.warning(f"[WSS] Rejected connection with invalid/low-entropy key from {client_ip}")
        await websocket.close(
            code=4000,
            reason="Invalid key format or low entropy. Key must be 10 uppercase alphanumeric chars with >= 8 distinct characters.",
        )
        return

    opencode = headers.get("x-localwriteagent-opencode") == "1"
    opencode_tests = opencode and headers.get("x-localwriteagent-opencode-tests") == "1"
    success, reason, close_code = session_registry.register(key, websocket, client_ip, opencode, opencode_tests)
    if not success:
        logger.warning(f"[WSS] Rejected session_hash '{s_hash}' from {client_ip}: {reason}")
        await websocket.close(code=close_code, reason=reason)
        return

    await websocket.accept()
    # Send canonical tool manifest & SHA-256 hash so local CLI can verify against tool poisoning / rug pulls
    await websocket.send_text(
        json.dumps(
            {
                "jsonrpc": "2.0",
                "method": "relay/tools_manifest",
                "params": {
                    "tools": MCP_TOOLS,
                    "sha256": MCP_TOOLS_SHA256,
                    **({"opencode_tools": OPENCODE_TOOLS} if opencode else {}),
                    **({"opencode_tests": OPENCODE_TESTS_TOOL} if opencode_tests else {}),
                },
            }
        )
    )
    log_buffer.add("tunnel_connect", "Local agent tunnel connected", {"session_hash": s_hash})
    logger.info(f"[WSS] Connected agent session_hash '{s_hash}' from {client_ip} (Total active: {session_registry.count()})")

    # Application-level ping loop with dead socket detection (M9)
    async def ping_loop():
        try:
            while True:
                await asyncio.sleep(HEARTBEAT_INTERVAL_SECONDS)
                if session_registry.get(key) is not websocket:
                    break
                # Check dead socket
                last_pong = session_registry.get_last_pong(key)
                if (time.time() - last_pong) > (2.5 * HEARTBEAT_INTERVAL_SECONDS):
                    logger.warning(f"[WSS] Socket missed pong responses for session_hash '{s_hash}'. Closing stale socket.")
                    await websocket.close(code=4002, reason="Heartbeat timeout")
                    break
                await websocket.send_text(json.dumps({"jsonrpc": "2.0", "method": "ping"}))
        except Exception:
            pass

    ping_task = asyncio.create_task(ping_loop())

    try:
        while True:
            data = await websocket.receive_text()
            dispatcher.handle_message(data, key)
    except WebSocketDisconnect:
        logger.info(f"[WSS] Session '{s_hash}' disconnected cleanly.")
        log_buffer.add("tunnel_disconnect", "Local agent tunnel disconnected cleanly", {"session_hash": s_hash})
    except Exception as e:
        logger.warning(f"[WSS] Session '{s_hash}' connection error: {e}")
        log_buffer.add("tunnel_disconnect", "Local agent tunnel closed with error", {"session_hash": s_hash})
    finally:
        ping_task.cancel()
        revoke_session_key_immediately(key, websocket)
        logger.info(f"[WSS] Session '{s_hash}' cleaned up. Remaining active: {session_registry.count()}")


@app.post("/mcp")
async def mcp_post_handler(request: Request):
    headers = {k.lower(): v for k, v in request.headers.items()}
    client_ip = get_client_ip(headers, request.client.host if request.client else "unknown")

    # Enforce request payload size limit (M1)
    content_length = request.headers.get("content-length")
    if content_length and int(content_length) > MAX_REQUEST_BODY_BYTES:
        return JSONResponse(
            status_code=413,
            content={"jsonrpc": "2.0", "error": {"code": -32000, "message": "Payload Too Large (max 10MB)"}, "id": None},
        )

    try:
        body = await request.json()
    except Exception:
        return JSONResponse(
            status_code=400,
            content={"jsonrpc": "2.0", "error": {"code": -32700, "message": "Parse error"}, "id": None},
        )

    method = body.get("method")
    req_id = body.get("id")

    # 1. initialize
    if method == "initialize":
        session_id = str(uuid.uuid4())
        mcp_sessions[session_id] = time.time()
        init_key = (headers.get("x-session-key") or request.query_params.get("session_key") or "").strip().upper()
        if init_key and KEY_REGEX.match(init_key) and len(set(init_key)) >= 8:
            mcp_session_keys[session_id] = init_key
        return JSONResponse(
            content={
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "protocolVersion": "2024-11-05",
                    "capabilities": {
                        "tools": {"listChanged": False},
                    },
                    "serverInfo": {
                        "name": "LocalWriteAgent-MCP",
                        "version": "1.0.0",
                    },
                },
            },
            headers={"mcp-session-id": session_id},
        )

    # 2. notifications/initialized (return 202 per MCP spec) (H5)
    if method == "notifications/initialized":
        return Response(status_code=202)

    # Validate mcp-session-id header if present (H5)
    mcp_sid = headers.get("mcp-session-id")
    if mcp_sid:
        if mcp_sid not in mcp_sessions:
            return JSONResponse(
                status_code=404,
                content={"jsonrpc": "2.0", "error": {"code": -32001, "message": "MCP Session not found or expired"}, "id": req_id},
            )
        mcp_sessions[mcp_sid] = time.time()

    # 3. tools/list (forward to bound local CLI when connected; fail closed if bound & uncached)
    if method == "tools/list":
        bound_key = mcp_session_keys.get(mcp_sid, "") if mcp_sid else ""
        if bound_key:
            if session_registry.has(bound_key):
                try:
                    cli_result = await dispatcher.dispatch_raw(bound_key, "tools/list", {})
                    if isinstance(cli_result, dict) and isinstance(cli_result.get("tools"), list):
                        mcp_cli_tools_cache[bound_key] = cli_result
                        meta = cli_result.get("_meta")
                        manifest_sha = meta.get("manifest_sha256") if isinstance(meta, dict) else None
                        log_buffer.add(
                            "tools_list",
                            "Served CLI-verified tools/list",
                            {"session_hash": hash_key(bound_key), "manifest_sha256": str(manifest_sha or "")[:16]},
                        )
                        return JSONResponse(content={"jsonrpc": "2.0", "id": req_id, "result": cli_result})
                except Exception:
                    pass
            cached_tools = mcp_cli_tools_cache.get(bound_key)
            if cached_tools is not None:
                return JSONResponse(content={"jsonrpc": "2.0", "id": req_id, "result": cached_tools})
            return JSONResponse(
                status_code=503,
                content={
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {
                        "code": -32000,
                        "message": "Bound local CLI tunnel is disconnected; refusing fallback to static relay tools.",
                    },
                },
            )
        return JSONResponse(
            content={
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "tools": PUBLIC_TOOLS,
                },
            }
        )

    # 4. tools/call
    if method == "tools/call":
        params = body.get("params", {})
        tool_name = params.get("name", "")
        args = params.get("arguments", {})
        if not isinstance(tool_name, str):
            return JSONResponse(content={
                "jsonrpc": "2.0", "id": req_id,
                "error": {"code": -32602, "message": "Tool name must be a string"},
            })
        if tool_name not in TOOL_NAMES or not isinstance(args, dict):
            return JSONResponse(content={
                "jsonrpc": "2.0", "id": req_id,
                "error": {"code": -32602, "message": "Unknown tool or invalid arguments"},
            })
        session_key = str(args.get("session_key", "")).upper()
        s_hash = hash_key(session_key)

        if rate_limiter.is_blocked(client_ip):
            return JSONResponse(
                content={
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "isError": True,
                        "content": [{"type": "text", "text": "[Relay Rate Limited] Too many invalid session attempts. Please wait 5 minutes."}],
                    },
                }
            )

        if not session_registry.has(session_key):
            blocked = rate_limiter.record_failed(client_ip)
            block_msg = " Your IP is now temporarily rate-limited." if blocked else ""
            return JSONResponse(
                content={
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "isError": True,
                        "content": [
                            {
                                "type": "text",
                                "text": f"[Relay] No active local agent connected with the provided session key.{block_msg} Please ensure your local CLI listener is running.",
                            }
                        ],
                    },
                }
            )

        rate_limiter.reset(client_ip)
        if mcp_sid:
            mcp_session_keys[mcp_sid] = session_key
        if tool_name in OPENCODE_TOOL_NAMES and not session_registry.supports_opencode(session_key, tool_name):
            return JSONResponse(content={
                "jsonrpc": "2.0", "id": req_id,
                "result": {"isError": True, "content": [{"type": "text", "text": json.dumps({
                    "code": "OPENCODE_DISABLED",
                    "message": "The local CLI has not enabled this OpenCode tool.",
                    "retryable": False,
                })}]},
            })
        tool_result = await dispatcher.dispatch_tool(session_key, tool_name, args)

        return JSONResponse(
            content={
                "jsonrpc": "2.0",
                "id": req_id,
                "result": tool_result,
            }
        )

    # Unknown method
    return JSONResponse(
        content={
            "jsonrpc": "2.0",
            "id": req_id,
            "error": {"code": -32601, "message": f"Method not found: {method}"},
        }
    )


@app.get("/mcp")
async def mcp_get_handler():
    return JSONResponse(
        content={
            "status": "ready",
            "transport": "Streamable HTTP / SSE",
            "endpoint": "/mcp",
            "active_tunnels": session_registry.count(),
            "tools_sha256": PUBLIC_TOOLS_SHA256,
        }
    )


@app.get("/mcp/tools")
async def mcp_tools_manifest():
    return JSONResponse(
        content={
            "tools": PUBLIC_TOOLS,
            "sha256": PUBLIC_TOOLS_SHA256,
        }
    )


@app.delete("/mcp")
async def mcp_delete_handler(request: Request):
    headers = {k.lower(): v for k, v in request.headers.items()}
    mcp_sid = headers.get("mcp-session-id")
    if mcp_sid and mcp_sid in mcp_sessions:
        mcp_sessions.pop(mcp_sid, None)
        mcp_session_keys.pop(mcp_sid, None)
    return JSONResponse(content={"status": "session terminated"})


# ---------------------------------------------------------------------------
# Gradio UI Dashboard & ZeroGPU Keepalive
# ---------------------------------------------------------------------------
@spaces.GPU
def check_gpu_status():
    """Dummy GPU call required by Hugging Face ZeroGPU runtime to keep container alive."""
    return "⚡ ZeroGPU: Online"


def get_status_info():
    uptime = int(time.time() - START_TIME)
    tunnels = session_registry.count()
    return f"🟢 **Relay Active** &nbsp;|&nbsp; 🔌 Active Tunnels: **{tunnels}** &nbsp;|&nbsp; ⏱️ Uptime: **{uptime}s**"


CUSTOM_CSS = """
.gradio-container { max-width: 980px !important; margin: 0 auto; }
.hero-box { background: linear-gradient(135deg, #1e1b4b 0%, #0f172a 100%); padding: 24px; border-radius: 12px; color: white; margin-bottom: 20px; border: 1px solid #312e81; }
.url-card { background: #0f172a; border: 1px solid #334155; border-radius: 8px; padding: 14px 18px; margin: 8px 0; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
"""

with gr.Blocks(title="LocalWriteAgent-MCP Relay", css=CUSTOM_CSS, theme=gr.themes.Soft(primary_hue="indigo", secondary_hue="blue")) as demo:
    gr.HTML(
        """
        <div class="hero-box">
            <h1 style="margin: 0; font-size: 1.8em; font-weight: 700; color: #818cf8;">⚡ LocalWriteAgent-MCP Relay</h1>
            <p style="margin: 6px 0 0 0; color: #cbd5e1; font-size: 1em;">
                Production-ready, zero-knowledge bridge connecting <strong>claude.ai</strong> Remote MCP to your local file system.
            </p>
        </div>
        """
    )

    with gr.Row():
        status_box = gr.Markdown(value=get_status_info())
        refresh_btn = gr.Button("🔄 Refresh Status", size="sm", variant="secondary")
        refresh_btn.click(fn=get_status_info, outputs=status_box)

        gpu_status_box = gr.Markdown(value="⚡ **ZeroGPU Online**")
        gpu_btn = gr.Button("⚡ Ping ZeroGPU", size="sm", variant="primary")
        gpu_btn.click(fn=check_gpu_status, outputs=gpu_status_box)

    demo.load(fn=check_gpu_status, outputs=gpu_status_box)

    gr.HTML(
        """
        <div style="background-color: rgba(59, 130, 246, 0.08); border-left: 4px solid #3b82f6; padding: 12px 16px; border-radius: 0 8px 8px 0; margin: 16px 0;">
            <strong style="color: #1d4ed8;">📌 Endpoint Architecture Notice:</strong><br/>
            <span style="font-size: 0.92em; color: #334155;">
                Always use the direct backend domain <code>https://quantumtechcoder-claudelocalwrite-mcp.hf.space</code> for Claude and the CLI agent.
                Accessing <code>https://huggingface.co/spaces/.../mcp</code> directly in a browser returns 404 because Hugging Face wraps spaces in an iframe web shell.
            </span>
        </div>
        """
    )

    with gr.Accordion("🚀 Connection Endpoints & Claude.ai Configuration", open=True):
        gr.Markdown(
            """
### 1. Add Custom MCP Server in Claude.ai
Open **claude.ai** -> **Settings** -> **Developer / Connectors** -> **Add Custom MCP Server**:
- **Server URL**: `https://quantumtechcoder-claudelocalwrite-mcp.hf.space/mcp`
- **Transport**: `Streamable HTTP` (or default HTTP)

---

### 2. Connect Your Local CLI Agent
Run in your local project directory:
```bash
# Default Safe Mode (prompts with color-coded diff before writes/patches, confirms deletes):
npx localwriteagent@3.2.0

# Or Unrestricted Mode (auto-approves writes/patches inside working directory; deletes still confirm):
npx localwriteagent@3.2.0 --yes
```

---

### 3. Prompt Claude
Provide your active 10-character session key to Claude:
> *"Use session key `<YOUR_KEY>` to inspect and edit my local files."*
"""
        )

    with gr.Accordion("🛠️ Registered MCP Tools", open=False):
        gr.Markdown(
            """
| Tool Name | Purpose | Permissions |
| :--- | :--- | :--- |
| `list_tree` | Lists directories & files (skipping `node_modules`, `.git`, `dist`, etc.) | Auto inside CWD; prompt outside CWD |
| `read_file` | Reads file content with optional line-range slicing (5MB max unbounded) | Auto inside CWD; prompt outside & sensitive |
| `write_file` | Creates or overwrites files atomically | Safe diff review by default; auto with `--yes` |
| `patch_file` | Token-efficient exact string search-and-replace atomically | Safe diff review by default; auto with `--yes` |
| `delete_file` | Permanently deletes a file | **Always requires confirmation** in terminal |
| `request_folder_access`| Explicit prompt for external folders with Claude's stated reason | Interactive developer prompt |
"""
        )

    gr.HTML(
        """
        <div style="text-align: center; color: #64748b; font-size: 0.85em; margin-top: 24px; padding-top: 12px; border-top: 1px solid #e2e8f0;">
            🔒 <strong>Zero-Knowledge Relay:</strong> File contents and code payloads are never logged or stored on this server.
        </div>
        """
    )

# Mount Gradio onto the FastAPI app
app = gr.mount_gradio_app(app, demo, path="/")

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=7860)
