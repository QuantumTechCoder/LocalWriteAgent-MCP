---
title: "LocalWriteAgent-MCP Part 3: Closing the Split-View Relay Gap & Snapshot Drift Protection"
published: true
series: "LocalWriteAgent-MCP"
cover_image: https://localwrite-mcp.pages.dev/screenshots/part3-cover.jpg
tags: showdev, discuss, mcp, security
devto_url: https://dev.to/necoz/localwriteagent-mcp-part-3-closing-the-split-view-relay-gap-snapshot-drift-protection-1605
---

![LocalWriteAgent-MCP Part 3 Cover](https://localwrite-mcp.pages.dev/screenshots/part3-cover.jpg)

In [Part 1](https://dev.to/necoz/i-built-a-zero-knowledge-mcp-bridge-to-let-claudeai-edit-my-local-codebase-safely-580b) and [Part 2](https://dev.to/necoz/localwriteagent-mcp-part-2-anti-tool-poisoning-docker-self-hosting-and-isolated-opencode-tasks-4co1), we built **LocalWriteAgent-MCP** (`npx localwriteagent@2.1.1`) and shipped TOFU tool-manifest verification, Docker Compose self-hosting, and isolated OpenCode tasks.

Right after Part 2 went live, two sharp edge cases were pointed out in the architecture:

---

## 1. Closing the Split-View Relay vs. TOFU Manifest Gap

Previously, verifying `relay/tools_manifest` over the WebSocket caught accidental drift or a modified static `MCP_TOOLS` definition, **but** `claude.ai` still received `tools/list` directly from the relay's `POST /mcp` handler. A genuinely malicious relay could serve a clean manifest to the CLI while returning altered tool descriptions to `claude.ai`.

**What we changed (`relay/app.py` + `agent/src/client.ts`):**
- On `initialize`, if `X-Session-Key` or `?session_key=<KEY>` is passed on `/mcp`, the relay binds that `mcp-session-id` to your `session_key` immediately. On `tools/call`, it also records the bound `session_key`.
- When `tools/list` arrives on a bound session with an active tunnel, the relay forwards `tools/list` over the WebSocket to your **local CLI**, which serves its own pinned `EXPECTED_MCP_TOOLS` (and verified OpenCode tools) directly.
- For unauthenticated pre-session discovery (before any `session_key` is known), self-hosting your own relay with `compose.yaml` (`docker compose up -d`) remains the strongest guarantee because you control the `POST /mcp` endpoint itself.

---

## 2. Base Drift Detection Before `--opencode-review`

In Docker-isolated mode, `prepareCheckout` snapshots `HEAD` into separate `baseline/` and `workspace/` directories. If you continued editing locally or committed new work while an OpenCode task ran in the background, `git apply` during `npx localwriteagent@2.1.1 --key <SESSION_KEY> --opencode-review <SESSION_ID>` could apply against a moved base.

**What we changed (`agent/src/opencode/review.ts`):**
- Added `verifyBaseUnchanged(checkout, patchPath)`, which runs **both before prompting `[Y]es / [N]o` and inside the review lock right before `git apply`**:
  1. Verifies `git rev-parse --verify HEAD^{commit}` still matches `checkout.commit`.
  2. Computes the SHA-256 of every file touched by the staged patch in `checkout.baseline` vs. your live working tree (`checkout.source`) and aborts with a clear error if any touched file changed locally.

---

## 3. Production & Cross-Platform CI Bug Fixes

Shipping the `tools/list` forwarding patch also uncovered two real bugs that we caught, fixed, and verified with runtime tests:

1. **Relay `500` on `tools/call` (`relay/app.py`):**
   - `mcp_session_keys[mcp_sid] = session_key` had been placed inside `RpcDispatcher.dispatch_tool` where `mcp_sid` was out of scope (`NameError`), causing `claude.ai` to report `"The connector's server isn't responding."` before any tool call reached `/logs` or the local CLI.
   - `tools/list` forwarding also referenced an outdated helper name instead of `session_registry.has(bound_key)` + `dispatcher.dispatch_raw(...)`.
   - Moved the `mcp_session_keys` binding into `mcp_post_handler`, added `RpcDispatcher.dispatch_raw`, and verified both `tools/call` and bound `tools/list` with FastAPI `TestClient`.
2. **Windows 8.3 Short Path Mismatch in CI (`test/opencode-task.test.js`):**
   - On GitHub Actions `windows-latest`, `os.tmpdir()` returns the DOS 8.3 short path (`C:\Users\RUNNER~1\...`) while `realpath()` resolves `runneradmin`. That caused the direct-mode OpenCode session location check to reject the mock server's directory.
   - Canonicalized the temp root with `realpath(await mkdtemp(...))` so both `ubuntu-latest` and `windows-latest` CI jobs pass cleanly.

---

## 4. Real-World Stress Test: Building `AstraForxOS-Web` End-to-End

To prove everything works together on `npx localwriteagent@2.1.1` after the fixes above, we ran a real multi-file stress test: asking `claude.ai` (Haiku 5.5) to act as the architect/planner and delegate building a client-side React/Vite web OS (**AstraForxOS-Web**, complete with a `v86` x86 Linux VM launcher, window manager, taskbar, and settings) to local OpenCode (`BigPickle`).

1. **Folder Access & Terminal Approvals:** Claude requested write access via `request_folder_access` in the UI, while `npx localwriteagent@2.1.1` verified the relay manifest SHA-256 and gated `opencode_health`, `opencode_list_models`, and `opencode_create_session` in the terminal:

![Claude.ai requesting folder access via LocalWriteAgent-MCP](https://localwrite-mcp.pages.dev/screenshots/part3-claude-folder-approval.png)

![LocalWriteAgent-MCP v2.1.1 verifying manifest and executing OpenCode health, model discovery, and session creation](https://localwrite-mcp.pages.dev/screenshots/part3-cli-opencode-calls.png)

2. **Planning & Delegated Build:** Claude planned the OS architecture and delegated the implementation to the local OpenCode session:

![Claude.ai planning AstraForxOS-Web architecture and delegating to OpenCode](https://localwrite-mcp.pages.dev/screenshots/part3-claude-plan.png)

3. **Live Result:** OpenCode built the project directly on disk, and the Vite app launched cleanly at `http://localhost:5174`:

![AstraForxOS-Web running live at localhost:5174](https://localwrite-mcp.pages.dev/screenshots/part3-astraforxos-live.png)

---

## Try It Out

- **GitHub:** [QuantumTechCoder/LocalWriteAgent-MCP](https://github.com/QuantumTechCoder/LocalWriteAgent-MCP)
- **CLI (npm):** `npx localwriteagent@2.1.1`
