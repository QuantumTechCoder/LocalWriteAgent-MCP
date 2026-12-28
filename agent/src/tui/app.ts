import util from 'node:util';
import { colorizeGradientLine, getTitleLines, renderUbuntuLoading } from './asciiTitle.js';
import { isTerminalFullscreen, maximizeTerminal } from './fullscreen.js';

export interface TuiButton {
  label: string;
  value: string;
  shortcut?: string;
  tone?: 'primary' | 'danger' | 'neutral';
}

interface HitBox {
  row: number; // 1-based terminal row
  colStart: number; // 1-based terminal column
  colEnd: number; // 1-based inclusive
  index: number;
}

interface ActivePrompt {
  id?: string | number;
  kind: 'buttons' | 'text';
  question: string;
  buttons: TuiButton[];
  selectedIndex: number;
  textValue: string;
  masked: boolean;
  resolve: (value: string) => void;
  reject: (err: Error) => void;
}

export interface TuiStatus {
  version: string;
  sessionKey: string;
  workingDir: string;
  autoApprove: boolean;
  relayUrl: string;
  relayConnected: boolean;
  opencodeEnabled: boolean;
  opencodeToken?: string;
  opencodeStatus?: string;
}

const ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]/g;

function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, '');
}

function visibleLength(text: string): number {
  return stripAnsi(text).length;
}

function padRightVisible(text: string, width: number): string {
  const vis = visibleLength(text);
  if (vis >= width) return text;
  return text + ' '.repeat(width - vis);
}

function centerVisible(text: string, width: number): string {
  const vis = visibleLength(text);
  if (vis >= width) return text;
  const left = Math.floor((width - vis) / 2);
  const right = width - vis - left;
  return ' '.repeat(left) + text + ' '.repeat(right);
}

function wrapPlainLine(line: string, maxWidth: number): string[] {
  if (maxWidth <= 4) return [line.slice(0, Math.max(1, maxWidth))];
  const clean = line.replace(/\r/g, '');
  if (visibleLength(clean) <= maxWidth) return [clean];
  // Wrap plain text safely without splitting ANSI escapes mid-token
  const plain = stripAnsi(clean);
  const out: string[] = [];
  for (let i = 0; i < plain.length; i += maxWidth) {
    out.push(plain.slice(i, i + maxWidth));
  }
  return out.length ? out : [''];
}

export class TuiApp {
  private active = false;
  private screen: 'intro' | 'main' = 'main';
  private logs: string[] = [];
  private scrollOffset = 0; // 0 = pinned to bottom
  private prompt: ActivePrompt | null = null;
  private hitBoxes: HitBox[] = [];
  private status: TuiStatus = {
    version: '3.0.0',
    sessionKey: '----------',
    workingDir: process.cwd(),
    autoApprove: false,
    relayUrl: '',
    relayConnected: false,
    opencodeEnabled: false,
  };

  private origLog = console.log.bind(console);
  private origWarn = console.warn.bind(console);
  private origError = console.error.bind(console);
  private onResizeBound = () => this.render();
  private onDataBound = (chunk: Buffer) => this.handleInput(chunk);

  public isActive(): boolean {
    return this.active;
  }

  public start(): void {
    if (this.active || !process.stdin.isTTY || !process.stdout.isTTY) return;
    this.active = true;
    process.stdout.write('\x1b[?1049h\x1b[?25l\x1b[?1000h\x1b[?1006h');
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on('data', this.onDataBound);
    process.stdout.on('resize', this.onResizeBound);

    console.log = (...args: unknown[]) => this.pushLog(util.format(...args));
    console.warn = (...args: unknown[]) => this.pushLog(`\x1b[33m${util.format(...args)}\x1b[0m`);
    console.error = (...args: unknown[]) => this.pushLog(`\x1b[31m${util.format(...args)}\x1b[0m`);
  }

  public stop(): void {
    if (!this.active) return;
    this.active = false;
    console.log = this.origLog;
    console.warn = this.origWarn;
    console.error = this.origError;
    process.stdout.off('resize', this.onResizeBound);
    process.stdin.off('data', this.onDataBound);
    try {
      process.stdin.setRawMode(false);
    } catch {
      // ignore if already closed
    }
    process.stdin.pause();
    process.stdout.write('\x1b[?1000l\x1b[?1006l\x1b[?25h\x1b[?1049l');
  }

  public setStatus(partial: Partial<TuiStatus>): void {
    this.status = { ...this.status, ...partial };
    if (this.active && this.screen === 'main') this.render();
  }

  public pushLog(message: string): void {
    const lines = message.split('\n');
    for (const line of lines) {
      this.logs.push(line);
    }
    if (this.logs.length > 1000) {
      this.logs = this.logs.slice(-1000);
    }
    if (this.active && this.screen === 'main') this.render();
  }

  public async playIntroAndLoad(work: () => Promise<void>, minDurationMs = 2000): Promise<void> {
    if (!this.active) {
      await work();
      return;
    }
    this.screen = 'intro';
    let frame = 0;
    let dropStep = 0;
    let fullscreenOk = await isTerminalFullscreen();
    let loadingStatus = 'Initializing secure session...';

    const drawIntro = () => {
      const cols = process.stdout.columns ?? 80;
      const rows = process.stdout.rows ?? 24;
      const titleLines = getTitleLines(cols);
      const visibleCount = Math.min(titleLines.length, dropStep);
      const punchline = 'Plug your free chatbots into your local project directory and let them do the task for you.';
      const loader = renderUbuntuLoading(frame, loadingStatus);
      const fsHint = fullscreenOk
        ? '\x1b[38;2;74;222;128m✔ Fullscreen active\x1b[0m'
        : '\x1b[38;2;250;204;21mTip: Switch to fullscreen (F11 / Alt+Enter) — auto-maximizing before launch...\x1b[0m';

      const blockHeight = titleLines.length + 6;
      const topPad = Math.max(1, Math.floor((rows - blockHeight) / 2));

      let buf = '\x1b[2J\x1b[H';
      for (let i = 0; i < topPad; i++) buf += '\n';

      // Falling title animation: render visible lines anchored to bottom of title slot
      const emptyAbove = titleLines.length - visibleCount;
      for (let i = 0; i < emptyAbove; i++) buf += '\n';
      for (let i = 0; i < visibleCount; i++) {
        const line = titleLines[i] ?? '';
        const colored = colorizeGradientLine(line, i / Math.max(1, titleLines.length - 1));
        buf += centerVisible(colored, cols) + '\n';
      }

      buf += '\n';
      const trimmedPunch = punchline.length > cols - 4 ? punchline.slice(0, Math.max(10, cols - 7)) + '...' : punchline;
      buf += centerVisible(`\x1b[38;2;148;163;184m${trimmedPunch}\x1b[0m`, cols) + '\n\n';
      buf += centerVisible(loader, cols) + '\n\n';
      buf += centerVisible(fsHint, cols);
      process.stdout.write(buf);
    };

    drawIntro();
    const timer = setInterval(() => {
      frame++;
      dropStep++;
      drawIntro();
    }, 115);

    const fsChecker = setInterval(() => {
      void isTerminalFullscreen().then((ok) => {
        fullscreenOk = ok;
      });
    }, 500);

    try {
      await Promise.all([
        new Promise<void>((resolve) => setTimeout(resolve, minDurationMs)),
        work().then(() => {
          loadingStatus = 'Ready! Launching workspace...';
        }),
      ]);
    } finally {
      clearInterval(timer);
      clearInterval(fsChecker);
    }

    // Blank out intro screen, auto-maximize if not fullscreen, then switch to main TUI
    process.stdout.write('\x1b[2J\x1b[H');
    if (!await isTerminalFullscreen()) {
      await maximizeTerminal();
      await new Promise((r) => setTimeout(r, 150));
    }
    this.screen = 'main';
    this.render();
  }

  public askButtons(question: string, buttons: TuiButton[], requestId?: string | number): Promise<string> {
    if (!this.active) {
      return Promise.reject(new Error('TUI_NOT_ACTIVE'));
    }
    return new Promise<string>((resolve, reject) => {
      this.prompt = {
        id: requestId,
        kind: 'buttons',
        question,
        buttons,
        selectedIndex: 0,
        textValue: '',
        masked: false,
        resolve,
        reject,
      };
      this.render();
    });
  }

  public askText(question: string, masked = false, requestId?: string | number): Promise<string> {
    if (!this.active) {
      return Promise.reject(new Error('TUI_NOT_ACTIVE'));
    }
    return new Promise<string>((resolve, reject) => {
      this.prompt = {
        id: requestId,
        kind: 'text',
        question,
        buttons: [],
        selectedIndex: 0,
        textValue: '',
        masked,
        resolve,
        reject,
      };
      this.render();
    });
  }

  public cancelPrompt(requestId: string | number): boolean {
    if (this.prompt && this.prompt.id === requestId) {
      const p = this.prompt;
      this.prompt = null;
      this.hitBoxes = [];
      this.pushLog('\x1b[31m⛔ Prompt cancelled due to relay timeout / cancellation.\x1b[0m');
      p.reject(new Error('REQUEST_CANCELLED'));
      return true;
    }
    return false;
  }

  private handleInput(chunk: Buffer): void {
    const str = chunk.toString('utf8');

    // Ctrl+C always exits cleanly
    if (str === '\x03') {
      process.emit('SIGINT', 'SIGINT');
      return;
    }

    // SGR mouse events: \x1b[<btn;col;rowM (press) or m (release)
    const mouseRe = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g;
    let match: RegExpExecArray | null;
    let handledMouse = false;
    while ((match = mouseRe.exec(str)) !== null) {
      handledMouse = true;
      const btn = Number(match[1]);
      const col = Number(match[2]);
      const row = Number(match[3]);
      const action = match[4];

      // Mouse wheel up (64) / down (65)
      if (btn === 64 && action === 'M') {
        this.scrollOffset = Math.min(Math.max(0, this.logs.length - 5), this.scrollOffset + 3);
        this.render();
        continue;
      }
      if (btn === 65 && action === 'M') {
        this.scrollOffset = Math.max(0, this.scrollOffset - 3);
        this.render();
        continue;
      }

      // Left-click press on button hitbox
      if (btn === 0 && action === 'M' && this.prompt?.kind === 'buttons') {
        const hit = this.hitBoxes.find((h) => h.row === row && col >= h.colStart && col <= h.colEnd);
        if (hit) {
          this.resolveButton(hit.index);
          return;
        }
      }
    }
    if (handledMouse) return;

    if (this.prompt) {
      if (this.prompt.kind === 'buttons') {
        if (str === '\x1b[C' || str === '\t' || str === '\x1b[B') {
          this.prompt.selectedIndex = (this.prompt.selectedIndex + 1) % this.prompt.buttons.length;
          this.render();
          return;
        }
        if (str === '\x1b[D' || str === '\x1b[Z' || str === '\x1b[A') {
          this.prompt.selectedIndex = (this.prompt.selectedIndex - 1 + this.prompt.buttons.length) % this.prompt.buttons.length;
          this.render();
          return;
        }
        if (str === '\r' || str === '\n') {
          this.resolveButton(this.prompt.selectedIndex);
          return;
        }
        const lower = str.trim().toLowerCase();
        if (lower.length === 1) {
          const idx = this.prompt.buttons.findIndex(
            (b) => (b.shortcut ?? b.value).toLowerCase() === lower || b.value.toLowerCase() === lower,
          );
          if (idx !== -1) {
            this.resolveButton(idx);
            return;
          }
        }
      } else if (this.prompt.kind === 'text') {
        if (str === '\r' || str === '\n') {
          const p = this.prompt;
          this.prompt = null;
          this.render();
          p.resolve(p.textValue.trim());
          return;
        }
        if (str === '\x7f' || str === '\b') {
          this.prompt.textValue = this.prompt.textValue.slice(0, -1);
          this.render();
          return;
        }
        const printable = str.replace(/[\x00-\x1f\x7f]/g, '');
        if (printable) {
          this.prompt.textValue += printable;
          this.render();
        }
      }
      return;
    }

    // Main viewport scrolling when no prompt is active
    if (str === '\x1b[A' || str === '\x1b[5~') {
      this.scrollOffset = Math.min(Math.max(0, this.logs.length - 5), this.scrollOffset + 3);
      this.render();
    } else if (str === '\x1b[B' || str === '\x1b[6~') {
      this.scrollOffset = Math.max(0, this.scrollOffset - 3);
      this.render();
    }
  }

  private resolveButton(index: number): void {
    if (!this.prompt || this.prompt.kind !== 'buttons') return;
    const chosen = this.prompt.buttons[index];
    if (!chosen) return;
    const p = this.prompt;
    this.prompt = null;
    this.hitBoxes = [];
    this.pushLog(`\x1b[2m  → Selected: ${chosen.label}\x1b[0m`);
    p.resolve(chosen.value);
  }

  public render(): void {
    if (!this.active || this.screen !== 'main') return;
    const cols = Math.max(40, process.stdout.columns ?? 80);
    const rows = Math.max(16, process.stdout.rows ?? 24);
    const inner = cols - 4;

    const borderTop = `\x1b[38;2;59;130;246m╔${'═'.repeat(cols - 2)}╗\x1b[0m`;
    const borderMid = `\x1b[38;2;59;130;246m╠${'═'.repeat(cols - 2)}╣\x1b[0m`;
    const borderBot = `\x1b[38;2;59;130;246m╚${'═'.repeat(cols - 2)}╝\x1b[0m`;
    const boxRow = (content: string) =>
      `\x1b[38;2;59;130;246m║\x1b[0m ${padRightVisible(content, inner)} \x1b[38;2;59;130;246m║\x1b[0m`;

    const connBadge = this.status.relayConnected
      ? '\x1b[1;38;2;74;222;128m● CONNECTED\x1b[0m'
      : '\x1b[1;38;2;250;204;21m● CONNECTING\x1b[0m';
    const modeBadge = this.status.autoApprove
      ? '\x1b[1;38;2;248;113;113mUNRESTRICTED (--yes)\x1b[0m'
      : '\x1b[1;38;2;74;222;128mSAFE EDIT REVIEW\x1b[0m';
    const ocBadge = this.status.opencodeEnabled
      ? `\x1b[1;38;2;96;165;250mOpenCode: ON\x1b[0m${this.status.opencodeStatus ? ` (${this.status.opencodeStatus})` : ''}`
      : '\x1b[2mOpenCode: OFF\x1b[0m';

    const dirDisplay = this.status.workingDir.length > Math.max(20, inner - 36)
      ? '...' + this.status.workingDir.slice(-Math.max(17, inner - 39))
      : this.status.workingDir;

    const headerLines = [
      borderTop,
      boxRow(`\x1b[1;38;2;147;197;253mLocalWriteAgent-MCP v${this.status.version}\x1b[0m   ${connBadge}   ${modeBadge}`),
      boxRow(`\x1b[1mSession Key:\x1b[0m \x1b[1;38;2;74;222;128m${this.status.sessionKey}\x1b[0m   \x1b[1mDir:\x1b[0m ${dirDisplay}`),
      boxRow(`${ocBadge}${this.status.opencodeToken ? `   \x1b[1mOpenCode Token:\x1b[0m \x1b[38;2;125;211;252m${this.status.opencodeToken}\x1b[0m` : ''}`),
      borderMid,
    ];

    // Footer (action dock)
    this.hitBoxes = [];
    const footerLines: string[] = [borderMid];
    const activePrompt = this.prompt;
    if (activePrompt) {
      const qWrapped = wrapPlainLine(stripAnsi(activePrompt.question), inner);
      for (const line of qWrapped.slice(-3)) {
        footerLines.push(boxRow(`\x1b[1;38;2;250;204;21m${line}\x1b[0m`));
      }
      if (activePrompt.kind === 'buttons') {
        const buttonRowIndex = rows - 2; // 1-based row where buttons will sit (above borderBot)
        let btnLine = '';
        let cursorCol = 3; // after "║ "
        activePrompt.buttons.forEach((btn, idx) => {
          const selected = idx === activePrompt.selectedIndex;
          const text = ` ${btn.label} `;
          let styled: string;
          if (selected) {
            const bg = btn.tone === 'danger' ? '\x1b[41;97;1m' : '\x1b[44;97;1m';
            styled = `${bg}${text}\x1b[0m`;
          } else {
            const fg = btn.tone === 'danger' ? '\x1b[38;2;248;113;113m' : '\x1b[38;2;147;197;253m';
            styled = `${fg}[${text}]\x1b[0m`;
          }
          const visLen = visibleLength(styled);
          this.hitBoxes.push({
            row: buttonRowIndex,
            colStart: cursorCol,
            colEnd: cursorCol + visLen - 1,
            index: idx,
          });
          btnLine += styled + '  ';
          cursorCol += visLen + 2;
        });
        footerLines.push(boxRow(btnLine.trimEnd()));
        footerLines.push(boxRow('\x1b[2mClick any button, or use ←/→ + Enter, or press shortcut key • Ctrl+C to quit\x1b[0m'));
      } else {
        const shown = activePrompt.masked ? '*'.repeat(activePrompt.textValue.length) : activePrompt.textValue;
        footerLines.push(boxRow(`\x1b[38;2;125;211;252m> ${shown}█\x1b[0m`));
        footerLines.push(boxRow('\x1b[2mType/paste token and press Enter • Ctrl+C to cancel\x1b[0m'));
      }
    } else {
      footerLines.push(boxRow('\x1b[2mWaiting for tool calls from Claude.ai... (↑/↓ or mouse wheel to scroll • Ctrl+C to quit)\x1b[0m'));
    }
    footerLines.push(borderBot);

    const bodyHeight = Math.max(3, rows - headerLines.length - footerLines.length);
    const wrappedLogs: string[] = [];
    for (const raw of this.logs) {
      const clean = raw.replace(/\r/g, '');
      if (visibleLength(clean) <= inner) {
        wrappedLogs.push(clean);
      } else {
        for (const chunk of wrapPlainLine(clean, inner)) wrappedLogs.push(chunk);
      }
    }

    const maxScroll = Math.max(0, wrappedLogs.length - bodyHeight);
    this.scrollOffset = Math.min(this.scrollOffset, maxScroll);
    const endIdx = Math.max(0, wrappedLogs.length - this.scrollOffset);
    const startIdx = Math.max(0, endIdx - bodyHeight);
    const visibleLogs = wrappedLogs.slice(startIdx, endIdx);

    const bodyLines: string[] = [];
    for (let i = 0; i < bodyHeight; i++) {
      bodyLines.push(boxRow(visibleLogs[i] ?? ''));
    }

    const fullFrame = '\x1b[H' + [...headerLines, ...bodyLines, ...footerLines].join('\n');
    process.stdout.write(fullFrame);
  }
}

export const tuiApp = new TuiApp();
