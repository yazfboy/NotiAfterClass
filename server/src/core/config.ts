import path from 'node:path';
import {
  DEFAULT_OVERDUE_THRESHOLD_MINUTES,
  ZALO_MODES,
  type ZaloMode,
  type ZaloSender,
} from '../../../shared/src/contracts.js';

export const DEFAULT_ADMIN_PASSWORD = 'admin123';

export interface AppOptions {
  port?: number;
  host?: string;
  dataDir?: string;
  webDistDir?: string;
  zaloMode?: ZaloMode;
  zaloProfileDir?: string;
  adminUsername?: string;
  adminPassword?: string;
  requireStrongAdminPassword?: boolean;
  cookieSecure?: boolean;
  sessionTtlMs?: number;
  overdueThresholdMinutes?: number;
  disableScheduler?: boolean;
  desktopMode?: boolean;
  silentLogs?: boolean;
  zaloSender?: ZaloSender;
  now?: () => Date;
}

export interface AppConfig {
  port: number;
  host: string;
  dataDir: string;
  screenshotsDir: string;
  webDistDir: string;
  zaloMode: ZaloMode;
  zaloProfileDir: string;
  adminUsername: string;
  adminPassword: string;
  adminPasswordIsDefault: boolean;
  requireStrongAdminPassword: boolean;
  cookieSecure: boolean;
  sessionTtlMs: number;
  overdueThresholdMinutes: number;
  disableScheduler: boolean;
  desktopMode: boolean;
  silentLogs: boolean;
}

function parseZaloMode(raw: string | undefined): ZaloMode {
  if (raw && (ZALO_MODES as readonly string[]).includes(raw)) {
    return raw as ZaloMode;
  }
  return 'fake';
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.floor(n);
}

export function resolveConfig(options: AppOptions = {}): AppConfig {
  const envPort = process.env.PORT !== undefined ? Number(process.env.PORT) : undefined;
  const port = options.port ?? (envPort !== undefined && Number.isFinite(envPort) && envPort >= 0 ? envPort : 3001);
  const host = options.host ?? process.env.HOST ?? '0.0.0.0';
  const dataDir = path.resolve(options.dataDir ?? process.env.DATA_DIR ?? path.join(process.cwd(), 'data'));
  const screenshotsDir = path.join(dataDir, 'screenshots');
  const webDistDir = path.resolve(options.webDistDir ?? process.env.WEB_DIST_DIR ?? path.join(process.cwd(), 'dist', 'web'));
  const desktopMode = options.desktopMode ?? process.env.DESKTOP_MODE === 'true';
  const zaloMode = options.zaloMode ?? (process.env.ZALO_MODE ? parseZaloMode(process.env.ZALO_MODE) : desktopMode ? 'dry-run' : 'fake');
  const zaloProfileDir = path.resolve(
    options.zaloProfileDir ?? process.env.ZALO_PROFILE_DIR ?? path.join(dataDir, 'zalo-profile'),
  );
  const adminUsername = options.adminUsername ?? process.env.ADMIN_USERNAME ?? 'admin';
  const rawAdminPassword = options.adminPassword ?? process.env.ADMIN_PASSWORD;
  const adminPasswordIsDefault = !rawAdminPassword || rawAdminPassword === DEFAULT_ADMIN_PASSWORD;
  const adminPassword = rawAdminPassword ?? DEFAULT_ADMIN_PASSWORD;
  const requireStrongAdminPassword =
    options.requireStrongAdminPassword ?? process.env.REQUIRE_STRONG_ADMIN_PASSWORD === 'true';
  const cookieSecure = options.cookieSecure ?? process.env.COOKIE_SECURE === 'true';
  const sessionTtlMs = options.sessionTtlMs ?? parsePositiveInt(process.env.SESSION_TTL_MS, 7 * 24 * 60 * 60 * 1000);
  const overdueThresholdMinutes =
    options.overdueThresholdMinutes ??
    parsePositiveInt(process.env.OVERDUE_THRESHOLD_MINUTES, DEFAULT_OVERDUE_THRESHOLD_MINUTES);
  const disableScheduler = options.disableScheduler ?? process.env.DISABLE_SCHEDULER === 'true';
  const silentLogs = options.silentLogs ?? false;

  return {
    port,
    host,
    dataDir,
    screenshotsDir,
    webDistDir,
    zaloMode,
    zaloProfileDir,
    adminUsername,
    adminPassword,
    adminPasswordIsDefault,
    requireStrongAdminPassword,
    cookieSecure,
    sessionTtlMs,
    overdueThresholdMinutes,
    disableScheduler,
    desktopMode,
    silentLogs,
  };
}
