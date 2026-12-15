import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { exceedsBudget, type ModelInfo, type TaskBackend, type TaskBudget, type TaskTurn, type TokenUsage } from './backend/types.js';
import type { OpenCodeConfig } from './config.js';
import type { DockerTestResult } from './docker-worker.js';
import type { checkpointCheckout, TaskChanges } from './review.js';
import { taskReport, type TaskReport } from './result-builder.js';
import { redactOpenCode } from './redact.js';
import type { OwnedSession } from './session-store.js';

type State = 'PENDING' | 'RUNNING' | 'WAITING_FOR_APPROVAL' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
type Progress = { seq: number; at: number; type: string; text: string };

interface TaskRecord {
  kind?: 'verification';
  recoveryPhase?: 'PENDING' | 'RUNNING';
  task_id: string;
  session_id: string;
  directory: string;
  messageId: string;
  status: State;
  prompt: string;
  agent: string;
  model: ModelInfo | null;
  idempotencyKey?: string;
  created: number;
  updated: number;
  finished?: number;
  error?: string;
  summary?: string;
  report?: TaskReport;
  criteria?: string[];
  tests?: DockerTestResult;
  testStarted?: boolean;
  usage?: TokenUsage;
  sessionUsage?: TokenUsage;
  budget?: TaskBudget;
  retry_of?: string;
  files?: TaskChanges['files'];
  progress: Progress[];
  history: { state: State; at: number }[];
}

const terminal = (task: TaskRecord) => ['COMPLETED', 'FAILED', 'CANCELLED'].includes(task.status);

export class TaskProblem extends Error {
  constructor(readonly code: string) { super(code); }
}

export type RecoveryDecision = 'approve' | 'deny' | 'defer';
const canRecover = (task: TaskRecord) => task.recoveryPhase === 'PENDING' || task.recoveryPhase === 'RUNNING';

export type RecoveryRequest = Pick<TaskRecord, 'session_id' | 'directory' | 'task_id' | 'kind' | 'recoveryPhase'>;

export class TaskRunner {
  private readonly approvals = new Map<string, AbortController>();
  private readonly approved = new Set<string>();
  private readonly directory: string;
  private readonly records = new Map<string, TaskRecord>();
  private readonly running = new Map<string, AbortController>();
  private queue: Promise<unknown> = Promise.resolve();
  private loaded = false;

  constructor(private readonly config: OpenCodeConfig, ownerKey: string,
    private readonly connect: (sessionId: string, directory: string) => Promise<{
      backend: TaskBackend;
      stop: () => Promise<void>;
      test?: (signal: AbortSignal) => Promise<DockerTestResult>;
      checkpoint?: (taskId: string, recover: boolean) => ReturnType<typeof checkpointCheckout>;
    }>,
    private readonly approveRecovery?: (request: RecoveryRequest, signal: AbortSignal) => Promise<RecoveryDecision>) {
    const owner = createHash('sha256').update(ownerKey.toUpperCase()).digest('hex');
    this.directory = path.join(config.dataDir, 'tasks', owner);
  }

  async resume(): Promise<void> {
    await this.exclusive(() => this.load());
  }

  async activeCount(): Promise<number> {
    return await this.exclusive(async () => {
      await this.load();
      return [...this.records.values()].filter((task) => !terminal(task)).length;
    });
  }

  async submit(session: OwnedSession, prompt: string, agent: string, model: ModelInfo | null,
    idempotencyKey?: string, budget?: TaskBudget, retry_of?: string, criteria?: string[]) {
    return await this.enqueue(session, { prompt, agent, model, idempotencyKey, budget, retry_of, criteria });
  }

  async submitVerification(session: OwnedSession) {
    return await this.enqueue(session, { kind: 'verification', prompt: '', agent: session.agent, model: null });
  }

  async checkSubmission(session: OwnedSession, idempotencyKey?: string): Promise<void> {
    await this.exclusive(async () => {
      await this.load();
      this.checkAvailability(session, idempotencyKey);
    });
  }

  private checkAvailability(session: OwnedSession, idempotencyKey?: string) {
    if (idempotencyKey) {
      const prior = [...this.records.values()].find((task) =>
        task.idempotencyKey === idempotencyKey && Date.now() - task.created < 86_400_000);
      if (prior) return { task_id: prior.task_id, status: prior.status };
    }
    const live = [...this.records.values()].filter((task) => !terminal(task));
    if (live.some((task) => task.session_id === session.sessionId)) throw new TaskProblem('SESSION_BUSY');
    if (!this.config.queueWhenBusy &&
        (live.length >= this.config.maxConcurrentTasks || live.some((task) => task.directory === session.workingDir))) {
      throw new TaskProblem('DIRECTORY_BUSY');
    }
    return undefined;
  }

  private async enqueue(session: OwnedSession, input: Pick<TaskRecord,
    'kind' | 'prompt' | 'agent' | 'model' | 'idempotencyKey' | 'budget' | 'retry_of' | 'criteria'>) {
    return await this.exclusive(async () => {
      await this.load();
      const prior = this.checkAvailability(session, input.idempotencyKey);
      if (prior) return prior;
      const id = randomUUID().replaceAll('-', '');
      const now = Date.now();
      const task: TaskRecord = {
        ...input,
        task_id: `t_${id}`, session_id: session.sessionId, directory: session.workingDir,
        status: 'PENDING', messageId: `msg_${id}`,
        created: now, updated: now, progress: [], history: [{ state: 'PENDING', at: now }],
      };
      await this.save(task);
      this.records.set(task.task_id, task);
      this.kick();
      return { task_id: task.task_id, status: task.status };
    });
  }

  async sessionBusy(sessionId: string): Promise<boolean> {
    return await this.exclusive(async () => {
      await this.load();
      return [...this.records.values()].some((task) => task.session_id === sessionId && !terminal(task));
    });
  }

  async status(id: unknown) {
    return await this.exclusive(async () => {
      const task = await this.get(id);
      const pending_approvals = [];
      if (task.status === 'WAITING_FOR_APPROVAL' && !this.approved.has(task.task_id)) {
        pending_approvals.push(canRecover(task)
          ? 'Approve locally or restart the listener in an interactive terminal to retry approval.'
          : 'Recovery phase unknown. Cancel this task and manually inspect the workspace before submitting a new request.');
      }
      return {
        task_id: task.task_id, status: task.status, pending_approvals,
        elapsed_sec: Math.floor(((task.finished ?? Date.now()) - task.created) / 1000),
        last_activity: new Date(task.updated).toISOString(),
        ...(task.error ? { error: { code: task.error, message: task.error, retryable: task.status === 'FAILED' } } : {}),
      };
    });
  }

  async progress(id: unknown, since: number, limit: number) {
    return await this.exclusive(async () => {
      const task = await this.get(id);
      const remaining = task.progress.filter((item) => item.seq > since);
      const items = remaining.slice(0, limit).map((item) => ({ ...item, at: new Date(item.at).toISOString() }));
      const first = task.progress[0]?.seq ?? 0;
      return { items, next_seq: items.at(-1)?.seq ?? since, truncated: remaining.length > limit || first > since + 1 };
    });
  }

  async result(id: unknown) {
    return await this.exclusive(async () => {
      const task = await this.get(id);
      if (!terminal(task)) throw new TaskProblem('INVALID_STATE');
      const verification = task.kind === 'verification';
      const report = verification
        ? { summary: task.status === 'COMPLETED' ? 'Configured checks passed.' : 'Configured checks did not pass.',
          acceptance_criteria: [], warnings: [], blockers: [], next_actions: ['Use opencode_get_logs for test output.'] }
        : task.report ?? taskReport(task.summary ?? '', task.criteria ?? []);
      return {
        task_id: task.task_id, session_id: task.session_id, status: task.status,
        summary: report.summary,
        changed_files: task.files?.slice(0, 50) ?? [],
        tests: {
          passed: null, failed: null, skipped: null,
          source: task.tests && task.tests.status !== 'unavailable' ? 'executed_counts_unknown' : 'not_run',
          commands: task.tests ? [{ command: 'local configured test command', status: task.tests.status, exit_code: task.tests.exitCode }] : [],
        },
        acceptance_criteria: report.acceptance_criteria,
        warnings: [
          ...(!task.files && !verification ? ['TASK_DIFF_UNAVAILABLE'] : []),
          ...((task.files?.length ?? 0) > 50 ? ['CHANGED_FILES_TRUNCATED'] : []),
          ...(!task.usage && !verification ? ['TASK_USAGE_UNAVAILABLE'] : []),
          ...(task.budget?.maxCost != null && task.usage?.cost_usd == null ? ['COST_BUDGET_UNENFORCEABLE'] : []),
          ...report.warnings,
        ],
        blockers: [...(task.error ? [task.error] : []), ...report.blockers],
        token_usage: { task: task.usage ?? null, session: task.sessionUsage ?? null },
        next_actions: verification ? report.next_actions : [...report.next_actions, 'Use opencode_get_diff to review staged edits.'],
      };
    });
  }

  async usage(id: unknown) {
    return await this.exclusive(async () => {
      const task = await this.get(id);
      return { sessionId: task.session_id, usage: task.usage ?? null };
    });
  }

  async diff(id: unknown, offset: number) {
    return await this.exclusive(async () => {
      const task = await this.get(id);
      if (!terminal(task) || !task.files) throw new TaskProblem('INVALID_STATE');
      const text = await readFile(path.join(this.directory, `${task.task_id}.patch`), 'utf8');
      const end = offset + this.config.maxOutputChars;
      return { files: task.files.slice(0, 50), diff_text: text.slice(offset, end),
        next_cursor: end < text.length ? String(end) : null, truncated: end < text.length };
    });
  }

  async retryInput(id: unknown) {
    return await this.exclusive(async () => {
      const task = await this.get(id);
      if (task.kind === 'verification' || (task.status !== 'FAILED' && task.status !== 'CANCELLED')) {
        throw new TaskProblem('INVALID_STATE');
      }
      return {
        taskId: task.task_id, sessionId: task.session_id, prompt: task.prompt, agent: task.agent,
        model: task.model, budget: task.budget, criteria: task.criteria,
      };
    });
  }

  async abort(id: unknown) {
    return await this.exclusive(async () => {
      const task = await this.get(id);
      if (task.status === 'PENDING' || task.status === 'WAITING_FOR_APPROVAL') {
        await this.transition(task, 'CANCELLED');
        this.approvals.get(task.task_id)?.abort();
        this.approved.delete(task.task_id);
      }
      if (!terminal(task)) this.running.get(task.task_id)?.abort();
      return { task_id: task.task_id, status: task.status };
    });
  }

  private async get(id: unknown): Promise<TaskRecord> {
    await this.load();
    const task = typeof id === 'string' ? this.records.get(id) : undefined;
    if (!task) throw new TaskProblem('TASK_NOT_FOUND');
    return task;
  }

  private exclusive<T>(action: () => Promise<T>): Promise<T> {
    const result = this.queue.then(action);
    this.queue = result.catch(() => {});
    return result;
  }

  private kick(): void {
    setImmediate(() => {
      void this.exclusive(async () => {
        for (const task of this.records.values()) {
          const restored = task.status === 'WAITING_FOR_APPROVAL' && this.approved.has(task.task_id);
          if ((!restored && task.status !== 'PENDING') || this.running.size >= this.config.maxConcurrentTasks) continue;
          if ([...this.running.keys()].some((id) => this.records.get(id)?.directory === task.directory)) continue;
          const stop = new AbortController();
          await this.transition(task, 'RUNNING');
          this.approved.delete(task.task_id);
          this.running.set(task.task_id, stop);
          void this.execute(task, stop, restored && task.recoveryPhase === 'RUNNING').catch(() => console.error('Unable to persist the OpenCode task outcome.'));
        }
      }).catch(() => console.error('Unable to schedule OpenCode tasks.'));
    });
  }

  private async execute(task: TaskRecord, cancel: AbortController, recover: boolean): Promise<void> {
    const began = task.history.find((transition) => transition.state === 'RUNNING')?.at ?? task.created;
    const remaining = Math.max(1, began + this.config.taskTimeoutSec * 1000 - Date.now());
    const timeout = AbortSignal.timeout(Math.min(remaining, 86_400_000));
    const signal = AbortSignal.any([timeout, cancel.signal]);
    let connection: Awaited<ReturnType<TaskRunner['connect']>> | undefined;
    let outcome: TaskTurn | null = null;
    let blocker: string | undefined;
    const verification = task.kind === 'verification';
    let started = recover && !verification;
    let checkpoint: Awaited<ReturnType<typeof checkpointCheckout>> | undefined;
    try {
      connection = await this.connectWithRecovery(task, signal, recover);
      signal.throwIfAborted();
      if (verification) {
        if (!connection.test && !task.tests) throw new TaskProblem('TEST_EXECUTION_UNAVAILABLE');
      } else if (recover) {
        checkpoint = await connection.checkpoint?.(task.task_id, true);
        outcome = await connection.backend.recoverTurn(task.session_id, task.messageId, signal,
          (type, text) => this.append(task, type, text), task.budget);
      } else {
        if (task.budget && (task.budget.maxCost !== null || task.budget.maxTokens !== null) &&
            exceedsBudget(await connection.backend.sessionUsage(task.session_id), task.budget)) {
          throw new TaskProblem('BUDGET_EXCEEDED');
        }
        await connection.backend.prepareTask(task.session_id, task.agent, task.model, signal);
        checkpoint = await connection.checkpoint?.(task.task_id, false);
        signal.throwIfAborted();
        started = true;
        outcome = await connection.backend.runTurn(task.session_id, task.messageId, task.prompt, signal,
          (type, text) => this.append(task, type, text), task.budget);
      }
      if (task.budget && outcome?.usage && exceedsBudget(outcome.usage, task.budget)) blocker = 'BUDGET_EXCEEDED';
      if (!blocker && (verification || (outcome?.outcome === 'succeeded' && this.config.dockerTest?.auto !== false)) && !task.tests) {
        if (task.testStarted) {
          blocker = 'TEST_OUTCOME_UNKNOWN';
        } else if (connection.test) {
          task.testStarted = true;
          await this.append(task, 'test', 'Running the locally configured test in an offline container.');
          const result = await connection.test(signal);
          signal.throwIfAborted();
          task.tests = { ...result, output: redactOpenCode(result.output) };
          await this.exclusive(() => this.save(task));
        }
      }
      if (!blocker && task.tests?.status === 'failed') blocker = 'TESTS_FAILED';
      if (!blocker && task.tests?.status === 'unavailable') blocker = 'TEST_EXECUTION_UNAVAILABLE';
    } catch (error) {
      blocker = timeout.aborted ? 'TIMEOUT' : cancel.signal.aborted ? undefined :
        error instanceof TaskProblem ? error.code :
          ['SESSION_BUSY', 'BUDGET_EXCEEDED', 'OUTCOME_UNKNOWN'].includes((error as Error)?.message)
            ? (error as Error).message : 'OPENCODE_UNAVAILABLE';
    }
    try {
      if (connection && started && (!outcome || signal.aborted)) {
        await connection.backend.interrupt(task.session_id).catch(() => connection!.stop());
      }
    } catch {
      blocker = 'OPENCODE_UNAVAILABLE';
    }
    if (checkpoint) {
      try {
        const changes = await checkpoint.finish();
        await this.writeAtomic(path.join(this.directory, `${task.task_id}.patch`), redactOpenCode(changes.patch));
        task.files = changes.files;
      } catch {
        // A task may finish even when the diff cannot be safely attributed or returned.
      }
    }
    const finish = outcome?.finish;
    if (!blocker && (finish === 'length' || finish === 'error' || finish === 'content-filter')) {
      blocker = `MODEL_STOPPED_${finish}`;
    }
    if (!blocker && outcome?.outcome === 'failed') blocker = 'PROVIDER_ERROR';
    if (outcome && connection && typeof connection.backend.sessionUsage === 'function') {
      task.sessionUsage = await connection.backend.sessionUsage(task.session_id).catch(() => undefined);
    }
    await this.exclusive(async () => {
      if (outcome?.summary) task.report = taskReport(outcome.summary, task.criteria ?? []);
      if (outcome?.usage) task.usage = outcome.usage;
      const state = blocker ? 'FAILED' : cancel.signal.aborted || outcome?.outcome === 'interrupted'
        ? 'CANCELLED' : (verification && task.tests?.status === 'completed') || outcome?.outcome === 'succeeded'
          ? 'COMPLETED' : 'FAILED';
      try {
        await this.transition(task, state, blocker);
        await checkpoint?.dispose().catch(() => {});
      } finally {
        this.running.delete(task.task_id);
        this.kick();
      }
    });
  }

  private async connectWithRecovery(task: TaskRecord, signal: AbortSignal, recover: boolean) {
    if (!recover) return await this.connect(task.session_id, task.directory);
    const deadline = Date.now() + this.config.staleFailAfterSec * 1000;
    for (let backoff = 1000; ; backoff = Math.min(backoff * 2, 30_000)) {
      signal.throwIfAborted();
      try {
        return await this.connect(task.session_id, task.directory);
      } catch (error) {
        if (error instanceof TaskProblem || Date.now() >= deadline) throw error;
        await delay(Math.min(backoff, deadline - Date.now()), undefined, { signal });
      }
    }
  }

  async logs(id: unknown, offset: number) {
    return await this.exclusive(async () => {
      const task = await this.get(id);
      const text = task.tests?.output ?? '';
      const end = offset + this.config.maxOutputChars;
      return { text: text.slice(offset, end), next_cursor: end < text.length ? String(end) : null, truncated: end < text.length };
    });
  }

  private async append(task: TaskRecord, type: string, text: string): Promise<void> {
    await this.exclusive(async () => {
      if (terminal(task)) return;
      const at = Date.now();
      task.progress.push({ seq: (task.progress.at(-1)?.seq ?? 0) + 1, at, type, text: redactOpenCode(text).slice(0, 300) });
      if (task.progress.length > 500) task.progress.shift();
      task.updated = at;
      await this.save(task);
    });
  }

  private async transition(task: TaskRecord, status: State, error?: string): Promise<void> {
    const now = Date.now();
    const updated = { ...task, status, updated: now, error, history: [...task.history, { state: status, at: now }] };
    if (terminal(updated)) updated.finished = now;
    await this.save(updated);
    Object.assign(task, updated);
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    const entries = await readdir(this.directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const records = await Promise.all(entries.filter((name) => /^t_[a-f0-9]{32}\.json$/.test(name)).map(async (name) => {
      const task: TaskRecord = JSON.parse(await readFile(path.join(this.directory, name), 'utf8'));
      if (`${task.task_id}.json` !== name) throw new Error('Invalid task record');
      return task;
    }));
    records.sort((a, b) => a.created - b.created);
    for (const task of records) {
      if (task.status === 'PENDING' || task.status === 'RUNNING') {
        task.recoveryPhase = task.status;
        await this.transition(task, 'WAITING_FOR_APPROVAL');
      }
    }
    for (const task of records) this.records.set(task.task_id, task);
    this.loaded = true;
    for (const task of records) {
      if (task.status !== 'WAITING_FOR_APPROVAL' || !canRecover(task)) continue;
      void this.requestRecovery(task).catch(() => console.error('Unable to restore the OpenCode task.'));
    }
  }

  private async requestRecovery(task: TaskRecord): Promise<void> {
    if (!this.approveRecovery) return;
    const cancel = new AbortController();
    this.approvals.set(task.task_id, cancel);
    try {
      const { task_id, session_id, directory, kind, recoveryPhase } = task;
      const decision = await this.approveRecovery({ task_id, session_id, directory, kind, recoveryPhase }, cancel.signal);
      await this.exclusive(async () => {
        if (task.status !== 'WAITING_FOR_APPROVAL' || cancel.signal.aborted) return;
        if (decision === 'deny') await this.transition(task, 'CANCELLED');
        if (decision === 'approve') {
          this.approved.add(task_id);
          this.kick();
        }
      });
    } finally {
      this.approvals.delete(task.task_id);
    }
  }

  private async save(task: TaskRecord): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await this.writeAtomic(path.join(this.directory, `${task.task_id}.json`), JSON.stringify(task));
  }

  private async writeAtomic(filename: string, content: string): Promise<void> {
    const temporary = `${filename}.${randomUUID()}.tmp`;
    await writeFile(temporary, content, { mode: 0o600, flag: 'wx' });
    try {
      await rename(temporary, filename);
    } finally {
      await unlink(temporary).catch(() => {});
    }
  }
}
