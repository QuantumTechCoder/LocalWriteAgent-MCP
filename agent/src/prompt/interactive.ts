import readline from 'node:readline';

class PromptQueue {
  private queue: Array<() => Promise<void>> = [];
  private isProcessing = false;

  public async ask(question: string): Promise<string> {
    return new Promise<string>((resolve) => {
      this.enqueue(async () => {
        const rl = readline.createInterface({
          input: process.stdin,
          output: process.stdout,
        });

        return new Promise<void>((taskDone) => {
          rl.question(question, (answer) => {
            rl.close();
            resolve(answer.trim());
            taskDone();
          });
        });
      });
    });
  }

  public async askChoice(
    promptMessage: string,
    choices: string[],
    defaultChoice?: string
  ): Promise<string> {
    const formattedChoices = choices.map(c => c.toUpperCase());
    while (true) {
      const response = await this.ask(promptMessage);
      const cleaned = response.toUpperCase();

      if (!cleaned && defaultChoice) {
        return defaultChoice.toUpperCase();
      }

      const match = formattedChoices.find(c => c.startsWith(cleaned) || c === cleaned);
      if (match) {
        return match;
      }

      console.log(`Invalid option '${response}'. Please enter one of: [${formattedChoices.join(', ')}]`);
    }
  }

  private enqueue(task: () => Promise<void>): void {
    this.queue.push(task);
    this.processNext();
  }

  private async processNext(): Promise<void> {
    if (this.isProcessing || this.queue.length === 0) return;
    this.isProcessing = true;
    const task = this.queue.shift();
    if (task) {
      try {
        await task();
      } catch (err) {
        console.error('[Prompt Error]', err);
      }
    }
    this.isProcessing = false;
    this.processNext();
  }
}

export const promptQueue = new PromptQueue();
