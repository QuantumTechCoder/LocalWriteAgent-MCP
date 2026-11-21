import readline from 'node:readline';
import chalk from 'chalk';

interface QueueItem {
  id?: string | number;
  task: () => Promise<void>;
  abort?: () => void;
}

class PromptQueue {
  private queue: QueueItem[] = [];
  private currentItem: QueueItem | null = null;
  private currentRl: readline.Interface | null = null;
  private mockResponse: string | null = null;

  public setMockResponse(response: string | null): void {
    this.mockResponse = response;
  }

  public async ask(question: string, requestId?: string | number): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      let aborted = false;

      const item: QueueItem = {
        id: requestId,
        abort: () => {
          aborted = true;
          if (this.currentRl) {
            try {
              this.currentRl.close();
            } catch {
              // ignore
            }
            this.currentRl = null;
          }
          console.log(chalk.red(`\n⛔ Prompt cancelled due to relay request timeout / cancellation.`));
          reject(new Error('REQUEST_CANCELLED'));
        },
        task: async () => {
          if (aborted) return;
          const rl = readline.createInterface({
            input: process.stdin,
            output: process.stdout,
          });
          this.currentRl = rl;

          return new Promise<void>((taskDone) => {
            rl.question(question, (answer) => {
              rl.close();
              this.currentRl = null;
              if (!aborted) {
                resolve(answer.trim());
              }
              taskDone();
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
