const patterns = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\b(?:sk-|ghp_|github_pat_|AKIA)[a-zA-Z0-9_-]{8,}\b/g,
  /\bBearer\s+[^\s"',;]+/gi,
  /\bpassword\s*=\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
];

export function redactOpenCode(text: string, env: NodeJS.ProcessEnv = process.env): string {
  for (const value of Object.values(env).filter((value): value is string => !!value && value.length > 8)
    .sort((a, b) => b.length - a.length)) {
    text = text.replaceAll(value, '[REDACTED]');
  }
  for (const pattern of patterns) text = text.replace(pattern, '[REDACTED]');
  return text;
}
