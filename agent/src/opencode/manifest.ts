import { canonicalJsonStringify, type McpToolDefinition } from '../security/toolManifest.js';

const session_key = { type: 'string', description: '10-character session key from local agent' };
const cursor = { type: 'string', description: 'Cursor returned by the previous discovery call' };
const scope = { session_key, cursor };
const opencode_token = { type: 'string', description: 'Separate local OpenCode connector token' };
const session_id = { type: 'string', description: 'OpenCode session ID' };
const sessionAuth = { session_key, opencode_token };

function sessionTool(name: string, description: string, fields: NonNullable<McpToolDefinition['inputSchema']['properties']>,
  required: string[] = []): McpToolDefinition {
  return {
    name, description,
    inputSchema: { type: 'object', properties: { ...sessionAuth, ...fields }, required: [...Object.keys(sessionAuth), ...required] },
  };
}

const tools: McpToolDefinition[] = [
  {
    name: 'opencode_health',
    description: 'Check the local OpenCode installation and server status.',
    inputSchema: { type: 'object', properties: { session_key }, required: ['session_key'] },
  },
  {
    name: 'opencode_list_agents',
    description: 'List discoverable agents from the local OpenCode server.',
    inputSchema: { type: 'object', properties: scope, required: ['session_key'] },
  },
  {
    name: 'opencode_list_models',
    description: 'List enabled chat models from the local OpenCode server.',
    inputSchema: { type: 'object', properties: scope, required: ['session_key'] },
  },
  sessionTool('opencode_create_session', 'Create an OpenCode session bound to an approved directory.', {
    working_dir: { type: 'string', description: 'Absolute local workspace path' },
    title: { type: 'string' }, agent: { type: 'string' }, provider: { type: 'string' }, model: { type: 'string' },
  }, ['working_dir']),
  sessionTool('opencode_list_sessions', 'List sessions owned by the current local connection.', {
    status: { type: 'string', enum: ['active', 'closed', 'all'] }, cursor,
  }),
  sessionTool('opencode_get_session', 'Get metadata and usage for an owned session.', { session_id }, ['session_id']),
  sessionTool('opencode_close_session', 'Archive or explicitly delete an owned OpenCode session.', {
    session_id, mode: { type: 'string', enum: ['archive', 'delete'] },
  }, ['session_id']),
  sessionTool('opencode_run_task', 'Queue a task in an isolated Docker workspace.', {
    session_id, description: { type: 'string' }, plan: { type: 'string' },
    acceptance_criteria: { type: 'array', items: { type: 'string' } },
    constraints: { type: 'array', items: { type: 'string' } },
    agent: { type: 'string' }, provider: { type: 'string' }, model: { type: 'string' },
    idempotency_key: { type: 'string' },
    budget: { type: 'object', properties: { max_tokens: { type: 'integer' }, max_cost_usd: { type: 'number' } } },
  }, ['session_id', 'description']),
  sessionTool('opencode_get_status', 'Check an owned task status.', { task_id: { type: 'string' } }, ['task_id']),
  sessionTool('opencode_get_progress', 'Read incremental progress for an owned task.', {
    task_id: { type: 'string' }, since_seq: { type: 'integer' }, limit: { type: 'integer' },
  }, ['task_id']),
  sessionTool('opencode_abort_task', 'Request cancellation of an owned task.', { task_id: { type: 'string' } }, ['task_id']),
  sessionTool('opencode_get_result', 'Read the summary of a finished owned task.', { task_id: { type: 'string' } }, ['task_id']),
  sessionTool('opencode_get_logs', 'Read redacted test output for an owned task.', { task_id: { type: 'string' }, cursor }, ['task_id']),
  sessionTool('opencode_get_diff', 'Read the isolated diff for an owned task or session.', { session_id, task_id: { type: 'string' }, cursor }),
  sessionTool('opencode_get_usage', 'Read token usage for an owned session or task.', { session_id, task_id: { type: 'string' } }),
  sessionTool('opencode_retry_task', 'Queue a new attempt for a failed or cancelled task.', {
    task_id: { type: 'string' }, extra_instructions: { type: 'string' }, allow_partial_changes: { type: 'boolean' },
  }, ['task_id']),
  sessionTool('opencode_compact_context', 'Request native compaction for an idle Docker session.', { session_id }, ['session_id']),
];

export function verifyOpenCodeManifest(value: unknown): boolean {
  return Array.isArray(value) && canonicalJsonStringify(value) === canonicalJsonStringify(tools);
}

const testsTool = sessionTool('opencode_run_tests', 'Queue locally configured checks in an offline Docker copy without using a model.',
  { session_id }, ['session_id']);

export function verifyOpenCodeTestsManifest(value: unknown): boolean {
  return canonicalJsonStringify(value) === canonicalJsonStringify(testsTool);
}
