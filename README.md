# LocalWriteAgent-MCP

A production-ready system connecting **claude.ai** (via Remote MCP over Streamable HTTP) to a developer's local file system through an always-on, zero-knowledge cloud relay.

```
┌──────────────┐         Streamable HTTP         ┌──────────────────────────────────────────────┐       WebSocket (Bearer Auth)   ┌──────────────────────┐
│  claude.ai   │ ──────────────────────────────> │    Hosted Cloud Relay (Hugging Face)         │ ───────────────────────────────> │  /agent (Local CLI)  │
│  (Remote MCP)│ <────────────────────────────── │ FastAPI + Gradio + WebSocket Tunnel          │ <─────────────────────────────── │  Node.js + TS        │
└──────────────┘           POST/GET /mcp         └──────────────────────────────────────────────┘      WSS /connect (Bearer Key)   └──────────────────────┘
                                                    Live 24/7 on Hugging Face                                                                │
                                                                                                                                [Permission & Diff Engine]
                                                                                                                                             ▼
                                                                                                                                  Local File System
```

---

## Quickstart

You don't need to host or configure any backend. The relay is already hosted and running live 24/7 on Hugging Face Spaces.

### 1. Add the MCP Server to Claude.ai
1. In **[claude.ai](https://claude.ai)**, go to **Settings** -> **Developer / Connectors** (or **Integrations** -> **Add Custom MCP Server**).
2. Enter the hosted server details:
   - **Server URL**: `https://quantumtechcoder-claudelocalwrite-mcp.hf.space/mcp`
   - **Transport**: `Streamable HTTP` (or default HTTP)
3. Claude will immediately connect and discover the 6 local tools.

---

### 2. Run the Local Listener
Open your terminal in any project directory you want Claude to interact with:

```bash
# Default Safe Mode (prompts with color-coded diff before writes/patches, confirms deletes):
node agent/dist/index.js

# Or Unrestricted Mode (auto-approves writes/patches inside working directory; deletes still confirm):
node agent/dist/index.js --yes
```

On launch, the CLI displays your unique 10-character session key:
```text
╔══════════════════════════════════════════════════════════════════╗
║  LocalWriteAgent-MCP Local Listener                              ║
╠══════════════════════════════════════════════════════════════════╣
║ Session Key:   K7M9P2X4NQ                                        ║
║ Working Dir:   /path/to/project                                  ║
║ Security Mode: SAFE EDIT REVIEW (Default: Diff review required)  ║
║ Relay Server:  wss://quantumtechcoder-claudelocalwrite-mcp.hf... ║
╚══════════════════════════════════════════════════════════════════╝
```

---

### 3. Chat with Claude!
In Claude.ai, simply give Claude your active session key:

> *"Use session key `K7M9P2X4NQ`. Inspect the project structure using `list_tree` and help me implement the new feature."*

Whenever Claude writes or patches files in default mode, your terminal will pause and display a color-coded unified diff preview for you to approve (`[Y]es / [A]lways / [N]o`). File deletions **always** require interactive confirmation for safety.

---

## Features & Safety Guarantees

- 🔒 **Zero-Knowledge Architecture**: The hosted relay operates strictly in memory. File contents, code diffs, arguments, and project hierarchies are never stored or logged.
- 🛡️ **Canonical Path Sandboxing**: Resolves canonical realpaths (`fs.realpathSync`) to block `../` path traversal and symlink escapes outside your working directory.
- 🚨 **Sensitive File Guard**: Always prompts for confirmation before accessing `.env*`, `*.pem`, `id_rsa*`, `.git-credentials`, `.npmrc`, `.pypirc`, `kubeconfig`, `.docker/config.json`, or cloud credentials, even within the project root.
- 🎨 **Safe Edit Review by Default**: Shows color-coded unified diff previews (`+ green additions`, `- red deletions`) before approving file writes or patches.
- 🛑 **Protected Deletes**: Deletions cannot be silently auto-approved—even in `--yes` mode, file deletion always prompts for confirmation.
- ⚡ **Token-Efficient Patching**: Replaces exact string matches rather than rewriting whole files, saving massive amounts of context window tokens.
- ⏱️ **Auto-Healing Heartbeat**: 25-second WebSocket ping cycles maintain live tunnels across cloud proxies; automatic backoff reconnection preserves active session keys.

---

## CLI Options

| Flag | Description | Default |
|------|-------------|---------|
| `-d, --dir <path>` | Base working directory for file operations | `process.cwd()` |
| `-y, --yes, --unrestricted` | Auto-approve writes and patches inside CWD (deletes still confirm) | `false` |
| `-f, --filter` | Safe Diff Review Mode (prompts with color diff before write/patch) | `true` (Enabled by default) |
| `-r, --relay <url>` | Relay WebSocket URL | `wss://quantumtechcoder-claudelocalwrite-mcp.hf.space` |
| `-k, --key <key>` | Use a specific 10-character alphanumeric session key (>= 8 distinct chars) | Auto-generated |

---

## MCP Tools Reference

| Tool | Parameters | Description |
|------|------------|-------------|
| `list_tree` | `session_key`, `dir_path?`, `max_depth?` | List files and folders in a tree view up to `max_depth` (automatically skips `node_modules`, `.git`, `dist`, etc.). |
| `read_file` | `session_key`, `file_path`, `start_line?`, `end_line?` | Read file text with optional 1-indexed line range slicing (files > 5MB require line ranges). |
| `write_file` | `session_key`, `file_path`, `content` | Create or overwrite a file atomically. |
| `patch_file` | `session_key`, `file_path`, `target_text`, `replacement_text` | Token-efficient search-and-replace edit for large files atomically. |
| `delete_file` | `session_key`, `file_path` | Safely remove a file (always requires interactive confirmation). |
| `request_folder_access` | `session_key`, `folder_path`, `access_type`, `reason` | Request explicit developer approval to access an external folder. |

---

## Development & Self-Hosting (For Collaborators)

If you are contributing to LocalWriteAgent-MCP or prefer to self-host your own relay server:

```bash
# Install dependencies
npm install

# Build CLI agent
npm run build:agent

# Run local Python relay server
npm run start:relay
```
