# LocalWriteAgent-MCP

A production-ready system connecting **claude.ai** (via Remote MCP over Streamable HTTP) to a developer's local file system through an always-on, zero-knowledge cloud relay.

```
┌──────────────┐         Streamable HTTP         ┌──────────────────────────────────────────────┐         Secure WebSocket         ┌──────────────────────┐
│  claude.ai   │ ──────────────────────────────> │    Hosted Cloud Relay (Hugging Face)         │ ───────────────────────────────> │  /agent (Local CLI)  │
│  (Remote MCP)│ <────────────────────────────── │ FastAPI + Gradio + WebSocket Tunnel          │ <─────────────────────────────── │  Node.js + TS        │
└──────────────┘           POST/GET /mcp         └──────────────────────────────────────────────┘   WSS /connect?key=A1B2C3D4E5    └──────────────────────┘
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
node agent/dist/index.js --filter
```
*(Or `npm run start:agent -- --filter`)*

On launch, the CLI displays your unique 10-character session key:
```text
╔══════════════════════════════════════════════════════════════════╗
║  LocalWriteAgent-MCP Local Listener                              ║
╠══════════════════════════════════════════════════════════════════╣
║ Session Key:   K7M9P2X4NQ                                        ║
║ Working Dir:   /path/to/project                                  ║
║ Filter Mode:   ON (Diff review for writes)                       ║
║ Relay Server:  wss://quantumtechcoder-claudelocalwrite-mcp.hf... ║
╚══════════════════════════════════════════════════════════════════╝
```

---

### 3. Chat with Claude!
In Claude.ai, simply give Claude your active session key:

> *"Use session key `K7M9P2X4NQ`. Inspect the project structure using `list_tree` and help me implement the new feature."*

Whenever Claude writes, patches, or deletes files, your terminal will pause and display a color-coded unified diff preview for you to approve (`[Y]es / [A]lways / [N]o`).

---

## Features & Safety Guarantees

- 🔒 **Zero-Knowledge Architecture**: The hosted relay operates strictly in memory. File contents, code diffs, arguments, and project hierarchies are never stored or logged.
- 🛡️ **Canonical Path Sandboxing**: Resolves canonical realpaths (`fs.realpathSync`) to block `../` path traversal and symlink escapes outside your working directory.
- 🚨 **Sensitive File Guard**: Always prompts for confirmation before accessing `.env*`, `*.pem`, `id_rsa*`, `.git/config`, or cloud credentials, even within the project root.
- 🎨 **Interactive Diff Filter (`--filter`)**: Shows color-coded unified diff previews (`+ green additions`, `- red deletions`) before approving file writes, patches, or deletions.
- ⚡ **Token-Efficient Patching**: Replaces exact string matches rather than rewriting whole files, saving massive amounts of context window tokens.
- ⏱️ **Auto-Healing Heartbeat**: 25-second WebSocket ping cycles maintain live tunnels across cloud proxies; automatic backoff reconnection preserves active session keys.

---

## CLI Options

| Flag | Description | Default |
|------|-------------|---------|
| `-d, --dir <path>` | Base working directory for file operations | `process.cwd()` |
| `-f, --filter` | Enable Edit Filter Mode (prompts with diff before write/patch/delete) | `false` |
| `-r, --relay <url>` | Relay WebSocket URL | `wss://quantumtechcoder-claudelocalwrite-mcp.hf.space` |
| `-k, --key <key>` | Use a specific 10-character alphanumeric session key | Auto-generated |

---

## MCP Tools Reference

| Tool | Parameters | Description |
|------|------------|-------------|
| `list_tree` | `session_key`, `dir_path?`, `max_depth?` | List files and folders in a tree view up to `max_depth` (automatically skips `node_modules`, `.git`, `dist`, etc.). |
| `read_file` | `session_key`, `file_path`, `start_line?`, `end_line?` | Read file text with optional 1-indexed line range slicing. |
| `write_file` | `session_key`, `file_path`, `content` | Create or overwrite a file (creates parent directories if needed). |
| `patch_file` | `session_key`, `file_path`, `target_text`, `replacement_text` | Token-efficient search-and-replace edit for large files. |
| `delete_file` | `session_key`, `file_path` | Safely remove a file with confirmation. |
| `request_folder_access` | `session_key`, `folder_path`, `access_type`, `reason` | Request explicit developer approval to access an external folder. |

---

## Development & Self-Hosting (For Collaborators)

If you are contributing to LocalWriteAgent-MCP or prefer to self-host your own relay server:

```bash
# 1. Install dependencies
npm install

# 2. Start local relay (Python FastAPI on port 7860)
npm run start:relay

# 3. Connect agent to your local relay
npm run start:agent -- --relay ws://localhost:7860 --filter
```

---

## License

MIT
