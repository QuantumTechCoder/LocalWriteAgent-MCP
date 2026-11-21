# LocalWriteAgent-MCP

A production-ready system connecting **claude.ai** (via Remote MCP over Streamable HTTP) to your local file system through a lightweight **Hugging Face Gradio Space** WebSocket relay.

```
┌──────────────┐         Streamable HTTP         ┌──────────────────────────────────────────────┐         Secure WebSocket         ┌──────────────────────┐
│  claude.ai   │ ──────────────────────────────> │    /relay (Hugging Face Gradio Space)        │ ───────────────────────────────> │  /agent (Local CLI)  │
│  (Remote MCP)│ <────────────────────────────── │ FastAPI + Gradio + WebSocket Tunnel          │ <─────────────────────────────── │  Node.js + TS        │
└──────────────┘           POST/GET /mcp         └──────────────────────────────────────────────┘   WSS /connect?key=A1B2C3D4E5    └──────────────────────┘
                                                    Live Dashboard on Port 7860                                                              │
                                                                                                                                [Permission & Diff Engine]
                                                                                                                                             ▼
                                                                                                                                  Local File System
```

---

## Features

- ⚡ **Hugging Face Gradio Space Relay**: Python + FastAPI + Gradio server with persistent WebSocket tunnels and live status dashboard.
- 🚀 **Remote MCP Streamable HTTP**: Full support for MCP specifications (`initialize`, `tools/list`, and `tools/call`) on `POST /mcp` and `GET /mcp`.
- 🔄 **Automated CI/CD**: GitHub Actions workflow automatically syncs and deploys the `/relay` folder contents to your Hugging Face Space on every commit to `main`.
- 🔒 **Zero-Knowledge Architecture**: The relay never logs file contents, code diffs, or tool arguments. Tunnels and requests exist only in memory.
- 🛡️ **Strict Path & Symlink Sandboxing**: Local listener resolves canonical paths (`fs.realpathSync`) to block `../` path traversal and symlink escapes.
- 🚨 **Sensitive Files Protection**: Always confirms before accessing `.env*`, `*.pem`, `id_rsa*`, `.git/config`, or cloud credentials, even within the project root.
- 🎨 **Edit Filter Mode (`--filter`)**: Shows interactive color diff previews (`+ green additions`, `- red deletions`) before approving file writes, patches, or deletions.
- ⏱️ **Auto-Healing WebSocket Tunnel**: 25-second heartbeat prevents proxy disconnects; automatic exponential reconnection preserves active session keys.

---

## Monorepo Structure

```
LocalWriteAgent-MCP/
├── .github/workflows/
│   └── sync_to_hf.yml         # CI/CD: Auto-syncs /relay to Hugging Face Space
├── relay/                     # Hugging Face Gradio Space (Python + FastAPI)
│   ├── app.py                 # FastAPI endpoints + WebSocket tunnel + Gradio UI
│   ├── requirements.txt       # fastapi, uvicorn, gradio, websockets, pydantic
│   └── README.md              # Space metadata YAML frontmatter + docs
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

### 1. Hosted Cloud Relay (Hugging Face Space)
The cloud relay is hosted on Hugging Face:
- **Gradio Space**: [https://huggingface.co/spaces/QuantumTechCoder/ClaudeLocalWrite-MCP](https://huggingface.co/spaces/QuantumTechCoder/ClaudeLocalWrite-MCP)
- **Remote MCP Endpoint**: `https://quantumtechcoder-claudelocalwrite-mcp.hf.space/mcp`
- **WebSocket Tunnel**: `wss://quantumtechcoder-claudelocalwrite-mcp.hf.space/connect?key=<KEY>`

> To run the relay locally instead: `npm run start:relay` (starts Python FastAPI/Gradio server on port 7860).

---

### 2. Connect Claude to the Remote MCP Server
1. In **[claude.ai](https://claude.ai)**, open **Settings** -> **Developer / Connectors**.
2. Click **Add Custom MCP Server**:
   - **Server URL**: `https://quantumtechcoder-claudelocalwrite-mcp.hf.space/mcp`
   - **Transport**: `Streamable HTTP` (or default HTTP)
3. Claude will initialize the connection and discover the 6 local tools.

---

### 3. Run the Local Listener
In your local project directory:
```bash
# Basic mode (auto-approves changes inside working directory)
npm run start:agent

# Or with Edit Filter Mode enabled (prompts with color diff before writes):
npm run start:agent -- --filter
```

On launch, the CLI displays your active session key:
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

Provide the session key to Claude in your chat prompt:
> *"Use session key `K7M9P2X4NQ` to inspect the project structure and edit files."*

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
| `list_tree` | `session_key`, `dir_path?`, `max_depth?` | List files and folders in a tree view up to `max_depth` (skips vendor/build folders). |
| `read_file` | `session_key`, `file_path`, `start_line?`, `end_line?` | Read file text with optional 1-indexed line range slicing. |
| `write_file` | `session_key`, `file_path`, `content` | Create or overwrite a file (creates parent directories if needed). |
| `patch_file` | `session_key`, `file_path`, `target_text`, `replacement_text` | Token-efficient search-and-replace edit for large files. |
| `delete_file` | `session_key`, `file_path` | Safely remove a file. |
| `request_folder_access` | `session_key`, `folder_path`, `access_type`, `reason` | Request explicit developer approval to access an external folder. |

---

## GitHub Actions Automated Deployment

The workflow in `.github/workflows/sync_to_hf.yml` automatically deploys updates to your Hugging Face Space.

To configure:
1. In your GitHub repository, go to **Settings** -> **Secrets and variables** -> **Actions**.
2. Add a new repository secret:
   - **Name**: `HF_TOKEN`
   - **Value**: Your Hugging Face User Access Token (with `Write` role from [huggingface.co/settings/tokens](https://huggingface.co/settings/tokens)).
3. Every commit to `main` will automatically push the `/relay` folder contents directly to your space at `https://huggingface.co/spaces/QuantumTechCoder/ClaudeLocalWrite-MCP`.

---

## License

MIT
