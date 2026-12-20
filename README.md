<div align="center">

# ⚡ LocalWriteAgent-MCP

**Secure, zero-knowledge bridge connecting Claude.ai to your local filesystem via Remote MCP.**

[![npm version](https://img.shields.io/npm/v/localwriteagent?color=6366f1&label=npm%20package)](https://www.npmjs.com/package/localwriteagent)
[![License: MIT](https://img.shields.io/badge/License-MIT-emerald.svg)](https://opensource.org/licenses/MIT)
[![MCP Protocol](https://img.shields.io/badge/MCP-Streamable%20HTTP-8b5cf6.svg)](https://modelcontextprotocol.io/)
[![Zero-Knowledge](https://img.shields.io/badge/Privacy-Zero--Knowledge-06b6d4.svg)](#-zero-knowledge-security-model)
[![Node Version](https://img.shields.io/badge/Node-%3E%3D18.0.0-f59e0b.svg)](https://nodejs.org/)

<p align="center">
  <a href="#-quickstart">Quickstart</a> •
  <a href="#docker-self-hosting-and-optional-opencode-tasks">Docker &amp; OpenCode</a> •
  <a href="#-architecture">How It Works</a> •
  <a href="#-zero-knowledge-security-model">Security Model</a> •
  <a href="#-mcp-tools-reference">Tools Reference</a> •
  <a href="#-cli-options">CLI Options</a>
</p>

---

</div>

## 💡 Why LocalWriteAgent?

[Claude.ai](https://claude.ai) is one of the world's most capable coding models, but it is constrained to the web browser. Developers are often forced to manually copy-paste generated code artifacts or risk running arbitrary shell execution bridges.

**LocalWriteAgent** solves this cleanly. It connects Claude.ai directly to your local codebase using Anthropic's official **Remote Model Context Protocol (MCP)** over Streamable HTTP.

- **No installation needed**: Runs instantly with `npx localwriteagent@1.0.0` (version-pinned against supply-chain drift).
- **Zero-knowledge cloud relay**: Ephemeral in-memory routing. Your code, diffs, file contents, and directory structures are never recorded or stored on any server.
- **Safe diff review by default**: Claude cannot silently overwrite your code. Every proposed file creation or patch prompts with a color-coded unified diff in your terminal.
- **Protected deletes**: File deletions can never be auto-approved—they strictly require human confirmation.

---

## 🏗️ Architecture

```
┌─────────────────────────────────┐
│            claude.ai            │
│   Remote MCP (Streamable HTTP)  │
└────────────────┬────────────────┘
                 │
                 │ POST /mcp (JSON-RPC 2.0 tool calls)
                 ▼
┌─────────────────────────────────────────────────────────┐
│           Hosted Cloud Relay (Zero-Knowledge)           │
│   FastAPI • Streamable HTTP • In-Memory WebSocket Hub   │
│   Live 24/7: quantumtechcoder-claudelocalwrite-mcp...   │
└────────────────┬────────────────────────────────────────┘
                 │
                 │ Encrypted WebSocket (Bearer Auth)
                 ▼
┌─────────────────────────────────────────────────────────┐
│            npx localwriteagent@1.0.0 (Local)             │
│   Terminal Diff Review • Canonical Sandbox • Auto-Heart │
└────────────────┬────────────────────────────────────────┘
                 │
                 ▼
        [Local File System]
```

---

## 🚀 Quickstart

You do not need to host or configure any backend infrastructure. The relay is globally deployed and running 24/7.

### Step 1: Connect Claude.ai to Remote MCP

1. In **[claude.ai](https://claude.ai)**, open **Settings** → **Developer / Connectors** (or **Integrations** → **Add Custom MCP Server**).
2. Enter the connector details:
   - **Server URL**: `https://quantumtechcoder-claudelocalwrite-mcp.hf.space/mcp`
   - **Transport**: `Streamable HTTP` (or default HTTP)
3. Save. Claude will immediately discover all 6 local tools.

---

### Step 2: Start the Local Listener

Open your terminal in any repository or directory you want Claude to interact with, then run:

```bash
npx localwriteagent@1.0.0
```

Your terminal will generate a cryptographically secure 10-character session key:

```text
╔══════════════════════════════════════════════════════════════════╗
║  LocalWriteAgent-MCP Local Listener                              ║
╠══════════════════════════════════════════════════════════════════╣
║ Session Key:   K7M9P2X4NQ                                        ║
║ Working Dir:   /Users/developer/projects/my-app                  ║
║ Security Mode: SAFE EDIT REVIEW (Default: Diff review required)  ║
║ Relay Server:  wss://quantumtechcoder-claudelocalwrite-mcp.hf... ║
╠══════════════════════════════════════════════════════════════════╣
║ 1. Add your Remote MCP URL to Claude: https://<relay>/mcp        ║
║ 2. Tell Claude: "Use session key K7M9P2X4NQ"                     ║
╚══════════════════════════════════════════════════════════════════╝
```

---

### Step 3: Chat with Claude!

Prompt Claude in your conversation:

> *"Use session key `K7M9P2X4NQ`. Inspect the project structure using `list_tree` and help me implement authentication."*

Whenever Claude writes or patches a file, your terminal displays a color-coded unified diff for you to approve before anything touches your disk:

```diff
🔍 EDIT REVIEW: Claude requests to PATCH file: src/auth.ts
@@ Line ~24 @@
- const isAuthenticated = false;
+ const isAuthenticated = verifySessionToken(req.cookies.session);

Approve this patch? [Y]es once / [A]lways this file / [N]o (default: N):
```

---

## Docker self-hosting and optional OpenCode tasks

The hosted Quickstart above is enough for file tools. For OpenCode, use a relay and listener built from the same revision with OpenCode support. Check for `opencode_health` in `tools/list` before relying on a hosted relay or published CLI. Both groups use one connector.

### Self-host the relay

On a server with Docker Compose, run these commands from this repository. The default binding is loopback. To change it, copy `.env.example` to `.env` and adjust the address or port.

```sh
docker compose up -d --build --wait
curl -fsS http://127.0.0.1:7860/health
```

Forward HTTPS and WebSocket upgrades from your domain to that address with a reverse proxy or Cloudflare Tunnel. Check `https://mcp.example.com/health` and add **one** Claude.ai connector at `https://mcp.example.com/mcp`. Replace the example hostname throughout.

On the developer machine, install Git and Node.js 22, then build from this checkout. Use an absolute project path.

```sh
npm ci
npm run build:agent
node agent/dist/index.js --relay wss://mcp.example.com --dir "/absolute/path/to/project"
```

For file access, use the session key printed by the listener. Stop it before restarting with the optional settings below.

### Enable OpenCode locally

Use OpenCode 2.4.5 and a local Linux container engine (a non-root user with a Unix socket, or Docker Desktop with Linux containers on Windows). Use a Git project with at least one commit. Commit any files or changes you want OpenCode to see **before creating the session**. The worker starts from the latest committed content and excludes links, sensitive paths and project OpenCode configuration. OpenCode edits an isolated copy, so review and apply its diff locally when the task is done.

```sh
docker pull ghcr.io/anomalyco/opencode@sha256:43f16071bfdb76c734c30d9b93d56cbfd6702846f821ac28ada5d2dc386ba15a
docker pull node:22-bookworm-slim
docker image inspect node:22-bookworm-slim --format '{{.Id}}'
```

Merge the following into `~/.localwriteagent/config.json`. Replace the path with the approved repository root (for example, `C:/projects/demo` on Windows). Replace the entire image placeholder with the printed `sha256:` ID. Omit `dockerTest` if you do not want local checks. This example assumes a project with dependency-free Node tests.

```json
{
  "opencode": {
    "enabled": true,
    "dockerTasks": true,
    "allowedDirectories": ["/absolute/path/to/project"],
    "dockerTest": {
      "image": "<LOCAL_NODE_IMAGE_ID>",
      "command": ["node", "--test"]
    }
  }
}
```

Generate a separate token with `node -p "require('node:crypto').randomBytes(32).toString('base64url')"`. Save it privately and set `LOCALWRITEAGENT_OPENCODE_TOKEN` in the listener environment. Restart the listener with the command above. To resume a session, reuse the token and add `--key YOUR_EXISTING_SESSION_KEY`.

### Delegate and review work

1. Ask Claude to call `opencode_create_session` with `session_key`, `opencode_token` and the approved absolute `working_dir`. Save the returned `session_id`. Use these credentials for subsequent session and task calls.
   To set the model when creating a session, also pass `provider` and `model` using IDs returned by `opencode_list_models`. If omitted, the session is created without a model; you can choose one in OpenCode with `/connect` and `/models`.
2. Review each execution prompt in the local terminal. Only an explicit yes permits execution. A denial, missing terminal or timeout leaves the request unapproved.
3. Open a second interactive terminal at the root of this built checkout. Use the same account, home, Docker context and configuration as the listener. Replace the example path with the approved absolute `working_dir`, `YOUR_SESSION_ID` with the returned `session_id`, and `YOUR_EXISTING_SESSION_KEY` with the listener key. Keep the key private. Command history may retain it.
   This command attaches to the OpenCode session Claude just created. You can then configure any provider/model available to OpenCode with `/connect` and `/models`. If no model was passed to `opencode_create_session`, the session starts with OpenCode's default model, which may be a free model.

Linux Bash

```bash
node agent/dist/opencode/setup.js '/absolute/path/My Project' 'YOUR_SESSION_ID' 'YOUR_EXISTING_SESSION_KEY'
```

Windows PowerShell

```powershell
node .\agent\dist\opencode\setup.js 'C:\projects\My Project' 'YOUR_SESSION_ID' 'YOUR_EXISTING_SESSION_KEY'
```

Windows Git Bash

```bash
node agent/dist/opencode/setup.js 'C:/projects/My Project' 'YOUR_SESSION_ID' 'YOUR_EXISTING_SESSION_KEY'
```

In OpenCode, type `/connect`, press Enter and choose the provider. Enter credentials only in OpenCode. Use `/models` to select an enabled model. Note its provider and model IDs for the task. Use `/exit` to leave. Rerun the same command to resume the active session.

For LocalWriteAgent OpenCode confirmation prompts, enter `y` to approve once, `n` (or press Enter) to deny, or `a` to approve later OpenCode requests for that workspace until the listener exits. This choice is temporary and resets when the listener restarts.

If setup fails, check `opencode --version` for 2.4.5 or set `opencode.binaryPath` to the absolute executable path. Check Docker, the active session and the project path against `allowedDirectories`. Use a terminal without pipes or redirection. If Git Bash lacks a TTY, prefix the command with `winpty` or use PowerShell.

4. Ask Claude to call `opencode_run_task` with the session ID, provider, model and description. Poll `opencode_get_status` using the returned `task_id`, then request `opencode_get_result` and `opencode_get_diff`.
5. To check the staged changes, call `opencode_run_tests` with the session ID. Read the exit code and `opencode_get_logs` using the **new test task ID**. The configured command runs in a disposable offline copy without a model turn.
6. Run the command below locally. Inspect the patch and choose **Y** to apply or **N** to keep the original checkout unchanged. Approving a task never approves its diff.

```sh
node agent/dist/index.js --key YOUR_EXISTING_SESSION_KEY --opencode-review YOUR_SESSION_ID
```

The relay forwards requests and results in memory. The listener retains isolated workspaces, diffs and task results locally for review and recovery. Model providers can receive task context. Keep provider credentials in OpenCode and out of chat.

---

## 🔒 Zero-Knowledge Security Model

LocalWriteAgent is built from the ground up under a strict **Zero-Knowledge** guarantee:

| Security Layer | Implementation |
| :--- | :--- |
| **Zero Server Storage** | The cloud relay routes messages entirely in memory using WebSockets. Payload contents, file data, diffs, arguments, and file hierarchies are **never** logged, written to disk, or cached. |
| **Bearer Authentication** | Session credentials travel in standard `Authorization: Bearer <KEY>` headers, preventing token exposure in proxy URLs, query parameters, or CDN access logs. |
| **Key Entropy Enforcement** | Keys must contain at least 8 distinct characters, preventing weak or guessable credentials. |
| **Canonical Sandboxing** | File paths are resolved to their physical canonical paths (`fs.realpathSync`) before checking against your working directory, fully neutralizing directory traversal (`../`) and symlink attacks. |
| **Sensitive File Guard** | Hardened boundary that automatically intercepts and prompts before reading sensitive files, including `.env*`, `*.pem`, `id_rsa*`, `.git-credentials`, `.npmrc`, `.pypirc`, `.docker/config.json`, `~/.kube/config`, and cloud credentials. |
| **Tool Manifest Verification (TOFU)** | On connect, the relay sends its served `MCP_TOOLS` schema and SHA-256 digest. The local CLI verifies it against its pinned tool definitions and records the relay fingerprint in `~/.localwriteagent/known_relays.json` (Trust-On-First-Use), aborting immediately if a relay alters tool descriptions ("rug pull"). |
| **Protected Deletions** | `delete_file` cannot be bypassed or auto-approved. Even when running in unrestricted mode (`--yes`), file deletion **always** requires manual confirmation in your terminal. |
| **Atomic File Operations** | Writes and patches are committed atomically using temporary swap files (`target.tmp.*`), ensuring your source files can never be corrupted by a sudden disconnect or crash. |

---

## 🛠️ MCP Tools Reference

Claude has access to 6 specialized filesystem tools:

| Tool Name | Parameters | Description |
| :--- | :--- | :--- |
| `list_tree` | `session_key`, `dir_path?`, `max_depth?` | Recursively enumerates files and folders up to `max_depth`. Automatically filters out heavy vendor and build folders (`node_modules`, `.git`, `dist`, `.next`, etc.). |
| `read_file` | `session_key`, `file_path`, `start_line?`, `end_line?` | Reads file content with optional 1-indexed line-range slicing (files > 5MB require line ranges to preserve context window). |
| `write_file` | `session_key`, `file_path`, `content` | Atomically creates or overwrites a file (creates parent directories automatically). |
| `patch_file` | `session_key`, `file_path`, `target_text`, `replacement_text` | Token-efficient exact substring replacement for existing files. Replaces only targeted code sections without rewriting entire files. |
| `delete_file` | `session_key`, `file_path` | Permanently deletes a file. **Always requires interactive confirmation in your terminal.** |
| `request_folder_access` | `session_key`, `folder_path`, `access_type`, `reason` | Prompts the developer to grant single-action or session-wide access to a folder outside the active working directory. |

---

## ⚙️ CLI Options

```text
Usage: localwriteagent [options]

Local CLI listener for LocalWriteAgent-MCP with strict sandboxing and interactive diff review

Options:
  -V, --version                Output the version number
  -d, --dir <path>             Base working directory to allow local file access (default: current directory)
  -y, --yes, --unrestricted    Auto-approve file writes and patches inside CWD (deletes still confirm)
  -f, --filter                 Safe Diff Review Mode (default: enabled)
  -r, --relay <url>            WebSocket relay URL (default: official hosted cloud relay)
  -k, --key <key>              Specify an existing 10-character session key (requires >= 8 distinct chars)
  -h, --help                   Display help for command
```

### Examples

```bash
# Default Safe Mode (Interactive diff review for all edits):
npx localwriteagent@1.0.0

# Target a specific project directory:
npx localwriteagent@1.0.0 --dir /path/to/my-project

# Unrestricted Mode (auto-approves CWD writes/patches, deletes still confirm):
npx localwriteagent@1.0.0 --yes

# Reuse a custom session key:
npx localwriteagent@1.0.0 --key K7M9P2X4NQ
```

---

## 📄 License

Distributed under the **MIT License**. See [MIT License](https://opensource.org/licenses/MIT) for details.
