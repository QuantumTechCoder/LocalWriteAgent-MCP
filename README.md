# LocalWriteAgent-MCP

A fast, zero-database **Node.js + TypeScript** monorepo connecting **claude.ai** (via Remote MCP over Streamable HTTP) to a developer's local file system through a lightweight WebSocket relay.

```
┌──────────────┐         Streamable HTTP         ┌──────────────────────┐         Secure WebSocket         ┌──────────────────────┐
│  claude.ai   │ ──────────────────────────────> │        /relay        │ ───────────────────────────────> │  /agent (Local CLI)  │
│  (Remote MCP)│ <────────────────────────────── │ (Remote MCP + WSS)   │ <─────────────────────────────── │  (Sandboxed FS)      │
└──────────────┘           POST/GET /mcp         └──────────────────────┘     WSS /connect?key=A1B2C3D4E5  └──────────────────────┘
                                                                                                                     │
                                                                                                        [Permission & Diff Engine]
                                                                                                                     ▼
                                                                                                          Local File System
```

---

## Features

- 🚀 **Streamable HTTP MCP Transport**: Built on `@modelcontextprotocol/sdk` (`StreamableHTTPServerTransport`) on `POST /mcp` and `GET /mcp` (SSE), compliant with Claude's Remote MCP client.
- 🔒 **Zero-Knowledge Cloud Relay**: Pure pass-through design. Tool payloads, code changes, and file contents are never persisted or logged in the relay.
- 🛡️ **Strict Path & Symlink Sandboxing**: Resolves canonical paths (`fs.realpathSync`) to block `../` path traversal and symlink escapes.
- 🚨 **Sensitive Files Protection**: Prompts for confirmation before accessing `.env*`, `*.pem`, `id_rsa*`, `.git/config`, or cloud credentials, even within the project root.
- 🎨 **Edit Filter Mode (`--filter`)**: Shows interactive ANSI color diff previews (`+ green additions`, `- red deletions`) before approving file writes, patches, or deletions.
- ⚡ **Auto-Healing Tunnel**: 25-second WebSocket heartbeat maintains connection stability across cloud proxies; automatic backoff reconnection preserves active session keys.

---

## Architecture & Monorepo Structure

```
LocalWriteAgent-MCP/
├── relay/                     # Cloud Relay + Remote MCP Server
│   ├── src/
│   │   ├── index.ts           # Express + HTTP + WSS server
│   │   ├── mcpServer.ts       # MCP tool schemas & transport handling
│   │   ├── registry.ts        # In-memory session registry (Map<string, WebSocket>)
│   │   ├── dispatcher.ts      # WebSocket RPC dispatcher (45s timeout)
│   │   ├── rateLimiter.ts     # IP sliding-window brute-force protection
│   │   └── heartbeat.ts       # 25s ping/pong connection keeper
│   └── package.json
├── agent/                     # Local Listener CLI (mcp-listener)
│   ├── src/
│   │   ├── index.ts           # CLI entry point, session key banner
│   │   ├── client.ts          # WebSocket client with backoff reconnect
│   │   ├── keygen.ts          # Cryptographically secure 10-char key generator
│   │   ├── diff/visualDiff.ts # Terminal color diff generator
│   │   ├── prompt/interactive.ts # Serialized readline prompt queue
│   │   ├── security/          # Sandbox, sensitive file patterns & permissions
│   │   └── tools/             # Local tool implementations
│   └── package.json
└── package.json               # Root workspaces configuration
```

---

## Quickstart

### 1. Start the Relay
```bash
npm install
npm run build
npm run start:relay
```
The relay runs on `PORT` (defaults to `3000`), exposing the MCP endpoint at `/mcp` and the tunnel at `/connect`.

### 2. Connect Claude to the Remote MCP Server
Add your relay's MCP endpoint URL (`https://<your-relay-host>/mcp`) as a Remote MCP connector in Claude.

### 3. Run the Local Listener
In your project directory, launch the agent:
```bash
# Basic mode (auto-approves changes inside working directory)
npm run start:agent -- --relay wss://<your-relay-host>

# Or with Edit Filter Mode enabled (recommended for interactive review)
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
| `-r, --relay <url>` | Relay WebSocket URL | `ws://localhost:3000` or `$RELAY_URL` |
| `-k, --key <key>` | Use a specific 10-character alphanumeric session key | Auto-generated |

---

## Security & Permission Model

- **Inside CWD (Default)**: Auto-approves file reads, writes, patches, and listings. Sensitive files always prompt.
- **Inside CWD (`--filter` Mode)**: Reads are auto-approved. Writes, patches, and deletes display a color-coded unified diff preview asking for confirmation:
  - `[Y]es once`: Approve this change.
  - `[A]lways this file (session)`: Approve and remember this file for the rest of the session.
  - `[N]o`: Deny the action.
- **Outside CWD**: Directory structure listings (`list_tree`) are allowed (skipping vendor folders like `node_modules`, `.git`, `dist`, `venv`). Reading or modifying external file contents triggers an interactive prompt with options for single-action or session-scoped grants.
- **Sensitive Files**: `.env*`, `*.pem`, `*.key`, `id_rsa*`, `id_ed25519*`, `.git/config`, and cloud credentials always require explicit user consent.

---

## MCP Tools

| Tool | Parameters | Description |
|------|------------|-------------|
| `list_tree` | `session_key`, `dir_path?`, `max_depth?` | List files and directories in a tree view (skips vendor/build folders). |
| `read_file` | `session_key`, `file_path`, `start_line?`, `end_line?` | Read file text with optional 1-indexed line range slicing. |
| `write_file` | `session_key`, `file_path`, `content` | Create or overwrite a file (creates parent directories if needed). |
| `patch_file` | `session_key`, `file_path`, `target_text`, `replacement_text` | Token-efficient search-and-replace edit for large files. |
| `delete_file` | `session_key`, `file_path` | Safely remove a file. |
| `request_folder_access` | `session_key`, `folder_path`, `access_type`, `reason` | Request explicit developer approval to access an external folder. |

---

## Testing

Run the automated unit and end-to-end loopback tests:
```bash
npm test
```

---

## License

MIT
