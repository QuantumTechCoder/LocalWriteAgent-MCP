<div align="center">

# ⚡ LocalWriteAgent-MCP

**Secure, zero-knowledge bridge connecting Claude.ai to your local filesystem via Remote MCP.**

[![npm version](https://img.shields.io/npm/v/localwriteagent?color=6366f1&label=npm%20package)](https://www.npmjs.com/package/localwriteagent)
[![PR Check](https://github.com/QuantumTechCoder/LocalWriteAgent-MCP/actions/workflows/pr-check.yml/badge.svg)](https://github.com/QuantumTechCoder/LocalWriteAgent-MCP/actions/workflows/pr-check.yml)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](./LICENSE)
[![MCP Protocol](https://img.shields.io/badge/MCP-Streamable%20HTTP-8b5cf6.svg)](https://modelcontextprotocol.io/)
[![Zero-Knowledge](https://img.shields.io/badge/Privacy-Zero--Knowledge-06b6d4.svg)](#-zero-knowledge-security-model)
[![Node Version](https://img.shields.io/badge/Node-%3E%3D18.0.0-f59e0b.svg)](https://nodejs.org/)

<p align="center">
  <a href="#-screenshots">Screenshots</a> •
  <a href="#-quickstart">Quickstart</a> •
  <a href="#self-host-the-relay-docker">Self-Host</a> •
  <a href="#optional-opencode-integration">OpenCode</a> •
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

- **No installation needed**: Runs instantly with `npx localwriteagent@3.2.0` (version-pinned against supply-chain drift).
- **Zero-knowledge cloud relay**: Ephemeral in-memory routing. Your code, diffs, file contents, and directory structures are never recorded or stored on any server.
- **Safe diff review by default**: Claude cannot silently overwrite your code. Every proposed file creation or patch prompts with a color-coded unified diff in your terminal.
- **Protected deletes & instant Undo/Redo**: File deletions can never be auto-approved—they strictly require human confirmation, and any write/patch/delete can be reverted with `u` (Undo) or `r` (Redo) right in the TUI.

---

## 📸 Screenshots

<table>
  <tr>
    <td align="center" width="50%">
      <img src="web/public/screenshots/part4-tui-intro.png" alt="Full-screen TUI intro splash" /><br />
      <sub><b>Full-Screen TUI Intro</b> — Gradient block banner & auto-fullscreen</sub>
    </td>
    <td align="center" width="50%">
      <img src="web/public/screenshots/part4-tui-diff-preview.png" alt="Interactive clickable diff confirmation" /><br />
      <sub><b>Clickable Diff Review</b> — Approve once, always, or deny with mouse/keys</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="web/public/screenshots/part4-tui-opencode-run.jpg" alt="OpenCode live progress in TUI" /><br />
      <sub><b>OpenCode Integration</b> — Model picker & live task status</sub>
    </td>
    <td align="center" width="50%">
      <img src="web/public/screenshots/part4-hotreset-lwa-modal.jpg" alt="Hot-reset session key confirmation modal" /><br />
      <sub><b>Emergency Hot-Reset</b> — Instant key invalidation preserving history</sub>
    </td>
  </tr>
</table>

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
│            npx localwriteagent@3.2.0 (Local)             │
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
npx localwriteagent@3.2.0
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

## Self-Host the Relay (Docker)

> **You don't need this for normal use.** The Quickstart above (`npx localwriteagent@3.2.0`) connects straight to the hosted relay with zero Docker and zero Git setup.

If you want to run your own relay server instead of using the hosted Hugging Face one:

1. Start the relay container from the repo root (binds to `127.0.0.1:7860` by default; copy `.env.example` to `.env` to change port/bind):

```bash
docker compose up -d --build --wait
curl -fsS http://127.0.0.1:7860/health
```

2. Expose `http://127.0.0.1:7860` over HTTPS (via Cloudflare Tunnel, Caddy, or Nginx) and add **one** connector in Claude.ai at `https://your-domain.com/mcp`.
3. Build and point the local CLI at your relay:

```bash
npm ci
npm run build:agent
npx localwriteagent@3.2.0 --relay wss://your-domain.com --dir "/absolute/path/to/project"
```

---

## Optional: OpenCode Integration

Let Claude.ai delegate multi-file coding tasks to a local [OpenCode](https://opencode.ai) agent through the same `/mcp` connector.

You can run OpenCode in **two ways**:
- **Direct mode (default, no Docker or Git required):** OpenCode edits files directly in your approved folder using your local OpenCode providers/models, after you approve each request in the terminal (`y`/`n`/`a`).
- **Docker-isolated mode (`"dockerTasks": true`):** Runs OpenCode inside a disposable Linux Docker container on a clean `HEAD` Git snapshot, so nothing touches your real folder until you review and apply the diff locally.

### 1. Install OpenCode v2.4.5

```bash
npm install -g @opencode/cli@2.4.5
opencode --version   # should print opencode v2.4.5
```

*(Make sure you have at least one provider configured in OpenCode via `opencode auth` — LocalWriteAgent automatically syncs your `auth.json`, `opencode.json`/`opencode.jsonc`, and `models.json` into its isolated server home.)*

### 2. Configure `~/.localwriteagent/config.json`

Create `~/.localwriteagent/config.json` (`C:\Users\<YOU>\.localwriteagent\config.json` on Windows) and list the project folder(s) OpenCode is allowed to access:

```json
{
  "opencode": {
    "enabled": true,
    "dockerTasks": false,
    "allowedDirectories": ["/absolute/path/to/your/project"]
  }
}
```

*(Want Docker isolation instead of direct editing? Pull `ghcr.io/anomalyco/opencode@sha256:43f16071bfdb76c734c30d9b93d56cbfd6702846f821ac28ada5d2dc386ba15a`, set `"dockerTasks": true`, and make sure the directory is a Git repo with at least 1 commit. To also enable `opencode_run_tests`, pull `node:22-bookworm-slim` and add `"dockerTest": { "image": "<sha256-id>", "command": ["node", "--test"] }`.)*

### 3. Set your OpenCode token (43–128 chars) and start the listener

Every OpenCode session/task tool requires a separate `LOCALWRITEAGENT_OPENCODE_TOKEN` environment variable (**43 to 128 characters**, `[A-Za-z0-9_-]`) so Claude cannot use OpenCode unless you explicitly hand it the token for that terminal session.

**Linux / macOS (Bash):**
```bash
export LOCALWRITEAGENT_OPENCODE_TOKEN="$(node -p "require('node:crypto').randomBytes(32).toString('base64url')")"
echo "Save this OpenCode token: $LOCALWRITEAGENT_OPENCODE_TOKEN"
npx localwriteagent@3.2.0 --dir "/absolute/path/to/your/project"
```

**Windows (PowerShell):**
```powershell
$env:LOCALWRITEAGENT_OPENCODE_TOKEN = node -p "require('node:crypto').randomBytes(32).toString('base64url')"
Write-Host "Save this OpenCode token: $env:LOCALWRITEAGENT_OPENCODE_TOKEN"
npx localwriteagent@3.2.0 --dir "C:\absolute\path\to\your\project"
```

If an `opencode serve` process is already running on your machine, LocalWriteAgent will ask whether to:
1. Kill the existing server and start a fresh LocalWriteAgent-owned server, or
2. Connect to the already-running server using its OpenCode server password/token.

*(Pass `--relay wss://your-domain.com` if using a self-hosted relay, and `--key YOUR_SESSION_KEY` when restarting to resume saved sessions.)*

### 4. Run a task from Claude.ai

Tell Claude your `session_key` and `opencode_token` (for example):

```text
Use LocalWriteAgent-MCP with session_key <SESSION_KEY>.
Call opencode_health and opencode_list_models, create an OpenCode session in the reported working_dir, and run opencode_run_task (opencode_token: "<OPENCODE_TOKEN>") to <describe your task>.
```

- `opencode_health` automatically reports your local `working_dir` so Claude knows where to create the session.
- Approve each OpenCode tool call in your terminal (`y` once, `n` deny, or `a` for this workspace this session).
- **If using Docker-isolated mode:** attach once per new session using the OpenCode setup helper inside `localwriteagent@3.2.0` to run `/connect` and `/models`, and apply staged diffs locally at the end with:
  ```bash
  npx localwriteagent@3.2.0 --key YOUR_SESSION_KEY --opencode-review YOUR_SESSION_ID
  ```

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
| **Hardlink Guard** | Rejects or requires explicit confirmation when reading/writing hardlinked files (`nlink > 1`), blocking attempts like `ln .env notes.txt` to bypass sensitive-file checks. |
| **Git-Tracked-Only Mode** | Passing `--tracked-only` restricts all reads, writes, patches, and deletes exclusively to files tracked by Git (`git ls-files --error-unmatch`). |
| **Undo / Redo Stack** | Every `write_file`, `patch_file`, and `delete_file` snapshots prior file contents in memory so you can press `u` (Undo) or `r` (Redo) anytime in the TUI. |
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
  --tracked-only               Restrict reads/writes/patches/deletes to Git-tracked files only
  --max-undo <n>               Maximum undo entries to keep in memory (default: 50, 0 to disable)
  -r, --relay <url>            WebSocket relay URL (default: official hosted cloud relay)
  -k, --key <key>              Specify an existing 10-character session key (requires >= 8 distinct chars)
  -h, --help                   Display help for command
```

### Examples

```bash
# Default Safe Mode (Interactive diff review for all edits):
npx localwriteagent@3.2.0

# Target a specific project directory:
npx localwriteagent@3.2.0 --dir /path/to/my-project

# Unrestricted Mode (auto-approves CWD writes/patches, deletes still confirm):
npx localwriteagent@3.2.0 --yes

# Restrict access strictly to Git-tracked files:
npx localwriteagent@3.2.0 --tracked-only

# Limit undo history to 20 entries (or 0 to disable):
npx localwriteagent@3.2.0 --max-undo 20

# Reuse a custom session key:
npx localwriteagent@3.2.0 --key K7M9P2X4NQ
```

---

## 🤝 Contributing

Contributions, bug reports, and feature ideas are welcome! Check the [open issues](https://github.com/QuantumTechCoder/LocalWriteAgent-MCP/issues) (look for `good first issue` labels) and please read our [Code of Conduct](./CODE_OF_CONDUCT.md).

---

## 📄 License

Distributed under the **GNU General Public License v3.0 (GPL-3.0)**. See [LICENSE](./LICENSE) for details.
