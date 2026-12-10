<div align="center">

# ⚡ LocalWriteAgent-MCP

**Connect Claude.ai to your local files and isolated OpenCode sessions through a self-hosted MCP relay.**

[![npm version](https://img.shields.io/npm/v/localwriteagent?color=6366f1&label=npm%20package)](https://www.npmjs.com/package/localwriteagent)
[![License: MIT](https://img.shields.io/badge/License-MIT-emerald.svg)](https://opensource.org/licenses/MIT)
[![MCP Protocol](https://img.shields.io/badge/MCP-Streamable%20HTTP-8b5cf6.svg)](https://modelcontextprotocol.io/)

<p align="center">
  <a href="#self-host-the-relay">Self-Host</a> •
  <a href="#use-opencode">OpenCode</a> •
  <a href="#copy-and-paste-claudeai-prompts">Chat Prompts</a> •
  <a href="#security-model">Security Model</a> •
  <a href="#-mcp-tools-reference">Tools Reference</a> •
  <a href="#-cli-options">CLI Options</a>
</p>

---

</div>

## How it works

The relay runs on your server. The LocalWriteAgent CLI runs on the machine that has your repository and opens an outbound WebSocket connection. File edits are reviewed in that machine's terminal by default. OpenCode tasks run in a separate Docker workspace on the same machine, where their changes stay until you review and apply the diff.

## Self-host the relay

The examples use `mcp.example.com`. Replace it with your relay hostname everywhere, including the CLI command and Claude.ai connector.

### 1. Start Docker Compose on the relay server

Install Docker with the Compose plugin. From the root of this repository:

```bash
cp -n .env.example .env
docker compose up -d --build --wait
curl -fsS http://127.0.0.1:7860/health
```

By default, Compose publishes the relay on `127.0.0.1:7860`. If you change `RELAY_PORT` in `.env`, use that port for the health check and proxy upstream. To inspect startup errors, run `docker compose logs --tail=100 relay`.

### 2. Publish your HTTPS hostname

Use a reverse proxy or Cloudflare Tunnel to route `https://mcp.example.com` to `http://127.0.0.1:7860`. For Cloudflare Tunnel running on the relay host, add a public hostname for `mcp.example.com` with service URL `http://127.0.0.1:7860`. The proxy must preserve the request paths and support WebSocket upgrades on `/connect`. The hostname must be reachable from Claude.ai as well as from your local CLI.

```bash
curl -fsS https://mcp.example.com/health
```

| Used by | URL |
| --- | --- |
| Claude.ai file tools | `https://mcp.example.com/mcp` |
| Claude.ai OpenCode tools | `https://mcp.example.com/mcp/opencode` |
| Local CLI `--relay` | `wss://mcp.example.com` (the CLI appends `/connect`) |
| Health check | `https://mcp.example.com/health` |

### 3. Start the listener on the machine with your code

Use Node.js 22.12 or newer and a checkout of this repository that matches the version deployed on your relay. From its root:

```bash
npm ci
npm run build:agent
node agent/dist/index.js \
  --relay wss://mcp.example.com \
  --dir /absolute/path/to/your/project
```

Keep the terminal open for approval prompts. Wait for `Connected to relay` and `Verified relay MCP tool manifest`, then use the session key printed by the CLI. Pass the relay origin to `--relay`, without `/mcp` or `/connect`. When restarting an existing listener, reuse its key with `--key "$SESSION_KEY"` to keep access to its saved OpenCode sessions.

### 4. Connect Claude.ai

In Claude.ai, open **Settings → Connectors** and add a custom connector using `https://mcp.example.com/mcp`. Use Streamable HTTP if prompted. Ask Claude to call `list_tree` with your listener's `session_key` to verify that the request reaches your project. File writes and patches show a diff in the listener terminal before approval.

Starting a new project? Follow the [Git and no-Git quickstart](docs/opencode/SETUP.md) for complete commands and Claude.ai prompts.

## Use OpenCode

Add a separate Claude.ai connector using `https://mcp.example.com/mcp/opencode`. On the listener machine, follow the [OpenCode setup guide](docs/opencode/SETUP.md) to enable Docker tasks, approve the Git repository path, and set `LOCALWRITEAGENT_OPENCODE_TOKEN` before starting the CLI. OpenCode session and task tools use both `session_key` and `opencode_token`.

- **Run a coding task:** Configure a provider inside the session's Docker worker. Call `opencode_run_task` with the session ID and the worker's `provider` and `model`. Poll `opencode_get_status`, then read `opencode_get_result` and `opencode_get_diff`.
- **Verify staged changes:** Set [`dockerTest`](docs/opencode/CONFIG.md) locally. Call `opencode_run_tests` with the same session ID, then read `opencode_get_result` and `opencode_get_logs` using the new task ID. The configured command runs in an offline Docker copy without a model call.
- **Apply the changes:** Follow the [local diff review instructions](docs/opencode/SETUP.md#5-run-a-task-and-apply-the-staged-diff).

If the public `/health` works but Claude reports no local agent, check that the listener shows `Connected to relay` for the same hostname and that Claude is using its current key. If `opencode_run_tests` is listed but returns `OPENCODE_DISABLED`, confirm OpenCode is enabled locally and restart the listener after rebuilding it from the updated checkout. If the tool is missing from discovery, update and rebuild the relay with `docker compose up -d --build --wait`.

## Copy-and-paste Claude.ai prompts

Replace the `<PLACEHOLDERS>` before sending a prompt in a private Claude.ai chat. Use the listener's session key and, for OpenCode tools, its separate connector token. Enter model provider API keys in the OpenCode worker during setup; they are not MCP tool arguments.

### Inspect local files (`/mcp`)

```text
Use the local file connector (/mcp) with session_key=<SESSION_KEY>.
Call list_tree from the project root with max_depth=2, then use read_file
to inspect <RELATIVE_FILE_PATH>. Summarize what you found without editing files.
```

### Edit local files (`/mcp`)

```text
Use the local file connector (/mcp) with session_key=<SESSION_KEY>.
Read <RELATIVE_FILE_PATH>, then use patch_file to make this change:
<CHANGE_REQUEST>
If this is a new file, use write_file. Report what was applied and what
is still awaiting my approval in the listener terminal.
```

### Create or find an OpenCode session (`/mcp/opencode`)

```text
Use the OpenCode connector (/mcp/opencode) with session_key=<SESSION_KEY>
and opencode_token=<OPENCODE_TOKEN>. List active sessions with
opencode_list_sessions. If there is already a session for <ABSOLUTE_REPO_PATH>,
show me its session_id. Otherwise, call opencode_create_session with
working_dir=<ABSOLUTE_REPO_PATH> and return the new session_id.
Do not start a coding task yet.
```

For a new session, connect the model provider inside that session's Docker worker before sending a task.

### Delegate a coding task (`/mcp/opencode`)

```text
Use the OpenCode connector (/mcp/opencode) with session_key=<SESSION_KEY>
and opencode_token=<OPENCODE_TOKEN>. Call opencode_run_task with
session_id=<OPENCODE_SESSION_ID>, provider=<WORKER_PROVIDER_ID>,
model=<WORKER_MODEL_ID>, and the following description:
<TASK_DESCRIPTION>
Use these acceptance criteria: <ACCEPTANCE_CRITERIA>.
Return the task_id and initial status. Leave the changes staged for local review.
```

### Check task progress and review the diff (`/mcp/opencode`)

```text
Use the OpenCode connector (/mcp/opencode) with session_key=<SESSION_KEY>
and opencode_token=<OPENCODE_TOKEN>. Call opencode_get_status with
task_id=<CODING_TASK_ID>. If it is still active, show the latest events
from opencode_get_progress. If it has finished, read opencode_get_result
and opencode_get_diff with that task_id. Summarize the changes and blockers.
Do not apply the diff.
```

### Verify staged changes (`/mcp/opencode`)

Use this after configuring `dockerTest` on the listener machine.

```text
Use the OpenCode connector (/mcp/opencode) with session_key=<SESSION_KEY>
and opencode_token=<OPENCODE_TOKEN>. Call opencode_run_tests with
session_id=<OPENCODE_SESSION_ID> and save the new test task_id.
Check opencode_get_status for that new ID. When it finishes, call
opencode_get_result and opencode_get_logs with the same test task_id.
Report the exit code and relevant log output. If the request is rejected
before returning a task ID, report the error instead of reading old logs.
```

Once you have reviewed the results, apply the staged changes from your own terminal using the [local diff review command](docs/opencode/SETUP.md#5-run-a-task-and-apply-the-staged-diff).

## Security model

HTTPS and WSS protect traffic in transit. Use a relay and TLS endpoint you trust: the relay forwards readable tool requests and responses in memory.

| Security Layer | Implementation |
| :--- | :--- |
| **In-memory routing** | The relay forwards tool payloads over WebSockets without persisting their contents. |
| **Bearer Authentication** | The local CLI sends its session key in the WebSocket `Authorization: Bearer <KEY>` header. Claude.ai supplies the same key as a tool argument. |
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
  --opencode-review <id>      Review and apply the staged diff for an OpenCode session
  -h, --help                   Display help for command
```

### Examples

```bash
# Restart a listener for the same project and keep its session key:
node agent/dist/index.js --relay wss://mcp.example.com \
  --dir /absolute/path/to/your/project --key "$SESSION_KEY"
```

---

## 📄 License

Distributed under the **MIT License**. See [LICENSE](LICENSE) for details.
