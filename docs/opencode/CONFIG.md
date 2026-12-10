# OpenCode configuration

Settings are read from `~/.localwriteagent/config.json`, under `opencode`. See [SETUP.md](SETUP.md) for the connector and local review command.

| Setting | Default / behavior |
| --- | --- |
| `enabled`, `allowedDirectories` | `false`, `[]`. Enable locally and list approved absolute roots. Docker sessions require an existing Git repository root. |
| `dockerTasks`, `dockerTest` | `false`, `null`. Enable a worker per new session. Optionally set `dockerTest` with a digest-pinned `image` (or full local image ID), a `command` argv array, and `auto` (default `true`). The image must already be present and contain dependencies; the test container is offline. Set `auto: false` to run checks only when requested. |
| `binaryPath`, `serverUrl`, `autoStart`, `port` | Search PATH, managed server, `true`, OS-allocated. Explicit `serverUrl` requires a loopback HTTP(S) origin and supports health only. |
| `defaultAgent`, `defaultProvider`, `defaultModel` | `build`, `null`, `null`. Supply provider and model together if setting a default. Isolated task roles: `build`, `plan`, `lwa-review` (`review`), `lwa-general` (`general`). |
| `maxConcurrentTasks`, `queueWhenBusy` | `2`, `true`. One active task per session; a runner queues concurrent tasks for the same directory. |
| `taskTimeoutSec`, `staleFailAfterSec`, `approvalTimeoutSec` | `3600`, `900`, `300`. Execution timeout, reconnect grace on startup recovery, and local diff-review deadline. |
| `maxOutputChars`, `budget` | `8000`; `maxTokensPerTask` and `maxCostUsdPerTask` default to `null`. A task can request a tighter cap with `budget.max_tokens` and `budget.max_cost_usd`. Budgets are soft and depend on reported usage. |
| `dataDir`, `persistSessions`, `requireSeparateToken` | `~/.localwriteagent/opencode`, `true`, `true`. Persistent sessions and the existing session key are needed for local review. The extra token cannot be disabled when integration is enabled. |

Example offline test configuration (use an image that already contains your test runtime and dependencies):

```json
{
  "dockerTest": {
    "image": "node@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb",
    "command": ["node", "--test"]
  }
}
```

The native-shell approval, allowlist, provider-env passthrough, parallel read-only, and unmanaged-permission options in the original plan are reserved; they do not weaken the Docker profile. See [LIMITATIONS.md](LIMITATIONS.md).
