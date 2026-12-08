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
  <a href="#-how-it-works">How It Works</a> •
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

Distributed under the **MIT License**. See [LICENSE](LICENSE) for details.
