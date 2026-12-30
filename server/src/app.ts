import fs from 'node:fs';
import path from 'node:path';
import type { Server } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import express, { type Express } from 'express';
import { TIMEZONE, type HealthResponse, type ZaloSender } from '../../shared/src/contracts.js';
import {
  AuthService,
  createLoginHandler,
  createProtectedAuthRouter,
} from './core/auth.js';
import { createClassesRouter } from './core/classes.js';
import { resolveConfig, type AppConfig, type AppOptions } from './core/config.js';
import type { AppContext, ModuleDefinition } from './core/context.js';
import { openDatabase } from './core/db.js';
import { createErrorHandler } from './core/errors.js';
import { createLogger } from './core/logger.js';
import { createMaintenanceRouter } from './core/maintenance.js';
import { createExcelModule } from './modules/excel/index.js';
import { createLessonsModule } from './modules/lessons/index.js';
import { createSchedulerModule } from './modules/scheduler/index.js';
import { createTemplatesModule } from './modules/templates/index.js';
import { createDefaultZaloSender, createZaloModule } from './modules/zalo/index.js';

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

  if (!config.desktopMode && config.zaloMode === 'real' && (config.adminPasswordIsDefault || config.adminPassword.length < 8)) {
    logger.warn(
      'SECURITY WARNING: ZALO_MODE=real is active while ADMIN_PASSWORD is unset, default, or shorter than 8 characters. Set a strong ADMIN_PASSWORD before exposing online.',
      { zalo_mode: config.zaloMode },
    );
  }

  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(config.screenshotsDir, { recursive: true });

  const db = openDatabase(config.dataDir);
  const authService = new AuthService(config, now);

  let currentZaloSender: ZaloSender =
    options.zaloSender ?? createDefaultZaloSender(config.zaloMode, now);

  const context: AppContext = {
    db,
    config,
    dataDir: config.dataDir,
    screenshotsDir: config.screenshotsDir,
    now,
    logger,
    get zaloSender() {
      return currentZaloSender;
    },
    setZaloSender(sender: ZaloSender) {
      currentZaloSender = sender;
    },
  };

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '5mb' }));
  app.use(express.urlencoded({ extended: false }));

  // Public routes: health check & login
  app.get('/api/health', (_req, res) => {
    const payload: HealthResponse = {
      ok: true,
      timezone: TIMEZONE,
      zalo_mode: config.zaloMode,
      desktop_mode: config.desktopMode,
      timestamp: now().toISOString(),
    };
    res.status(200).json(payload);
  });

  app.post('/api/auth/login', createLoginHandler(authService));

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
      await new Promise<void>((resolve) => {
        s.close(() => resolve());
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
