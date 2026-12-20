import { redactOpenCode } from './redact.js';

export interface TaskReport {
  summary: string;
  acceptance_criteria: { criterion: string; status: 'met' | 'not_met' | 'unknown'; evidence: string }[];
  warnings: string[];
  blockers: string[];
  next_actions: string[];
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string')
    .slice(0, 12).map((item) => redactOpenCode(item).slice(0, 300)) : [];
}

export function taskReport(text: string, criteria: readonly string[]): TaskReport {
  const report: TaskReport = {
    summary: redactOpenCode(text).slice(0, 1500),
    acceptance_criteria: criteria.map((criterion) => ({ criterion, status: 'unknown', evidence: '' })),
    warnings: ['FINAL_REPORT_MISSING'],
    blockers: [],
    next_actions: [],
  };
  const block = /<final_report>\s*([\s\S]+?)\s*<\/final_report>/.exec(text);
  if (!block?.[1] || block[1].length > 32_000) return report;
  try {
    const value: unknown = JSON.parse(block[1]);
    if (!value || typeof value !== 'object' || !('summary' in value) || typeof value.summary !== 'string') return report;
    const parsed = value as Record<string, unknown>;
    report.summary = redactOpenCode(value.summary).slice(0, 1500);
    report.warnings = strings(parsed.warnings);
    report.blockers = strings(parsed.blockers);
    report.next_actions = strings(parsed.next_actions);
    const observed = parsed.acceptance_criteria;
    if (Array.isArray(observed)) {
      for (const item of report.acceptance_criteria) {
        const evaluation = observed.find((check) => check && typeof check === 'object' && check.criterion === item.criterion);
        if (evaluation?.status === 'met' || evaluation?.status === 'not_met') item.status = evaluation.status;
        if (typeof evaluation?.evidence === 'string') item.evidence = redactOpenCode(evaluation.evidence).slice(0, 300);
      }
    }
    return report;
  } catch {
    return report;
  }
}
