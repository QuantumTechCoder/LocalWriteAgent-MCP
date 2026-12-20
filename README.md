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
  <a href="#-optional-docker-self-hosting--opencode-tasks">Docker &amp; OpenCode</a> •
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

## 🐳 Optional: Docker Self-Hosting & OpenCode Tasks

> **You do not need this section for normal use.** The Quickstart above (`npx localwriteagent@1.0.0`) lets Claude.ai read and edit your local files directly with zero Docker and zero Git setup.

Use this section only if you want to:
1. **Self-host your own relay** with Docker Compose, or
2. **Delegate heavy tasks to OpenCode** — where Claude.ai acts as the planner and hands off multi-file coding work to a local [OpenCode](https://opencode.ai) agent running inside an **isolated Docker container** on a clean copy of your latest Git commit. Your real folder is never touched until you review and approve the final diff locally.

---

### Option A: Self-Host the Relay (Docker Compose)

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
node agent/dist/index.js --relay wss://your-domain.com --dir "/absolute/path/to/project"
```

---

### Option B: Enable Isolated OpenCode Tasks

**What you need:**
- **Docker** running Linux containers (Docker Desktop on Windows/Mac, or Docker Engine on Linux)
- **OpenCode v2.4.5** (`opencode --version`)
- **A Git repo with at least 1 commit** *(OpenCode copies committed files from `HEAD` into an isolated container so untracked `.env` secrets and `node_modules` stay out. For a brand new folder, run `git init && git commit --allow-empty -m "init"`.)*

#### Step 1: Pull the Docker worker image
```bash
docker pull ghcr.io/anomalyco/opencode@sha256:43f16071bfdb76c734c30d9b93d56cbfd6702846f821ac28ada5d2dc386ba15a
```
*(Optional, only if you want `opencode_run_tests` to run your test suite inside an offline container:)*
```bash
docker pull node:22-bookworm-slim
docker image inspect node:22-bookworm-slim --format '{{.Id}}'
```

#### Step 2: Enable OpenCode in `~/.localwriteagent/config.json`
Create or update `~/.localwriteagent/config.json` with your approved Git repo root(s). *(Omit `dockerTest` if you don't need containerized test runs.)*

```json
{
  "opencode": {
    "enabled": true,
    "dockerTasks": true,
    "allowedDirectories": ["/absolute/path/to/your/git-repo"],
    "dockerTest": {
      "image": "<PASTE_SHA256_IMAGE_ID_HERE>",
      "command": ["node", "--test"]
    }
  }
}
```

#### Step 3: Set a separate OpenCode token and start the listener

**Linux / macOS (Bash):**
```bash
export LOCALWRITEAGENT_OPENCODE_TOKEN="$(node -p "require('node:crypto').randomBytes(32).toString('base64url')")"
echo "Save this OpenCode token: $LOCALWRITEAGENT_OPENCODE_TOKEN"
node agent/dist/index.js --dir "/absolute/path/to/your/git-repo"
```

**Windows (PowerShell):**
```powershell
$env:LOCALWRITEAGENT_OPENCODE_TOKEN = node -p "require('node:crypto').randomBytes(32).toString('base64url')"
Write-Host "Save this OpenCode token: $env:LOCALWRITEAGENT_OPENCODE_TOKEN"
node agent/dist/index.js --dir "C:\absolute\path\to\your\git-repo"
```

*(Pass `--relay wss://your-domain.com` if using a self-hosted relay, and `--key YOUR_SESSION_KEY` when restarting to keep access to saved OpenCode sessions.)*

#### Step 4: Create a session, run a task, and apply the diff

1. **Create a session in Claude.ai:**
   Tell Claude to call `opencode_create_session` using your `session_key`, `opencode_token`, and `working_dir`. Approve the prompt in your terminal (`y` once, `n` deny, or `a` for this workspace this session) and note the returned `session_id`.
2. **Pick a model in OpenCode (first time per session):**
   Open a second terminal at the repo root and attach to the session, then run `/connect` and `/models` inside OpenCode (`/exit` when done):
   ```bash
   # Linux / macOS / Git Bash
   node agent/dist/opencode/setup.js "/absolute/path/to/your/git-repo" "YOUR_SESSION_ID" "YOUR_SESSION_KEY"
   ```
   ```powershell
   # Windows PowerShell
   node .\agent\dist\opencode\setup.js "C:\absolute\path\to\your\git-repo" "YOUR_SESSION_ID" "YOUR_SESSION_KEY"
   ```
3. **Delegate work from Claude.ai:**
   Ask Claude to run `opencode_run_task` with your `session_id`, `provider`, `model`, and task description, then check `opencode_get_status`, `opencode_get_diff`, and (optionally) `opencode_run_tests` + `opencode_get_logs`.
4. **Review and apply changes locally:**
   OpenCode only edits its isolated Docker copy. Inspect and apply the patch to your real repo whenever you're ready:
   ```bash
   node agent/dist/index.js --key YOUR_SESSION_KEY --opencode-review YOUR_SESSION_ID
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
