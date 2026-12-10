# Local OpenCode validation

The identifier and permission flows were tested against an actual OpenCode v2.4.5 installation and the Docker task flow against the pinned v2.4.5 worker. The deployed HTTPS relay was exercised with a scripted MCP client; the Claude.ai UI was not exercised.

- **Baseline and regressions:** `npm run build:agent && npm test` passed 22 tests. `GRADIO_ANALYTICS_ENABLED=False python -m unittest relay.test_opencode` passed 2 tests in a virtual environment with `relay/requirements.txt` installed. Node tests cover auth, ownership, symlink escapes, SDK mappings, process reuse, cancellation, budgets, staged diffs, redaction, prompt queue recovery, and reconnecting to an existing task without resending its prompt.
- **Real server smoke test:** Started the FastAPI relay on loopback, CLI with a disposable home, and the installed OpenCode v2.4.5. The original connector listed six tools and the optional connector listed seven. Health reported an authenticated managed server; agents included `build`, `general`, `explore` and `plan`; model discovery returned 11 models with a default in this run.
- **Real session smoke test:** Confirmed invalid token rejection, outside-directory rejection, session creation and lookup in a disposable workspace, foreign-session rejection with a different tunnel key, ownership persistence after CLI restart with the original key, and idempotent archive. The workspace contained a deliberately invalid project config; managed creation succeeded with project config loading disabled. An earlier runtime probe against `GET /api/config` confirmed that `OPENCODE_DISABLE_PROJECT_CONFIG=true` excluded a synthetic ancestor config on v2.4.5.
- **Real Docker task smoke test:** Local Python relay → WebSocket CLI → authenticated Docker OpenCode → synthetic OpenAI-compatible provider. The task returned `PENDING` immediately and the duplicate key returned the same ID. The worker edited exactly `hello.txt`, the offline test verified the edit and absence of `.env` and worker state, and result/diff/logs reflected the observed output. The original checkout was unchanged throughout. Verified that the provider's tool catalog did not offer shell.
- **Local approval smoke test:** A pseudo-terminal ran the actual review CLI against a disposable tracked text patch. `N` preserved the original and `Y` applied the displayed content. Tests exercise rejection when an existing local modification conflicts with the patch.
- **Compose deployment smoke test:** Built and started the relay image with a temporary `.env` selecting a different host port. Docker reported healthy, `/health` succeeded on that port, `/mcp` listed six tools, and `/mcp/opencode` listed 17 tools.
- **Deployed relay smoke test:** A scripted MCP client and disposable local CLI used the HTTPS/WSS deployment. Health, the legacy file read, missing-token rejection, and create/archive passed. With a synthetic model and Docker workspace, the CLI was restarted while a task was running: the original task ID kept its diff and offline test evidence. A follow-up reused the existing native session context and the source checkout stayed unchanged.

## Validate a deployed connector

1. Start the relay using the [Docker Compose instructions](../../relay/README.md#self-host-with-docker-compose). Follow [SETUP.md](SETUP.md) on a disposable Git repository and add `/mcp/opencode` to Claude.ai on the existing HTTPS/Cloudflare deployment.
2. Check the original `/mcp` file tools and create a Docker session with the extra token. Submit a task to fix a failing offline test using an idempotency key, then confirm this key returns the same task ID when repeated.
3. Check status, result, task diff, test output, usage, then submit a follow-up to the same session. Close or interrupt a test session and verify statuses and ownership.
4. Call `--opencode-review` locally. First decline and confirm source is unchanged. Then confirm on a disposable checkout and inspect the result.
5. During a disposable task, restart the relay, then separately the CLI and worker. Compare recovered status to the persisted task ID and native prompt outcome; record provider capabilities and differences.

The Cloudflare Tunnel configuration and authenticated Claude.ai test endpoint are specific to the deployed environment.

## Acceptance evidence

| Requirement | Evidence or remaining gap |
| --- | --- |
| File tools unchanged, opt-in manifest | Node loopback regressions, relay connector tests, six legacy definitions in the real smoke test. |
| Health, loopback, duplicate prevention and ownership | `test/opencode-health.test.js`; real host and Docker readiness. |
| Session create/list/get/archive and ownership | `test/opencode-sessions.test.js`; real restart/isolation/archive smoke test. |
| Async tasks, idempotency, abort, queued writers and incremental progress | `test/opencode-task.test.js`; real Docker async LAN test. Source apply serializes locally. |
| Human local approval and secrets controls | Local review test, prompt queue cancellation test, symlink/path exclusion, redaction, and offline test isolation. Native `WAITING_FOR_APPROVAL` is not used with shell denied. |
| Results, test evidence, task diff, token reporting and budgets | Real staged diff and test exit result; budget/credential redaction regressions. Live provider cost and missing billing fields remain provider-dependent. |
| Recovery, retry, and native compaction | Implemented with the recorded prompt ID and native V2 APIs. The tests cover a CLI restart during an actual Docker task over the deployed relay, diff/test evidence recovery, and follow-up context with a fixture model. Relay/worker restarts, native compaction with a live provider, and the Claude.ai UI remain deployment validation. |
