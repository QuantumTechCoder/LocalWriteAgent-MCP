import fs from 'node:fs';
import path from 'node:path';

export interface EditEntry {
  filePath: string;
  before: Buffer | null;
  after: Buffer | null;
}

class UndoManager {
  private undoStack: EditEntry[] = [];
  private redoStack: EditEntry[] = [];
  private maxEntries = 50;

  public setMaxEntries(limit: number): void {
    if (!Number.isFinite(limit) || limit < 0) {
      throw new Error('maxUndo must be a non-negative integer');
    }
    this.maxEntries = Math.floor(limit);
    if (this.maxEntries === 0) {
      this.undoStack = [];
      this.redoStack = [];
      return;
    }
    while (this.undoStack.length > this.maxEntries) {
      this.undoStack.shift();
    }
  }

  public getMaxEntries(): number {
    return this.maxEntries;
  }

  public captureBefore(filePath: string): Buffer | null {
    if (this.maxEntries === 0) return null;
    try {
      return fs.existsSync(filePath) && fs.statSync(filePath).isFile()
        ? fs.readFileSync(filePath)
        : null;
    } catch {
      return null;
    }
  }

  public record(filePath: string, before: Buffer | null): void {
    if (this.maxEntries === 0) return;
    const after = this.captureBefore(filePath);
    this.undoStack.push({ filePath, before, after });
    while (this.undoStack.length > this.maxEntries) this.undoStack.shift();
    this.redoStack = [];
  }

  public undo(): { ok: boolean; message: string } {
    const entry = this.undoStack.pop();
    if (!entry) return { ok: false, message: 'Nothing to undo.' };
    this.applyState(entry.filePath, entry.before);
    this.redoStack.push(entry);
    return {
      ok: true,
      message: entry.before === null
        ? `Undid creation (deleted ${path.basename(entry.filePath)}).`
        : `Undid edit on ${path.basename(entry.filePath)}.`,
    };
  }

  public redo(): { ok: boolean; message: string } {
    const entry = this.redoStack.pop();
    if (!entry) return { ok: false, message: 'Nothing to redo.' };
    this.applyState(entry.filePath, entry.after);
    this.undoStack.push(entry);
    return {
      ok: true,
      message: entry.after === null
        ? `Redid deletion (${path.basename(entry.filePath)}).`
        : `Redid edit on ${path.basename(entry.filePath)}.`,
    };
  }

  private applyState(filePath: string, content: Buffer | null): void {
    if (content === null) {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } else {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, content);
    }
  }

  public counts(): { undo: number; redo: number } {
    return { undo: this.undoStack.length, redo: this.redoStack.length };
  }
}

export const undoManager = new UndoManager();
