import { OpenCode, type OpenCodeClient, type SessionMessageAssistant } from '@opencode/client';
import { setTimeout as delay } from 'node:timers/promises';
import { loopbackUrl } from '../config.js';
import {
  exceedsBudget, OpenCodeDiscoveryError, type ModelInfo, type OpenCodeBackend,
  type TaskBackend, type TaskBudget, type TaskTurn, type TokenUsage,
} from './types.js';

function aggregateUsage(messages: SessionMessageAssistant[]): TokenUsage {
  const sum = (measure: (message: SessionMessageAssistant) => number | undefined): number | null => {
    if (messages.length === 0) return null;
    let sum = 0;
    for (const message of messages) {
      const value = measure(message);
      if (value === undefined) return null;
      sum += value;
    }
    return sum;
  };
  const input = sum((message) => message.tokens?.input);
  const output = sum((message) => message.tokens?.output);
  const reasoning = sum((message) => message.tokens?.reasoning);
  const read = sum((message) => message.tokens?.cache?.read);
  const write = sum((message) => message.tokens?.cache?.write);
  const cost = sum((message) => message.cost);
  const first = messages[0]?.model;
  return {
    input, output, reasoning, cache_read: read, cache_write: write,
    total: input !== null && output !== null ? input + output + (reasoning ?? 0) + (read ?? 0) + (write ?? 0) : null,
    cost_usd: cost, cost_source: cost === null ? 'unavailable' : 'reported',
    provider: first && messages.every(({ model }) => model.providerID === first.providerID) ? first.providerID : null,
    model: first && messages.every(({ model }) => model.id === first.id && model.providerID === first.providerID) ? first.id : null,
  };
}

export class OpenCodeV2Backend implements OpenCodeBackend, TaskBackend {
  private readonly client: OpenCodeClient;

  constructor(url: string, password?: string) {
    this.client = OpenCode.make({
      baseUrl: loopbackUrl(url),
      headers: password ? { Authorization: 'Basic ' + Buffer.from(`opencode:${password}`).toString('base64') } : {},
      fetch: (input, options) => fetch(input, { ...options, redirect: 'error' }),
    });
  }

  async listAgents() {
    try {
      const options = { signal: AbortSignal.timeout(8_000) };
      let { data } = await this.client.agent.list(undefined, options);
      // The V2 registry can be temporarily empty just after the listener becomes healthy.
      if (data.length === 0) {
        await delay(500, undefined, options);
        ({ data } = await this.client.agent.list(undefined, options));
      }
      return data.filter((agent) => !agent.hidden).map(({ id, mode, description }) => ({
        id, mode, description: description ?? '',
      }));
    } catch {
      throw new OpenCodeDiscoveryError();
    }
  }

  async listModels() {
    try {
      const options = { signal: AbortSignal.timeout(8_000) };
      let [available, selected] = await Promise.all([
        this.client.model.list({ types: ['chat'] }, options),
        this.client.model.default(undefined, options),
      ]);
      // OpenCode v2 loads providers asynchronously on first location query after boot.
      for (let attempt = 0; attempt < 2 && available.data.length === 0; attempt++) {
        await delay(1500, undefined, options);
        [available, selected] = await Promise.all([
          this.client.model.list({ types: ['chat'] }, options),
          this.client.model.default(undefined, options),
        ]);
      }
      const modelInfo = ({ providerID, id }: { providerID: string; id: string }) => ({ provider: providerID, model: id });
      return {
        default: selected.data ? modelInfo(selected.data) : null,
        models: available.data.filter((model) => model.enabled).map(modelInfo),
      };
    } catch {
      throw new OpenCodeDiscoveryError();
    }
  }

  async createSession(directory: string, options: { sessionId?: string; title?: string; agent: string; model: ModelInfo | null }) {
    const session = await this.client.session.create({
      id: options.sessionId,
      location: { directory },
      title: options.title,
      agent: options.agent,
      model: options.model ? { providerID: options.model.provider, id: options.model.model } : undefined,
      // Until execution is isolated, sessions are metadata-only and tools must be denied.
      permissions: [{ action: '*', resource: '*', effect: 'deny' }],
    }, { signal: AbortSignal.timeout(8_000) });
    if (session.location.directory !== directory || (options.sessionId && session.id !== options.sessionId)) {
      throw new Error('OpenCode returned an unexpected session location or ID');
    }
    return session.id;
  }

  async hasSession(sessionID: string, directory: string): Promise<boolean> {
    const session = await this.client.session.get({ sessionID }, { signal: AbortSignal.timeout(8_000) });
    return session.id === sessionID && session.location.directory === directory;
  }

  async sessionUsage(sessionID: string): Promise<TokenUsage> {
    const { tokens, cost, model } = await this.client.session.get({ sessionID }, { signal: AbortSignal.timeout(8_000) });
    const input = tokens?.input ?? null;
    const output = tokens?.output ?? null;
    const reasoning = tokens?.reasoning ?? null;
    const read = tokens?.cache?.read ?? null;
    const write = tokens?.cache?.write ?? null;
    return {
      input, output, reasoning, cache_read: read, cache_write: write,
      total: input !== null && output !== null ? input + output + (reasoning ?? 0) + (read ?? 0) + (write ?? 0) : null,
      cost_usd: cost ?? null, cost_source: typeof cost === 'number' ? 'reported' : 'unavailable',
      provider: model?.providerID ?? null, model: model?.id ?? null,
    };
  }

  async closeSession(sessionID: string, mode: 'archive' | 'delete'): Promise<boolean> {
    const options = { signal: AbortSignal.timeout(8_000) };
    const active = await this.client.session.active(options);
    if (Object.hasOwn(active, sessionID)) return false;
    if (mode === 'archive') {
      await this.client.session.update({ sessionID, archived: true }, options);
    } else {
      await this.client.session.remove({ sessionID }, options);
    }
    return true;
  }

  async compactSession(sessionID: string): Promise<boolean> {
    const options = { signal: AbortSignal.timeout(8_000) };
    if (Object.hasOwn(await this.client.session.active(options), sessionID)) return false;
    await this.client.session.compact({ sessionID, delivery: 'queue' }, options);
    return true;
  }

  async prepareTask(sessionID: string, agent: string, model: ModelInfo | null, signal: AbortSignal): Promise<void> {
    const options = { signal };
    const active = await this.client.session.active(options);
    if (Object.hasOwn(active, sessionID)) throw new Error('SESSION_BUSY');
    const rules = [
      { action: '*', resource: '*', effect: 'deny' as const },
      ...['read', 'glob', 'grep'].map((action) => ({ action, resource: '*', effect: 'allow' as const })),
    ];
    if (agent === 'build' || agent === 'lwa-general') rules.push({ action: 'edit', resource: '*', effect: 'allow' });
    await this.client.session.update({ sessionID, permissions: rules }, options);
    await this.client.session.switchAgent({ sessionID, agent }, options);
    if (model) {
      await this.client.session.switchModel({ sessionID, model: { providerID: model.provider, id: model.model } }, options);
    }
  }

  async runTurn(sessionID: string, id: string, text: string, signal: AbortSignal,
    progress: (type: string, text: string) => Promise<void>, budget?: TaskBudget): Promise<TaskTurn> {
    return await this.observeTurn(sessionID, id, text, signal, progress, budget);
  }

  async recoverTurn(sessionID: string, id: string, signal: AbortSignal,
    progress: (type: string, text: string) => Promise<void>, budget?: TaskBudget): Promise<TaskTurn> {
    return await this.observeTurn(sessionID, id, null, signal, progress, budget);
  }

  private async observeTurn(sessionID: string, id: string, text: string | null, signal: AbortSignal,
    progress: (type: string, text: string) => Promise<void>, budget?: TaskBudget): Promise<TaskTurn> {
    const types = [
      'session.execution.started', 'session.execution.succeeded', 'session.execution.failed',
      'session.execution.interrupted', 'session.tool.called', 'session.tool.success', 'session.tool.failed',
      'session.retry.scheduled', 'session.idle', 'session.usage.updated', 'session.text.ended',
    ] as const;
    let submitted = text === null;
    let backoff = 1000;
    while (!signal.aborted) {
      if (submitted) {
        const recovered = await this.findTurn(sessionID, id, signal).catch(() => null);
        if (recovered) return recovered;
      }
      try {
        for await (const event of this.client.event.subscribe({ types, signal })) {
          if (event.type === 'server.connected') {
            if (!submitted && text !== null) {
              // This is deliberately set before sending: a lost response must not cause a resend.
              submitted = true;
              await this.client.session.prompt({ sessionID, id, text, delivery: 'queue' }, { signal });
            } else {
              const recovered = await this.findTurn(sessionID, id, signal);
              if (recovered) return recovered;
              if (text === null && !Object.hasOwn(await this.client.session.active({ signal }), sessionID)) {
                const inbox = await this.client.session.inbox.list({ sessionID }, { signal });
                if (!inbox.some((item) => item.id === id)) throw new Error('OUTCOME_UNKNOWN');
              }
            }
            backoff = 1000;
            continue;
          }
          if (event.data.sessionID !== sessionID) continue;
          const type = event.type;
          if (type === 'session.execution.succeeded' || type === 'session.execution.interrupted' ||
              type === 'session.execution.failed' || type === 'session.idle') {
            const turn = await this.findTurn(sessionID, id, signal);
            if (turn) return turn;
          } else if (type === 'session.usage.updated') {
            if (budget && (budget.maxTokens !== null || budget.maxCost !== null)) {
              const messages = await this.turnMessages(sessionID, id, signal);
              if (messages && exceedsBudget(aggregateUsage(messages.assistants), budget)) {
                throw new Error('BUDGET_EXCEEDED');
              }
            }
          } else if (type === 'session.text.ended') {
            await progress('text', event.data.text);
          } else {
            await progress(type, type);
          }
        }
      } catch (error) {
        if (signal.aborted || ['BUDGET_EXCEEDED', 'OUTCOME_UNKNOWN'].includes((error as Error)?.message)) throw error;
        if (!submitted) await progress('connection', 'Reconnecting to the OpenCode event stream.');
      }
      await delay(backoff, undefined, { signal });
      backoff = Math.min(backoff * 2, 30_000);
    }
    signal.throwIfAborted();
    throw new Error('OpenCode execution ended without a verified outcome.');
  }

  async findTurn(sessionID: string, messageId: string, signal: AbortSignal): Promise<TaskTurn | null> {
    const turn = await this.turnMessages(sessionID, messageId, signal);
    if (!turn?.idle?.outcome) return null;
    const last = turn.assistants.at(-1);
    const summary = last?.content.filter((part) => part.type === 'text').map((part) => part.text).join('\n') ?? '';
    return { outcome: turn.idle.outcome, finish: last?.finish, summary, usage: aggregateUsage(turn.assistants) };
  }

  private async turnMessages(sessionID: string, messageId: string, signal: AbortSignal) {
    const { data } = await this.client.message.list({ sessionID, limit: 100, order: 'desc' }, { signal });
    const index = data.findIndex((message) => message.id === messageId && message.type === 'user');
    if (index === -1) return null;
    const after = data.slice(0, index).reverse();
    const turnEnd = after.findIndex((message) => message.type === 'idle' || message.type === 'user');
    const idle = after[turnEnd];
    return {
      idle: idle?.type === 'idle' ? idle : undefined,
      assistants: after.slice(0, turnEnd === -1 ? undefined : turnEnd).filter(
        (message): message is SessionMessageAssistant => message.type === 'assistant'),
    };
  }

  async interrupt(sessionID: string): Promise<void> {
    const options = { signal: AbortSignal.timeout(8000) };
    await this.client.session.interrupt({ sessionID, resume: false }, options);
    await this.client.experimental.session.wait({ sessionID }, options);
  }
}
