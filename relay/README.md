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

### Self-host with Docker Compose

From the repository root, copy `.env.example` to `.env`, set `RELAY_PORT` to the host port you want, then start the relay:

```sh
cp -n .env.example .env
# Edit RELAY_PORT in .env before starting.
docker compose up -d --build --wait
```

Compose publishes `RELAY_BIND_ADDRESS:RELAY_PORT` on the host; the container listens on `7860`. The default is `127.0.0.1:7860`. If Cloudflare Tunnel runs on the same host, point it at `http://127.0.0.1:<RELAY_PORT>`.

Use `docker compose --env-file /path/to/relay.env up -d --build --wait` if your deployment keeps the environment file outside the checkout.

The OpenCode connector is at `/mcp/opencode`, the file connector is at `/mcp`, and `/health` is the health check. OpenCode and its Docker task workers run on the LocalWriteAgent machine.

### Endpoints

Replace `mcp.example.com` with your public HTTPS hostname:

- **Claude.ai file connector:** `https://mcp.example.com/mcp`
- **Claude.ai OpenCode connector:** `https://mcp.example.com/mcp/opencode`
- **Listener:** `--relay wss://mcp.example.com`. The CLI appends `/connect` and sends the key in the WebSocket `Authorization` header.
- **Health check:** `GET https://mcp.example.com/health`
