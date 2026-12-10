# Set up a new project with Claude.ai

| What you want to do | Connector | Git required? |
| --- | --- | --- |
| Delegate coding to OpenCode and review its Docker workspace before applying changes | [`/mcp/opencode`](#option-1-opencode-in-docker-with-git) | Yes: a local Git root with at least one commit. No remote repository is needed. |
| Let Claude create or edit files directly in a regular directory | [`/mcp`](#option-2-direct-file-tools-without-git) | No. |

In both examples, replace `mcp.example.com` with your relay hostname. If you have not deployed a relay or built the CLI yet, start with the [self-hosting guide](../../README.md#self-host-the-relay). Run commands that refer to `agent/dist` from the LocalWriteAgent checkout.

## Option 1: OpenCode in Docker with Git

### 1. Create the project

```sh
mkdir -p "$HOME/projects/hello-opencode"
git -C "$HOME/projects/hello-opencode" init
git -C "$HOME/projects/hello-opencode" commit --allow-empty -m "Initialize project"
PROJECT_DIR="$(cd "$HOME/projects/hello-opencode" && pwd -P)"
printf '%s\n' "$PROJECT_DIR"
```

If your project already has Git and at least one commit, use its existing root and skip `git init` and the empty commit. OpenCode copies committed files from `HEAD` when the session is created. To include existing starter files, commit them before creating the session.

### 2. Enable Docker tasks and start the listener

Install OpenCode v2.4.5, confirm `opencode --version`, and use a local Docker context with a Unix socket. Run the listener as a non-root user. Create or merge the following settings into `~/.localwriteagent/config.json`, replacing the example path with the value printed above:

```json
{
  "opencode": {
    "enabled": true,
    "dockerTasks": true,
    "allowedDirectories": ["/absolute/path/to/hello-opencode"]
  }
}
```

Pull the worker image once. On first setup, generate a separate token, save it privately, and start the listener:

```sh
docker pull ghcr.io/anomalyco/opencode@sha256:43f16071bfdb76c734c30d9b93d56cbfd6702846f821ac28ada5d2dc386ba15a
export LOCALWRITEAGENT_OPENCODE_TOKEN="$(node -p "require('node:crypto').randomBytes(32).toString('base64url')")"
printf 'OpenCode connector token: %s\n' "$LOCALWRITEAGENT_OPENCODE_TOKEN"
node agent/dist/index.js --relay wss://mcp.example.com --dir "$PROJECT_DIR"
```

The listener prints its `session_key`; the environment variable supplies `opencode_token`. To reuse persisted sessions, restart with the existing token and `--key "$SESSION_KEY"`. Stop the old listener before starting another with the same key. If you already have a listener configured for OpenCode, add the new path to `allowedDirectories` and restart it with its existing credentials.

### 3. Create a session from Claude.ai

Add `https://mcp.example.com/mcp/opencode` as a custom connector and enable it in your chat. Paste the following with your own values:

```text
Use the /mcp/opencode connector. Call opencode_create_session with
session_key=<SESSION_KEY>, opencode_token=<OPENCODE_TOKEN>,
working_dir=<ABSOLUTE_PROJECT_PATH>, and title=hello-opencode.
Return the session_id. Do not start a task yet.
```

### 4. Connect a model in the new Docker worker

Each worker has separate OpenCode state. To open this session in the OpenCode terminal UI, run the following in a second terminal from the LocalWriteAgent checkout. Use the same configuration and `HOME` as the listener.

```sh
PROJECT_DIR="$(cd "$HOME/projects/hello-opencode" && pwd -P)"
SESSION_ID='<SESSION_ID_RETURNED_BY_CLAUDE>'

node --input-type=module - "$PROJECT_DIR" "$SESSION_ID" <<'JS'
import { spawnSync } from 'node:child_process';
import { loadOpenCodeConfig } from './agent/dist/opencode/config.js';
import { DockerWorker } from './agent/dist/opencode/docker-worker.js';

const [directory, sessionId] = process.argv.slice(2);
const config = loadOpenCodeConfig();
const worker = new DockerWorker(config.dataDir, sessionId);
const { url, password } = await worker.start(directory);
const result = spawnSync(config.binaryPath ?? 'opencode', ['--server', url, '--session', sessionId], {
  cwd: directory,
  env: { ...process.env, OPENCODE_PASSWORD: password },
  stdio: 'inherit',
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
JS
```

In the OpenCode UI, run `/connect` to connect your provider and `/models` to find an enabled model. Enter the provider key in OpenCode; use only the provider ID and model ID in the task prompt.

### 5. Run a task and apply the staged diff

```text
Use /mcp/opencode with session_key=<SESSION_KEY> and opencode_token=<OPENCODE_TOKEN>.
Call opencode_run_task with session_id=<SESSION_ID>, provider=<PROVIDER_ID>,
model=<MODEL_ID>, and this description: Create a minimal Node.js HTTP server
with GET /health returning {"status":"ok"}, an npm start script, and a README.
Use only Node.js built-in modules.
Return the task_id. Check opencode_get_status, then read opencode_get_result
and opencode_get_diff for that task_id once it finishes.
```

When you're ready to apply the changes, run this in your local terminal:

```sh
node agent/dist/index.js --key YOUR_EXISTING_SESSION_KEY --opencode-review YOUR_SESSION_ID
```

Answer `Y` to apply the displayed patch. Declining or timing out preserves the original checkout. Git rejects patches whose context conflicts with the current checkout. This updates working files without staging a commit.

To check the staged workspace without starting another model turn, configure [`dockerTest`](CONFIG.md) and call `opencode_run_tests` with the same `session_id`, `session_key`, and `opencode_token`. Read the result and logs using the **new test task ID**. The configured command runs in a disposable offline copy.

## Option 2: Direct file tools without Git

For a plain directory, use the file connector. The current `/mcp/opencode` Docker workflow cannot create a coding session for a directory without Git and a first commit.

```sh
mkdir -p "$HOME/projects/hello-files"
PROJECT_DIR="$(cd "$HOME/projects/hello-files" && pwd -P)"
node agent/dist/index.js --relay wss://mcp.example.com --dir "$PROJECT_DIR"
```

Start this listener without `--key` to generate a fresh session key. Wait for `Connected to relay` and keep the terminal open for file approval prompts. Add `https://mcp.example.com/mcp` as a **separate** custom connector in Claude.ai and enable it in the chat. If Claude only sees OpenCode tools, check that the file connector is enabled before sending this prompt:

```text
Use the /mcp file connector with session_key=<SESSION_KEY>.
Call list_tree for the project root, then use write_file with relative paths
to create package.json with an npm start script, src/server.js, and README.md.
Use only Node.js built-in modules. Make GET /health return {"status":"ok"}.
Report only the files that the tools confirm were written.
```

Approve the writes in the listener terminal. Files appear directly in `hello-files`. To run the example:

```sh
cd "$HOME/projects/hello-files"
npm start
```

## Additional configuration

Discovery tools (`opencode_health`, `opencode_list_agents`, and `opencode_list_models`) use the listener's session key. Agent and model lists return a `next_cursor` when there are more results. Discovery uses the managed OpenCode instance under `opencode.dataDir` (default `~/.localwriteagent/opencode`), so provider availability can differ from the session worker. Archive is the default close mode; session `context` is `null` on OpenCode v2.4.5.

To check a separately managed local server, set `opencode.serverUrl` to its HTTP(S) loopback origin and set `LOCALWRITEAGENT_OPENCODE_PASSWORD` in the CLI environment if that server uses Basic authentication. This mode only supports health. If the configured server is down, health reports it unavailable instead of launching a different server.

If a CLI is forcibly killed during server startup, it can leave `startup.lock` in `opencode.dataDir`. Remove that file only after confirming that no LocalWriteAgent instance is starting an OpenCode process and that a previous process did not survive without its ownership record.
