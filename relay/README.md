---
title: ClaudeLocalWrite MCP
emoji: ⚡
colorFrom: blue
colorTo: indigo
sdk: gradio
sdk_version: 5.20.0
app_file: app.py
pinned: false
---

# LocalWriteAgent-MCP Relay

Fast, memory-efficient Python + FastAPI + Gradio relay bridging **claude.ai** (via Remote MCP over Streamable HTTP) to your local file system via WebSocket tunnels.

### Endpoints
- **Remote MCP Endpoint**: `POST/GET https://quantumtechcoder-claudelocalwrite-mcp.hf.space/mcp`
- **Agent WebSocket Tunnel**: `wss://quantumtechcoder-claudelocalwrite-mcp.hf.space/connect?key=<10_CHAR_KEY>`
- **Health Check**: `GET https://quantumtechcoder-claudelocalwrite-mcp.hf.space/health`
