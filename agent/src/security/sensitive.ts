import path from 'node:path';

const SENSITIVE_FILENAME_PATTERNS = [
  /^\.env(\..+)?$/i,                     // .env, .env.local, .env.production, etc.
  /\.(pem|key|pfx|p12|cer|crt)$/i,        // Certificates & private keys
  /^id_(rsa|dsa|ecdsa|ed25519)(.*)$/i,    // SSH private/public keys
  /^credentials(\..+)?$/i,                // credentials.json, credentials.yml
  /^secrets(\..+)?$/i,                    // secrets.json, secrets.yml
  /^service-account(.*)\.json$/i,         // GCP service account keys
  /^\.htpasswd$/i,                        // htpasswd files
  /^\.netrc$/i,                           // netrc credentials
];

export function isSensitivePath(filePath: string): { isSensitive: boolean; reason?: string } {
  const normalized = filePath.replace(/\\/g, '/');
  const filename = path.basename(filePath);

  // Check specific filenames or extensions
  for (const pattern of SENSITIVE_FILENAME_PATTERNS) {
    if (pattern.test(filename)) {
      return { isSensitive: true, reason: `Matches sensitive pattern: ${filename}` };
    }
  }

  // Check .git sensitive paths
  if (normalized.includes('/.git/config') || normalized.includes('/.git/credentials')) {
    return { isSensitive: true, reason: 'Git configuration / credentials file' };
  }

  // Check SSH folder paths
  if (normalized.includes('/.ssh/')) {
    return { isSensitive: true, reason: 'SSH directory file' };
  }

  // Check AWS / Cloud credentials paths
  if (normalized.includes('/.aws/credentials') || normalized.includes('/.aws/config')) {
    return { isSensitive: true, reason: 'AWS credentials file' };
  }

  return { isSensitive: false };
}
