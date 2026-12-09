# Claude.ai orchestration example

> Use the OpenCode connector to check health and create a Docker session for my approved repository. Submit the task with its acceptance criteria and an idempotency key. Poll task status and keep follow-ups in the same session. Use the result, task diff and verified offline test output as evidence. If a claim is unsupported, mark it unknown. When ready, show me the session ID so I can review and apply the cumulative diff in my local terminal.

Use the configured separate connector token on session and task calls. Do not include it in the task description, plan, or result.
