# Contributing to LocalWriteAgent-MCP

Thank you for your interest in contributing to LocalWriteAgent-MCP!

## Development Setup

### Prerequisites
- Node.js (v20 or newer)
- Python 3.10+ (for `/relay`)
- npm / Git

### Getting Started

1. Fork and clone the repository:
   ```bash
   git clone https://github.com/<your-username>/LocalWriteAgent-MCP.git
   cd LocalWriteAgent-MCP
   ```

2. Install dependencies:
   ```bash
   npm install
   ```

3. Build the local agent package:
   ```bash
   npm run build
   ```

4. Run tests:
   ```bash
   npm test
   ```

## Pull Request Guidelines

- Ensure all automated tests pass (`npm test`).
- Write tests for any new tool or security sandbox functionality.
- Keep commits descriptive and follow conventional commits (e.g., `feat:`, `fix:`, `docs:`, `refactor:`).
- Verify that changes do not compromise the zero-knowledge security guarantees of the relay.
