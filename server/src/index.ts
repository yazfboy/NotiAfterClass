import { createApp } from './app.js';
import { resolveConfig } from './core/config.js';
import { createLogger } from './core/logger.js';

const preConfig = resolveConfig();
const preLogger = createLogger(preConfig.silentLogs);
const isWeakAdminPassword = preConfig.adminPasswordIsDefault || preConfig.adminPassword.length < 8;
const mustEnforceStrongPassword =
  !preConfig.desktopMode &&
  (preConfig.requireStrongAdminPassword ||
    (process.env.NODE_ENV === 'production' && preConfig.zaloMode === 'real'));

if (mustEnforceStrongPassword && isWeakAdminPassword) {
  preLogger.error(
    'Refusing to start: ADMIN_PASSWORD must be explicitly configured with a strong value (at least 8 characters, not the default) when running in production with ZALO_MODE=real or when REQUIRE_STRONG_ADMIN_PASSWORD=true.',
    { zalo_mode: preConfig.zaloMode, node_env: process.env.NODE_ENV ?? 'development' },
  );
  process.exit(1);
}

const instance = createApp();
const { logger } = instance.context;

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info('Shutting down server', { signal });
  await instance.close();
  process.exit(0);
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});

instance.start().catch((err) => {
  logger.error('Failed to start server', {
    message: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});
