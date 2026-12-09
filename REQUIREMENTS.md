# Feature Requirement: OpenCode Integration with LocalWriteAgent-MCP

## 1. Objective

Extend the existing LocalWriteAgent-MCP project to integrate with OpenCode running on the local machine.

The integration should allow Claude.ai to delegate software development tasks to OpenCode through the existing remote MCP infrastructure.

Claude.ai should act as the orchestrator, while OpenCode should act as the local coding agent responsible for code exploration, implementation, testing, session management, and context management.

The primary goals are:

- Extend Claude.ai's software development capabilities.
- Reduce unnecessary context and token consumption on Claude.ai.
- Leverage OpenCode's native context and session management.
- Support persistent coding sessions across multiple MCP tool calls.
- Maintain visibility and control over local coding activities.
- Preserve the existing security mechanisms.

## 2. Existing Architecture

The current architecture is:

```text
Claude.ai
    |
    | Remote MCP over HTTPS
    v
Cloudflare Tunnel
    |
    v
MCP Relay Server
    |
    | WebSocket
    v
LocalWriteAgent CLI
    |
    v
Local Repository
```

The relay server is self-hosted using Docker Compose and exposed through Cloudflare Tunnel.

The existing file management tools must remain functional and backward-compatible.

## 3. Target Architecture

```text
Claude.ai (Orchestrator)
    |
    | MCP Tools
    v
Cloudflare Tunnel
    |
    v
MCP Relay Server
    |
    | WebSocket
    v
LocalWriteAgent CLI
    |
    +-- Existing File Management Tools
    |
    +-- OpenCode Integration
            |
            +-- Session Management
            +-- Coding Agents
            +-- Context Management
            +-- Task Execution
            +-- Token Usage
            +-- Permission Management
            +-- Local Repository
```

OpenCode must run on the local machine, not on the remote relay server.

Prefer the official OpenCode Server and SDK integration over executing individual CLI commands through subprocesses.

Verify the installed OpenCode version and supported SDK APIs before selecting the implementation approach.

## 4. Functional Requirements

### 4.1. OpenCode Connection Management

The LocalWriteAgent CLI should:

- Detect whether OpenCode is installed.
- Detect whether an OpenCode server is available.
- Connect to an existing OpenCode server.
- Optionally start a local OpenCode server when required.
- Check server health and connection status.
- Handle connection failures and reconnections.
- Avoid creating duplicate server processes.
- Shut down only server processes owned by LocalWriteAgent.

The OpenCode server must not be publicly exposed.

### 4.2. Session Management

Support multiple independent OpenCode sessions.

Claude.ai must be able to:

- Create a new session.
- List existing authorized sessions.
- Retrieve session information.
- Resume an existing session.
- Submit follow-up instructions.
- Archive or close a session.
- Associate a session with a specific repository or working directory.

Session context should be managed by OpenCode rather than reconstructed by Claude.ai.

Session identifiers must remain available across multiple MCP tool calls and supported reconnections.

### 4.3. Coding Task Execution

Claude.ai should be able to delegate tasks to OpenCode, including:

- Repository exploration.
- Code analysis.
- Feature implementation.
- Bug fixes.
- Refactoring.
- Configuration changes.
- Test creation and execution.
- Documentation updates.
- Code review.

Each task should support:

- Task description.
- Session ID.
- Working directory.
- Implementation plan.
- Acceptance criteria.
- Constraints.
- Optional agent selection.
- Optional model and provider selection.

OpenCode should perform the necessary repository exploration independently.

Claude.ai should not need to retrieve all relevant source files before delegating a task.

### 4.4. Asynchronous Task Management

Coding tasks may take several minutes or longer.

The integration must support asynchronous execution.

Submitting a task should return a task ID without waiting for the entire coding process to complete.

Support the following task states:

```text
PENDING
RUNNING
WAITING_FOR_APPROVAL
COMPLETED
FAILED
CANCELLED
```

Claude.ai must be able to:

- Check task status.
- Retrieve task progress.
- Retrieve task results.
- Cancel running tasks.
- Retry failed tasks.
- Continue work within the same OpenCode session.

Avoid holding an MCP request open for the entire duration of a long-running task.

### 4.5. Context Management

OpenCode should remain responsible for its internal coding context.

The integration should:

- Reuse existing session context.
- Support native OpenCode context compaction where available.
- Retrieve context usage information where supported.
- Avoid repeatedly sending repository content to Claude.ai.
- Avoid returning complete OpenCode conversation histories by default.
- Support configurable output limits.
- Support incremental retrieval of task output.

Claude.ai should receive only the information necessary to make orchestration decisions.

Do not implement a separate context management engine if OpenCode already provides the required capability.

### 4.6. Token and Cost Management

Expose token usage information where supported by OpenCode and the selected model provider.

Include:

- Input tokens.
- Output tokens.
- Reasoning tokens.
- Cached input tokens.
- Cache write tokens.
- Total token usage.
- Estimated or reported cost.
- Model and provider information.
- Session-level usage.
- Task-level usage where reliably attributable.

Clearly distinguish unavailable metrics from zero usage.

Support configurable token or cost budgets where technically enforceable.

Do not assume that reducing Claude.ai context automatically reduces total system-wide token consumption.

### 4.7. Task Result Management

Return structured and concise task results.

A task result should include:

```json
{
  "task_id": "...",
  "session_id": "...",
  "status": "COMPLETED",
  "summary": "...",
  "changed_files": [],
  "tests": {
    "passed": 0,
    "failed": 0,
    "skipped": 0
  },
  "acceptance_criteria": [],
  "warnings": [],
  "blockers": [],
  "token_usage": {},
  "next_actions": []
}
```

Claude.ai should be able to request additional information when needed, including:

- Git diff.
- Individual file changes.
- Test output.
- Error logs.
- Execution history.

Large outputs must support pagination, truncation, or explicit retrieval.

Do not report successful implementation or testing unless supported by actual execution results.

### 4.8. Agent Management

Leverage OpenCode's existing agent capabilities.

Support selecting appropriate agents for different responsibilities:

- Planner.
- Developer.
- Reviewer.
- General-purpose agent.

Allow Claude.ai to discover available agents instead of relying exclusively on hardcoded agent names.

Where supported, allow multiple independent sessions to execute concurrently.

Prevent conflicting concurrent modifications to the same working directory.

## 5. Proposed MCP Tools

Implement or adapt the following MCP tools:

| Tool | Responsibility |
|---|---|
| `opencode_health` | Check OpenCode availability |
| `opencode_list_agents` | Discover available agents |
| `opencode_list_models` | Discover available models |
| `opencode_create_session` | Create a coding session |
| `opencode_list_sessions` | List authorized sessions |
| `opencode_get_session` | Retrieve session information |
| `opencode_close_session` | Close or archive a session |
| `opencode_run_task` | Submit a coding task |
| `opencode_get_status` | Retrieve task status |
| `opencode_get_progress` | Retrieve incremental progress |
| `opencode_get_result` | Retrieve structured results |
| `opencode_get_diff` | Retrieve code changes |
| `opencode_get_logs` | Retrieve execution logs |
| `opencode_compact_context` | Request context compaction |
| `opencode_get_usage` | Retrieve token and cost metrics |
| `opencode_abort_task` | Cancel a running task |
| `opencode_retry_task` | Retry a failed task |

The final tool design may be adjusted based on the actual OpenCode SDK capabilities.

Avoid implementing redundant tools when a simpler interface provides equivalent functionality.

## 6. Security Requirements

Preserve the existing LocalWriteAgent security model.

OpenCode introduces additional risks because it can execute commands and modify repositories.

The integration must:

- Restrict access to explicitly authorized working directories.
- Prevent unauthorized access to external directories.
- Preserve interactive approval for sensitive operations.
- Respect OpenCode's native permission system.
- Prevent Claude.ai from bypassing local permission requirements.
- Require explicit approval for destructive commands.
- Prevent unauthorized access to environment variables, credentials, SSH keys, and secrets.
- Avoid exposing sensitive information in logs or MCP responses.
- Isolate sessions belonging to different LocalWriteAgent connections.
- Prevent unauthorized access to existing OpenCode sessions.
- Keep the OpenCode server bound to localhost.
- Use strong authentication and authorization for remote task execution.
- Prevent unrestricted remote shell execution.

Review whether the existing session-key authentication is sufficient for the expanded capabilities.

Do not assume that existing file-tool restrictions automatically apply to OpenCode tools or subprocesses.

Any security limitation must be documented explicitly.

## 7. Reliability Requirements

The integration must handle:

- OpenCode not being installed.
- OpenCode server unavailable.
- Invalid or expired sessions.
- WebSocket disconnections.
- Relay server restarts.
- LocalWriteAgent restarts.
- OpenCode server restarts.
- Long-running tasks.
- Model provider failures.
- Rate limits.
- Context window exhaustion.
- Permission approval timeouts.
- Concurrent task execution.
- Task cancellation.
- Duplicate task submissions.
- Partial implementation failures.

Persist sufficient task metadata locally to support recovery and status reconciliation.

Avoid silently restarting failed tasks when doing so could duplicate code modifications or command execution.

## 8. Configuration

Provide configurable settings for:

- OpenCode integration enabled or disabled.
- OpenCode server URL.
- Automatic server startup.
- Default agent.
- Default model and provider.
- Allowed working directories.
- Maximum concurrent tasks.
- Task timeout.
- Output size limits.
- Permission approval policy.
- Session persistence.
- Logging level.
- Token and cost limits where supported.

Existing LocalWriteAgent functionality should continue working when OpenCode integration is disabled.

## 9. Expected Workflow

A typical workflow should be:

1. The user submits a development request to Claude.ai.
2. Claude.ai analyzes the requirement and prepares an implementation plan.
3. Claude.ai creates an OpenCode session through MCP.
4. Claude.ai delegates the task with the plan and acceptance criteria.
5. OpenCode explores the local repository.
6. OpenCode implements the required changes.
7. OpenCode executes relevant tests.
8. Claude.ai retrieves task status and results.
9. Claude.ai reviews the summary, acceptance criteria, and relevant diff.
10. Claude.ai submits follow-up instructions if necessary.
11. OpenCode continues using the existing session context.
12. The user approves the final changes.

The workflow should minimize unnecessary source-code transfer and context duplication between Claude.ai and OpenCode.

## 10. Testing Requirements

Add appropriate unit, integration, and end-to-end tests.

Cover:

- OpenCode connection management.
- MCP tool registration.
- Session creation and reuse.
- Task submission and execution.
- Asynchronous status retrieval.
- Task cancellation.
- Context management.
- Token usage reporting.
- Permission handling.
- Unauthorized access attempts.
- WebSocket reconnection.
- Task recovery.
- Backward compatibility with existing file tools.

Use mocked OpenCode responses where appropriate.

Provide an end-to-end validation procedure using the actual local OpenCode installation and the self-hosted MCP relay.

## 11. Deliverables

- Updated LocalWriteAgent-MCP source code.
- OpenCode integration module.
- Updated MCP tool definitions and routing.
- Configuration examples.
- Automated tests.
- Architecture documentation.
- Installation and setup instructions.
- Security documentation.
- Troubleshooting guide.
- Example Claude.ai orchestration prompts.
- List of unsupported or partially supported capabilities.

## 12. Implementation Instructions for Codex

Before making changes:

1. Inspect the existing repository architecture and implementation.
2. Identify the current MCP tool registration, WebSocket protocol, authentication, and permission mechanisms.
3. Inspect the installed OpenCode version and official SDK documentation.
4. Identify which requirements are natively supported by OpenCode.
5. Identify security risks and compatibility limitations.
6. Produce an implementation plan and acceptance checklist.

After the plan is approved:

1. Implement the integration incrementally.
2. Reuse existing components wherever possible.
3. Avoid unnecessary architectural changes and dependencies.
4. Maintain backward compatibility.
5. Run relevant tests after each implementation phase.
6. Review the final implementation against every requirement.
7. Document any deviations, limitations, and unresolved issues.

Do not invent OpenCode SDK APIs or assume unsupported functionality exists.

The final implementation should be maintainable, secure, extensible, and suitable for self-hosted usage.
