export const CONFIG = {
  PORT: parseInt(process.env.PORT || '3000', 10),
  HEARTBEAT_INTERVAL_MS: 25_000, // 25 seconds ping/pong to prevent Render idle timeout
  REQUEST_TIMEOUT_MS: 45_000,    // 45 seconds tool execution timeout
  MAX_FAILED_ATTEMPTS: 20,       // Max failed key lookups before rate limiting
  RATE_LIMIT_WINDOW_MS: 5 * 60 * 1000, // 5 minute window for rate limiting
  KEY_REGEX: /^[A-Z0-9]{10}$/,   // 10-char uppercase alphanumeric session key
} as const;
