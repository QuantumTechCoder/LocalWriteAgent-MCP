import util from 'node:util';
import { colorizeGradientLine, getTitleLines, renderUbuntuLoading } from './asciiTitle.js';
import { copyToClipboard } from './clipboard.js';
import { isTerminalFullscreen, maximizeTerminal } from './fullscreen.js';
import { undoManager } from '../security/undo.js';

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
  action: { kind: 'button'; index: number } | { kind: 'copy' } | { kind: 'reset_lwa' } | { kind: 'reset_oc' };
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
  opencodeModel?: string;
  opencodeStatus?: string;
}

const ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]/g;
const RST = '\x1b[0m';
const BORDER_MUTED = '\x1b[38;2;63;63;70m';   // #3f3f46
const BORDER_ACCENT = '\x1b[38;2;59;130;246m'; // #3b82f6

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
  return ' '.repeat(left) + text;
}

function wrapPlainLine(line: string, maxWidth: number): string[] {
  if (maxWidth <= 4) return [line.slice(0, Math.max(1, maxWidth))];
  const clean = line.replace(/\r/g, '');
  if (visibleLength(clean) <= maxWidth) return [clean];
  const plain = stripAnsi(clean);
  const out: string[] = [];
  for (let i = 0; i < plain.length; i += maxWidth) {
    out.push(plain.slice(i, i + maxWidth));
  }
  return out.length ? out : [''];
}

function pill(text: string, bgRgb: readonly [number, number, number], fgRgb: readonly [number, number, number]): string {
  return `\x1b[1;48;2;${bgRgb[0]};${bgRgb[1]};${bgRgb[2]};38;2;${fgRgb[0]};${fgRgb[1]};${fgRgb[2]}m ${text} ${RST}`;
}

export class TuiApp {
  private active = false;
  private screen: 'intro' | 'main' = 'main';
  private logs: string[] = [];
  private scrollOffset = 0;
  private prompt: ActivePrompt | null = null;
  private hitBoxes: HitBox[] = [];
  private copyFlashTimer?: ReturnType<typeof setTimeout>;
  private copiedFlash = false;
  private status: TuiStatus = {
    version: '3.1.0',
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
  private quitHandler?: () => void;
  private hotResetHandler?: (target: 'lwa' | 'opencode') => void;

  public onQuit(handler: () => void): void {
    this.quitHandler = handler;
  }

  public onHotReset(handler: (target: 'lwa' | 'opencode') => void): void {
    this.hotResetHandler = handler;
  }

  private triggerQuit(): void {
    if (this.quitHandler) {
      this.quitHandler();
    } else {
      this.stop();
      process.exit(0);
    }
  }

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
    console.warn = (...args: unknown[]) => this.pushLog(`\x1b[38;2;250;204;21m${util.format(...args)}${RST}`);
    console.error = (...args: unknown[]) => this.pushLog(`\x1b[38;2;248;113;113m${util.format(...args)}${RST}`);
  }

  public stop(): void {
    if (!this.active) return;
    this.active = false;
    if (this.copyFlashTimer) clearTimeout(this.copyFlashTimer);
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
    for (const line of message.split('\n')) {
      this.logs.push(line);
    }
    if (this.logs.length > 1000) {
      this.logs = this.logs.slice(-1000);
    }
    if (this.active && this.screen === 'main') this.render();
  }

  private formatSessionClipboardText(): string {
    return [
      `Session Key: ${this.status.sessionKey}`,
      `OpenCode Key: ${this.status.opencodeEnabled ? (this.status.opencodeToken ?? 'N/A') : 'Disabled'}`,
      `OpenCode Model: ${this.status.opencodeEnabled ? (this.status.opencodeModel ?? 'Default') : 'Disabled'}`,
      `Folder Path: ${this.status.workingDir}`,
    ].join('\n');
  }

  private async triggerCopySessionInfo(): Promise<void> {
    await copyToClipboard(this.formatSessionClipboardText());
    this.copiedFlash = true;
    if (this.copyFlashTimer) clearTimeout(this.copyFlashTimer);
    this.copyFlashTimer = setTimeout(() => {
      this.copiedFlash = false;
      this.render();
    }, 2500);
    this.render();
  }

  public async playIntroAndLoad(work: () => Promise<void>, postAnimHoldMs = 2000): Promise<void> {
    if (!this.active) {
      await work();
      return;
    }
    this.screen = 'intro';
    let frame = 0;
    let dropStep = 0;
    let fullscreenOk = await isTerminalFullscreen();
    let loadingStatus = 'Initializing secure session...';
    let workDone = false;
    const workPromise = work().then(() => {
      workDone = true;
      loadingStatus = 'Ready! Launching workspace...';
    });

    const drawIntro = () => {
      const cols = process.stdout.columns ?? 80;
      const rows = process.stdout.rows ?? 24;
      const titleLines = getTitleLines(cols);
      const visibleCount = Math.min(titleLines.length, dropStep);
      const punchline = 'Plug your free chatbots into your local project directory and let them do the task for you.';
      const loader = renderUbuntuLoading(frame, loadingStatus);
      const fsHint = fullscreenOk
        ? '\x1b[38;2;74;222;128m✔ Fullscreen active\x1b[0m'
        : '\x1b[38;2;250;204;21mTip: Switch to fullscreen (F11 / Alt+Enter) — auto-maximizing when ready...\x1b[0m';

      const blockHeight = titleLines.length + 6;
      const topPad = Math.max(1, Math.floor((rows - blockHeight) / 2));

      let buf = '\x1b[2J\x1b[H';
      for (let i = 0; i < topPad; i++) buf += '\n';

      const emptyAbove = titleLines.length - visibleCount;
      const maxTitleWidth = Math.max(...titleLines.map((l) => l.length));
      const titlePad = ' '.repeat(Math.max(0, Math.floor((cols - maxTitleWidth) / 2)));
      for (let i = 0; i < emptyAbove; i++) buf += '\n';
      for (let i = 0; i < visibleCount; i++) {
        const line = titleLines[i] ?? '';
        const colored = colorizeGradientLine(line, i / Math.max(1, titleLines.length - 1));
        buf += titlePad + colored + '\n';
      }

      buf += '\n';
      const trimmedPunch = punchline.length > cols - 4 ? punchline.slice(0, Math.max(10, cols - 7)) + '...' : punchline;
      buf += centerVisible(`\x1b[38;2;148;163;184m${trimmedPunch}\x1b[0m`, cols) + '\n\n';
      buf += centerVisible(loader, cols) + '\n\n';
      buf += centerVisible(fsHint, cols) + '\n\n';
      buf += centerVisible('\x1b[38;2;113;113;122mPress Q or Ctrl+C to quit\x1b[0m', cols);
      process.stdout.write(buf);
    };

    const fsChecker = setInterval(() => {
      void isTerminalFullscreen().then((ok) => {
        fullscreenOk = ok;
      });
    }, 500);

    const timer = setInterval(() => {
      frame++;
      dropStep++;
      drawIntro();
    }, 110);

    try {
      drawIntro();
      // Phase 1: Wait until the falling title animation finishes all lines
      const totalTitleLines = getTitleLines(process.stdout.columns ?? 80).length;
      while (dropStep < totalTitleLines) {
        await new Promise<void>((r) => setTimeout(r, 90));
      }
      // Phase 2: Start the guaranteed 2-second hold AFTER title animation finished (and wait for work)
      await Promise.all([
        new Promise<void>((r) => setTimeout(r, postAnimHoldMs)),
        workDone ? Promise.resolve() : workPromise,
      ]);
    } finally {
      clearInterval(timer);
      clearInterval(fsChecker);
    }

    // Blank out intro, auto-maximize if not fullscreen, then render modern main TUI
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
      this.hitBoxes = this.hitBoxes.filter((h) => h.action.kind === 'copy');
      this.pushLog(`\x1b[38;2;248;113;113m⛔ Prompt cancelled due to relay timeout / cancellation.${RST}`);
      p.reject(new Error('REQUEST_CANCELLED'));
      return true;
    }
    return false;
  }

  private handleInput(chunk: Buffer): void {
    const str = chunk.toString('utf8');

    if (str === '\x03') {
      this.triggerQuit();
      return;
    }
    if (this.screen === 'intro') {
      if (str.trim().toLowerCase() === 'q') {
        this.triggerQuit();
      }
      return;
    }

    const mouseRe = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g;
    let match: RegExpExecArray | null;
    let handledMouse = false;
    while ((match = mouseRe.exec(str)) !== null) {
      handledMouse = true;
      const btn = Number(match[1]);
      const col = Number(match[2]);
      const row = Number(match[3]);
      const action = match[4];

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

      if (btn === 0 && action === 'M') {
        const hit = this.hitBoxes.find((h) => h.row === row && col >= h.colStart && col <= h.colEnd);
        if (hit) {
          if (hit.action.kind === 'copy') {
            void this.triggerCopySessionInfo();
            return;
          }
          if (hit.action.kind === 'reset_lwa') {
            if (!this.prompt) this.hotResetHandler?.('lwa');
            return;
          }
          if (hit.action.kind === 'reset_oc') {
            if (!this.prompt && this.status.opencodeEnabled) this.hotResetHandler?.('opencode');
            return;
          }
          if (this.prompt?.kind === 'buttons') {
            this.resolveButton(hit.action.index);
            return;
          }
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
        if (lower === 'q') {
          this.triggerQuit();
          return;
        }
        if (lower === 'c') {
          void this.triggerCopySessionInfo();
          return;
        }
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

    if (str.trim().toLowerCase() === 'q') {
      this.triggerQuit();
      return;
    }
    if (str.trim().toLowerCase() === 'c') {
      void this.triggerCopySessionInfo();
      return;
    }
    if (str.trim().toLowerCase() === 'u') {
      const res = undoManager.undo();
      this.pushLog(res.ok ? `\x1b[38;2;74;222;128m↶ ${res.message}${RST}` : `\x1b[38;2;250;204;21m↶ ${res.message}${RST}`);
      return;
    }
    if (str.trim().toLowerCase() === 'r') {
      const res = undoManager.redo();
      this.pushLog(res.ok ? `\x1b[38;2;74;222;128m↷ ${res.message}${RST}` : `\x1b[38;2;250;204;21m↷ ${res.message}${RST}`);
      return;
    }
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
    this.pushLog(`\x1b[38;2;148;163;184m  → Selected: ${chosen.label}${RST}`);
    p.resolve(chosen.value);
  }

  public render(): void {
    if (!this.active || this.screen !== 'main') return;
    const cols = Math.max(50, process.stdout.columns ?? 80);
    const rows = Math.max(18, process.stdout.rows ?? 24);
    const inner = cols - 4;
    this.hitBoxes = [];

    const cardTop = (title?: string, accent = false) => {
      const b = accent ? BORDER_ACCENT : BORDER_MUTED;
      if (!title) return `${b}╭${'─'.repeat(cols - 2)}╮${RST}`;
      const label = ` ${title} `;
      const dashCount = Math.max(0, cols - 4 - label.length);
      return `${b}╭─\x1b[1;38;2;147;197;253m${label}${b}${'─'.repeat(dashCount)}─╮${RST}`;
    };
    const cardBot = (accent = false) => {
      const b = accent ? BORDER_ACCENT : BORDER_MUTED;
      return `${b}╰${'─'.repeat(cols - 2)}╯${RST}`;
    };
    const cardRow = (content: string, accent = false, bg = '') => {
      const b = accent ? BORDER_ACCENT : BORDER_MUTED;
      return `${b}│${RST}${bg} ${padRightVisible(content, inner)} ${RST}${b}│${RST}`;
    };

    // --- 1. Modern Top Status Card ---
    const brand = `\x1b[1;38;2;96;165;250m◆ LocalWriteAgent-MCP${RST} \x1b[38;2;113;113;122mv${this.status.version}${RST}`;
    const connPill = this.status.relayConnected
      ? pill('● CONNECTED', [20, 83, 45], [134, 239, 172])
      : pill('◌ CONNECTING', [113, 63, 18], [253, 224, 71]);
    const modePill = this.status.autoApprove
      ? pill('UNRESTRICTED', [127, 29, 29], [254, 202, 202])
      : pill('SAFE REVIEW', [30, 58, 138], [191, 219, 254]);
    const copyBtn = this.copiedFlash
      ? pill('✔ Copied!', [22, 101, 52], [240, 253, 244])
      : pill('⎘ Copy Session Info (c)', [39, 39, 42], [228, 228, 231]);
    const resetLwaBtn = pill('⚠ Hot-Reset LWA Token', [153, 27, 27], [254, 226, 226]);
    const resetOcBtn = this.status.opencodeEnabled
      ? pill('⚠ Hot-Reset OpenCode Token', [153, 27, 27], [254, 226, 226])
      : '';

    const leftTop = `${brand}  ${connPill} ${modePill}`;
    const rightTop = `${copyBtn} ${resetLwaBtn}${resetOcBtn ? ` ${resetOcBtn}` : ''}`;
    const canFitSingleRow = visibleLength(leftTop) + 1 + visibleLength(rightTop) <= inner;

    let topBarRows: string[];
    if (canFitSingleRow) {
      const gap = Math.max(1, inner - visibleLength(leftTop) - visibleLength(rightTop));
      const topLineContent = `${leftTop}${' '.repeat(gap)}${rightTop}`;
      let col = 3 + visibleLength(leftTop) + gap;
      this.hitBoxes.push({ row: 2, colStart: col, colEnd: col + visibleLength(copyBtn) - 1, action: { kind: 'copy' } });
      col += visibleLength(copyBtn) + 1;
      this.hitBoxes.push({ row: 2, colStart: col, colEnd: col + visibleLength(resetLwaBtn) - 1, action: { kind: 'reset_lwa' } });
      if (resetOcBtn) {
        col += visibleLength(resetLwaBtn) + 1;
        this.hitBoxes.push({ row: 2, colStart: col, colEnd: col + visibleLength(resetOcBtn) - 1, action: { kind: 'reset_oc' } });
      }
      topBarRows = [cardRow(topLineContent, true, '\x1b[48;2;15;23;42m')];
    } else {
      let col = 3;
      this.hitBoxes.push({ row: 3, colStart: col, colEnd: col + visibleLength(copyBtn) - 1, action: { kind: 'copy' } });
      col += visibleLength(copyBtn) + 1;
      this.hitBoxes.push({ row: 3, colStart: col, colEnd: col + visibleLength(resetLwaBtn) - 1, action: { kind: 'reset_lwa' } });
      if (resetOcBtn) {
        col += visibleLength(resetLwaBtn) + 1;
        this.hitBoxes.push({ row: 3, colStart: col, colEnd: col + visibleLength(resetOcBtn) - 1, action: { kind: 'reset_oc' } });
      }
      topBarRows = [
        cardRow(leftTop, true, '\x1b[48;2;15;23;42m'),
        cardRow(rightTop, true, '\x1b[48;2;15;23;42m'),
      ];
    }

    const dirLimit = Math.max(16, inner - 42);
    const dirText = this.status.workingDir.length > dirLimit
      ? '...' + this.status.workingDir.slice(-(dirLimit - 3))
      : this.status.workingDir;

    const sessionLine = `\x1b[38;2;161;161;170mSession Key:${RST} \x1b[1;38;2;74;222;128m${this.status.sessionKey}${RST}   \x1b[38;2;161;161;170mFolder:${RST} \x1b[38;2;228;228;231m${dirText}${RST}`;
    const ocLine = this.status.opencodeEnabled
      ? `\x1b[38;2;161;161;170mOpenCode:${RST} ${pill('ON', [30, 58, 138], [147, 197, 253])}  \x1b[38;2;161;161;170mModel:${RST} \x1b[38;2;226;232;240m${this.status.opencodeModel ?? 'Default'}${RST}  \x1b[38;2;161;161;170mToken:${RST} \x1b[38;2;125;211;252m${this.status.opencodeToken ?? ''}${RST}`
      : `\x1b[38;2;161;161;170mOpenCode:${RST} \x1b[38;2;113;113;122mDisabled (File Tools Only)${RST}`;

    const headerLines = [
      cardTop(undefined, true),
      ...topBarRows,
      cardRow(sessionLine, true),
      cardRow(ocLine, true),
      cardBot(true),
    ];

    // --- 2. Bottom Action / Confirmation Dock ---
    const activePrompt = this.prompt;
    const footerContentRows: string[] = [];
    const buttonRowsMeta: Array<{ rowOffsetInFooter: number; hitboxes: Array<{ colStart: number; colEnd: number; index: number }> }> = [];

    if (activePrompt) {
      const qWrapped = wrapPlainLine(stripAnsi(activePrompt.question), inner);
      for (const line of qWrapped.slice(-3)) {
        footerContentRows.push(cardRow(`\x1b[1;38;2;253;224;71m${line}${RST}`, true));
      }
      if (activePrompt.kind === 'buttons') {
        // Wrap buttons cleanly onto multiple rows if terminal is narrow
        let currentLine = '';
        let currentCol = 3;
        let currentHits: Array<{ colStart: number; colEnd: number; index: number }> = [];

        const flushBtnRow = () => {
          const rowOffset = footerContentRows.length;
          footerContentRows.push(cardRow(currentLine.trimEnd(), true));
          buttonRowsMeta.push({ rowOffsetInFooter: rowOffset, hitboxes: currentHits });
          currentLine = '';
          currentCol = 3;
          currentHits = [];
        };

        activePrompt.buttons.forEach((btn, idx) => {
          const selected = idx === activePrompt.selectedIndex;
          const styled = selected
            ? pill(btn.label, btn.tone === 'danger' ? [220, 38, 38] : [37, 99, 235], [255, 255, 255])
            : pill(btn.label, [39, 39, 42], btn.tone === 'danger' ? [252, 165, 165] : [191, 219, 254]);
          const visLen = visibleLength(styled);
          if (currentCol > 3 && currentCol - 3 + visLen > inner) {
            flushBtnRow();
          }
          currentHits.push({ colStart: currentCol, colEnd: currentCol + visLen - 1, index: idx });
          currentLine += styled + '  ';
          currentCol += visLen + 2;
        });
        if (currentLine) flushBtnRow();

        footerContentRows.push(cardRow('\x1b[38;2;113;113;122mClick any button • ←/→ + Enter • Shortcut key • c Copy Info • q/Ctrl+C Quit\x1b[0m', true));
      } else {
        const shown = activePrompt.masked ? '*'.repeat(activePrompt.textValue.length) : activePrompt.textValue;
        footerContentRows.push(cardRow(`\x1b[38;2;125;211;252m> ${shown}█${RST}`, true));
        footerContentRows.push(cardRow('\x1b[38;2;113;113;122mType/paste value and press Enter • Ctrl+C Cancel${RST}', true));
      }
    } else {
      footerContentRows.push(cardRow('\x1b[38;2;113;113;122mIdle — waiting for Claude.ai tool calls • ↑/↓ Scroll • u Undo • r Redo • c Copy Info • q/Ctrl+C Quit\x1b[0m', false));
    }

    const footerLines = [
      cardTop(activePrompt ? 'Action Required' : 'Controls', Boolean(activePrompt)),
      ...footerContentRows,
      cardBot(Boolean(activePrompt)),
    ];

    // Map button hitboxes to exact 1-based terminal rows
    const footerStartRow = rows - footerLines.length + 1;
    for (const meta of buttonRowsMeta) {
      const absRow = footerStartRow + 1 + meta.rowOffsetInFooter;
      for (const h of meta.hitboxes) {
        this.hitBoxes.push({ row: absRow, colStart: h.colStart, colEnd: h.colEnd, action: { kind: 'button', index: h.index } });
      }
    }

    // --- 3. Center Activity & Diff Card ---
    const logCardOverhead = 2; // top + bottom border
    const bodyHeight = Math.max(3, rows - headerLines.length - footerLines.length - logCardOverhead);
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

    const logTitle = this.scrollOffset > 0 ? `Activity & Diffs (↑ ${this.scrollOffset} lines)` : 'Activity & Diffs';
    const bodyLines: string[] = [cardTop(logTitle, false)];
    for (let i = 0; i < bodyHeight; i++) {
      bodyLines.push(cardRow(visibleLogs[i] ?? '', false));
    }
    bodyLines.push(cardBot(false));

    process.stdout.write('\x1b[H' + [...headerLines, ...bodyLines, ...footerLines].join('\n'));
  }
}

export const tuiApp = new TuiApp();
