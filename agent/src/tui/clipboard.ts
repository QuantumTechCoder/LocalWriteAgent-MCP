import { spawn } from 'node:child_process';

function runClip(cmd: string, args: string[], text: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const child = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
      child.on('error', () => resolve(false));
      child.on('exit', (code) => resolve(code === 0));
      child.stdin.end(text, 'utf8');
    } catch {
      resolve(false);
    }
  });
}

export async function copyToClipboard(text: string): Promise<boolean> {
  // OSC 52 fallback for modern terminals (Windows Terminal, iTerm2, kitty, tmux)
  if (process.stdout.isTTY) {
    const b64 = Buffer.from(text, 'utf8').toString('base64');
    process.stdout.write(`\x1b]52;c;${b64}\x07`);
  }
  if (process.platform === 'win32') {
    if (await runClip('powershell', ['-NoProfile', '-Command', '$input | Set-Clipboard'], text)) return true;
    return await runClip('clip', [], text);
  }
  if (process.platform === 'darwin') {
    return await runClip('pbcopy', [], text);
  }
  return (await runClip('wl-copy', [], text)) ||
    (await runClip('xclip', ['-selection', 'clipboard'], text)) ||
    (await runClip('xsel', ['--clipboard', '--input'], text));
}
