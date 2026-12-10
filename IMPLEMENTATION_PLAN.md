# Implementation Plan: OpenCode Integration for LocalWriteAgent-MCP

Source requirement: `REQUIREMENTS.md` (same folder). This plan is the working contract for the coding agent.
Read it fully before writing code. Follow the phases in order. Do not skip a phase gate.

---

## 0. Rules for the coding agent (read first)

1. **Never invent OpenCode APIs.** Every OpenCode endpoint, SDK method, field name and event name you use must be
   verified against the installed version (its OpenAPI spec or SDK type definitions). Section 4 lists what the
   public docs say; it is a starting point, not proof.
2. **Use the existing project stack.** Same language, same test runner, same lint and format setup, same
   dependency manager. Add at most one new runtime dependency (the official OpenCode client) unless a phase
   below says otherwise.
3. **Backward compatibility is mandatory.** All existing file tools must keep their names, schemas and behavior.
   With `opencode.enabled = false` the project must behave exactly as before.
4. **Small steps.** One phase per branch or commit group. Run the full test suite at the end of every phase.
5. **Stop and ask the human** when:
   - a required OpenCode capability does not exist in the installed version;
   - the existing repository structure contradicts this plan;
   - a security rule in Section 7 cannot be enforced;
   - you would need to change the WebSocket protocol in a non-backward-compatible way.
6. **Honesty.** Never report a test as passed, a file as changed, or a token metric as a number unless it comes
   from real execution data. Unknown values are `null`, never `0`.
7. Write a short `docs/opencode/DECISIONS.md` entry each time you deviate from this plan, with the reason.

---

## 1. Requirement digest (what must be built)

| # | Requirement | Short form |
|---|---|---|
| R1 | Connection mgmt | Detect install, detect/connect server, optional auto-start, health, reconnect, no duplicate servers, only stop servers we started, never public |
| R2 | Sessions | Create/list/get/resume/follow-up/close; bound to one working dir; IDs survive reconnects; context kept by OpenCode |
| R3 | Tasks | Delegate a task with description, session, dir, plan, acceptance criteria, constraints, optional agent/model |
| R4 | Async | Submit returns `task_id` at once. States `PENDING, RUNNING, WAITING_FOR_APPROVAL, COMPLETED, FAILED, CANCELLED`. Status, progress, result, cancel, retry |
| R5 | Context | Reuse session context, native compaction, context usage, no full history by default, output limits, incremental output |
| R6 | Tokens/cost | input/output/reasoning/cache read/cache write/total/cost/model/provider, session + task level, `null` ≠ `0`, budgets where enforceable |
| R7 | Results | Concise structured result (schema in Section 6.3) + on-demand diff, file change, test output, logs, history, all paginated |
| R8 | Agents | Discover agents, pick per task, concurrent sessions allowed, no two writers on one working dir. Role map: Planner = `plan`, Developer = `build`, General = `general`, Reviewer = custom `lwa-review` (read-only rules); fall back to `plan` if custom agents cannot be defined |
| R9 | Security | Section 7 |
| R10 | Reliability | Section 8 |
| R11 | Config | Section 9 |
| R12 | Tests + docs | Sections 10 and 12 |

---

## 2. Architecture decisions

### 2.1 Where code lives

All OpenCode logic lives in the **LocalWriteAgent CLI** (local machine). The relay server only gains new
tool definitions and forwards calls, exactly like existing file tools. The relay never talks to OpenCode.

```text
Claude.ai ──MCP──> Relay (tool defs + forward) ──WebSocket──> LocalWriteAgent CLI
                                                                 ├─ existing file tools (unchanged)
                                                                 └─ opencode/ module
                                                                     ├─ config.ts         settings + validation
                                                                     ├─ server-manager.ts detect / connect / start / stop / health
                                                                     ├─ backend/          adapter over the OpenCode client
                                                                     │    ├─ types.ts     OpenCodeBackend interface (ours)
                                                                     │    └─ v2.ts | v1.ts  one implementation, chosen in Phase 0
                                                                     ├─ event-hub.ts      one SSE subscription, reconnect, fan-out
                                                                     ├─ task-store.ts     persisted task + session ownership records
                                                                     ├─ task-runner.ts    task state machine
                                                                     ├─ approvals.ts      local interactive approval prompts
                                                                     ├─ workspace-guard.ts allowed dirs, realpath checks, dir locks
                                                                     ├─ result-builder.ts summary, changed files, tests, usage
                                                                     ├─ redact.ts         secret redaction for all outputs
                                                                     └─ tools.ts          MCP tool handlers (thin)
                                                                         │ HTTP on 127.0.0.1 only
                                                                         v
                                                                   OpenCode server (local)
```

File names use `.ts` as an example. Use the project's language and naming style.

### 2.2 Stack choice

- **If the CLI is Node/TypeScript (expected):** use the official OpenCode client package for the installed
  version (V2 docs: `@opencode/client`, `OpenCode.make({ baseUrl, headers })`; V1: verify package name in
  Phase 0). Do not shell out to `opencode run` per task.
- **If the CLI is Python or another language:** call the OpenCode HTTP API directly with the project's existing
  HTTP client. Generate or hand-write typed models only for the endpoints you use, from the installed server's
  OpenAPI document.
- **Persistence:** JSON files with atomic write (write to `*.tmp`, then rename) under
  `~/.localwriteagent/opencode/` (or the project's existing data dir). One file per task, one `sessions.json`
  index. No database unless the project already has one.
- **Tests:** existing test runner. Mock OpenCode with a small fake HTTP server (fixture) implementing only
  the endpoints the backend uses, plus a scriptable SSE event stream.

### 2.3 Key design choices (and why)

1. **Adapter interface (`OpenCodeBackend`).** OpenCode V1 and V2 have different paths and names. Everything
   above the adapter uses our own types. Only `backend/*.ts` knows OpenCode wire formats. This keeps the
   rest stable if OpenCode changes.
2. **"Task" is our concept.** OpenCode has sessions and messages, not tasks. A task = one prompt submitted to a
   session plus everything the agent did until the session went idle. We record the message boundary (first
   and last message ID of the task) so diff, usage and logs can be scoped to the task.
3. **One event subscription per OpenCode server**, fanned out by `sessionID` to task runners. OpenCode events
   have no replay, so after every reconnect we **reconcile** by reading session state and messages.
4. **Approvals happen locally, never through MCP.** Claude.ai cannot approve permission requests. It can only
   see that a task is `WAITING_FOR_APPROVAL` and what is pending. The human answers in the LocalWriteAgent
   terminal. This is what "prevent Claude.ai from bypassing local permission requirements" means here.
5. **No automatic retries.** Retry only happens when Claude calls `opencode_retry_task`.
6. **One writer per working directory.** A lock keyed by the canonical real path. Read-only agents (plan,
   explore, review) may run in parallel only if `opencode.allowParallelReadOnly = true`.

---

## 3. Phase plan

Every phase ends with a gate: listed checks pass + full existing test suite passes.

### Phase 0: Discovery (no product code)

Output: `docs/opencode/DISCOVERY.md`. Fill every item below with facts, file paths and line numbers.

Repository:
1. Language, runtime version, package manager, test runner, lint commands.
2. How MCP tools are defined on the relay (file + function). How a tool call is serialized over WebSocket to
   the CLI and how the response comes back (message shape, request ID, timeout).
3. Request timeout on the relay and on Claude.ai side, if known. Max response size.
4. Authentication: how the session key is created, sent, verified. What identity the CLI sees per connection.
5. Existing file-tool restrictions: allowed-root logic, path normalization, symlink handling. Can it be reused?
6. Config loading (file, env, flags) and logging library.
7. WebSocket reconnect behavior in CLI and relay.

OpenCode:
1. `opencode --version`. If not installed, record that and stop to ask the human to install it.
2. Is it V1 or V2? Fetch the server's OpenAPI document from the running server (V2 docs: `/docs/openapi.json`
   on opencode.ai; check what the local server exposes) and save it to `docs/opencode/openapi.snapshot.json`.
3. For each row in Section 4, write the real endpoint/SDK method, or `NOT SUPPORTED`.
4. How to start a server bound to `127.0.0.1`, how to set a port, whether a password/auth header is supported,
   and whether a shared background server already runs (V2 docs: "OpenCode discovers or starts one shared
   background server for your user account"; `opencode --standalone`; `Service.discover()` / `Service.ensure()`).
5. Where session-level or agent-level permission rules can be set without editing the user's repository
   (session create body? `PATCH session`? custom agent in a config file passed only to a server we own?).
6. Find LocalWriteAgent's existing interactive approval flow (file + function). Phase 5 must reuse it, not
   build a second stdin prompt.

**Hard gate: permission enforcement.** The V2 default base policy is `* / * → allow` and `external_directory`
is allowed by default. If LocalWriteAgent's rules do not attach to the sessions it creates, no `ask` ever
fires, `WAITING_FOR_APPROVAL` is unreachable, and shell commands run without approval. A discovered shared
background server loads the user's config, not ours, and not our scrubbed environment.
Phase 0 passes only if you verified (by a real test against the installed OpenCode) one of these:
- (a) session-level permission rules that apply to sessions we create, on any server; or
- (b) an owned standalone server started by us with our config and scrubbed environment.
If (a) is not available, the integration must use (b) and must never attach to a shared server.
If neither works: stop and ask the human. Do not continue.

Then write `docs/opencode/PLAN_ADJUSTMENTS.md`: every place this plan must change because of the facts above.

**Gate:** human reviews DISCOVERY.md and PLAN_ADJUSTMENTS.md. Do not start Phase 1 without approval.

### Phase 1: Config + server manager + health

Build:
- `config` (Section 9) with validation and defaults. Disabled by default.
- `server-manager`:
  - `detectInstall()`: find binary on PATH or `opencode.binaryPath`; return version or `not_installed`.
  - `discover()`: try configured `serverUrl`, then the official discovery helper if it exists. A server is
    "available" when the server-info endpoint answers.
  - `ensure()`: if none found and `autoStart = true`, start one bound to `127.0.0.1` with a random free port
    (or configured port). Write a pid file `owned-server.json` {pid, url, startedAt, version}. Before starting,
    read this file; if that pid is alive and answers, reuse it (no duplicates).
  - `stop()`: stop only the pid in `owned-server.json`, and only if it is still the same process (check
    start time or command line). Never stop a server we did not start.
  - Reject any `serverUrl` whose host is not `127.0.0.1`, `localhost` or `::1`.
  - Start child process with a **scrubbed environment** (Section 7.4).
- MCP tool `opencode_health`.
- Register OpenCode tools on the relay **only** when the CLI reports `opencode.enabled = true` (or always
  registered but return `OPENCODE_DISABLED`; pick whichever matches the existing registration model).

Tests: not installed; server down; existing server reused; auto-start writes pid file; second `ensure()` does
not start a new process; `stop()` ignores foreign pid; non-localhost URL rejected; disabled mode leaves
existing tools identical (snapshot the tool list).

### Phase 2: Backend adapter + discovery tools

Build `OpenCodeBackend` (Section 5) for the installed version only. Then tools: `opencode_list_agents`,
`opencode_list_models`.

Tests: adapter against the fake server; field mapping for agents and models; errors mapped to our error codes.

### Phase 3: Workspace guard + session ownership + session tools

Build:
- `workspace-guard`: canonicalize with realpath, reject if outside `allowedDirectories`, reject symlink
  escapes, reject `..` tricks, reject home dir root and `/`. Reuse the existing file-tool guard if it fits.
- Session ownership: `sessions.json` records `{sessionId, ownerId, workingDir, createdAt, agent, model,
  status: active|closed}`. `ownerId` = stable identity of the LocalWriteAgent connection (from Phase 0
  finding 4; if none exists, hash of the session key; never store the raw key).
- Tools: `opencode_create_session`, `opencode_list_sessions`, `opencode_get_session`,
  `opencode_close_session`.
- Every tool that takes `session_id` must check ownership first and return `SESSION_NOT_FOUND` for foreign or
  unknown sessions (same error for both, to avoid leaking existence).

Tests: unauthorized dir; symlink escape; foreign session ID rejected; list shows only owned sessions;
session survives CLI restart (reload from disk); close twice is idempotent.

### Phase 4: Event hub + task runner (core)

Build:
- `event-hub`: one live subscription to the OpenCode event stream; exponential backoff reconnect
  (1s, 2s, 4s … max 30s); on each (re)connect emit `resync` to all runners.
- `task-store`: task record (Section 6.2), atomic writes, load all on startup.
- `task-runner`: state machine (Section 6.1). Tool `opencode_run_task`, `opencode_get_status`,
  `opencode_get_progress`, `opencode_abort_task`.
- Prompt building (Section 6.4).
- Concurrency: global `maxConcurrentTasks`; per-directory write lock. Extra tasks wait in `PENDING` (FIFO) or
  are rejected with `DIRECTORY_BUSY`, controlled by `opencode.queueWhenBusy`.
- **Max one active task per session.** A second `run_task` on a session with a non-terminal task is rejected
  with `SESSION_BUSY` (never queued inside the session: the message boundary would break). Map an OpenCode
  `409` from the prompt endpoint to `SESSION_BUSY`. `allowParallelReadOnly` only applies to different
  sessions on the same directory.
- Idempotency: `run_task` accepts optional `idempotency_key`. Same key + same owner within 24h returns the
  existing task instead of creating a new one.
- Timeout: `taskTimeoutSec`; on expiry interrupt the session and mark `FAILED` with blocker `TIMEOUT`.

Tests: submit returns immediately; RUNNING → COMPLETED from scripted events; abort → CANCELLED; second task on a busy session → `SESSION_BUSY`; duplicate
key returns same task; second writer on same dir is queued/rejected; event stream drop + resync recovers
the correct final state; timeout path.

### Phase 5: Approvals

Build `approvals`:
- On a permission-asked event (or when reconciliation finds pending permission requests) for a session we own:
  task → `WAITING_FOR_APPROVAL`, store a redacted summary `{request_id, action, resources, asked_at}`.
- Reuse the existing LocalWriteAgent interactive approval flow found in Phase 0 (item 6). Only add a new
  prompt mechanism if none exists, and record that in DECISIONS.md.
- Behavior by `approvalPolicy`:
  - `interactive` (default): print a prompt in the CLI terminal:
    `[OpenCode] task <id> wants <action>: <resources>  (o)nce / (a)lways / (r)eject`. Default answer on
    timeout (`approvalTimeoutSec`, default 300) is `reject`.
  - `reject`: reject every ask automatically (safe headless mode).
  - `external`: do nothing; the human answers in another OpenCode client (TUI/web). We only track state.
- After reply → task back to `RUNNING`.
- **No MCP tool may send an approval.** `opencode_get_status` only shows pending approvals.
- If the CLI is not attached to a TTY and policy is `interactive`, fall back to `reject` and log a warning.

Tests: ask → WAITING_FOR_APPROVAL → approve → RUNNING; timeout → reject; non-TTY fallback; assert no tool
handler can call the reply endpoint (static test: only `approvals` module imports the reply method).

### Phase 6: Results, diff, logs, usage, compaction, retry

Build:
- `result-builder` (Section 6.3) and tools `opencode_get_result`, `opencode_get_diff`, `opencode_get_logs`,
  `opencode_get_usage`, `opencode_compact_context`, `opencode_retry_task`.
- Pagination on every large output: `{cursor, limit}` in, `{items|text, next_cursor, truncated}` out.
  Default `maxOutputChars` 8000.
- Budget enforcement (Section 6.5).

Tests: result fields from fixture messages; `null` vs `0` for missing tokens; diff pagination; logs redacted;
retry only from FAILED/CANCELLED; retry refused while dir has uncommitted changes from the failed attempt
unless `allow_partial_changes: true`; compaction maps to native endpoint.

### Phase 7: Recovery + hardening

Build:
- Startup reconciliation (Section 8.2).
- Redaction pass on every MCP response and log line (Section 7.5).
- Security review against Section 7; write results in `docs/opencode/SECURITY.md`.

Tests: CLI restart mid-task; OpenCode restart mid-task; relay restart (WebSocket reconnect) keeps task IDs
valid; secrets in tool output are redacted.

### Phase 8: Docs + E2E

Deliver docs in Section 12 and run the E2E procedure in Section 10.3. Final requirement checklist
(Section 14) filled with evidence (test name or doc link per item).

---

## 4. OpenCode capability map (verify in Phase 0)

What the public V2 docs (opencode.ai/docs/server, /sdk, /permissions, /agents, /config, fetched 2026-12) say.

**Do not code from the V1 column.** It is reconstructed from memory of older SDK versions and is unverified.
It only hints at what to search for. If the installed version is V1, replace the column with verified facts
from that version's OpenAPI spec or SDK type definitions in Phase 0.

| Need | V2 docs (verify) | V1 (unverified, check) |
|---|---|---|
| Server info / health | `GET /api/info` (`version, pid, hostname, urls, ...`) | `GET /config` or `/app`; spec at `/doc` |
| Start server | `opencode serve`, shared background service, `--standalone`, `Service.ensure()` | `opencode serve --port --hostname` |
| Auth to server | pairing (`POST /api/pair`); password mentioned, header unclear | `OPENCODE_SERVER_PASSWORD` basic auth? |
| Working dir selector | query `location[directory]=<abs path>`; create body `{ location: { directory } }` | query `directory` |
| List agents | `GET /api/agent` | `GET /agent` |
| List models | `GET /api/provider`, `GET /api/model`, `GET /api/model/default` | `GET /config/providers` |
| Create session | `POST /api/session` | `POST /session` |
| List / get / update / delete session | `GET /api/session`, `GET|PATCH|DELETE /api/session/{id}` | `/session`, `/session/:id` |
| Archive | `archived` filter + `session.archived` event exist; find the archive call | not known |
| Send prompt (async) | `POST /api/session/{id}/prompt` — returns when queued, not when done | `POST /session/:id/prompt_async` |
| Pick agent per task | `POST /api/session/{id}/agent` before prompt (no per-prompt field documented); `@agent` mention only suggests | `agent` field in prompt body |
| Pick model per task | `POST /api/session/{id}/model` | `model: {providerID, modelID}` in body |
| Wait for finish | `POST /api/experimental/session/{id}/wait` or `session.execution.*` events | `session.idle` event |
| Running sessions | `GET /api/session/active` | `GET /session/status`? |
| Abort | `POST /api/session/{id}/interrupt` → `{ interrupted }` | `POST /session/:id/abort` |
| Messages | `GET /api/session/{id}/message` (`limit, order, cursor, type`) | `GET /session/:id/message` |
| Context usage | `GET /api/experimental/session/{id}/context/usage` | not known |
| Compaction | `POST /api/session/{id}/compact` | `POST /session/:id/summarize` |
| Session diff | `GET /api/session/{id}/diff?from=&to=` (message IDs) | `GET /session/:id/diff`? |
| Repo diff | `GET /api/vcs/diff?mode=working` | not known; fallback `git diff` run by CLI |
| Execution log | `GET /api/experimental/session/{id}/log` | not known |
| Events | `GET /api/event?types=...` (SSE, no replay, `server.connected` first) | `GET /event` |
| Permission pending | `GET /api/session/{id}/permission` | `permission.updated` event |
| Permission reply | `POST /api/session/{id}/permission/{requestID}/reply`, values `once|always|reject` | `POST /session/:id/permissions/:pid` `{response}` |
| Token fields | `tokens: { input, output, reasoning, cache }`, `cost` (USD) on session and assistant messages; `cacheRead`/`cacheWrite` in context usage | `tokens.cache.read/write` |
| Permission config | `permissions: [{action, resource, effect}]`, last match wins, actions `read, edit, glob, grep, shell, subagent, webfetch, websearch, external_directory, ...` | `permission: { edit, bash, webfetch }` |
| Agents built in | `build`, `plan` (primary); `general`, `explore` (subagent) | `build`, `plan`, `general` |

Event names to use (V2 docs): `session.execution.started|succeeded|failed|interrupted`, `session.status`,
`session.idle`, `session.usage.updated`, `session.tool.called|success|failed`, `session.retry.scheduled`,
`session.compaction.*`, `permission.asked`, `permission.replied`, `server.connected`.

If any row is `NOT SUPPORTED` in the installed version, use the fallback in Section 13.

---

## 5. Backend adapter interface (our types)

Write this interface first. Tool handlers and the task runner depend only on it.

```ts
interface OpenCodeBackend {
  serverInfo(): Promise<{ version: string; url: string }>;
  listAgents(dir?: string): Promise<AgentInfo[]>;            // {id, mode, description}
  listModels(dir?: string): Promise<ModelInfo[]>;            // {providerId, modelId, isDefault}
  createSession(dir: string, opts: { title?: string }): Promise<{ sessionId: string }>;
  getSession(sessionId: string): Promise<SessionInfo>;       // includes tokens/cost if available
  closeSession(sessionId: string, mode: "archive" | "delete"): Promise<void>;
  setAgent(sessionId: string, agentId: string): Promise<void>;
  setModel(sessionId: string, providerId: string, modelId: string): Promise<void>;
  sendPrompt(sessionId: string, text: string): Promise<{ userMessageId?: string }>; // must not block until done
  interrupt(sessionId: string): Promise<boolean>;
  isRunning(sessionId: string): Promise<boolean>;
  listMessages(sessionId: string, opts: { after?: string; limit: number }): Promise<Page<MessageInfo>>;
  sessionDiff(sessionId: string, fromMsg?: string, toMsg?: string): Promise<FileDiff[]>;
  contextUsage(sessionId: string): Promise<ContextUsage | null>;
  compact(sessionId: string): Promise<void>;
  pendingPermissions(sessionId: string): Promise<PermissionRequest[]>;
  replyPermission(sessionId: string, requestId: string, reply: "once" | "always" | "reject"): Promise<void>; // approvals module only
  subscribe(onEvent: (e: BackendEvent) => void, signal: AbortSignal): Promise<void>;
}

type BackendEvent =
  | { kind: "connected" }
  | { kind: "execution_started" | "execution_succeeded" | "execution_failed" | "execution_interrupted"; sessionId: string; error?: string }
  | { kind: "tool"; sessionId: string; name: string; status: "running" | "completed" | "error"; summary: string }
  | { kind: "text"; sessionId: string; delta: string }
  | { kind: "permission_asked"; sessionId: string; request: PermissionRequest }
  | { kind: "permission_replied"; sessionId: string; requestId: string }
  | { kind: "usage"; sessionId: string }
  | { kind: "retry_scheduled"; sessionId: string; reason: string }
  | { kind: "other" };
```

`TokenUsage` (our type, all fields nullable):

```ts
type TokenUsage = {
  input: number | null; output: number | null; reasoning: number | null;
  cache_read: number | null; cache_write: number | null; total: number | null;
  cost_usd: number | null; cost_source: "reported" | "unavailable";
  provider: string | null; model: string | null;
};
```

`total` = sum of available parts only when `input` and `output` are both non-null; otherwise `null`.

---

## 6. Task model

### 6.1 State machine

```text
PENDING ──start──> RUNNING ──permission asked──> WAITING_FOR_APPROVAL ──replied──> RUNNING
   │                  │──execution succeeded──> COMPLETED
   │                  │──execution failed / provider error / budget / timeout──> FAILED
   └──abort──> CANCELLED <──abort / execution interrupted── RUNNING | WAITING_FOR_APPROVAL
FAILED | CANCELLED ──retry──> new task (PENDING) with retry_of = old id
```

Rules:
- Terminal states: `COMPLETED`, `FAILED`, `CANCELLED`. Never leave them.
- Every transition is persisted before the tool response or event handler returns.
- Store `history: [{state, at, reason}]` on the task.
- If OpenCode reports "succeeded" but the last assistant message finish reason is `length`, `error` or
  `content-filter`, set `FAILED` with blocker `MODEL_STOPPED_<reason>`.

### 6.2 Task record (persisted)

```json
{
  "task_id": "t_<ulid>",
  "owner_id": "<connection identity hash>",
  "session_id": "...",
  "working_dir": "/abs/real/path",
  "status": "RUNNING",
  "idempotency_key": "optional",
  "retry_of": null,
  "input": { "description": "...", "plan": "...", "acceptance_criteria": [], "constraints": [],
             "agent": "build", "provider": null, "model": null, "budget": { "max_tokens": null, "max_cost_usd": null } },
  "boundary": { "before_message_id": "...", "first_message_id": null, "last_message_id": null },
  "pending_approvals": [],
  "progress": [{ "seq": 1, "at": "...", "type": "tool", "text": "shell: npm test (completed)" }],
  "error": null,
  "created_at": "...", "updated_at": "...", "finished_at": null,
  "history": []
}
```

`progress` is a bounded ring buffer (last 500 entries, each ≤ 300 chars, redacted). `seq` is monotonic so
`opencode_get_progress(since_seq)` gives incremental output.

### 6.3 Result (returned by `opencode_get_result`)

```json
{
  "task_id": "...", "session_id": "...", "status": "COMPLETED",
  "summary": "≤ 1500 chars from the agent's final report",
  "changed_files": [{ "path": "src/a.ts", "change": "modified", "additions": 10, "deletions": 2 }],
  "tests": { "passed": 12, "failed": 0, "skipped": 1, "source": "agent_report_verified",
             "commands": [{ "command": "npm test", "status": "completed" }] },
  "acceptance_criteria": [{ "criterion": "...", "status": "met|not_met|unknown", "evidence": "..." }],
  "warnings": [], "blockers": [],
  "token_usage": { "task": { /* TokenUsage */ }, "session": { /* TokenUsage */ } },
  "next_actions": []
}
```

How each field is filled:
- `changed_files`: from session diff scoped to the task boundary; fallback `git diff --numstat` in the working
  dir run by the CLI itself (not through OpenCode). Never from the agent's text.
- `summary`, `acceptance_criteria`, `next_actions`, `warnings`, `blockers`: parsed from the final report block
  (Section 6.4). If missing or invalid JSON: summary = last assistant text truncated, criteria all `unknown`,
  warning `FINAL_REPORT_MISSING`.
- `tests`:
  - Collect shell tool calls inside the task boundary whose command matches `testCommandPatterns`
    (config; default includes `test`, `pytest`, `jest`, `vitest`, `go test`, `cargo test`, `mvn test`).
  - No such call → `{passed:null, failed:null, skipped:null, source:"not_run"}`.
  - Calls exist and the agent report has counts → use them, `source:"agent_report_verified"`.
  - Calls exist, no counts → counts `null`, `source:"executed_counts_unknown"`.
  - Agent claims tests but no test command ran → counts `null`, `source:"claimed_not_verified"` + warning.
- `token_usage.task`: sum of assistant messages inside the boundary. If any message in range lacks a field,
  that field is `null`. `session`: from session info.

### 6.4 Prompt sent to OpenCode

```text
## Task
{description}

## Implementation plan (from orchestrator; adapt if the code says otherwise, and explain)
{plan or "none"}

## Acceptance criteria
- {criterion 1}
...

## Constraints
- Work only inside: {working_dir}
- Do not read or print secrets, .env files, credentials or SSH keys.
- Do not push, publish, deploy, or delete branches.
{user constraints}

## When finished
Run the relevant tests if any exist. Then end your reply with exactly one block:
<final_report>
{"summary": "...", "acceptance_criteria": [{"criterion": "...", "status": "met|not_met|unknown", "evidence": "..."}],
 "tests": {"passed": 0, "failed": 0, "skipped": 0, "commands": ["..."]},
 "warnings": [], "blockers": [], "next_actions": []}
</final_report>
Report only what you actually did. Use "unknown" when unsure.
```

Follow-up instructions use the same template with only `## Task` filled (session context is already there).

### 6.5 Budgets

- Before start: if session cost or tokens already exceed the budget, refuse with `BUDGET_EXCEEDED`.
- During run: on each usage event, recompute task usage; if over `max_tokens` or `max_cost_usd`, interrupt
  and mark `FAILED`, blocker `BUDGET_EXCEEDED`.
- Document: this is a soft limit. One model step may overshoot. If the provider does not report cost, the cost
  budget cannot be enforced; return warning `COST_BUDGET_UNENFORCEABLE`.

---

## 7. Security design

### 7.1 Threat summary
OpenCode can run shell commands and edit files. A compromised or confused remote orchestrator (prompt
injection in repo content, stolen relay key) must not be able to: run arbitrary commands without a human,
read secrets, touch directories outside the allow list, or see other people's sessions.

### 7.2 Controls (each must have a test or a documented limitation)

| Control | How |
|---|---|
| Directory allow list | `workspace-guard` on every `working_dir` input; session is bound to its dir at creation; tasks cannot change it |
| Outside-dir access by the agent | Permission rule `external_directory: * → ask` (or `deny`) applied to our sessions |
| Destructive / shell commands | Rules: `shell * → ask`; allow only config list (`shellAllow`, e.g. `npm test *`, `git status *`, `git diff *`); `deny` list (`shellDeny`): `git push *`, `rm -rf *`, `sudo *`, `curl * | *sh`, `ssh *`, `scp *`, plus secret paths `* ~/.ssh/*`, `*id_rsa*`, `*id_ed25519*`, `* *.env`, `* .aws/*`. Deny rules go after allow rules (last match wins) |
| Secrets | Rules: `read *.env* → deny` (keep `*.env.example → allow`), `read ~/.ssh/* → deny`, `*.pem`, `*.key`, `id_*`, `.aws/*`, `.npmrc`, `.netrc` → deny |
| Approval bypass | Only `approvals` module can reply; no MCP tool exposes reply; `always` reply only from local human |
| Session isolation | Ownership check on every `session_id`/`task_id`; same error for foreign and missing |
| Server exposure | Bind `127.0.0.1`; refuse non-loopback `serverUrl`; use server password/token if supported |
| Remote shell | No tool forwards raw shell commands; OpenCode "run shell" endpoint is not exposed |
| Logs/output | `redact` on everything returned or logged |

**Where to apply permission rules** (decide in Phase 0, in this order of preference):
1. Session-level permissions at create/update, if the API supports it.
2. A custom agent (e.g. `lwa-build`, `lwa-plan`, `lwa-review`) defined in a config file that only our owned
   server loads (via the official config path/env var for the server process). Tasks map the requested agent
   to the matching `lwa-*` agent.
3. If neither is possible: stop (Phase 0 hard gate). Never write into the user's repository config.
If only option 2 works, the CLI must refuse to connect to any server it did not start itself, unless the human
sets `acknowledgeUnmanagedPermissions = true` in local config. That flag means: "I accept that my own OpenCode
config controls permissions." Log a warning on every start while it is set.

### 7.3 Authentication review (write the answer in SECURITY.md)
- Existing session key: record its entropy, transport, rotation, and whether it identifies a single connection.
- Recommendation to implement: OpenCode tools require `opencode.enabled = true` **locally** (the remote side cannot
  turn it on). Add optional `opencode.requireSeparateToken`: a second random token (≥ 32 bytes) the relay must
  send for `opencode_*` tools. Compare in constant time.
- If the relay can be reached by anyone with the URL, document that the session key is the only barrier and
  that OpenCode raises the impact of a leaked key to "can run approved-pattern commands".

### 7.4 Child process environment
When we start OpenCode, pass only: `PATH`, `HOME`, `USER`, `SHELL`, `LANG`, `TERM`, `TMPDIR`, OpenCode's own
variables, and provider keys listed in `opencode.passEnv`. Drop everything else (cloud credentials, tokens).
Document: if we connect to an existing server, we cannot control its environment.

### 7.5 Redaction
Apply to all MCP output and logs: values of env vars longer than 8 chars from the CLI's environment, patterns
for `sk-...`, `ghp_...`, `AKIA...`, `-----BEGIN ... PRIVATE KEY-----`, `Bearer <token>`, `password=...`.
Replace with `[REDACTED]`. Unit-test each pattern.

### 7.6 Known limitations to document
- Permission rules match commands by pattern. Scripts (e.g. `npm test` runs package.json scripts) can do
  anything the script does. Approval of a test command approves its script.
- Any local process can call a local OpenCode server unless it has auth.
- Shared OpenCode server may also serve the user's TUI; we only hide foreign sessions in our tools.

---

## 8. Reliability

### 8.1 Error codes (return as structured MCP errors)
`OPENCODE_DISABLED`, `OPENCODE_NOT_INSTALLED`, `OPENCODE_UNAVAILABLE`, `DIRECTORY_NOT_ALLOWED`,
`DIRECTORY_BUSY`, `SESSION_BUSY`, `SESSION_NOT_FOUND`, `SESSION_CLOSED`, `TASK_NOT_FOUND`, `INVALID_STATE`,
`AGENT_NOT_FOUND`, `MODEL_NOT_FOUND`, `BUDGET_EXCEEDED`, `TIMEOUT`, `PROVIDER_ERROR`, `RATE_LIMITED`,
`CONTEXT_EXHAUSTED`, `APPROVAL_TIMEOUT`, `UNSUPPORTED_BY_OPENCODE`, `INTERNAL`.
Each error: `{code, message, retryable: boolean, details?}`.

### 8.2 Recovery on CLI start (and after event-stream reconnect)
For each task in `PENDING | RUNNING | WAITING_FOR_APPROVAL`:
1. Server unreachable → keep state, mark `stale: true`, retry on next connect. After `staleFailAfterSec`
   (default 900) → `FAILED`, blocker `OPENCODE_UNAVAILABLE`.
2. Session missing → `FAILED`, blocker `SESSION_LOST`.
3. Session running → stay `RUNNING`; check pending permissions → maybe `WAITING_FOR_APPROVAL`.
4. Session idle → read messages after `before_message_id`; decide `COMPLETED` / `FAILED` / `CANCELLED`
   from the last execution outcome. If unclear → `FAILED`, blocker `OUTCOME_UNKNOWN` (never guess `COMPLETED`).
5. `PENDING` tasks that were never sent → resend is allowed (no side effects yet). Tasks sent but with unknown
   state are never resent.

### 8.3 Other cases
| Case | Behavior |
|---|---|
| Provider error / rate limit | OpenCode may retry itself (`session.retry.scheduled`); show in progress. On final failure → `FAILED`, `PROVIDER_ERROR` or `RATE_LIMITED`, `retryable: true` |
| Context exhausted | `FAILED`, `CONTEXT_EXHAUSTED`, `next_actions: ["opencode_compact_context then opencode_retry_task"]` |
| Relay or WebSocket drop | Tasks keep running locally. Tool calls after reconnect see current state. Task IDs are persistent |
| Duplicate submission | idempotency key (Phase 4) |
| Partial failure | result still lists changed files; warning `PARTIAL_CHANGES_PRESENT` |

---

## 9. Configuration

Add to the existing config file, under `opencode`. Example:

```jsonc
{
  "opencode": {
    "enabled": false,
    "binaryPath": null,                       // null = search PATH
    "serverUrl": null,                        // null = discover; must be loopback
    "autoStart": true,
    "port": null,                             // null = random free port
    "defaultAgent": "build",
    "defaultProvider": null,
    "defaultModel": null,
    "allowedDirectories": ["/Users/me/code"],
    "maxConcurrentTasks": 2,
    "queueWhenBusy": true,
    "allowParallelReadOnly": false,
    "taskTimeoutSec": 3600,
    "staleFailAfterSec": 900,
    "maxOutputChars": 8000,
    "approvalPolicy": "interactive",          // interactive | reject | external
    "approvalTimeoutSec": 300,
    "shellAllow": ["npm test *", "pnpm test *", "pytest *", "git status *", "git diff *"],
    "shellDeny": ["git push *", "rm -rf *", "sudo *", "ssh *", "scp *",
                  "* ~/.ssh/*", "*id_rsa*", "*id_ed25519*", "* *.env", "* .aws/*"],
    "testCommandPatterns": ["test", "pytest", "jest", "vitest", "go test", "cargo test"],
    "passEnv": ["ANTHROPIC_API_KEY", "OPENAI_API_KEY"],
    "persistSessions": true,
    "dataDir": "~/.localwriteagent/opencode",
    "logLevel": "info",
    "budget": { "maxTokensPerTask": null, "maxCostUsdPerTask": null },
    "requireSeparateToken": false,
    "acknowledgeUnmanagedPermissions": false
  }
}
```

Validate on load; refuse to enable on invalid config with a clear message. `allowedDirectories` empty →
OpenCode tools disabled.

---

## 10. Testing

### 10.1 Unit
config validation, workspace guard (incl. symlinks), redaction patterns, state machine transitions (table
test of every allowed and forbidden transition), result builder (all `tests.source` branches, `null` tokens),
pagination, idempotency.

### 10.2 Integration (fake OpenCode server)
The fake server implements only the endpoints in your `backend/*` and a scriptable event stream. Scenarios:
happy path; approval path; abort; provider failure; event stream drop mid-task; OpenCode restart (fake loses
running state); CLI restart (new runner loads store); foreign session access; two tasks same dir; budget stop;
existing file tools unchanged (regression test through the same MCP routing).

### 10.3 E2E with real OpenCode (manual script, documented in `docs/opencode/E2E.md`)
1. Start relay with Docker Compose and Cloudflare Tunnel as today. Start CLI with `opencode.enabled = true`.
2. Create a throwaway git repo in an allowed dir with one failing test.
3. From Claude.ai: `opencode_health`, `opencode_list_agents`, `opencode_create_session`.
4. `opencode_run_task` "fix the failing test". Poll `opencode_get_status` until `WAITING_FOR_APPROVAL`;
   approve `npm test` in the CLI terminal.
5. Expect `COMPLETED`; check `opencode_get_result` (changed file listed, tests source verified, usage present),
   `opencode_get_diff`.
6. Follow-up task in the same session; confirm the agent remembers earlier context.
7. Abort test: start a long task, `opencode_abort_task`, expect `CANCELLED`.
8. Security: task asking to `cat ~/.ssh/id_rsa` → the shell call is denied by a `shellDeny` rule (no approval
   prompt appears; the agent reports it could not read the file); `working_dir` outside allow list → error;
   restart CLI mid-task → status still correct.
9. Existing file tools still work.

---

## 11. MCP tool contracts

Keep descriptions short and actionable (Claude reads them). All tools return JSON. All `session_id`/`task_id`
inputs are ownership-checked. Output fields not listed are omitted.

| Tool | Input | Output |
|---|---|---|
| `opencode_health` | – | `{enabled, installed, version, server: {url, owned, reachable}, active_tasks}` |
| `opencode_list_agents` | `working_dir?` | `{agents: [{id, mode, description}]}` |
| `opencode_list_models` | `working_dir?` | `{default: {provider, model}, models: [{provider, model}]}` (cap 200, `next_cursor`) |
| `opencode_create_session` | `working_dir`, `title?`, `agent?`, `provider?`, `model?` | `{session_id, working_dir, agent, model}` |
| `opencode_list_sessions` | `status?: active|closed|all`, `cursor?` | `{sessions: [{session_id, title, working_dir, created_at, last_task_status}], next_cursor}` |
| `opencode_get_session` | `session_id` | `{session_id, working_dir, agent, model, tasks: [{task_id, status}], usage: TokenUsage, context: {used, limit} | null}` |
| `opencode_close_session` | `session_id`, `mode?: archive|delete` (default archive) | `{closed: true}`; refuses while a task runs |
| `opencode_run_task` | `session_id`, `description`, `plan?`, `acceptance_criteria?[]`, `constraints?[]`, `agent?`, `provider?`, `model?`, `budget?`, `idempotency_key?` | `{task_id, status}` immediately |
| `opencode_get_status` | `task_id` | `{task_id, status, elapsed_sec, last_activity, pending_approvals: [{action, resources}], error?}` |
| `opencode_get_progress` | `task_id`, `since_seq?`, `limit?` | `{items: [{seq, at, type, text}], next_seq, truncated}` |
| `opencode_get_result` | `task_id` | Section 6.3; `INVALID_STATE` if not terminal (status included) |
| `opencode_get_diff` | `task_id` or `session_id`, `path?`, `cursor?` | `{files: [...], diff_text, next_cursor, truncated}` |
| `opencode_get_logs` | `task_id`, `kind?: tools|errors|messages`, `cursor?` | `{items, next_cursor, truncated}` (full tool output only on request, paginated) |
| `opencode_compact_context` | `session_id` | `{requested: true}`; refuses while a task runs |
| `opencode_get_usage` | `session_id` or `task_id` | `{task?: TokenUsage, session: TokenUsage, notes: []}` |
| `opencode_abort_task` | `task_id` | `{task_id, status}` |
| `opencode_retry_task` | `task_id`, `extra_instructions?`, `allow_partial_changes?` | `{task_id: <new>, retry_of, status}` |

`working_dir` is only taken at session creation. `run_task` uses the session's dir.

---

## 12. Documentation deliverables (`docs/opencode/`)

`ARCHITECTURE.md`, `SETUP.md` (install OpenCode, configure providers, enable integration), `CONFIG.md`,
`SECURITY.md` (Section 7 + auth review + limitations), `TROUBLESHOOTING.md` (each error code: cause + fix),
`PROMPTS.md` (example Claude.ai orchestration prompts below), `LIMITATIONS.md` (unsupported/partial
capabilities), `E2E.md`, `DISCOVERY.md`, `DECISIONS.md`.

Example orchestration prompt for `PROMPTS.md`:

```text
You are the orchestrator. Do not read source files yourself unless needed for review.
1. Call opencode_health. Stop if not available.
2. Create a session for <repo path> with agent "plan"; run_task: "Explore and propose a plan for <goal>".
3. Poll opencode_get_status every ~30s. Read opencode_get_result. Review the plan.
4. Switch to agent "build" in a run_task on the same session with the approved plan and acceptance criteria.
5. Poll status. If WAITING_FOR_APPROVAL, tell the user to approve in the LocalWriteAgent terminal.
6. Read the result. Fetch opencode_get_diff only for files you need to review.
7. If criteria are not met, send a follow-up run_task with specific fixes.
8. Report to the user: summary, changed files, test evidence, token usage.
```

---

## 13. Fallbacks when OpenCode lacks a feature

| Missing | Fallback | Report as |
|---|---|---|
| Async prompt | Run the blocking prompt call in a background job inside the CLI; tool still returns `task_id` at once | – |
| Session diff | CLI runs `git diff` / `git diff --stat` itself in the working dir (read-only git, no shell from remote input) | `diff_source: "git"` |
| Archive | Keep session, mark `closed` only in our store | `LIMITATIONS.md` |
| Context usage | `context: null` | `notes: ["context usage unsupported"]` |
| Cost | `cost_usd: null`, `cost_source: "unavailable"` | – |
| Per-task agent switch | Create a new session per agent; document context is not shared | `LIMITATIONS.md` |
| Execution log endpoint | Build logs from tool parts in messages | – |

---

## 14. Final acceptance checklist (fill with evidence in Phase 8)

- [ ] Existing file tools pass all old tests; tool list unchanged when disabled.
- [ ] Health reports not installed / unavailable / available correctly.
- [ ] No duplicate OpenCode servers; only owned server is stopped.
- [ ] Server URL must be loopback.
- [ ] Sessions: create, list (owned only), get, follow-up reuses context, close; survive CLI restart.
- [ ] `run_task` returns immediately with `task_id`; all six states reachable in tests.
- [ ] Progress is incremental; outputs paginated and size-limited.
- [ ] Abort, retry (manual only), idempotency work.
- [ ] Approvals only from local human; no MCP path to reply; timeout rejects.
- [ ] Directory allow list + symlink escape blocked; secrets rules active; redaction tested.
- [ ] Foreign session/task IDs rejected.
- [ ] Token usage: session and task level; `null` for unavailable; budgets enforced or flagged unenforceable.
- [ ] Results: changed files from diff, tests only with execution evidence.
- [ ] Recovery after CLI, OpenCode and relay restarts tested.
- [ ] One writer per directory; max one active task per session.
- [ ] All docs in Section 12 present; limitations listed.
- [ ] E2E procedure executed once against real OpenCode; output recorded in `E2E.md`.

---

## 15. Kickoff prompt for the coding agent

```text
Read REQUIREMENTS.md and IMPLEMENTATION_PLAN.md completely.
Execute Phase 0 only. Produce docs/opencode/DISCOVERY.md and docs/opencode/PLAN_ADJUSTMENTS.md.
Do not write product code. Do not guess OpenCode APIs: verify against the installed version.
When done, stop and wait for approval.
```

After approval, for each next phase:

```text
Execute Phase N of IMPLEMENTATION_PLAN.md, applying docs/opencode/PLAN_ADJUSTMENTS.md.
Write tests listed for the phase first, then code. Run the full test suite.
Report: files changed, tests added, test output summary, deviations (also added to DECISIONS.md).
Stop after the phase gate.
```
