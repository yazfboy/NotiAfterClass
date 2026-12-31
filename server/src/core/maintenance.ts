import { Router, type Request, type Response } from 'express';
import {
  DEFAULT_TEMPLATE_BODY,
  DEFAULT_TEMPLATE_NAME,
  type SystemDataSummary,
  type SystemResetResult,
} from '../../../shared/src/index.js';
import { tryAcquireExclusiveOp, type AppContext } from './context.js';
import { runInTransaction, setSetting } from './db.js';
import { HttpError } from './errors.js';
import { ensureDefaultTemplate } from '../modules/templates/index.js';
import { clearScreenshotFiles } from '../modules/zalo/index.js';

export interface MaintenanceRouterOptions {
  resetZaloSession?: (clearProfile: boolean) => Promise<boolean>;
}

function getSystemSummary(ctx: AppContext): SystemDataSummary {
  const classes = Number((ctx.db.prepare('SELECT COUNT(*) AS cnt FROM classes').get() as { cnt: number }).cnt);
  const lessons = Number((ctx.db.prepare('SELECT COUNT(*) AS cnt FROM lessons').get() as { cnt: number }).cnt);
  const completedLessons = Number(
    (
      ctx.db
        .prepare("SELECT COUNT(*) AS cnt FROM lessons WHERE status IN ('sent', 'cancelled')")
        .get() as { cnt: number }
    ).cnt,
  );
  const pendingLessons = Number(
    (
      ctx.db
        .prepare("SELECT COUNT(*) AS cnt FROM lessons WHERE status NOT IN ('sent', 'cancelled')")
        .get() as { cnt: number }
    ).cnt,
  );
  const templates = Number(
    (
      ctx.db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM templates
           WHERE NOT (class_id IS NULL AND name = ? AND body = ?)`,
        )
        .get(DEFAULT_TEMPLATE_NAME, DEFAULT_TEMPLATE_BODY) as { cnt: number }
    ).cnt,
  );
  const presets = Number(
    (ctx.db.prepare('SELECT COUNT(*) AS cnt FROM excel_presets').get() as { cnt: number }).cnt,
  );
  const logs = Number((ctx.db.prepare('SELECT COUNT(*) AS cnt FROM send_logs').get() as { cnt: number }).cnt);

  return {
    classes,
    lessons,
    completedLessons,
    pendingLessons,
    templates,
    presets,
    logs,
  };
}

export function createMaintenanceRouter(
  ctx: AppContext,
  options: MaintenanceRouterOptions = {},
): Router {
  const router = Router();

  router.get('/summary', (_req: Request, res: Response) => {
    res.status(200).json({ summary: getSystemSummary(ctx) });
  });

  router.post('/reset', async (req: Request, res: Response, next) => {
    const releaseExclusive = tryAcquireExclusiveOp(ctx.db);
    if (!releaseExclusive) {
      next(
        new HttpError(
          409,
          'Đang có tác vụ gửi tin hoặc thao tác Zalo khác đang chạy. Vui lòng đợi xong rồi thử lại.',
          'SEND_IN_PROGRESS',
        ),
      );
      return;
    }

    try {
      const body = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as {
        confirm?: unknown;
        resetZaloProfile?: unknown;
      };

      if (body.confirm !== true) {
        throw new HttpError(
          400,
          'Cần xác nhận trước khi đặt lại ứng dụng.',
          'CONFIRMATION_REQUIRED',
        );
      }

      const nowIso = ctx.now().toISOString();
      const before = runInTransaction(ctx.db, () => {
        const sendingRow = ctx.db
          .prepare("SELECT COUNT(*) AS cnt FROM lessons WHERE status = 'sending'")
          .get() as { cnt: number };
        if (sendingRow.cnt > 0) {
          throw new HttpError(
            409,
            'Đang có buổi học trong quá trình gửi. Vui lòng đợi gửi xong rồi thử lại.',
            'SEND_IN_PROGRESS',
          );
        }

        const snapshot = getSystemSummary(ctx);
        ctx.db.prepare('DELETE FROM send_logs').run();
        ctx.db.prepare('DELETE FROM lessons').run();
        ctx.db.prepare('DELETE FROM templates').run();
        ctx.db.prepare('DELETE FROM excel_presets').run();
        ctx.db.prepare('DELETE FROM classes').run();
        if (body.resetZaloProfile === true) {
          ctx.db.prepare('DELETE FROM app_settings').run();
        } else {
          ctx.db.prepare("DELETE FROM app_settings WHERE key <> 'zalo_mode'").run();
          setSetting(ctx.db, 'zalo_mode', ctx.config.zaloMode, nowIso);
        }
        ensureDefaultTemplate(ctx.db, nowIso);
        return snapshot;
      });

      const screenshots = clearScreenshotFiles(ctx.screenshotsDir);
      let zaloProfileCleared = false;
      let warning: string | undefined;
      if (body.resetZaloProfile === true && options.resetZaloSession) {
        zaloProfileCleared = await options.resetZaloSession(true);
        // Keep DB zalo_mode strictly consistent with in-memory config.zaloMode
        setSetting(ctx.db, 'zalo_mode', ctx.config.zaloMode, ctx.now().toISOString());
        if (!zaloProfileCleared) {
          warning =
            'Không thể xóa hoàn toàn thư mục hồ sơ trình duyệt Zalo (có thể đang bị chương trình khác khóa). Chế độ Zalo hiện tại được giữ đồng bộ.';
        }
      }

      const result: SystemResetResult & { warning?: string } = {
        ok: true,
        cleared: {
          classes: before.classes,
          lessons: before.lessons,
          templates: before.templates,
          presets: before.presets,
          logs: before.logs,
          screenshots,
          zaloProfileCleared,
        },
        ...(warning ? { warning } : {}),
      };

      res.status(200).json(result);
    } catch (err) {
      next(err);
    } finally {
      releaseExclusive();
    }
  });

  return router;
}
