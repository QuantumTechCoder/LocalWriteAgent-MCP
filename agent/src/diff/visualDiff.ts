import chalk from 'chalk';

export class VisualDiff {
  /**
   * Render a unified line-by-line diff between old and new text
   */
  public static renderTextDiff(filename: string, oldText: string, newText: string): void {
    console.log(chalk.bold.cyan(`\n╭─── DIFF PREVIEW: ${filename} ─────────────────────────────`));

    const oldLines = oldText ? oldText.split(/\r?\n/) : [];
    const newLines = newText ? newText.split(/\r?\n/) : [];

    if (oldLines.length === 0) {
      console.log(chalk.green(`  +++ New File (${newLines.length} lines)`));
      const preview = newLines.slice(0, 20);
      for (const line of preview) {
        console.log(chalk.green(`+ ${line}`));
      }
      if (newLines.length > 20) {
        console.log(chalk.dim(`  ... (${newLines.length - 20} more lines)`));
      }
      console.log(chalk.bold.cyan(`╰──────────────────────────────────────────────────────────\n`));
      return;
    }

    // Simple Myers or LCS-like block comparison for clean terminal preview
    const diffBlocks = this.computeLineDiff(oldLines, newLines);

    let printedLines = 0;
    const maxPrint = 40;

    for (const block of diffBlocks) {
      if (printedLines >= maxPrint) {
        console.log(chalk.dim(`  ... [Diff truncated to avoid flooding terminal]`));
        break;
      }

      if (block.type === 'delete') {
        console.log(chalk.red(`- ${block.line}`));
        printedLines++;
      } else if (block.type === 'add') {
        console.log(chalk.green(`+ ${block.line}`));
        printedLines++;
      } else if (block.type === 'context') {
        console.log(chalk.dim(`  ${block.line}`));
        printedLines++;
      }
    }

    console.log(chalk.bold.cyan(`╰──────────────────────────────────────────────────────────\n`));
  }

  /**
   * Render patch diff showing target text replaced with replacement text
   */
  public static renderPatchDiff(
    filename: string,
    targetText: string,
    replacementText: string,
    fileContent?: string
  ): void {
    console.log(chalk.bold.yellow(`\n╭─── PATCH PREVIEW: ${filename} ────────────────────────────`));

    const targetLines = targetText.split(/\r?\n/);
    const replacementLines = replacementText.split(/\r?\n/);

    // If file content is provided, display line context
    if (fileContent) {
      const index = fileContent.indexOf(targetText);
      if (index !== -1) {
        const lineNum = fileContent.substring(0, index).split(/\r?\n/).length;
        console.log(chalk.dim(`  @@ Line ~${lineNum} @@`));
      }
    }

    for (const line of targetLines) {
      console.log(chalk.red(`- ${line}`));
    }
    for (const line of replacementLines) {
      console.log(chalk.green(`+ ${line}`));
    }

    console.log(chalk.bold.yellow(`╰──────────────────────────────────────────────────────────\n`));
  }

  /**
   * Render deletion warning
   */
  public static renderDeletePreview(filename: string, stats?: { size: number; lines: number }): void {
    console.log(chalk.bold.red(`\n╭─── DELETE WARNING: ${filename} ───────────────────────────`));
    console.log(chalk.red(`  File will be permanently deleted!`));
    if (stats) {
      console.log(chalk.dim(`  Size: ${stats.size} bytes | Lines: ${stats.lines}`));
    }
    console.log(chalk.bold.red(`╰──────────────────────────────────────────────────────────\n`));
  }

  private static computeLineDiff(
    oldLines: string[],
    newLines: string[]
  ): Array<{ type: 'add' | 'delete' | 'context'; line: string }> {
    const result: Array<{ type: 'add' | 'delete' | 'context'; line: string }> = [];

    // Fast-path for complete replace
    let i = 0;
    let j = 0;

    while (i < oldLines.length || j < newLines.length) {
      if (i < oldLines.length && j < newLines.length && oldLines[i] === newLines[j]) {
        // Keep limited context lines
        result.push({ type: 'context', line: oldLines[i]! });
        i++;
        j++;
      } else {
        // Collect deletions and additions
        if (i < oldLines.length && (j >= newLines.length || !newLines.slice(j, j + 5).includes(oldLines[i]!))) {
          result.push({ type: 'delete', line: oldLines[i]! });
          i++;
        } else if (j < newLines.length) {
          result.push({ type: 'add', line: newLines[j]! });
          j++;
        } else if (i < oldLines.length) {
          result.push({ type: 'delete', line: oldLines[i]! });
          i++;
        }
      }
    }

    return result;
  }
}
