import path from 'node:path';
import {
  DEFAULT_OVERDUE_THRESHOLD_MINUTES,
  ZALO_MODES,
  type ZaloMode,
  type ZaloSender,
} from '../../../shared/src/contracts.js';

export const DEFAULT_ADMIN_PASSWORD = 'admin123';
export const MIN_ADMIN_PASSWORD_LENGTH = 12;
export const KNOWN_PLACEHOLDER_PASSWORDS = new Set([
  'admin123',
  'change_me_to_a_strong_password',
  'changeme',
  'password',
  'password123',
  '12345678',
  '123456789012',
]);

export const DEFAULT_ZALO_REAL_URL = 'https://chat.zalo.me';
export const DEFAULT_SCHEDULER_INTERVAL_MS = 30_000;
export const DEFAULT_SCREENSHOT_RETENTION_DAYS = 30;
export const DEFAULT_SEND_LOG_RETENTION_DAYS = 90;

export interface AppOptions {
  port?: number;
  host?: string;
  dataDir?: string;
  webDistDir?: string;
  zaloMode?: ZaloMode;
  zaloProfileDir?: string;
  zaloRealUrl?: string;
  zaloHeadless?: boolean;
  zaloUserAgent?: string | null;
  fakeZaloUrl?: string | null;
  schedulerIntervalMs?: number;
  screenshotRetentionDays?: number;
  sendLogRetentionDays?: number;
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
  zaloRealUrl: string;
  zaloHeadless: boolean;
  zaloUserAgent: string | null;
  fakeZaloUrl: string | null;
  schedulerIntervalMs: number;
  screenshotRetentionDays: number;
  sendLogRetentionDays: number;
  adminUsername: string;
  adminPassword: string;
  adminPasswordIsDefault: boolean;
  isWeakAdminPassword: boolean;
  requireStrongAdminPassword: boolean;
  cookieSecure: boolean;
  sessionTtlMs: number;
  overdueThresholdMinutes: number;
  disableScheduler: boolean;
  desktopMode: boolean;
  silentLogs: boolean;
}

function parseZaloMode(raw: string | undefined): ZaloMode {
  const trimmed = raw?.trim();
  if (!trimmed) return 'fake';
  if ((ZALO_MODES as readonly string[]).includes(trimmed)) {
    return trimmed as ZaloMode;
  }
  throw new Error(
    `Invalid ZALO_MODE "${trimmed}". Expected one of: ${ZALO_MODES.join(', ')}.`,
  );
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const trimmed = raw?.trim();
  if (!trimmed) return fallback;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.floor(n);
}

function parseNonNegativeInt(raw: string | undefined, fallback: number): number {
  const trimmed = raw?.trim();
  if (!trimmed) return fallback;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.floor(n);
}

function parseSchedulerIntervalMs(raw: string | undefined): number {
  const trimmed = raw?.trim();
  if (!trimmed) return DEFAULT_SCHEDULER_INTERVAL_MS;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 500) {
    throw new Error(
      `Invalid SCHEDULER_INTERVAL_MS "${trimmed}". Expected an integer >= 500.`,
    );
  }
  return n;
}

function isPlaceholderPassword(password: string): boolean {
  const lower = password.trim().toLowerCase();
  return KNOWN_PLACEHOLDER_PASSWORDS.has(lower) || lower.startsWith('change_me');
}

export function isWeakPassword(password: string | undefined): boolean {
  if (!password) return true;
  const trimmed = password.trim();
  if (trimmed.length < MIN_ADMIN_PASSWORD_LENGTH) return true;
  return isPlaceholderPassword(trimmed);
}

export function resolveConfig(options: AppOptions = {}): AppConfig {
  const rawPort = process.env.PORT?.trim();
  const envPort = rawPort ? Number(rawPort) : undefined;
  const port =
    options.port ??
    (envPort !== undefined && Number.isFinite(envPort) && envPort >= 0 ? Math.floor(envPort) : 3001);
  const desktopMode = options.desktopMode ?? process.env.DESKTOP_MODE === 'true';
  const host = options.host ?? (desktopMode ? '127.0.0.1' : process.env.HOST?.trim() || '0.0.0.0');
  const dataDir = path.resolve(options.dataDir ?? process.env.DATA_DIR ?? path.join(process.cwd(), 'data'));
  const screenshotsDir = path.join(dataDir, 'screenshots');
  const webDistDir = path.resolve(options.webDistDir ?? process.env.WEB_DIST_DIR ?? path.join(process.cwd(), 'dist', 'web'));
  const zaloMode =
    options.zaloMode ??
    (process.env.ZALO_MODE?.trim()
      ? parseZaloMode(process.env.ZALO_MODE)
      : desktopMode
        ? 'dry-run'
        : 'fake');
  const zaloProfileDir = path.resolve(
    options.zaloProfileDir ?? process.env.ZALO_PROFILE_DIR ?? path.join(dataDir, 'zalo-profile'),
  );
  const zaloRealUrl = options.zaloRealUrl?.trim() || process.env.ZALO_REAL_URL?.trim() || DEFAULT_ZALO_REAL_URL;
  const zaloHeadless = options.zaloHeadless ?? process.env.ZALO_HEADLESS !== 'false';
  const zaloUserAgent =
    options.zaloUserAgent !== undefined
      ? options.zaloUserAgent?.trim() || null
      : process.env.ZALO_USER_AGENT?.trim() || null;
  const fakeZaloUrl =
    options.fakeZaloUrl !== undefined
      ? options.fakeZaloUrl?.trim() || null
      : process.env.FAKE_ZALO_URL?.trim() || null;
  const schedulerIntervalMs =
    options.schedulerIntervalMs ?? parseSchedulerIntervalMs(process.env.SCHEDULER_INTERVAL_MS);
  const screenshotRetentionDays =
    options.screenshotRetentionDays ??
    parseNonNegativeInt(process.env.SCREENSHOT_RETENTION_DAYS, DEFAULT_SCREENSHOT_RETENTION_DAYS);
  const sendLogRetentionDays =
    options.sendLogRetentionDays ??
    parseNonNegativeInt(process.env.SEND_LOG_RETENTION_DAYS, DEFAULT_SEND_LOG_RETENTION_DAYS);
  const adminUsername = options.adminUsername ?? process.env.ADMIN_USERNAME ?? 'admin';
  const rawAdminPassword = options.adminPassword ?? process.env.ADMIN_PASSWORD;
  const adminPasswordIsDefault = !rawAdminPassword || isPlaceholderPassword(rawAdminPassword);
  const isWeakAdminPassword = isWeakPassword(rawAdminPassword);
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
    zaloRealUrl,
    zaloHeadless,
    zaloUserAgent,
    fakeZaloUrl,
    schedulerIntervalMs,
    screenshotRetentionDays,
    sendLogRetentionDays,
    adminUsername,
    adminPassword,
    adminPasswordIsDefault,
    isWeakAdminPassword,
    requireStrongAdminPassword,
    cookieSecure,
    sessionTtlMs,
    overdueThresholdMinutes,
    disableScheduler,
    desktopMode,
    silentLogs,
  };
}
