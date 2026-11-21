import path from 'node:path';

const SENSITIVE_FILENAME_PATTERNS = [
  /^\.env(\..+)?$/i,                               // .env, .env.local, .env.production, etc.
  /\.(pem|key|pfx|p12|cer|crt|keystore|jks)$/i,    // Certificates, keystores & private keys
  /^id_(rsa|dsa|ecdsa|ed25519)(.*)$/i,              // SSH private/public keys
  /^credentials(\..+)?$/i,                          // credentials.json, credentials.yml
  /^secrets(\..+)?$/i,                              // secrets.json, secrets.yml
  /^service-account(.*)\.json$/i,                   // GCP service account keys
  /^\.htpasswd$/i,                                  // htpasswd files
  /^\.netrc$/i,                                     // netrc credentials
  /^\.npmrc$/i,                                     // npm auth tokens
  /^\.pypirc$/i,                                    // PyPI auth tokens
  /^\.git-credentials$/i,                           // Global git credentials
  /\.tfstate(\.backup)?$/i,                         // Terraform state files
  /\.ovpn$/i,                                       // OpenVPN config
  /^(consolehost_history\.txt|\.bash_history|\.zsh_history)$/i, // Shell histories
];

export function isSensitivePath(filePath: string): { isSensitive: boolean; reason?: string } {
  const normalized = '/' + filePath.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
  const filename = path.basename(filePath);

  // Check specific filenames or extensions
  for (const pattern of SENSITIVE_FILENAME_PATTERNS) {
    if (pattern.test(filename)) {
      return { isSensitive: true, reason: `Matches sensitive pattern: ${filename}` };
    }
  }

  // Check Git credentials and config
  if (normalized.includes('/.git/config') || normalized.includes('/.git/credentials') || normalized.includes('/.git-credentials')) {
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

  // Check Docker credentials
  if (normalized.includes('/.docker/config.json')) {
    return { isSensitive: true, reason: 'Docker configuration / auth file' };
  }

  // Check Kubernetes config
  if (normalized.includes('/.kube/config')) {
    return { isSensitive: true, reason: 'Kubernetes kubeconfig file' };
  }

  // Check VS Code workspace/global settings with potential secrets
  if (normalized.includes('/.vscode/settings.json')) {
    return { isSensitive: true, reason: 'VS Code settings file' };
  }

  // Check PSReadLine history
  if (normalized.includes('psreadline')) {
    return { isSensitive: true, reason: 'PowerShell PSReadLine history' };
  }

  return { isSensitive: false };
}
