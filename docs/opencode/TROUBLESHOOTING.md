# Troubleshooting

| Symptom / code | What to check |
| --- | --- |
| `OPENCODE_DISABLED` | Verify the local setting and allowlist; restart the CLI. A host-only session must be recreated after enabling `dockerTasks`. |
| `OPENCODE_UNAUTHORIZED` | Set the local `LOCALWRITEAGENT_OPENCODE_TOKEN` and pass the same `opencode_token` on session/task calls. |
| `OPENCODE_UNAVAILABLE` | Check `opencode --version`, local Docker context, the pinned image, or explicit server URL/password. Discovery and metadata sessions require v2.4.5. |
| `DIRECTORY_NOT_ALLOWED` | Check the canonical path and local allowlist. Pass the Git root; symlink escapes are refused. |
| `SESSION_NOT_FOUND`, `TASK_NOT_FOUND`, `SESSION_CLOSED` | Reconnect with the original CLI key. Use an owned active session for new work. |
| `DIRECTORY_BUSY`, `SESSION_BUSY` | Wait for the active operation or request cancellation. The same session cannot have two live tasks. |
| `AGENT_NOT_FOUND`, `MODEL_NOT_FOUND`, `PROVIDER_ERROR` | Select an available agent/provider/model for the managed worker. Local host provider credentials are not inherited. |
| `INVALID_STATE` | Check task phase, filters and cursor. Retry is for failed/cancelled tasks. Staged changes need explicit acknowledgment before retry. |
| `TIMEOUT`, `OUTCOME_UNKNOWN` | Inspect status, logs and staged changes. Reconciliation does not resend a previously dispatched prompt. Retry manually if appropriate. |
| `BUDGET_EXCEEDED`, `COST_BUDGET_UNENFORCEABLE` | Check the task/session's reported usage and limits. Cost unavailable is different from zero. |
| `TESTS_FAILED`, `TEST_EXECUTION_UNAVAILABLE` | Read `opencode_get_logs`. Verify the pinned offline test image is present, has dependencies, and can launch the configured executable. |
| `TEST_OUTCOME_UNKNOWN` | The CLI restarted after the test was started but before its outcome was recorded. Inspect the staged diff and retry manually if appropriate; the test is not silently repeated. |
| Local `git apply` conflict | The checkout has changed since the task's baseline. The patch was not applied; review the staged diff against the new source. |
