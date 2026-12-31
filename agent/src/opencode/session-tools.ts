import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type { ToolResult } from '../types.js';
import { OpenCodeV2Backend } from './backend/v2.js';
import type { ModelInfo, TaskBudget, TokenUsage } from './backend/types.js';
import type { OpenCodeConfig } from './config.js';
import type { OpenCodeServerManager } from './server-manager.js';
import { SessionStore, type OwnedSession } from './session-store.js';
import { DockerWorker } from './docker-worker.js';
import { promptQueue } from '../prompt/interactive.js';
import { TaskProblem, TaskRunner, type RecoveryDecision, type RecoveryRequest } from './task-runner.js';
import { redactOpenCode } from './redact.js';
import { checkoutPatch, checkpointCheckout } from './review.js';
import { openCodeError, openCodeJson } from './tools.js';
import { DirectoryNotAllowed, resolveWorkspace } from './workspace-guard.js';

type SessionTool = 'opencode_create_session' | 'opencode_list_sessions' | 'opencode_get_session' | 'opencode_close_session' |
  'opencode_get_diff' | 'opencode_compact_context' | 'opencode_get_usage' | 'opencode_run_tests';
type TaskTool = 'opencode_run_task' | 'opencode_get_status' | 'opencode_get_progress' | 'opencode_abort_task' |
  'opencode_get_result' | 'opencode_get_logs' | 'opencode_retry_task';
type Approve = (directory: string, effect?: string) => Promise<boolean>;
const denied = () => openCodeError('OPENCODE_PERMISSION_DENIED', 'Local approval was not granted.');
type Input = Record<string, unknown>;

const hash = (value: string) => createHash('sha256').update(value).digest();
const notFound = () => openCodeError('SESSION_NOT_FOUND', 'OpenCode session not found.');
const workerAgent = (name: unknown) => name === 'general' ? 'lwa-general' : name === 'review' ? 'lwa-review' : name;

function isNativeNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null &&
    '_tag' in error && error._tag === 'SessionNotFoundError';
}

export class OpenCodeSessionTools {
  private readonly store: SessionStore;
  private expectedToken?: Buffer;
  private readonly closing = new Map<string, Promise<ToolResult>>();
  private readonly tasks: TaskRunner;

  constructor(private readonly config: OpenCodeConfig, private readonly server: OpenCodeServerManager,
    relayKey: string, token = process.env.LOCALWRITEAGENT_OPENCODE_TOKEN) {
    this.store = new SessionStore(config.dataDir, relayKey, config.persistSessions);
    this.tasks = new TaskRunner(config, relayKey, async (sessionId, directory) => {
      const record = await this.taskSession(sessionId, directory);
      if (record.execution === 'docker') {
        if (!this.config.dockerTasks) throw new TaskProblem('OPENCODE_DISABLED');
        const worker = new DockerWorker(this.config.dataDir, record.sessionId);
        const endpoint = await worker.start(record.workingDir);
        const test = this.config.dockerTest;
        return {
          backend: new OpenCodeV2Backend(endpoint.url, endpoint.password), stop: () => worker.stop(),
          checkpoint: async (taskId: string, recover: boolean) => {
            const checkout = await worker.checkout(record.workingDir);
            return await checkpointCheckout(checkout, taskId, recover);
          },
          ...(test ? { test: (signal: AbortSignal) => worker.test(record.workingDir, test, signal) } : {}),
        };
      }
      const backend = await this.backend(record);
      if (!backend) throw new TaskProblem('OPENCODE_UNAVAILABLE');
      return { backend, stop: async () => {} };
    }, (request, signal) => this.approveRecovery(request, signal));
    if (token && /^[A-Za-z0-9_-]{43,128}$/.test(token)) this.expectedToken = hash(token);
    if (this.expectedToken) {
      void this.tasks.resume().catch(() => console.error('Could not load persisted OpenCode tasks.'));
    }
  }

  public rotateToken(newToken: string): void {
    if (!/^[A-Za-z0-9_-]{43,128}$/.test(newToken)) {
      throw new Error('OpenCode token must be 43-128 URL-safe characters.');
    }
    this.expectedToken = hash(newToken);
  }

  private async taskSession(sessionId: string, directory: string) {
    const record = await this.store.get(sessionId);
    if (!record || record.status !== 'active' || record.workingDir !== directory || this.closing.has(sessionId)) {
      throw new TaskProblem('SESSION_NOT_FOUND');
    }
    if (record.execution === 'docker' && !this.config.dockerTasks) {
      throw new TaskProblem('OPENCODE_DISABLED');
    }
    await this.checkBoundDirectory(directory);
    return record;
  }

  private async approveRecovery(task: RecoveryRequest, signal: AbortSignal): Promise<RecoveryDecision> {
    if (!this.expectedToken || !this.config.enabled || this.config.approvalPolicy !== 'interactive' ||
        (task.kind !== undefined && (task.kind !== 'verification' || !this.config.dockerTest)) ||
        !process.stdin.isTTY || !process.stdout.isTTY) return 'defer';
    const session = await this.taskSession(task.session_id, task.directory);
    if (signal.aborted) return 'defer';
    const operation = task.kind === 'verification' ? 'resume verification' :
      task.recoveryPhase === 'RUNNING' ? 'reconcile the existing turn' : 'submit the pending turn';
    // Keep the workspace identifiable even when the listener starts inside it.
    const { HOME, PWD, OLDPWD, INIT_CWD, ...env } = process.env;
    const scope = JSON.stringify(redactOpenCode(task.directory, env));
    const effect = session.execution === 'docker' ? 'This may start Docker and run checks.' : 'This runs OpenCode directly in this workspace.';
    const question = `Allow OpenCode to ${operation} for ${task.task_id} in ${scope}? ${effect} [y]es / [n]o / [a]lways for this workspace this session: `;
    const id = randomUUID();
    const cancel = () => promptQueue.cancel(id);
    signal.addEventListener('abort', cancel, { once: true });
    const timeout = setTimeout(cancel, this.config.approvalTimeoutSec * 1000);
    try {
      const answer = await promptQueue.ask(question, id);
      if (/^(n|no)$/i.test(answer)) return 'deny';
      if (!/^(y|yes)$/i.test(answer) || signal.aborted) return 'defer';
      await this.taskSession(task.session_id, task.directory);
      return 'approve';
    } catch {
      return 'defer';
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', cancel);
    }
  }

  async activeTasks(): Promise<number> {
    return this.expectedToken ? await this.tasks.activeCount() : 0;
  }

  async handle(name: SessionTool | TaskTool, args: Input, approve: Approve) {
    if (!this.expectedToken || typeof args.opencode_token !== 'string' || args.opencode_token.length > 128 ||
        !timingSafeEqual(this.expectedToken, hash(args.opencode_token))) {
      return openCodeError('OPENCODE_UNAUTHORIZED', 'A valid local OpenCode connector token is required.');
    }
    try {
      switch (name) {
        case 'opencode_run_task':
          return await this.submit(args, approve);
        case 'opencode_get_status':
          return openCodeJson(await this.tasks.status(args.task_id));
        case 'opencode_get_result':
          return openCodeJson(await this.tasks.result(args.task_id));
        case 'opencode_retry_task':
          return await this.retry(args, approve);
        case 'opencode_get_usage':
          return await this.usage(args, approve);
        case 'opencode_get_diff':
          if (args.task_id !== undefined) {
            const cursor = args.cursor ?? '0';
            if (typeof cursor !== 'string' || !/^(0|[1-9]\d{0,8})$/.test(cursor)) {
              return openCodeError('INVALID_STATE', 'Invalid diff cursor.');
            }
            return openCodeJson(await this.tasks.diff(args.task_id, Number(cursor)));
          }
          break;
        case 'opencode_get_logs': {
          const cursor = args.cursor ?? '0';
          if (typeof cursor !== 'string' || !/^(0|[1-9]\d{0,8})$/.test(cursor)) {
            return openCodeError('INVALID_STATE', 'Invalid test output cursor.');
          }
          return openCodeJson(await this.tasks.logs(args.task_id, Number(cursor)));
        }
        case 'opencode_get_progress': {
          const since = args.since_seq ?? 0;
          const limit = args.limit ?? 20;
          if (typeof since !== 'number' || !Number.isSafeInteger(since) || since < 0 ||
              typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
            return openCodeError('INVALID_STATE', 'Invalid progress cursor or page limit.');
          }
          return openCodeJson(await this.tasks.progress(args.task_id, since, limit));
        }
        case 'opencode_abort_task':
          return openCodeJson(await this.tasks.abort(args.task_id));
      }
      if (name === 'opencode_list_sessions') return await this.list(args);
      if (name === 'opencode_create_session') return await this.create(args, approve);
      const record = await this.store.get(args.session_id);
      if (!record) return notFound();
      if (name === 'opencode_run_tests') {
        if (record.status === 'closed') return openCodeError('SESSION_CLOSED', 'OpenCode session is closed.');
        if (record.execution !== 'docker' || !this.config.dockerTasks || !this.config.dockerTest) {
          return openCodeError('TEST_EXECUTION_UNAVAILABLE', 'Configure local Docker checks for this workspace first.');
        }
        if (Object.keys(args).some((key) => !['session_key', 'opencode_token', 'session_id'].includes(key))) {
          return openCodeError('INVALID_STATE', 'Only the owned session is accepted; checks are configured locally.');
        }
        if (this.closing.has(record.sessionId)) return openCodeError('SESSION_BUSY', 'The session is being closed.');
        await this.tasks.checkSubmission(record);
        if (!await this.approveBoundDirectory(record.workingDir, approve)) return denied();
        return openCodeJson(await this.tasks.submitVerification(record));
      }
      if (name === 'opencode_get_diff') return await this.diff(record, args.cursor);
      if (name === 'opencode_compact_context') {
        if (record.status === 'closed') return openCodeError('SESSION_CLOSED', 'OpenCode session is closed.');
        if (record.execution !== 'docker' || !this.config.dockerTasks) {
          return openCodeError('INVALID_STATE', 'Compaction is available for Docker sessions only.');
        }
        if (await this.tasks.sessionBusy(record.sessionId)) return openCodeError('SESSION_BUSY', 'The session has an active task.');
        if (!await this.approveBoundDirectory(record.workingDir, approve)) return denied();
        const backend = await this.backend(record);
        if (!backend) return openCodeError('OPENCODE_UNAVAILABLE', 'The session worker is unavailable.', true);
        return await backend.compactSession(record.sessionId) ? openCodeJson({ requested: true }) :
          openCodeError('SESSION_BUSY', 'The session has an active execution.');
      }
      if (name === 'opencode_close_session') {
        const mode = args.mode ?? 'archive';
        if (mode !== 'archive' && mode !== 'delete') return openCodeError('INVALID_STATE', 'Invalid close mode.');
        if (record.status === 'closed') return openCodeJson({ closed: true });
        if (await this.tasks.sessionBusy(record.sessionId)) return openCodeError('SESSION_BUSY', 'The session has an active task.');
        const effect = mode === 'delete' ? 'Delete this OpenCode session.' : 'Archive this OpenCode session.';
        if (!await this.approveBoundDirectory(record.workingDir, approve, effect)) return denied();
        return await this.close(record.sessionId, record.workingDir, mode);
      }

      const current = await this.sessionUsage(record, approve);
      if (current === false) return denied();
      const usage: TokenUsage = current ?? {
        input: null, output: null, reasoning: null, cache_read: null, cache_write: null, total: null,
        cost_usd: null, cost_source: 'unavailable', provider: record.model?.provider ?? null,
        model: record.model?.model ?? null,
      };
      return openCodeJson({
        session_id: record.sessionId, working_dir: record.workingDir, agent: record.agent,
        model: usage.provider && usage.model
          ? { provider: usage.provider, model: usage.model }
          : record.model,
        tasks: [], usage, context: null,
      });
    } catch (error) {
      if (error instanceof DirectoryNotAllowed || error instanceof TaskProblem) return openCodeError(error.code, error.message);
      if (isNativeNotFound(error)) return notFound();
      return openCodeError('OPENCODE_UNAVAILABLE', 'Unable to access local OpenCode sessions.', true);
    }
  }

  private async diff(record: OwnedSession, cursor: unknown = '0') {
    if (record.execution !== 'docker') return openCodeError('INVALID_STATE', 'This session has no isolated checkout.');
    if (typeof cursor !== 'string' || !/^(0|[1-9]\d{0,8})$/.test(cursor)) {
      return openCodeError('INVALID_STATE', 'Invalid diff cursor.');
    }
    await this.checkBoundDirectory(record.workingDir);
    if (await this.tasks.sessionBusy(record.sessionId)) return openCodeError('SESSION_BUSY', 'The session has an active task.');
    const checkout = await new DockerWorker(this.config.dataDir, record.sessionId).checkout(record.workingDir);
    const patch = redactOpenCode(await checkoutPatch(checkout));
    const offset = Number(cursor);
    const end = offset + this.config.maxOutputChars;
    return openCodeJson({
      diff_text: patch.slice(offset, end), diff_source: 'staged_checkout',
      next_cursor: end < patch.length ? String(end) : null, truncated: end < patch.length,
    });
  }

  private async sessionUsage(record: OwnedSession, approve: Approve): Promise<TokenUsage | null | false> {
    if (record.status === 'closed') return null;
    if (!await this.approveBoundDirectory(record.workingDir, approve)) return false;
    const backend = await this.backend(record);
    return backend ? backend.sessionUsage(record.sessionId) : null;
  }

  private async usage(args: Input, approve: Approve) {
    const task = args.task_id === undefined ? null : await this.tasks.usage(args.task_id);
    const record = await this.store.get(task?.sessionId ?? args.session_id);
    if (!record) return notFound();
    const session = await this.sessionUsage(record, approve);
    if (session === false) return denied();
    return openCodeJson({ ...(task ? { task: task.usage } : {}), session, notes: ['context usage unsupported'] });
  }

  private async retry(args: Input, approve: Approve) {
    const previous = await this.tasks.retryInput(args.task_id);
    const record = await this.store.get(previous.sessionId);
    if (!record) return notFound();
    if (record.status === 'closed') return openCodeError('SESSION_CLOSED', 'OpenCode session is closed.');
    if (record.execution === 'docker' && !this.config.dockerTasks) {
      return openCodeError('OPENCODE_DISABLED', 'Docker task execution is disabled.');
    }
    if (this.closing.has(record.sessionId) || await this.tasks.sessionBusy(record.sessionId)) {
      return openCodeError('SESSION_BUSY', 'The session has an active operation.');
    }
    const extra = args.extra_instructions;
    if (extra !== undefined && (typeof extra !== 'string' || extra.length > 4000)) {
      return openCodeError('INVALID_STATE', 'Invalid retry instructions.');
    }
    await this.checkBoundDirectory(record.workingDir);
    if (record.execution === 'docker') {
      const checkout = await new DockerWorker(this.config.dataDir, record.sessionId).checkout(record.workingDir);
      if (args.allow_partial_changes !== true && await checkoutPatch(checkout)) {
        return openCodeError('INVALID_STATE', 'Staged changes are present. Review them before allowing a retry.');
      }
    }
    const prompt = extra ? `${previous.prompt}\n\n## Retry instructions\n${redactOpenCode(extra)}` : previous.prompt;
    await this.tasks.checkSubmission(record);
    if (record.execution === 'docker') {
      if (!await approve(record.workingDir)) return denied();
    } else if (!await approve(record.workingDir, 'This runs OpenCode directly in your local workspace.')) {
      return denied();
    }
    const task = await this.tasks.submit(record, prompt, previous.agent, previous.model, undefined, previous.budget,
      previous.taskId, previous.criteria);
    return openCodeJson({ ...task, retry_of: previous.taskId });
  }

  private async submit(args: Input, approve: Approve) {
    const record = await this.store.get(args.session_id);
    if (!record) return notFound();
    if (record.status === 'closed') return openCodeError('SESSION_CLOSED', 'OpenCode session is closed.');
    if (record.execution === 'docker' && !this.config.dockerTasks) {
      return openCodeError('OPENCODE_DISABLED', 'Docker task execution is disabled.');
    }
    if (this.closing.has(record.sessionId)) return openCodeError('SESSION_BUSY', 'The session is being closed.');
    await this.checkBoundDirectory(record.workingDir);
    const isDocker = record.execution === 'docker';
    const { description, plan, acceptance_criteria: criteria, constraints, idempotency_key: key } = args;
    const requestedAgent = args.agent ?? record.agent;
    const agent = isDocker ? workerAgent(requestedAgent) : requestedAgent;
    const provider = args.provider ?? record.model?.provider ?? null;
    const modelId = args.model ?? record.model?.model ?? null;
    if (typeof description !== 'string' || !description.trim() || description.length > 12000 ||
        (plan !== undefined && (typeof plan !== 'string' || plan.length > 16000)) ||
        (key !== undefined && (typeof key !== 'string' || !key.trim() || key.length > 128)) ||
        !this.promptList(criteria) || !this.promptList(constraints) ||
        typeof agent !== 'string' || !agent.trim() || agent.length > 120 ||
        (isDocker && agent !== 'build' && agent !== 'plan' && agent !== 'lwa-review' && agent !== 'lwa-general') ||
        !((provider === null && modelId === null) ||
          (typeof provider === 'string' && provider.length > 0 && provider.length < 150 &&
            typeof modelId === 'string' && modelId.length > 0 && modelId.length < 150))) {
      return openCodeError('INVALID_STATE', 'Invalid task input or unsupported agent.');
    }
    const workspaceConstraint = isDocker
      ? 'Work only in /workspace. Do not access secrets or publish changes. Shell is disabled in this worker. Configured checks run separately from your turn.'
      : `Work only in ${record.workingDir}. Do not access secrets or publish changes.`;
    const sections = [
      `## Task\n${description}`,
      `## Implementation plan\n${plan ?? 'none'}`,
      `## Acceptance criteria\n${criteria?.map((item) => `- ${item}`).join('\n') ?? 'none'}`,
      `## Constraints\n${workspaceConstraint}\n${constraints?.map((item) => `- ${item}`).join('\n') ?? ''}`,
      '## Final response\nEnd with a single <final_report> block containing JSON with summary, acceptance_criteria (criterion, status, evidence), warnings, blockers, and next_actions. Status is met, not_met, or unknown. Report only what you actually verified.',
    ];
    const budget = this.budget(args.budget);
    await this.tasks.checkSubmission(record, key);
    const model = typeof provider === 'string' && typeof modelId === 'string' ? { provider, model: modelId } : null;
    if (isDocker) {
      if (!await approve(record.workingDir)) return denied();
    } else if (!await approve(record.workingDir, 'This runs OpenCode directly in your local workspace.')) {
      return denied();
    }
    return openCodeJson(await this.tasks.submit(record, redactOpenCode(sections.join('\n\n')), agent, model, key,
      budget, undefined, criteria?.map((item) => redactOpenCode(item))));
  }

  private budget(value: unknown): TaskBudget {
    const defaults = this.config.budget;
    if (value !== undefined && (value === null || typeof value !== 'object' || Array.isArray(value))) {
      throw new TaskProblem('INVALID_STATE');
    }
    const budget = value as { max_tokens?: unknown; max_cost_usd?: unknown } | undefined;
    const tokens = budget?.max_tokens ?? defaults.maxTokensPerTask;
    const cost = budget?.max_cost_usd ?? defaults.maxCostUsdPerTask;
    if ((tokens !== null && (typeof tokens !== 'number' || !Number.isSafeInteger(tokens) || tokens < 0)) ||
        (cost !== null && (typeof cost !== 'number' || !Number.isFinite(cost) || cost < 0))) {
      throw new TaskProblem('INVALID_STATE');
    }
    return {
      maxTokens: defaults.maxTokensPerTask === null || tokens === null ? tokens : Math.min(defaults.maxTokensPerTask, tokens),
      maxCost: defaults.maxCostUsdPerTask === null || cost === null ? cost : Math.min(defaults.maxCostUsdPerTask, cost),
    };
  }

  private promptList(value: unknown): value is string[] | undefined {
    return value === undefined ||
      (Array.isArray(value) && value.length <= 50 && value.every((item) => typeof item === 'string' && item.length <= 1000));
  }

  private async backend(record?: OwnedSession): Promise<OpenCodeV2Backend | null> {
    if (record?.execution === 'docker') {
      if (!this.config.dockerTasks) return null;
      const worker = new DockerWorker(this.config.dataDir, record.sessionId);
      const endpoint = await worker.start(record.workingDir);
      return new OpenCodeV2Backend(endpoint.url, endpoint.password);
    }
    const connection = await this.server.ownedConnection();
    return connection?.projectConfigDisabled ? new OpenCodeV2Backend(connection.url, connection.password) : null;
  }

  private async create(args: Input, approve: Approve) {
    const directory = await resolveWorkspace(args.working_dir, this.config.allowedDirectories);
    const title = args.title;
    const requested = args.agent ?? this.config.defaultAgent;
    const agent = this.config.dockerTasks ? workerAgent(requested) : requested;
    const provider = args.provider ?? this.config.defaultProvider;
    const modelId = args.model ?? this.config.defaultModel;
    if ((title !== undefined && (typeof title !== 'string' || title.length > 160)) ||
        typeof agent !== 'string' || agent.length > 120 ||
        !((provider === null && modelId === null) ||
          (typeof provider === 'string' && provider.length > 0 && typeof modelId === 'string' && modelId.length > 0))) {
      return openCodeError('INVALID_STATE', 'Invalid session title, agent, or provider/model pair.');
    }
    if (!await approve(directory)) return denied();
    const sessionId = this.config.dockerTasks ? `ses_${randomUUID().replaceAll('-', '')}` : undefined;
    const worker = sessionId ? new DockerWorker(this.config.dataDir, sessionId) : undefined;
    let saved = false;
    try {
      const endpoint = worker ? await worker.start(directory) : undefined;
      const backend = endpoint ? new OpenCodeV2Backend(endpoint.url, endpoint.password) : await this.backend();
      if (!backend) return openCodeError('OPENCODE_UNAVAILABLE', 'Sessions require a managed OpenCode v2.4.5 server.', true);
      const agents = await backend.listAgents();
      if (!agents.some((entry) => entry.id === agent && entry.mode !== 'subagent')) {
        return openCodeError('AGENT_NOT_FOUND', 'No selectable primary OpenCode agent with that ID.');
      }
      const model: ModelInfo | null = typeof provider === 'string' && typeof modelId === 'string'
        ? { provider, model: modelId } : null;
      if (model) {
        const available = await backend.listModels();
        if (!available.models.some((entry) => entry.provider === model.provider && entry.model === model.model)) {
          return openCodeError('MODEL_NOT_FOUND', 'No enabled OpenCode model with that provider and ID.');
        }
      }
      await this.checkBoundDirectory(directory);
      const id = await backend.createSession(endpoint?.directory ?? directory, { sessionId, title, agent, model });
      try {
        await this.store.save({
          sessionId: id, workingDir: directory, title: title ?? null, createdAt: Date.now(), agent, model, status: 'active',
          ...(worker ? { execution: 'docker' } : {}),
        });
      } catch (error) {
        await backend.closeSession(id, 'archive').catch(() => {});
        throw error;
      }
      saved = true;
      return openCodeJson({ session_id: id, working_dir: directory, agent, model });
    } finally {
      if (!saved) await worker?.stop().catch(() => {});
    }
  }

  private async list(args: Input) {
    const status = args.status ?? 'active';
    const cursor = args.cursor ?? '0';
    if ((status !== 'active' && status !== 'closed' && status !== 'all') ||
        typeof cursor !== 'string' || !/^(0|[1-9]\d{0,8})$/.test(cursor)) {
      return openCodeError('INVALID_STATE', 'Invalid session filter or cursor.');
    }
    const offset = Number(cursor);
    const sessions = (await this.store.list())
      .filter((record) => status === 'all' || record.status === status)
      .sort((a, b) => b.createdAt - a.createdAt || a.sessionId.localeCompare(b.sessionId));
    return openCodeJson({
      sessions: sessions.slice(offset, offset + 20).map((record) => ({
        session_id: record.sessionId, title: record.title, working_dir: record.workingDir,
        created_at: new Date(record.createdAt).toISOString(), last_task_status: null,
      })),
      next_cursor: offset + 20 < sessions.length ? String(offset + 20) : null,
    });
  }

  private async approveBoundDirectory(directory: string, approve: Approve, effect?: string): Promise<boolean> {
    await this.checkBoundDirectory(directory);
    return approve(directory, effect);
  }

  private async checkBoundDirectory(directory: string): Promise<void> {
    if (await resolveWorkspace(directory, this.config.allowedDirectories) !== directory) throw new DirectoryNotAllowed();
  }

  private close(sessionId: string, directory: string, mode: 'archive' | 'delete'): Promise<ToolResult> {
    const current = this.closing.get(sessionId);
    if (current) return current;
    const operation = this.finishClose(sessionId, directory, mode).finally(() => this.closing.delete(sessionId));
    this.closing.set(sessionId, operation);
    return operation;
  }

  private async finishClose(sessionId: string, directory: string, mode: 'archive' | 'delete') {
    const record = await this.store.get(sessionId);
    if (!record) return notFound();
    if (record.status === 'closed') return openCodeJson({ closed: true });
    if (await this.tasks.sessionBusy(sessionId)) return openCodeError('SESSION_BUSY', 'The session has an active task.');
    await this.checkBoundDirectory(directory);
    const backend = await this.backend(record);
    if (!backend) return openCodeError('OPENCODE_UNAVAILABLE', 'Sessions require a managed OpenCode v2.4.5 server.', true);
    try {
      if (!await backend.closeSession(sessionId, mode)) return openCodeError('SESSION_BUSY', 'The session is running.');
    } catch (error) {
      if (!isNativeNotFound(error)) throw error;
    }
    if (record.execution === 'docker') await new DockerWorker(this.config.dataDir, record.sessionId).stop();
    await this.store.save({ ...record, status: 'closed' });
    return openCodeJson({ closed: true });
  }
}
