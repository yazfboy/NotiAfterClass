import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { Router } from 'express';
import {
  ZALO_MODES,
  type SendLog,
  type ZaloErrorCode,
  type ZaloMode,
  type ZaloSender,
} from '../../../../shared/src/contracts.js';
import {
  tryAcquireExclusiveOp,
  tryAcquireSharedOp,
  type AppContext,
  type ModuleDefinition,
} from '../../core/context.js';
import { getSetting, setSetting } from '../../core/db.js';
import { HttpError } from '../../core/errors.js';
import { createDryRunZaloSender } from './dryRunZaloSender.js';
import { createFakeZaloSender } from './fakeZaloSender.js';
import { createFakeZaloServer, type FakeZaloServerInstance } from './fakeZaloServer.js';
import { createRealZaloSender } from './realZaloSender.js';
import { resolveBrowserLaunchOptions } from './browserLauncher.js';
import { isValidScreenshotFilename, sanitizeScreenshotFilename } from './utils.js';

export { createDryRunZaloSender } from './dryRunZaloSender.js';
export { createFakeZaloSender } from './fakeZaloSender.js';
export { createFakeZaloServer, type FakeZaloServerInstance } from './fakeZaloServer.js';
export { createRealZaloSender } from './realZaloSender.js';
export { resolveBrowserLaunchOptions } from './browserLauncher.js';

const SETTING_DEFAULT_TEST_GROUP = 'default_test_group_name';
const SETTING_ZALO_MODE = 'zalo_mode';
const MAX_TEST_GROUP_LENGTH = 200;
const MAX_TEST_MESSAGE_LENGTH = 4000;
const defaultStubSenders = new WeakSet<ZaloSender>();

interface SendLogRow {
  id: number;
  lesson_id: number | null;
  class_id: number | null;
  class_name?: string | null;
  zalo_group_name: string;
  message: string;
  mode: ZaloMode;
  dry_run: number;
  is_test: number;
  status: 'sent' | 'failed';
  error_code: SendLog['error_code'];
  error_message: string | null;
  screenshot_path: string | null;
  created_at: string;
}

export interface SendLogResponse extends SendLog {
  class_name: string | null;
  className: string | null;
  screenshot_url: string | null;
  screenshotUrl: string | null;
}

function mapSendLogRow(row: SendLogRow): SendLogResponse {
  const safeFile = sanitizeScreenshotFilename(row.screenshot_path);
  const screenshotUrl = safeFile ? `/api/zalo/screenshots/${encodeURIComponent(safeFile)}` : null;
  const className = row.class_name ?? null;
  return {
    id: row.id,
    lesson_id: row.lesson_id,
    class_id: row.class_id,
    class_name: className,
    className,
    zalo_group_name: row.zalo_group_name,
    message: row.message,
    mode: row.mode,
    dry_run: row.dry_run === 1,
    is_test: row.is_test === 1,
    status: row.status,
    error_code: row.error_code,
    error_message: row.error_message,
    screenshot_path: safeFile,
    screenshot_url: screenshotUrl,
    screenshotUrl,
    created_at: row.created_at,
  };
}

function parseOptionalBoolQuery(raw: unknown): boolean | null {
  if (typeof raw !== 'string') return null;
  const lower = raw.trim().toLowerCase();
  if (lower === 'true' || lower === '1') return true;
  if (lower === 'false' || lower === '0') return false;
  return null;
}

export function createDefaultZaloSender(mode: ZaloMode, now: () => Date = () => new Date()): ZaloSender {
  const sender: ZaloSender = {
    async sendMessage() {
      return {
        ok: false,
        mode,
        dry_run: mode === 'dry-run',
        error_code: 'NOT_LOGGED_IN',
        error_message: `Zalo sender chưa sẵn sàng cho chế độ "${mode}".`,
      };
    },
    async getSessionStatus() {
      return {
        mode,
        state: 'disconnected',
        message: `Chế độ "${mode}" chưa khởi tạo.`,
        account_name: null,
        updated_at: now().toISOString(),
      };
    },
    async getQrCode() {
      return {
        state: 'disconnected',
        qr_data_url: null,
        message: 'Chưa hỗ trợ QR ở chế độ hiện tại.',
        updated_at: now().toISOString(),
      };
    },
    async testSend() {
      return {
        ok: false,
        mode,
        dry_run: mode === 'dry-run',
        error_code: 'NOT_LOGGED_IN',
        error_message: `Zalo testSend chưa sẵn sàng cho chế độ "${mode}".`,
      };
    },
    async close() {
      // no-op
    },
  };

  defaultStubSenders.add(sender);
  return sender;
}

export function clearScreenshotFiles(screenshotsDir: string): number {
  if (!fs.existsSync(screenshotsDir)) {
    return 0;
  }
  let removed = 0;
  try {
    const entries = fs.readdirSync(screenshotsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const fullPath = path.join(screenshotsDir, entry.name);
      try {
        fs.unlinkSync(fullPath);
        removed += 1;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | undefined)?.code;
        if (code !== 'ENOENT' && code !== 'EBUSY') {
          throw err;
        }
      }
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code !== 'ENOENT' && code !== 'EBUSY') {
      throw err;
    }
  }
  return removed;
}

export interface RetentionCleanupOptions {
  screenshotRetentionDays: number;
  sendLogRetentionDays: number;
  now?: () => Date;
}

export function runRetentionCleanup(
  db: DatabaseSync,
  screenshotsDir: string,
  options: RetentionCleanupOptions,
): { deletedLogs: number; deletedScreenshots: number } {
  const nowMs = (options.now ?? (() => new Date()))().getTime();
  let deletedLogs = 0;
  let deletedScreenshots = 0;

  if (options.sendLogRetentionDays > 0) {
    const cutoffIso = new Date(
      nowMs - options.sendLogRetentionDays * 24 * 60 * 60 * 1000,
    ).toISOString();
    deletedLogs = Number(
      db.prepare('DELETE FROM send_logs WHERE created_at < ?').run(cutoffIso).changes,
    );
  }

  if (options.screenshotRetentionDays > 0 && fs.existsSync(screenshotsDir)) {
    const cutoffMs = nowMs - options.screenshotRetentionDays * 24 * 60 * 60 * 1000;
    const referencedRows = db
      .prepare('SELECT DISTINCT screenshot_path FROM send_logs WHERE screenshot_path IS NOT NULL')
      .all() as unknown as Array<{ screenshot_path: string }>;
    const referencedFiles = new Set<string>();
    for (const row of referencedRows) {
      const safe = sanitizeScreenshotFilename(row.screenshot_path);
      if (safe) referencedFiles.add(safe);
    }

    const entries = fs.readdirSync(screenshotsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !isValidScreenshotFilename(entry.name)) continue;
      if (referencedFiles.has(entry.name)) continue;
      const fullPath = path.join(screenshotsDir, entry.name);
      try {
        const stat = fs.statSync(fullPath);
        if (stat.mtimeMs < cutoffMs) {
          fs.unlinkSync(fullPath);
          deletedScreenshots += 1;
        }
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | undefined)?.code;
        if (code !== 'ENOENT' && code !== 'EBUSY') {
          throw err;
        }
      }
    }
  }

  return { deletedLogs, deletedScreenshots };
}

export interface ZaloModuleDefinition extends ModuleDefinition {
  resetSession(clearProfile: boolean): Promise<boolean>;
}

export function createZaloModule(ctx: AppContext): ZaloModuleDefinition {
  const router = Router();
  const externalFakeUrl = ctx.config.fakeZaloUrl;

  // In desktopMode without an explicit env ZALO_MODE override, restore persisted mode (default dry-run for safety)
  if (ctx.config.desktopMode && !process.env.ZALO_MODE) {
    const savedMode = getSetting(ctx.db, SETTING_ZALO_MODE);
    if (savedMode && (ZALO_MODES as readonly string[]).includes(savedMode)) {
      ctx.config.zaloMode = savedMode as ZaloMode;
    }
  }

  let currentMode: ZaloMode = ctx.config.zaloMode;
  let ownedFakeServer: FakeZaloServerInstance | null = null;
  const getFakeZaloUrl = (): string | null => {
    if (currentMode !== 'fake') return null;
    return externalFakeUrl ?? ownedFakeServer?.url ?? null;
  };

  function instantiateSender(targetMode: ZaloMode): ZaloSender {
    if (targetMode === 'fake') {
      return createFakeZaloSender({
        getBaseUrl: getFakeZaloUrl,
        screenshotsDir: ctx.screenshotsDir,
        profileDir: ctx.config.zaloProfileDir,
        now: ctx.now,
        logger: ctx.logger,
      });
    }
    if (targetMode === 'dry-run') {
      return createDryRunZaloSender({
        now: ctx.now,
        logger: ctx.logger,
      });
    }
    return createRealZaloSender({
      profileDir: ctx.config.zaloProfileDir,
      screenshotsDir: ctx.screenshotsDir,
      zaloUrl: ctx.config.zaloRealUrl,
      headless: ctx.config.zaloHeadless,
      userAgent: ctx.config.zaloUserAgent,
      now: ctx.now,
      logger: ctx.logger,
    });
  }

  if (defaultStubSenders.has(ctx.zaloSender)) {
    ctx.setZaloSender(instantiateSender(currentMode));
  }

  router.get('/', (_req, res) => {
    const resolved = resolveBrowserLaunchOptions();
    res.status(200).json({
      module: 'zalo',
      mode: currentMode,
      status: 'ready',
      browserLabel: resolved.browserLabel,
      fake_zalo_url: getFakeZaloUrl(),
      hasProfile: fs.existsSync(ctx.config.zaloProfileDir),
    });
  });

  router.get('/status', async (_req, res, next) => {
    try {
      const status = await ctx.zaloSender.getSessionStatus();
      const hasProfile = fs.existsSync(ctx.config.zaloProfileDir);
      const resolved = resolveBrowserLaunchOptions();
      res.status(200).json({
        status: {
          ...status,
          mode: currentMode,
          hasProfile,
          has_profile: hasProfile,
          profileLabel: path.basename(ctx.config.zaloProfileDir),
          browserLabel: resolved.browserLabel,
          checkedAt: status.updated_at,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.put('/mode', async (req, res, next) => {
    const releaseExclusive = tryAcquireExclusiveOp(ctx.db);
    if (!releaseExclusive) {
      next(
        new HttpError(
          409,
          'Đang có tác vụ gửi tin, gửi thử hoặc lấy mã QR đang chạy. Vui lòng đợi hoàn tất rồi đổi chế độ.',
          'SEND_IN_PROGRESS',
        ),
      );
      return;
    }

    try {
      const sendingRow = ctx.db
        .prepare("SELECT COUNT(*) AS cnt FROM lessons WHERE status = 'sending'")
        .get() as { cnt: number };
      if (sendingRow.cnt > 0) {
        throw new HttpError(
          409,
          'Đang có buổi học trong quá trình gửi. Vui lòng đợi gửi xong rồi đổi chế độ.',
          'SEND_IN_PROGRESS',
        );
      }

      const body = (req.body ?? {}) as { mode?: unknown };
      const targetMode = typeof body.mode === 'string' ? body.mode.trim() : '';
      if (!(ZALO_MODES as readonly string[]).includes(targetMode)) {
        throw new HttpError(400, 'Chế độ Zalo không hợp lệ. Chỉ chấp nhận: fake, dry-run, real.', 'INVALID_ZALO_MODE');
      }
      const nextMode = targetMode as ZaloMode;

      // FIX-01: Guard switching to real/fake based on environment & password strength.
      if (nextMode === 'real' && !ctx.config.desktopMode && ctx.config.isWeakAdminPassword) {
        throw new HttpError(
          403,
          'Không thể bật chế độ Zalo Web thật khi mật khẩu quản trị yếu hoặc chưa đổi (cần >= 12 ký tự và không phải mật khẩu mặc định).',
          'WEAK_ADMIN_PASSWORD',
        );
      }
      if (nextMode === 'fake' && process.env.NODE_ENV === 'production' && !ctx.config.desktopMode) {
        throw new HttpError(
          403,
          'Không được phép bật chế độ Zalo giả lập (fake) trên môi trường production.',
          'FORBIDDEN',
        );
      }

      const prevSender = ctx.zaloSender;
      if (prevSender.close) {
        try {
          await prevSender.close();
        } catch (err) {
          ctx.logger.warn('Failed closing previous Zalo sender during mode switch', {
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (nextMode === 'fake' && !externalFakeUrl && !ownedFakeServer) {
        ownedFakeServer = await createFakeZaloServer({ port: 0, host: '127.0.0.1' });
        ctx.logger.info('Fake Zalo Web local started', { url: ownedFakeServer.url });
      } else if (nextMode !== 'fake' && ownedFakeServer) {
        const srv = ownedFakeServer;
        ownedFakeServer = null;
        await srv.close();
      }

      currentMode = nextMode;
      ctx.config.zaloMode = nextMode;
      ctx.setZaloSender(instantiateSender(nextMode));
      setSetting(ctx.db, SETTING_ZALO_MODE, nextMode, ctx.now().toISOString());

      const status = await ctx.zaloSender.getSessionStatus();
      const hasProfile = fs.existsSync(ctx.config.zaloProfileDir);
      const resolved = resolveBrowserLaunchOptions();
      res.status(200).json({
        mode: nextMode,
        status: {
          ...status,
          mode: nextMode,
          hasProfile,
          has_profile: hasProfile,
          profileLabel: path.basename(ctx.config.zaloProfileDir),
          browserLabel: resolved.browserLabel,
          checkedAt: status.updated_at,
        },
      });
    } catch (err) {
      next(err);
    } finally {
      releaseExclusive();
    }
  });

  router.get('/qr', async (_req, res, next) => {
    const releaseOp = tryAcquireSharedOp(ctx.db);
    if (!releaseOp) {
      next(
        new HttpError(
          409,
          'Hệ thống đang chuyển chế độ Zalo hoặc đặt lại dữ liệu. Vui lòng thử lại sau.',
          'SEND_IN_PROGRESS',
        ),
      );
      return;
    }

    try {
      const qr = await ctx.zaloSender.getQrCode();
      res.status(200).json({
        ...qr,
        qrImageDataUrl: qr.qr_data_url,
        checkedAt: qr.updated_at,
      });
    } catch (err) {
      next(err);
    } finally {
      releaseOp();
    }
  });

  router.post('/open-window', async (_req, res, next) => {
    const releaseOp = tryAcquireSharedOp(ctx.db);
    if (!releaseOp) {
      next(
        new HttpError(
          409,
          'Hệ thống đang chuyển chế độ Zalo hoặc đặt lại dữ liệu. Vui lòng thử lại sau.',
          'SEND_IN_PROGRESS',
        ),
      );
      return;
    }

    try {
      if (currentMode !== 'real' || !ctx.zaloSender.openLoginWindow) {
        throw new HttpError(400, 'Chỉ hỗ trợ mở cửa sổ Zalo Web trực tiếp ở chế độ Zalo Web thật.', 'UNSUPPORTED_MODE');
      }
      const result = await ctx.zaloSender.openLoginWindow();
      res.status(result.ok ? 200 : 500).json(result);
    } catch (err) {
      next(err);
    } finally {
      releaseOp();
    }
  });

  router.get('/settings', (_req, res) => {
    const defaultTestGroup = getSetting(ctx.db, SETTING_DEFAULT_TEST_GROUP) ?? '';
    res.status(200).json({
      default_test_group_name: defaultTestGroup,
      defaultTestGroupName: defaultTestGroup,
    });
  });

  router.put('/settings', (req, res) => {
    const body = (req.body ?? {}) as {
      default_test_group_name?: unknown;
      defaultTestGroupName?: unknown;
    };
    const raw =
      body.default_test_group_name !== undefined
        ? body.default_test_group_name
        : body.defaultTestGroupName;

    if (typeof raw !== 'string') {
      throw new HttpError(400, 'Tên nhóm Test phải là chuỗi ký tự.', 'INVALID_SETTINGS');
    }
    const trimmed = raw.trim();
    if (trimmed.length > 200) {
      throw new HttpError(400, 'Tên nhóm Test quá dài (tối đa 200 ký tự).', 'INVALID_SETTINGS');
    }

    setSetting(ctx.db, SETTING_DEFAULT_TEST_GROUP, trimmed, ctx.now().toISOString());
    res.status(200).json({
      default_test_group_name: trimmed,
      defaultTestGroupName: trimmed,
    });
  });

  router.post('/test-send', async (req, res, next) => {
    const releaseOp = tryAcquireSharedOp(ctx.db);
    if (!releaseOp) {
      next(
        new HttpError(
          409,
          'Hệ thống đang chuyển chế độ Zalo hoặc đặt lại dữ liệu. Vui lòng thử lại sau.',
          'SEND_IN_PROGRESS',
        ),
      );
      return;
    }

    try {
      const body = (req.body ?? {}) as {
        groupName?: unknown;
        message?: unknown;
        classId?: unknown;
      };

      const groupName = typeof body.groupName === 'string' ? body.groupName.trim() : '';
      const message = typeof body.message === 'string' ? body.message : '';

      if (!groupName) {
        throw new HttpError(400, 'Tên nhóm Zalo Test không được để trống.', 'INVALID_GROUP_NAME');
      }
      if (groupName.length > MAX_TEST_GROUP_LENGTH) {
        throw new HttpError(
          400,
          `Tên nhóm Zalo Test không được vượt quá ${MAX_TEST_GROUP_LENGTH} ký tự.`,
          'INVALID_GROUP_NAME',
        );
      }
      if (!message.trim()) {
        throw new HttpError(400, 'Nội dung gửi thử không được để trống.', 'INVALID_MESSAGE');
      }
      if (message.length > MAX_TEST_MESSAGE_LENGTH) {
        throw new HttpError(
          400,
          `Nội dung gửi thử không được vượt quá ${MAX_TEST_MESSAGE_LENGTH} ký tự.`,
          'INVALID_MESSAGE',
        );
      }

      let classId: number | null = null;
      if (body.classId !== undefined && body.classId !== null && body.classId !== '') {
        const parsed = Number(body.classId);
        if (!Number.isSafeInteger(parsed) || parsed <= 0) {
          throw new HttpError(400, 'ID lớp học không hợp lệ.', 'INVALID_CLASS_ID');
        }
        const cls = ctx.db.prepare('SELECT id FROM classes WHERE id = ?').get(parsed) as { id: number } | undefined;
        if (!cls) {
          throw new HttpError(404, 'Không tìm thấy lớp học.', 'CLASS_NOT_FOUND');
        }
        classId = parsed;
      }

      let result;
      try {
        result = await ctx.zaloSender.testSend({ groupName, message, classId });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        result = {
          ok: false,
          mode: currentMode,
          dry_run: currentMode === 'dry-run',
          error_code: 'SEND_FAILED' as ZaloErrorCode,
          error_message: errMsg,
          screenshot_path: null,
        };
      }

      const safeFilename = sanitizeScreenshotFilename(result.screenshot_path);
      const screenshotUrl = safeFilename ? `/api/zalo/screenshots/${encodeURIComponent(safeFilename)}` : null;
      const nowIso = ctx.now().toISOString();
      const effectiveMode: ZaloMode = result.mode ?? currentMode;
      const effectiveDryRun = result.dry_run || effectiveMode === 'dry-run';

      // NEVER modify the lessons table for test-send!
      const insertRes = ctx.db
        .prepare(
          `INSERT INTO send_logs (
             lesson_id, class_id, zalo_group_name, message, mode, dry_run, is_test,
             status, error_code, error_message, screenshot_path, created_at
           ) VALUES (NULL, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
        )
        .run(
          classId,
          result.ok ? (result.matched_group ?? groupName) : groupName,
          message,
          effectiveMode,
          effectiveDryRun ? 1 : 0,
          result.ok ? 'sent' : 'failed',
          result.ok ? null : (result.error_code ?? 'SEND_FAILED'),
          result.ok ? null : (result.error_message ?? 'Gửi thử thất bại.'),
          safeFilename,
          nowIso,
        );

      const logRow = ctx.db
        .prepare(
          `SELECT sl.id, sl.lesson_id, sl.class_id, c.name AS class_name,
                  sl.zalo_group_name, sl.message, sl.mode, sl.dry_run, sl.is_test,
                  sl.status, sl.error_code, sl.error_message, sl.screenshot_path, sl.created_at
           FROM send_logs sl
           LEFT JOIN classes c ON c.id = sl.class_id
           WHERE sl.id = ?`,
        )
        .get(Number(insertRes.lastInsertRowid)) as unknown as SendLogRow;

      const sanitizedResult = {
        ...result,
        dry_run: effectiveDryRun,
        screenshot_path: safeFilename,
      };

      if (result.ok) {
        res.status(200).json({
          ok: true,
          log: mapSendLogRow(logRow),
          send_result: sanitizedResult,
        });
        return;
      }

      const errorCode = result.error_code ?? 'SEND_FAILED';
      const errorMessage = result.error_message ?? 'Gửi thử không thành công.';
      const httpStatus =
        errorCode === 'GROUP_NOT_FOUND' || errorCode === 'AMBIGUOUS_GROUP' ? 422 : 502;

      res.status(httpStatus).json({
        ok: false,
        error: errorMessage,
        code: errorCode,
        errorCode,
        errorMessage,
        screenshotPath: safeFilename,
        screenshotUrl,
        log: mapSendLogRow(logRow),
        send_result: sanitizedResult,
      });
    } catch (err) {
      next(err);
    } finally {
      releaseOp();
    }
  });

  router.get('/logs', (req, res) => {
    const lessonIdParam = req.query.lessonId;
    const classIdParam = req.query.classId;
    const statusParam = req.query.status;
    const modeParam = req.query.mode;
    const isTestParam = req.query.isTest;
    const limitParam = req.query.limit;
    const offsetParam = req.query.offset;

    const conditions: string[] = [];
    const params: (number | string)[] = [];

    if (typeof lessonIdParam === 'string' && /^\d+$/.test(lessonIdParam)) {
      conditions.push('sl.lesson_id = ?');
      params.push(Number(lessonIdParam));
    }
    if (typeof classIdParam === 'string' && /^\d+$/.test(classIdParam)) {
      conditions.push('sl.class_id = ?');
      params.push(Number(classIdParam));
    }
    if (statusParam === 'sent' || statusParam === 'failed') {
      conditions.push('sl.status = ?');
      params.push(statusParam);
    }
    if (typeof modeParam === 'string' && (ZALO_MODES as readonly string[]).includes(modeParam)) {
      conditions.push('sl.mode = ?');
      params.push(modeParam);
    }
    const isTestFilter = parseOptionalBoolQuery(isTestParam);
    if (isTestFilter !== null) {
      conditions.push('sl.is_test = ?');
      params.push(isTestFilter ? 1 : 0);
    }

    let limit = 200;
    if (typeof limitParam === 'string' && /^\d+$/.test(limitParam)) {
      const parsed = Number(limitParam);
      if (parsed >= 1 && parsed <= 500) {
        limit = parsed;
      }
    }

    let offset = 0;
    if (typeof offsetParam === 'string' && /^\d+$/.test(offsetParam)) {
      const parsed = Number(offsetParam);
      if (Number.isSafeInteger(parsed) && parsed >= 0) {
        offset = parsed;
      }
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = ctx.db
      .prepare(
        `SELECT sl.id, sl.lesson_id, sl.class_id, c.name AS class_name,
                sl.zalo_group_name, sl.message, sl.mode, sl.dry_run, sl.is_test,
                sl.status, sl.error_code, sl.error_message, sl.screenshot_path, sl.created_at
         FROM send_logs sl
         LEFT JOIN classes c ON c.id = sl.class_id
         ${whereClause}
         ORDER BY sl.id DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, limit + 1, offset) as unknown as SendLogRow[];

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const logs = pageRows.map(mapSendLogRow);
    res.status(200).json({ logs, total: logs.length, offset, limit, hasMore });
  });

  router.get('/screenshots/:filename', (req, res, next) => {
    try {
      const rawFilename = String(req.params.filename ?? '');
      if (!isValidScreenshotFilename(rawFilename)) {
        throw new HttpError(400, 'Tên file ảnh không hợp lệ.', 'INVALID_FILENAME');
      }

      const baseDir = path.resolve(ctx.screenshotsDir);
      const targetPath = path.resolve(baseDir, path.basename(rawFilename));
      if (!targetPath.startsWith(baseDir + path.sep)) {
        throw new HttpError(400, 'Đường dẫn ảnh không hợp lệ.', 'INVALID_FILENAME');
      }

      if (!fs.existsSync(targetPath)) {
        throw new HttpError(404, 'Không tìm thấy ảnh chụp lỗi.', 'SCREENSHOT_NOT_FOUND');
      }

      const realBase = fs.realpathSync(baseDir);
      const realTarget = fs.realpathSync(targetPath);
      if (!realTarget.startsWith(realBase + path.sep)) {
        throw new HttpError(400, 'Đường dẫn ảnh không hợp lệ.', 'INVALID_FILENAME');
      }

      res.setHeader('Content-Type', 'image/png');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.sendFile(realTarget);
    } catch (err) {
      next(err);
    }
  });

  // Fake Zalo inspection endpoints (active only when currentMode === 'fake')
  router.get('/fake/info', (_req, res) => {
    if (currentMode !== 'fake') {
      throw new HttpError(404, 'Không tìm thấy endpoint Zalo.', 'NOT_FOUND');
    }
    const url = getFakeZaloUrl();
    if (!url) {
      throw new HttpError(503, 'Fake Zalo Web local chưa khởi động.', 'FAKE_ZALO_UNAVAILABLE');
    }
    res.status(200).json({ url });
  });

  router.post('/fake/seed-groups', async (req, res, next) => {
    try {
      if (currentMode !== 'fake') {
        throw new HttpError(404, 'Không tìm thấy endpoint Zalo.', 'NOT_FOUND');
      }
      const url = getFakeZaloUrl();
      if (!url) {
        throw new HttpError(503, 'Fake Zalo Web local chưa khởi động.', 'FAKE_ZALO_UNAVAILABLE');
      }

      const body = (req.body ?? {}) as { names?: unknown; allowDuplicates?: unknown };
      let names: string[];
      if (Array.isArray(body.names)) {
        names = body.names
          .filter((item): item is string => typeof item === 'string')
          .map((item) => item.trim())
          .filter(Boolean);
      } else {
        const classRows = ctx.db
          .prepare('SELECT zalo_group_name FROM classes WHERE active = 1 ORDER BY id ASC')
          .all() as unknown as Array<{ zalo_group_name: string }>;
        names = classRows.map((r) => r.zalo_group_name.trim()).filter(Boolean);
      }

      const seedRes = await fetch(`${url}/api/groups`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ names, allowDuplicates: body.allowDuplicates === true }),
      });

      if (!seedRes.ok) {
        throw new HttpError(502, 'Không thể đồng bộ nhóm vào Fake Zalo Web.', 'FAKE_ZALO_ERROR');
      }

      const data = (await seedRes.json()) as unknown;
      res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  });

  router.get('/fake/messages', async (req, res, next) => {
    try {
      if (currentMode !== 'fake') {
        throw new HttpError(404, 'Không tìm thấy endpoint Zalo.', 'NOT_FOUND');
      }
      const url = getFakeZaloUrl();
      if (!url) {
        throw new HttpError(503, 'Fake Zalo Web local chưa khởi động.', 'FAKE_ZALO_UNAVAILABLE');
      }
      const groupName = typeof req.query.groupName === 'string' ? req.query.groupName : undefined;
      const target =
        groupName !== undefined
          ? `${url}/api/messages?groupName=${encodeURIComponent(groupName)}`
          : `${url}/api/messages`;
      const msgRes = await fetch(target);
      if (!msgRes.ok) {
        throw new HttpError(502, 'Không thể đọc tin nhắn từ Fake Zalo Web.', 'FAKE_ZALO_ERROR');
      }
      const data = (await msgRes.json()) as unknown;
      res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  });

  router.post('/fake/qr-mode', async (req, res, next) => {
    try {
      if (currentMode !== 'fake') {
        throw new HttpError(404, 'Không tìm thấy endpoint Zalo.', 'NOT_FOUND');
      }
      const url = getFakeZaloUrl();
      if (!url) {
        throw new HttpError(503, 'Fake Zalo Web local chưa khởi động.', 'FAKE_ZALO_UNAVAILABLE');
      }

      const body = (req.body ?? {}) as {
        action?: unknown;
        requireQr?: unknown;
        scan?: unknown;
        resetAuth?: unknown;
        accountName?: unknown;
      };

      let endpoint = '';
      let payload: Record<string, unknown> = {};

      if (body.action === 'scan' || body.scan === true) {
        endpoint = '/api/auth/scan';
        if (typeof body.accountName === 'string' && body.accountName.trim()) {
          payload = { accountName: body.accountName.trim() };
        }
      } else if (body.action === 'logout') {
        endpoint = '/api/auth/logout';
      } else if (body.action === 'disable-qr' || body.requireQr === false) {
        endpoint = '/api/auth/require-qr';
        payload = { enabled: false };
      } else if (body.action === 'require-qr' || body.requireQr === true) {
        endpoint = '/api/auth/require-qr';
        payload = { enabled: true, resetAuth: body.resetAuth !== false };
      } else {
        throw new HttpError(
          400,
          'Hành động không hợp lệ. Dùng action: require-qr | scan | logout | disable-qr.',
          'INVALID_ACTION',
        );
      }

      const proxyRes = await fetch(`${url}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!proxyRes.ok) {
        throw new HttpError(502, 'Không thể cập nhật trạng thái QR trên Fake Zalo Web.', 'FAKE_ZALO_ERROR');
      }
      const data = (await proxyRes.json()) as unknown;
      res.status(200).json({ ok: true, auth: data });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/logs', (_req, res) => {
    const deletedLogs = Number(ctx.db.prepare('DELETE FROM send_logs').run().changes);
    const deletedScreenshots = clearScreenshotFiles(ctx.screenshotsDir);
    res.status(200).json({ ok: true, deletedLogs, deletedScreenshots });
  });

  router.all('/{*splat}', (_req, _res, next) => {
    next(new HttpError(404, 'Không tìm thấy endpoint Zalo.', 'NOT_FOUND'));
  });

  return {
    router,
    async resetSession(clearProfile: boolean): Promise<boolean> {
      if (!clearProfile) {
        return false;
      }
      const prevSender = ctx.zaloSender;
      if (prevSender.close) {
        try {
          await prevSender.close();
        } catch (err) {
          ctx.logger.warn('Failed closing Zalo sender during session reset', {
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }

      let profileCleared = false;
      try {
        if (fs.existsSync(ctx.config.zaloProfileDir)) {
          fs.rmSync(ctx.config.zaloProfileDir, { recursive: true, force: true });
        }
        profileCleared = true;
      } catch (err) {
        ctx.logger.warn('Could not fully remove Zalo profile directory', {
          message: err instanceof Error ? err.message : String(err),
        });
      }

      if (profileCleared && ctx.config.desktopMode) {
        currentMode = 'dry-run';
        ctx.config.zaloMode = 'dry-run';
        if (ownedFakeServer) {
          const srv = ownedFakeServer;
          ownedFakeServer = null;
          await srv.close().catch(() => {});
        }
      }

      setSetting(ctx.db, SETTING_ZALO_MODE, currentMode, ctx.now().toISOString());
      ctx.setZaloSender(instantiateSender(currentMode));
      return profileCleared;
    },
    async start() {
      if (currentMode === 'fake' && !externalFakeUrl && !ownedFakeServer) {
        ownedFakeServer = await createFakeZaloServer({ port: 0, host: '127.0.0.1' });
        ctx.logger.info('Fake Zalo Web local started', { url: ownedFakeServer.url });
      }
    },
    async stop() {
      if (ownedFakeServer) {
        const srv = ownedFakeServer;
        ownedFakeServer = null;
        await srv.close();
      }
    },
  };
}
