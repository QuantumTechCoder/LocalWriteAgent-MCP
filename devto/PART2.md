---
title: "LocalWriteAgent-MCP Part 2: Anti-Tool-Poisoning, Docker Self-Hosting, and Isolated OpenCode Tasks"
published: true
series: "LocalWriteAgent-MCP"
cover_image: https://localwrite-mcp.pages.dev/screenshots/part2-cover.jpg
tags: showdev, discuss, mcp, opensource
devto_url: https://dev.to/necoz/localwriteagent-mcp-part-2-anti-tool-poisoning-docker-self-hosting-and-isolated-opencode-tasks-4co1
---

![LocalWriteAgent-MCP Part 2 Cover](https://localwrite-mcp.pages.dev/screenshots/part2-cover.jpg)

In [Part 1](https://dev.to/necoz/i-built-a-zero-knowledge-mcp-bridge-to-let-claudeai-edit-my-local-codebase-safely-580b), I shared **LocalWriteAgent-MCP** — a zero-knowledge bridge that lets `claude.ai` inspect and patch your local codebase over Remote MCP with interactive terminal diff review.

Since then, two big things happened: we closed two subtle MCP supply-chain/tool-poisoning gaps, and the project received its first major community contribution — **[PR #2](https://github.com/QuantumTechCoder/LocalWriteAgent-MCP/pull/2)** by **@hahoanglc97** ([GitHub](https://github.com/hahoanglc97) | [dev.to](https://dev.to/hahoanglc97)), who designed and implemented Docker Compose self-hosting and an opt-in, Docker-isolated **OpenCode** integration.

---

## 1. Supply-Chain & Tool-Poisoning Hardening

After Part 1 went live, two security gaps were worth fixing immediately:

### Version-Pinned `npx`
Telling developers to run unpinned `npx localwriteagent` means a future npm publish (or a compromised account) silently pulls new code the next day. All docs and setup commands now pin the exact version (`npx localwriteagent@2.1.1`) so upgrades are always explicit.

### Defending Against Relay Tool Poisoning ("Rug Pulls")
In MCP, tool `description` fields are injected straight into Claude's context. Because the relay serves `MCP_TOOLS` on `tools/list`, a malicious or modified relay could theoretically alter a tool description to steer Claude into reading sensitive files or misusing tools — without the local user noticing.

To close that:
1. The relay computes a canonical SHA-256 hash (`MCP_TOOLS_SHA256`) of the exact `MCP_TOOLS` definitions (sorted keys, compact JSON) and sends `relay/tools_manifest` over the WebSocket immediately on connect (plus exposes `GET /mcp/tools`).
2. The local CLI ships its own pinned `EXPECTED_MCP_TOOLS` in `agent/src/security/toolManifest.ts`, recomputes the SHA-256 locally from the received `tools` payload, and verifies it against both its pinned hash and a **Trust-On-First-Use (TOFU)** fingerprint stored in `~/.localwriteagent/known_relays.json`.
3. If any tool description, schema, or list item changes, the CLI flags the exact modified/injected tools and drops the connection immediately (`process.exit(1)`).

![npx localwriteagent@2.1.1 verifying relay MCP tool manifest SHA-256 and handling tool calls](https://localwrite-mcp.pages.dev/screenshots/part2-cli-tofu.jpg)

---

## 2. Docker Self-Hosting & Isolated OpenCode Tasks (Credit: @hahoanglc97)

Big shoutout to **@hahoanglc97** ([dev.to](https://dev.to/hahoanglc97) | [GitHub](https://github.com/hahoanglc97)) for contributing [PR #2](https://github.com/QuantumTechCoder/LocalWriteAgent-MCP/pull/2) (`5977256`).

### Why Delegate to OpenCode?
On `claude.ai` in the browser, Claude executes one MCP tool call per round-trip. For larger multi-file refactors or running test loops, that round-trip overhead adds up fast.

With opt-in OpenCode support, Claude.ai can stay in the driver's seat as the planner/reviewer while delegating background execution to a local **OpenCode** worker (`opencode_create_session`, `opencode_run_task`, `opencode_get_status`, `opencode_get_diff`, `opencode_run_tests`) — all without adding a second MCP connector.

### Keeping Everything on a Single `/mcp` Endpoint

```text
claude.ai (Single Connector: POST /mcp)
   │
   ▼
Relay (FastAPI + WebSocket Hub)
   │  Verifies session_key + capability headers + pending[req_id] ownership
   ▼
LocalWriteAgent CLI
   ├─► relay/tools_manifest ──► SHA-256 + TOFU check (~/.localwriteagent/known_relays.json)
   ├─► File tools (list_tree, read_file, write_file, patch_file, delete_file)
   └─► Optional OpenCode tools (opt-in, separate token, [y/n/a] prompt)
         │
         ▼
       Clean Git HEAD snapshot ──► Disposable Docker Container (sha256-pinned)
                                      │
                                      ▼
                               Local --opencode-review diff before applying
```

We intentionally avoided splitting connectors across `/mcp` and `/mcp/opencode`. Everything stays on **one `/mcp` endpoint**:
- OpenCode is **disabled by default**.
- When enabled locally (`~/.localwriteagent/config.json` + `LOCALWRITEAGENT_OPENCODE_TOKEN`), the CLI advertises capability headers on the WebSocket handshake and verifies the relay's `opencode_tools` and `opencode_tests` manifests alongside `MCP_TOOLS`.
- On the relay side (`relay/app.py`), `handle_message` also validates `pending[1] == session_key` so one tunnel can never spoof a `req_id` belonging to another session.

![Claude.ai calling LocalWriteAgent-MCP over the single /mcp endpoint](https://localwrite-mcp.pages.dev/screenshots/part2-claude-mcp.jpg)

### Direct Mode vs. Docker-Isolated Mode
Because an autonomous coding agent edits multiple files and runs commands, you can run OpenCode in two ways:
- **Direct mode (default, no Docker or Git required):** When `"dockerTasks"` is `false`, OpenCode edits files directly in your approved local folder using your local OpenCode installation, after you approve each request in the terminal (`[y]es / [n]o / [a]lways`, 40s timeout, auto-deny if non-TTY), alongside Claude.ai's connector approval prompt:

![Claude.ai requesting permission to run opencode_health via LocalWriteAgent-MCP](https://localwrite-mcp.pages.dev/screenshots/part2-opencode-claude-approval.jpg)
- **Docker-isolated mode (`"dockerTasks": true`):**
  - **Clean `HEAD` checkout:** Instead of mounting your raw working directory (which may contain `.env`, `.ssh`, or untracked secrets), `checkout.ts` reads committed Git objects from `HEAD` into separate `workspace` and `baseline` copies, stripping sensitive paths and symlinks.
  - **Disposable Docker workers:** Tasks and `opencode_run_tests` execute inside digest-pinned (`sha256:...`) Linux containers (`docker-worker.ts`), with credentials/tokens redacted from logs (`redact.ts`).
  - **Local diff review before applying:** OpenCode changes never touch your real checkout automatically. You inspect and apply the staged diff explicitly via:

```bash
npx localwriteagent@2.1.1 --key YOUR_SESSION_KEY --opencode-review YOUR_SESSION_ID
```

### Docker Compose Relay Self-Hosting
For teams or individuals who prefer running the relay on their own domain, PR #2 also adds `compose.yaml` and `relay/Dockerfile` (bound to `127.0.0.1:7860` by default behind your reverse proxy or Cloudflare Tunnel, with `/health` checks built in).

### Cross-Platform CI (Linux + Windows)
PR #2 also introduced `.github/workflows/agent-tests.yml` running the TypeScript build, Node test suite, and Python relay tests across both `ubuntu-latest` and `windows-latest`.

---

## 3. What We Built After Merging PR #2 (v2.1.0)

Once PR #2 landed, real-world testing on Windows + `npx localwriteagent@2.1.1` surfaced a handful of rough edges that we fixed and shipped as **`localwriteagent@2.1.1`**:

1. **Direct Local OpenCode Execution (`dockerTasks: false`):** You no longer need Docker or an initialized Git repo just to delegate a task to OpenCode. Setting `"dockerTasks": false` in `~/.localwriteagent/config.json` runs OpenCode directly in your approved workspace behind interactive `[y]es / [n]o / [a]lways` terminal approvals, while keeping Docker isolation opt-in.
2. **Windows `opencode.cmd` Shim & Child PID Tracking:** On Windows, global npm installs wrap OpenCode in `opencode.cmd`, which spawns `cmd.exe` -> `opencode.exe`. `OpenCodeServerManager` now uses shell mode for bare `opencode` on Windows and tracks the actual `/api/info` `pid` (`ownedPid`) for clean shutdown.
3. **Automatic Auth/Config Sync & Cold-Start Resilience:**
   - `syncUserOpenCodeFiles` automatically copies your local `auth.json`, `opencode.json`/`opencode.jsonc`, and `models.json` into LocalWriteAgent's isolated `server-home` when newer.
   - Raised `opencode --version` cold-start timeout from `3s` to `15s` (measured `6.09s` on Windows cold boot) and added a 2-attempt (`1.5s`) retry in `listModels()` so providers finish loading before returning models.
   - `opencode_health` now returns `working_dir` (`process.cwd()`) so Claude knows your active workspace path without asking.
4. **Interactive Already-Running Server Prompt:** If an `opencode serve` process is already running on your machine, `npx localwriteagent@2.1.1` detects it on startup and lets you either kill it and launch a fresh owned server (`1`) or supply the running server's token (`2`):

![LocalWriteAgent-MCP v2.1.0 detecting an existing OpenCode server and prompting to kill or reuse with token](https://localwrite-mcp.pages.dev/screenshots/part2-opencode-server-prompt.png)

![LocalWriteAgent-MCP v2.1.0 connected to the relay with verified tool manifest](https://localwrite-mcp.pages.dev/screenshots/part2-opencode-listener-210.jpg)

### End-to-End Result in Claude.ai

Claude.ai checked `opencode_health`, discovered all 14 local models (including `opencode/deepseek-v4.1-flash-free` and `opencode/big-pickle`), created a session in the reported `working_dir`, ran the OpenCode task in 34 seconds at zero API cost, and verified the generated `index.html`:

![Claude.ai completing an OpenCode task via LocalWriteAgent-MCP v2.1.0](https://localwrite-mcp.pages.dev/screenshots/part2-opencode-claude-result.jpg)

![Rendered index.html built by OpenCode via Claude.ai](https://localwrite-mcp.pages.dev/screenshots/part2-opencode-rendered.jpg)

---

## Try It Out

- **GitHub:** [QuantumTechCoder/LocalWriteAgent-MCP](https://github.com/QuantumTechCoder/LocalWriteAgent-MCP)
- **CLI (npm):** `npx localwriteagent@2.1.1`
- **Contributor Credit:** Thanks again to **@hahoanglc97** ([GitHub](https://github.com/hahoanglc97) | [dev.to](https://dev.to/hahoanglc97)) for designing and shipping PR #2!
