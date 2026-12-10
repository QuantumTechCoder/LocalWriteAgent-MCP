import { realpath, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export class DirectoryNotAllowed extends Error {
  readonly code = 'DIRECTORY_NOT_ALLOWED';

  constructor() {
    super('The workspace must be an existing directory within an approved root.');
  }
}

function contains(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export async function resolveWorkspace(input: unknown, roots: readonly string[]): Promise<string> {
  if (typeof input !== 'string' || !path.isAbsolute(input) || input.split(/[\\/]/).includes('..')) {
    throw new DirectoryNotAllowed();
  }
  try {
    const target = await realpath(input);
    const home = await realpath(os.homedir());
    if (target === home || target === path.parse(target).root || !(await stat(target)).isDirectory()) {
      throw new DirectoryNotAllowed();
    }
    for (const root of roots) {
      const canonicalRoot = await realpath(root).catch(() => null);
      if (canonicalRoot && canonicalRoot !== home && canonicalRoot !== path.parse(canonicalRoot).root &&
          contains(canonicalRoot, target)) return target;
    }
  } catch {
    throw new DirectoryNotAllowed();
  }
  throw new DirectoryNotAllowed();
}
