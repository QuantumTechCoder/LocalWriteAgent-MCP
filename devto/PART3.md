---
title: "LocalWriteAgent-MCP Part 3: Closing the Split-View Relay Gap & Snapshot Drift Protection"
published: false
tags: showdev, discuss, mcp, security
---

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

## 4. Real-World Stress Test: Building AstraForxOS-Web End-to-End

To verify that `npx localwriteagent@2.1.1` + the fixed HF Space relay + OpenCode (`BigPickle`) hold up under a real multi-file project (not just a single `index.html`), we used `claude.ai` as the planner and delegated the implementation of **AstraForxOS-Web** — a React/Vite browser OS with a window manager, taskbar, app launcher, and an x86 `v86` Linux VM app — straight to disk:

![Prompting Claude.ai to plan AstraForxOS-Web and delegate implementation to OpenCode via LocalWriteAgent-MCP](https://localwrite-mcp.pages.dev/screenshots/part3-astra-prompt.png)

When Claude needed access outside the initial folder boundary, `LocalWriteAgent-MCP` enforced its interactive folder-access approval flow:

![Claude.ai requesting folder access through LocalWriteAgent-MCP](https://localwrite-mcp.pages.dev/screenshots/part3-astra-folder-approval.png)

And in the local terminal, `opencode_health`, `opencode_list_models`, and `opencode_create_session` executed cleanly over the verified tunnel:

![LocalWriteAgent-MCP v2.1.1 executing OpenCode health, model discovery, and session creation](https://localwrite-mcp.pages.dev/screenshots/part3-astra-listener.jpg)

The resulting **AstraForxOS-Web** app booted live at `http://localhost:5174` with desktop icons, taskbar, app launcher, Settings, and Linux VM (`v86`) integration:

![AstraForxOS-Web running live at localhost:5174](https://localwrite-mcp.pages.dev/screenshots/part3-astra-os-live.jpg)

---

## Try It Out

- **GitHub:** [QuantumTechCoder/LocalWriteAgent-MCP](https://github.com/QuantumTechCoder/LocalWriteAgent-MCP)
- **CLI (npm):** `npx localwriteagent@2.1.1`
