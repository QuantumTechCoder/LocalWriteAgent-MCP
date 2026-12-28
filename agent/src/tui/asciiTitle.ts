const WIDE_TITLE = [
  '██╗      ██████╗  ██████╗ █████╗ ██╗     ██╗    ██╗██████╗ ██╗████████╗███████╗ █████╗  ██████╗ ███████╗███╗   ██╗████████╗      ███╗   ███╗ ██████╗██████╗ ',
  '██║     ██╔═══██╗██╔════╝██╔══██╗██║     ██║    ██║██╔══██╗██║╚══██╔══╝██╔════╝██╔══██╗██╔════╝ ██╔════╝████╗  ██║╚══██╔══╝      ████╗ ████║██╔════╝██╔══██╗',
  '██║     ██║   ██║██║     ███████║██║     ██║ █╗ ██║██████╔╝██║   ██║   █████╗  ███████║██║  ███╗█████╗  ██╔██╗ ██║   ██║   █████╗██╔████╔██║██║     ██████╔╝',
  '██║     ██║   ██║██║     ██╔══██║██║     ██║███╗██║██╔══██╗██║   ██║   ██╔══╝  ██╔══██║██║   ██║██╔══╝  ██║╚██╗██║   ██║   ╚════╝██║╚██╔╝██║██║     ██╔═══╝ ',
  '███████╗╚██████╔╝╚██████╗██║  ██║███████╗╚███╔███╔╝██║  ██║██║   ██║   ███████╗██║  ██║╚██████╔╝███████╗██║ ╚████║   ██║         ██║ ╚═╝ ██║╚██████╗██║     ',
  '╚══════╝ ╚═════╝  ╚═════╝╚═╝  ╚═╝╚══════╝ ╚══╝╚══╝ ╚═╝  ╚═╝╚═╝   ╚═╝   ╚══════╝╚═╝  ╚═╝ ╚═════╝ ╚══════╝╚═╝  ╚═══╝   ╚═╝         ╚═╝     ╚═╝ ╚═════╝╚═╝     ',
];

const COMPACT_TITLE = [
  ' _                _ __      __   _ _         _                    _        __  __  ___ ___ ',
  '| |   ___  __ __ _| |\\ \\    / / _(_) |_ ___  /_\\  __ _ ___ _ _ | |_ ___|  \\/  |/ __| _ \\',
  '| |__/ _ \\/ _/ _` | | \\ \\/\\/ / \'_| |  _/ -_)/ _ \\/ _` / -_) \' \\|  _|___| |\\/| | (__|  _/',
  '|____\\___/\\__\\__,_|_|  \\_/\\_/|_| |_|\\__\\___/_/ \\_\\__, \\___|_||_|\\__|   |_|  |_|\\___|_|  ',
  '                                                 |___/                                   ',
];

// Blue -> Light Blue gradient with cool gray/silver highlights
const GRADIENT_STOPS: ReadonlyArray<readonly [number, number, number]> = [
  [37, 99, 235],   // #2563eb deep blue
  [59, 130, 246],  // #3b82f6 blue
  [96, 165, 250],  // #60a5fa light blue
  [148, 163, 184], // #94a3b8 cool gray tinge
  [125, 211, 252], // #7dd3fc sky blue
  [191, 219, 254], // #bfdbfe ice blue
];

function lerp(a: number, b: number, t: number): number {
  return Math.round(a + (b - a) * t);
}

function colorAt(t: number): string {
  const clamped = Math.max(0, Math.min(1, t));
  const scaled = clamped * (GRADIENT_STOPS.length - 1);
  const idx = Math.min(GRADIENT_STOPS.length - 2, Math.floor(scaled));
  const frac = scaled - idx;
  const c1 = GRADIENT_STOPS[idx]!;
  const c2 = GRADIENT_STOPS[idx + 1]!;
  const r = lerp(c1[0], c2[0], frac);
  const g = lerp(c1[1], c2[1], frac);
  const b = lerp(c1[2], c2[2], frac);
  return `\x1b[38;2;${r};${g};${b}m`;
}

export function getTitleLines(maxWidth: number): string[] {
  if (maxWidth >= WIDE_TITLE[0]!.length + 4) return WIDE_TITLE;
  if (maxWidth >= COMPACT_TITLE[0]!.length + 2) return COMPACT_TITLE;
  return ['LocalWriteAgent-MCP'];
}

export function colorizeGradientLine(line: string, rowFactor = 0): string {
  const len = Math.max(1, line.length - 1);
  let out = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === ' ') {
      out += ' ';
    } else {
      const t = (i / len) * 0.78 + rowFactor * 0.22;
      out += `${colorAt(t)}${ch}`;
    }
  }
  return `${out}\x1b[0m`;
}

/**
 * Ubuntu-bootup style Loading... indicator with 5 dots pulsing red <-> white.
 */
export function renderUbuntuLoading(frame: number, label = 'Loading...'): string {
  const totalDots = 5;
  const active = frame % (totalDots * 2);
  const dots: string[] = [];
  for (let i = 0; i < totalDots; i++) {
    const isLit = active < totalDots ? i <= active : i > active - totalDots;
    // Red (#ef4444) <-> White (#ffffff)
    dots.push(isLit ? '\x1b[38;2;255;255;255m●\x1b[0m' : '\x1b[38;2;239;68;68m●\x1b[0m');
  }
  return `\x1b[1;38;2;226;232;240m${label}\x1b[0m  ${dots.join(' ')}`;
}
