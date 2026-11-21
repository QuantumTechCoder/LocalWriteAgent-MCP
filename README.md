# LocalWriteAgent-MCP

A production-ready system connecting **claude.ai** (via Remote MCP over Streamable HTTP) to a developer's local file system through a lightweight WebSocket relay.

```
┌──────────────┐         Streamable HTTP         ┌──────────────────────────────────────────────┐         Secure WebSocket         ┌──────────────────────┐
│  claude.ai   │ ──────────────────────────────> │                   /relay                     │ ───────────────────────────────> │  /agent (Local CLI)  │
│  (Remote MCP)│ <────────────────────────────── │ FastAPI + Gradio + WebSocket Tunnel          │ <─────────────────────────────── │  Node.js + TS        │
└──────────────┘           POST/GET /mcp         └──────────────────────────────────────────────┘   WSS /connect?key=A1B2C3D4E5    └──────────────────────┘
                                                                                                                                             │
                                                                                                                                [Permission & Diff Engine]
                                                                                                                                             ▼
                                                                                                                                  Local File System
```

---

## Features

- ⚡ **Lightweight Relay**: Fast, memory-efficient Python relay with persistent WebSocket tunnels and live dashboard.
- 🚀 **Remote MCP Streamable HTTP**: Full support for MCP specifications (`initialize`, `tools/list`, and `tools/call`) on `POST /mcp` and `GET /mcp`.
- 🔒 **Zero-Knowledge Architecture**: The relay never logs file contents, code diffs, or tool arguments. Tunnels and requests exist only in memory.
- 🛡️ **Strict Path & Symlink Sandboxing**: Local listener resolves canonical paths (`fs.realpathSync`) to block `../` path traversal and symlink escapes.
- 🚨 **Sensitive Files Protection**: Always confirms before accessing `.env*`, `*.pem`, `id_rsa*`, `.git/config`, or cloud credentials, even within the project root.
- 🎨 **Edit Filter Mode (`--filter`)**: Shows interactive color diff previews (`+ green additions`, `- red deletions`) before approving file writes, patches, or deletions.
- ⏱️ **Auto-Healing WebSocket Tunnel**: 25-second heartbeat prevents proxy disconnects; automatic exponential reconnection preserves active session keys.

---

## Monorepo Structure

```
LocalWriteAgent-MCP/
├── relay/                     # Cloud Relay Server (Python + FastAPI + Gradio)
│   ├── app.py                 # FastAPI endpoints + WebSocket tunnel + Gradio UI
│   ├── requirements.txt       # Python dependencies
│   └── README.md              # Relay documentation
├── agent/                     # Local Listener CLI (Node.js + TypeScript)
│   ├── src/
│   │   ├── index.ts           # CLI entry point, session key banner
│   │   ├── client.ts          # WebSocket client with backoff reconnect
│   │   ├── keygen.ts          # Cryptographically secure 10-char key generator
│   │   ├── diff/visualDiff.ts # Terminal color diff generator
│   │   ├── prompt/interactive.ts # Serialized readline prompt queue
│   │   ├── security/          # Sandbox, sensitive file patterns & permissions
│   │   └── tools/             # 6 standard local tools
│   └── package.json
├── test/
│   └── integration.test.js    # Automated unit and E2E loopback test suite
└── package.json               # Root monorepo configuration
```

---

## Quickstart

### 1. Start the Relay
You can run the relay locally or host it on any cloud provider:
```bash
# Run locally (port 7860):
npm run start:relay
```
Or use your hosted relay URL:
- **Remote MCP Endpoint**: `https://<your-relay-host>/mcp`
- **WebSocket Tunnel**: `wss://<your-relay-host>/connect?key=<KEY>`

---

### 2. Connect Claude to the Remote MCP Server
1. In **[claude.ai](https://claude.ai)**, open **Settings** -> **Developer / Connectors**.
2. Click **Add Custom MCP Server**:
   - **Server URL**: `https://<your-relay-host>/mcp`
   - **Transport**: `Streamable HTTP` (or default HTTP)
3. Claude will initialize the connection and discover the 6 local tools.

---

### 3. Run the Local Listener
In your local project directory:
```bash
# Basic mode (auto-approves changes inside working directory)
npm run start:agent -- --relay wss://<your-relay-host>

# Or with Edit Filter Mode enabled (prompts with color diff before writes):
npm run start:agent -- --relay wss://<your-relay-host> --filter
```

On launch, the CLI displays your active session key:
```text
╔══════════════════════════════════════════════════════════════════╗
║  LocalWriteAgent-MCP Local Listener                              ║
╠══════════════════════════════════════════════════════════════════╣
║ Session Key:   K7M9P2X4NQ                                        ║
║ Working Dir:   /path/to/project                                  ║
║ Filter Mode:   ON (Diff review for writes)                       ║
╚══════════════════════════════════════════════════════════════════╝
```

Provide the session key to Claude in your chat prompt:
> *"Use session key `K7M9P2X4NQ` to inspect the project structure and edit files."*

---

## CLI Options

| Flag | Description | Default |
|------|-------------|---------|
| `-d, --dir <path>` | Base working directory for file operations | `process.cwd()` |
| `-f, --filter` | Enable Edit Filter Mode (prompts with diff before write/patch/delete) | `false` |
| `-r, --relay <url>` | Relay WebSocket URL | Configurable |
| `-k, --key <key>` | Use a specific 10-character alphanumeric session key | Auto-generated |

---

## MCP Tools Reference

| Tool | Parameters | Description |
|------|------------|-------------|
| `list_tree` | `session_key`, `dir_path?`, `max_depth?` | List files and folders in a tree view up to `max_depth` (skips vendor/build folders). |
| `read_file` | `session_key`, `file_path`, `start_line?`, `end_line?` | Read file text with optional 1-indexed line range slicing. |
| `write_file` | `session_key`, `file_path`, `content` | Create or overwrite a file (creates parent directories if needed). |
| `patch_file` | `session_key`, `file_path`, `target_text`, `replacement_text` | Token-efficient search-and-replace edit for large files. |
| `delete_file` | `session_key`, `file_path` | Safely remove a file. |
| `request_folder_access` | `session_key`, `folder_path`, `access_type`, `reason` | Request explicit developer approval to access an external folder. |

---

## License

MIT
