import readline from 'node:readline';
import chalk from 'chalk';
import { tuiApp, type TuiButton } from '../tui/app.js';

function buttonsForAsk(question: string): TuiButton[] {
  const lower = question.toLowerCase();
  if (lower.includes('[a]lways')) {
    return [
      { label: 'Allow Once (y)', value: 'y', shortcut: 'y', tone: 'primary' },
      { label: 'Always (a)', value: 'a', shortcut: 'a', tone: 'neutral' },
      { label: 'Deny (n)', value: 'n', shortcut: 'n', tone: 'danger' },
    ];
  }
  return [
    { label: 'Yes (y)', value: 'y', shortcut: 'y', tone: 'primary' },
    { label: 'No (n)', value: 'n', shortcut: 'n', tone: 'danger' },
  ];
}

function buttonsForChoices(choices: string[]): TuiButton[] {
  return choices.map((c) => {
    const up = c.toUpperCase();
    if (up === 'Y') return { label: 'Allow (Y)', value: 'Y', shortcut: 'y', tone: 'primary' };
    if (up === 'N') return { label: 'Deny (N)', value: 'N', shortcut: 'n', tone: 'danger' };
    if (up === 'O') return { label: 'Once (O)', value: 'O', shortcut: 'o', tone: 'primary' };
    if (up === 'S') return { label: 'Session (S)', value: 'S', shortcut: 's', tone: 'neutral' };
    return { label: up, value: up, shortcut: up[0]?.toLowerCase(), tone: 'neutral' };
  });
}

interface QueueItem {
  id?: string | number;
  task: () => Promise<void>;
  abort?: () => void;
}

class PromptQueue {
  private queue: QueueItem[] = [];
  private currentItem: QueueItem | null = null;
  private mockResponse: string | null = null;

  public setMockResponse(response: string | null): void {
    this.mockResponse = response;
  }

  public async ask(question: string, requestId?: string | number): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      let aborted = false;
      let input: readline.Interface | undefined;

      const item: QueueItem = {
        id: requestId,
        abort: () => {
          aborted = true;
          input?.close();
          console.log(chalk.red(`\n⛔ Prompt cancelled due to relay request timeout / cancellation.`));
          reject(new Error('REQUEST_CANCELLED'));
        },
        task: async () => {
          if (aborted) return;
          if (tuiApp.isActive()) {
            const answer = await tuiApp.askButtons(question, buttonsForAsk(question), requestId);
            if (!aborted) resolve(answer.trim());
            return;
          }
          const rl = readline.createInterface({
            input: process.stdin,
            output: process.stdout,
          });
          input = rl;

          return new Promise<void>((taskDone) => {
            rl.once('close', () => {
              input = undefined;
              reject(new Error('REQUEST_CANCELLED'));
              taskDone();
            });
            rl.question(question, (answer) => {
              if (!aborted) {
                resolve(answer.trim());
              }
              rl.close();
            });
          });
        },
      };

      this.enqueue(item);
    });
  }

  public async askChoice(
    promptMessage: string,
    choices: string[],
    defaultChoice?: string,
    requestId?: string | number
  ): Promise<string> {
    if (this.mockResponse !== null) {
      return this.mockResponse.toUpperCase();
    }
    if (tuiApp.isActive()) {
      return await new Promise<string>((resolve, reject) => {
        let aborted = false;
        const item: QueueItem = {
          id: requestId,
          abort: () => {
            aborted = true;
            tuiApp.cancelPrompt(requestId ?? '');
            reject(new Error('REQUEST_CANCELLED'));
          },
          task: async () => {
            if (aborted) return;
            const picked = await tuiApp.askButtons(promptMessage, buttonsForChoices(choices), requestId);
            if (!aborted) resolve(picked.toUpperCase());
          },
        };
        this.enqueue(item);
      });
    }
    const formattedChoices = choices.map((c) => c.toUpperCase());
    while (true) {
      const response = await this.ask(promptMessage, requestId);
      const cleaned = response.toUpperCase();

      if (!cleaned && defaultChoice) {
        return defaultChoice.toUpperCase();
      }

      const match = formattedChoices.find((c) => c.startsWith(cleaned) || c === cleaned);
      if (match) {
        return match;
      }

      console.log(`Invalid option '${response}'. Please enter one of: [${formattedChoices.join(', ')}]`);
    }
  }

  public cancel(requestId: string | number): void {
    tuiApp.cancelPrompt(requestId);
    // 1. Cancel if currently executing
    if (this.currentItem && this.currentItem.id === requestId) {
      if (this.currentItem.abort) {
        this.currentItem.abort();
      }
    }

    // 2. Remove and abort if waiting in queue
    this.queue = this.queue.filter((item) => {
      if (item.id === requestId) {
        if (item.abort) {
          item.abort();
        }
        return false;
      }
      return true;
    });
  }

  private enqueue(item: QueueItem): void {
    this.queue.push(item);
    this.processNext();
  }

  private async processNext(): Promise<void> {
    if (this.currentItem || this.queue.length === 0) return;
    const item = this.queue.shift();
    if (!item) return;

    this.currentItem = item;
    try {
      await item.task();
    } catch (err) {
      if ((err as Error)?.message !== 'REQUEST_CANCELLED') {
        console.error('[Prompt Error]', err);
      }
    } finally {
      this.currentItem = null;
      this.processNext();
    }
  }
}

export const promptQueue = new PromptQueue();
