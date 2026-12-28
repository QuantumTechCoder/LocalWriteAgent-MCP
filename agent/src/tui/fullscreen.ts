import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export async function isTerminalFullscreen(): Promise<boolean> {
  const cols = process.stdout.columns ?? 80;
  const rows = process.stdout.rows ?? 24;
  if (process.platform === 'win32') {
    try {
      const script = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class LwaWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
}
"@
$h = [LwaWin]::GetForegroundWindow()
if ([LwaWin]::IsZoomed($h)) { "true"; exit 0 }
$r = New-Object LwaWin+RECT
[void][LwaWin]::GetWindowRect($h, [ref]$r)
$w = $r.Right - $r.Left; $ht = $r.Bottom - $r.Top
Add-Type -AssemblyName System.Windows.Forms
$s = [System.Windows.Forms.Screen]::FromHandle($h).Bounds
if ($w -ge ($s.Width * 0.95) -and $ht -ge ($s.Height * 0.92)) { "true" } else { "false" }
`.trim();
      const { stdout } = await exec('powershell', ['-NoProfile', '-Command', script], {
        timeout: 2_000,
        windowsHide: true,
      });
      return stdout.trim().toLowerCase() === 'true';
    } catch {
      return cols >= 135 && rows >= 34;
    }
  }
  return cols >= 135 && rows >= 34;
}

export async function maximizeTerminal(): Promise<void> {
  if (process.stdout.isTTY) {
    // xterm / Windows Terminal / iTerm2 window maximize escape sequence
    process.stdout.write('\x1b[9;1t');
  }
  if (process.platform === 'win32') {
    try {
      const script = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class LwaMax {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
}
"@
$h = [LwaMax]::GetForegroundWindow()
if ($h -ne [IntPtr]::Zero) { [void][LwaMax]::ShowWindowAsync($h, 3) }
`.trim();
      await exec('powershell', ['-NoProfile', '-Command', script], {
        timeout: 2_000,
        windowsHide: true,
      });
    } catch {
      // Ignore if window handle cannot be maximized
    }
  }
}
