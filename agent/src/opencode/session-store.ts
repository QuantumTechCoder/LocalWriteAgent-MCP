import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ModelInfo } from './backend/types.js';

export interface OwnedSession {
  sessionId: string;
  workingDir: string;
  title: string | null;
  createdAt: number;
  agent: string;
  model: ModelInfo | null;
  status: 'active' | 'closed';
  execution?: 'docker';
}

const validId = /^ses[A-Za-z0-9_-]{1,120}$/;

export class SessionStore {
  private readonly directory: string;
  private readonly memory = new Map<string, OwnedSession>();

  constructor(dir: string, sessionKey: string, private readonly persist: boolean) {
    const owner = createHash('sha256').update(sessionKey.toUpperCase()).digest('hex');
    this.directory = path.join(dir, 'sessions', owner);
  }

  async get(id: unknown): Promise<OwnedSession | null> {
    if (typeof id !== 'string' || !validId.test(id)) return null;
    if (!this.persist) return this.memory.get(id) ?? null;
    try {
      const entry: OwnedSession = JSON.parse(await readFile(path.join(this.directory, `${id}.json`), 'utf8'));
      if (entry.sessionId !== id || !path.isAbsolute(entry.workingDir) ||
          !['active', 'closed'].includes(entry.status) || !Number.isFinite(entry.createdAt)) {
        throw new Error('Invalid OpenCode session ownership record');
      }
      return entry;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async list(): Promise<OwnedSession[]> {
    if (!this.persist) return [...this.memory.values()];
    const entries = await readdir(this.directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const files = entries.filter((name) => name.endsWith('.json'));
    const records = await Promise.all(files.map((name) => this.get(name.slice(0, -5))));
    return records.filter((record) => record !== null);
  }

  async save(record: OwnedSession): Promise<void> {
    if (!validId.test(record.sessionId)) throw new Error('Invalid OpenCode session identifier');
    if (!this.persist) {
      this.memory.set(record.sessionId, record);
      return;
    }
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const destination = path.join(this.directory, `${record.sessionId}.json`);
    const temporary = `${destination}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(record), { mode: 0o600, flag: 'wx' });
    try {
      await rename(temporary, destination);
    } finally {
      await unlink(temporary).catch(() => {});
    }
  }
}
