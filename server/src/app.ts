import fs from 'node:fs';
import path from 'node:path';
import type { Server } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { TIMEZONE, type HealthResponse, type ZaloSender } from '../../shared/src/contracts.js';
import {
  AuthService,
  createLoginHandler,
  createProtectedAuthRouter,
} from './core/auth.js';
import { createClassesRouter } from './core/classes.js';
import { resolveConfig, type AppConfig, type AppOptions } from './core/config.js';
import { getActiveOpState, type AppContext, type ModuleDefinition } from './core/context.js';
import { openDatabase } from './core/db.js';
import { createErrorHandler } from './core/errors.js';
import { createLogger } from './core/logger.js';
import { createMaintenanceRouter } from './core/maintenance.js';
import { createExcelModule } from './modules/excel/index.js';
import { createLessonsModule, recoverStuckSendingLessons } from './modules/lessons/index.js';
import { createSchedulerModule } from './modules/scheduler/index.js';
import { createTemplatesModule } from './modules/templates/index.js';
import {
  createDefaultZaloSender,
  createZaloModule,
  runRetentionCleanup,
} from './modules/zalo/index.js';

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const LOOPBACK_HOST_HEADER_REGEX = /^(127\.0\.0\.1|localhost|\[::1\])(?::(\d{1,5}))?$/i;

function isAllowedDesktopHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  const match = LOOPBACK_HOST_HEADER_REGEX.exec(hostHeader.trim());
  if (!match) return false;
  if (match[2] !== undefined) {
    const port = Number(match[2]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  }
  return true;
}

function createSecurityHeadersMiddleware(cookieSecure: boolean) {
  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "object-src 'none'",
  ].join('; ');

  return (_req: Request, res: Response, next: NextFunction): void => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Content-Security-Policy', csp);
    if (cookieSecure) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  };
}

function csrfProtectionMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (!STATE_CHANGING_METHODS.has(req.method.toUpperCase())) {
    next();
    return;
  }

  const originHeader = req.headers.origin;
  const secFetchSite = req.headers['sec-fetch-site'];
  const hasOrigin = typeof originHeader === 'string' && originHeader.trim().length > 0;
  const hasSecFetchSite = typeof secFetchSite === 'string' && secFetchSite.trim().length > 0;

  // Allow non-browser clients (Node fetch, curl, Electron IPC/main) that omit both headers.
  if (!hasOrigin && !hasSecFetchSite) {
    next();
    return;
  }

  if (hasSecFetchSite) {
    const fetchSite = secFetchSite.trim().toLowerCase();
    if (fetchSite !== 'same-origin' && fetchSite !== 'none') {
      res.status(403).json({
        error: 'Yêu cầu bị từ chối do chính sách bảo vệ CSRF.',
        code: 'CSRF_REJECTED',
      });
      return;
    }
  }

  if (hasOrigin) {
    const rawOrigin = originHeader.trim();
    if (rawOrigin.toLowerCase() === 'null') {
      res.status(403).json({
        error: 'Yêu cầu bị từ chối do Origin không hợp lệ.',
        code: 'CSRF_REJECTED',
      });
      return;
    }
    const reqHost = req.headers.host?.trim().toLowerCase();
    if (!reqHost) {
      res.status(403).json({
        error: 'Yêu cầu bị từ chối do thiếu Host header.',
        code: 'CSRF_REJECTED',
      });
      return;
    }
    try {
      const originUrl = new URL(rawOrigin);
      if (originUrl.host.toLowerCase() !== reqHost) {
        res.status(403).json({
          error: 'Yêu cầu bị từ chối do Origin không khớp với máy chủ.',
          code: 'CSRF_REJECTED',
        });
        return;
      }
    } catch {
      res.status(403).json({
        error: 'Yêu cầu bị từ chối do Origin không hợp lệ.',
        code: 'CSRF_REJECTED',
      });
      return;
    }
  }

  next();
}

export interface AppInstance {
  app: Express;
  config: AppConfig;
  db: DatabaseSync;
  context: AppContext;
  authService: AuthService;
  start(): Promise<{ port: number; server: Server }>;
  close(): Promise<void>;
}

export function createApp(options: AppOptions = {}): AppInstance {
  const config = resolveConfig(options);
  const logger = createLogger(config.silentLogs);
  const now = options.now ?? (() => new Date());

  if (!config.desktopMode && config.zaloMode === 'real' && config.isWeakAdminPassword) {
    logger.warn(
      'SECURITY WARNING: ZALO_MODE=real is active while ADMIN_PASSWORD is unset, placeholder, or shorter than 12 characters. Set a strong ADMIN_PASSWORD before exposing online.',
      { zalo_mode: config.zaloMode },
    );
  }

  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(config.screenshotsDir, { recursive: true });

  const db = openDatabase(config.dataDir);
  const startupIso = now().toISOString();

  // FIX-05: Recover any lessons stuck in 'sending' from a previous crash/restart.
  const recoveredSending = recoverStuckSendingLessons(db, startupIso);
  if (recoveredSending > 0) {
    logger.warn('Recovered stuck sending lessons on startup', {
      recovered: recoveredSending,
    });
  }

  // UPG-01: Optional startup retention cleanup for old send logs and unreferenced screenshots.
  if (config.screenshotRetentionDays > 0 || config.sendLogRetentionDays > 0) {
    try {
      const cleanup = runRetentionCleanup(db, config.screenshotsDir, {
        screenshotRetentionDays: config.screenshotRetentionDays,
        sendLogRetentionDays: config.sendLogRetentionDays,
        now,
      });
      if (cleanup.deletedLogs > 0 || cleanup.deletedScreenshots > 0) {
        logger.info('Startup retention cleanup completed', cleanup);
      }
    } catch (err) {
      logger.warn('Startup retention cleanup failed', {
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const authService = new AuthService(config, now);

  let currentZaloSender: ZaloSender =
    options.zaloSender ?? createDefaultZaloSender(config.zaloMode, now);

  const activeOpState = getActiveOpState(db);

  const context: AppContext = {
    db,
    config,
    dataDir: config.dataDir,
    screenshotsDir: config.screenshotsDir,
    now,
    logger,
    activeOpState,
    get zaloSender() {
      return currentZaloSender;
    },
    setZaloSender(sender: ZaloSender) {
      currentZaloSender = sender;
    },
  };

  const app = express();
  app.disable('x-powered-by');
  app.use(createSecurityHeadersMiddleware(config.cookieSecure));

  if (config.desktopMode) {
    app.use((req, res, next) => {
      if (!isAllowedDesktopHost(req.headers.host)) {
        res.status(403).json({
          error: 'Host header không hợp lệ cho chế độ desktop.',
          code: 'FORBIDDEN_HOST',
        });
        return;
      }
      next();
    });
  }

  // Public routes: health check & login
  app.get('/api/health', (_req, res) => {
    try {
      db.prepare('SELECT 1 AS ok').get();
      const payload: HealthResponse = {
        ok: true,
        timezone: TIMEZONE,
        zalo_mode: config.zaloMode,
        desktop_mode: config.desktopMode,
        timestamp: now().toISOString(),
      };
      res.status(200).json(payload);
    } catch (err) {
      logger.error('Health check database query failed', {
        message: err instanceof Error ? err.message : String(err),
      });
      res.status(503).json({
        ok: false,
        error: 'Cơ sở dữ liệu không khả dụng.',
        code: 'DB_UNAVAILABLE',
        timezone: TIMEZONE,
        zalo_mode: config.zaloMode,
        desktop_mode: config.desktopMode,
        timestamp: now().toISOString(),
      });
    }
  });

  // CSRF guard applies to all state-changing /api/* routes (including login/logout)
  app.use('/api', csrfProtectionMiddleware);

  // Strict 16kb JSON limit for login endpoint before general 5mb JSON parser
  app.post(
    '/api/auth/login',
    express.json({ limit: '16kb' }),
    createLoginHandler(authService),
  );

  app.use(express.json({ limit: '5mb' }));

  // Protect ALL other /api/* routes (including core CRUD, auth/me, logout, and all 5 modules)
  app.use('/api', authService.requireAuth);

  app.use('/api/auth', createProtectedAuthRouter(authService));
  app.use('/api/classes', createClassesRouter(db, now));

  const excelModule = createExcelModule(context);
  const lessonsModule = createLessonsModule(context);
  const templatesModule = createTemplatesModule(context);
  const schedulerModule = createSchedulerModule(context);
  const zaloModule = createZaloModule(context);

  const modules: ModuleDefinition[] = [
    excelModule,
    lessonsModule,
    templatesModule,
    schedulerModule,
    zaloModule,
  ];

  app.use('/api/excel', excelModule.router);
  app.use('/api/lessons', lessonsModule.router);
  app.use('/api/templates', templatesModule.router);
  app.use('/api/scheduler', schedulerModule.router);
  app.use('/api/zalo', zaloModule.router);
  app.use(
    '/api/system',
    createMaintenanceRouter(context, { resetZaloSession: zaloModule.resetSession }),
  );

  // Unknown API route returns JSON 404 (never falls through to SPA HTML)
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Không tìm thấy endpoint API.', code: 'NOT_FOUND' });
  });

  // Static frontend build (when built)
  const indexHtmlPath = path.join(config.webDistDir, 'index.html');
  if (fs.existsSync(indexHtmlPath)) {
    app.use(express.static(config.webDistDir));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(indexHtmlPath);
    });
  }

  app.use(createErrorHandler(logger));

  let server: Server | null = null;
  let closed = false;
  let startedModules = false;

  async function start(): Promise<{ port: number; server: Server }> {
    if (server) {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : config.port;
      return { port, server };
    }

    if (!startedModules) {
      startedModules = true;
      for (const mod of modules) {
        if (mod === schedulerModule && config.disableScheduler) {
          continue;
        }
        if (mod.start) {
          await mod.start();
        }
      }
    }

    return new Promise((resolve, reject) => {
      const s = app.listen(config.port, config.host, () => {
        server = s;
        const addr = s.address();
        const boundPort = typeof addr === 'object' && addr ? addr.port : config.port;
        logger.info('Server started', {
          port: boundPort,
          timezone: TIMEZONE,
          zalo_mode: config.zaloMode,
          scheduler_disabled: config.disableScheduler,
        });
        resolve({ port: boundPort, server: s });
      });
      s.on('error', reject);
    });
  }

  async function close(): Promise<void> {
    if (closed) return;
    closed = true;

    for (const mod of [...modules].reverse()) {
      if (mod.stop) {
        try {
          await mod.stop();
        } catch (err) {
          logger.warn('Module stop error', {
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    if (currentZaloSender.close) {
      try {
        await currentZaloSender.close();
      } catch (err) {
        logger.warn('Zalo sender close error', {
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (server) {
      const s = server;
      server = null;
      s.closeIdleConnections?.();
      await new Promise<void>((resolve) => {
        const forceTimer = setTimeout(() => {
          s.closeAllConnections?.();
          resolve();
        }, 5_000);
        if (typeof forceTimer.unref === 'function') {
          forceTimer.unref();
        }
        s.close(() => {
          clearTimeout(forceTimer);
          resolve();
        });
      });
    }

    try {
      db.close();
    } catch {
      // Already closed
    }
  }

  return { app, config, db, context, authService, start, close };
}
