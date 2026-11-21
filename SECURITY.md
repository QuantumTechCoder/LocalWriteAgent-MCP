# Security Policy

## Security Model & Zero-Knowledge Architecture

LocalWriteAgent-MCP is engineered around strict data minimization and local control:

1. **Zero-Knowledge Relay**:
   - The cloud relay operates purely as a transit broker.
   - It maintains in-memory connections only.
   - File contents, directory structures, code diffs, and tool arguments are never stored in databases, caches, or persistent disk storage.
   - Operational logs strictly track high-level events (e.g., tool dispatch, connection count, round-trip durations) with session identifiers masked.

2. **Local Sandboxing**:
   - The local listener resolves all filesystem paths to their canonical form using `fs.realpathSync`.
   - Path traversal attempts (e.g., `../` escapes, symlink redirects) outside the configured working directory are denied.

3. **Sensitive File Protection**:
   - Access to sensitive filenames (`.env*`, `*.pem`, `id_rsa*`, `.git/config`, credential files) is blocked by default and requires explicit interactive developer approval, even inside the current working directory.

4. **Interactive Edit Filter (`--filter`)**:
   - When filter mode is enabled, any write, patch, or deletion operation requires explicit approval via an interactive terminal diff preview.

## Reporting a Vulnerability

If you discover a potential security vulnerability in this project, please report it privately:

- Contact the maintainers by opening a private security advisory on GitHub: [Security Advisories](https://github.com/QuantumTechCoder/LocalWriteAgent-MCP/security/advisories).
- Please provide detailed steps to reproduce the issue and any relevant system configurations.
- We will acknowledge receipt within 48 hours and coordinate remediation.
