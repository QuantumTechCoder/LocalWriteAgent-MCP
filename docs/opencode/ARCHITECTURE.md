# OpenCode architecture

`Claude.ai → /mcp/opencode → WebSocket → LocalWriteAgent CLI → OpenCode HTTP API`

The relay publishes connector schemas and forwards authorized calls. It keeps no task data and does not run OpenCode. The original `/mcp` tool manifest is unchanged. An opted-in CLI verifies the extension definitions against its pinned copy before it accepts OpenCode calls.

- `agent/src/opencode/server-manager.ts` manages the authenticated host server for health, catalog discovery and metadata-only sessions.
- `docker-worker.ts` runs one authenticated OpenCode worker per isolated session. The worker receives a filtered checkout and its own state directory. Its HTTP port is published on host loopback.
- `checkout.ts` copies eligible Git blobs from the approved root at `HEAD` and keeps a separate local baseline. `TaskRunner` records task IDs, prompt IDs, progress, results, and state transitions under the connection's ownership digest. The V2 SDK adapter drives prompts and SSE; on reconnect it tries to match the recorded prompt to its native idle message.
- Configured tests run offline in a second container on a copy of the edited workspace. Only the local review command can apply the cumulative patch to the original checkout.
