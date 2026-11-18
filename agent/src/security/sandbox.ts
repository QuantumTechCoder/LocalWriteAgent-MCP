import fs from 'node:fs';
import path from 'node:path';

export class SandboxManager {
  private canonicalCwd: string;

  constructor(baseDir: string) {
    try {
      this.canonicalCwd = fs.realpathSync(baseDir);
    } catch {
      this.canonicalCwd = path.resolve(baseDir);
    }
  }

  public getCanonicalCwd(): string {
    return this.canonicalCwd;
  }

  /**
   * Resolve a target path to its canonical realpath.
   * If the file does not exist yet (e.g. creating a new file),
   * canonicalizes the deepest existing parent directory and appends the filename.
   */
  public resolveCanonicalPath(targetPath: string): string {
    const absolute = path.isAbsolute(targetPath)
      ? path.normalize(targetPath)
      : path.normalize(path.join(this.canonicalCwd, targetPath));

    // Check if the exact path exists
    try {
      return fs.realpathSync(absolute);
    } catch {
      // Path does not exist yet. Traverse up to find deepest existing directory.
      let current = path.dirname(absolute);
      const parts = [path.basename(absolute)];

      while (current !== path.dirname(current)) {
        try {
          const canonicalParent = fs.realpathSync(current);
          return path.join(canonicalParent, ...parts);
        } catch {
          parts.unshift(path.basename(current));
          current = path.dirname(current);
        }
      }

      return absolute;
    }
  }

  /**
   * Determine if the canonical path resides inside the canonical CWD
   */
  public isInsideCwd(targetPath: string): boolean {
    const canonical = this.resolveCanonicalPath(targetPath);
    const cwd = this.canonicalCwd;

    if (process.platform === 'win32') {
      const canonicalLower = canonical.toLowerCase();
      const cwdLower = cwd.toLowerCase();
      return (
        canonicalLower === cwdLower ||
        canonicalLower.startsWith(cwdLower + path.sep)
      );
    }

    return canonical === cwd || canonical.startsWith(cwd + path.sep);
  }

  /**
   * Get relative path from CWD for display purposes
   */
  public getRelativeDisplayPath(targetPath: string): string {
    const canonical = this.resolveCanonicalPath(targetPath);
    if (this.isInsideCwd(canonical)) {
      return path.relative(this.canonicalCwd, canonical) || '.';
    }
    return canonical;
  }
}
