import { Router, type Request, type Response } from 'express';
import { TIMEZONE } from '../../../../shared/src/contracts.js';
import type { AppContext, ModuleDefinition } from '../../core/context.js';
import { getLocalDateTimeParts } from '../../core/time.js';
import { sendLessonById } from '../lessons/index.js';

const DEFAULT_INTERVAL_MS = 30_000;

function parseIntervalMs(): number {
  const raw = process.env.SCHEDULER_INTERVAL_MS;
  if (!raw) return DEFAULT_INTERVAL_MS;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 500) return DEFAULT_INTERVAL_MS;
  return Math.floor(n);
}

interface CandidateRow {
  id: number;
  class_id: number;
  class_name: string;
  scheduled_send_at: string;
  require_approval: number;
  class_active: number;
}

export interface SchedulerTickAction {
  lesson_id: number;
  class_name: string;
  action: 'sent' | 'pending_approval' | 'overdue' | 'failed' | 'skipped';
  detail?: string;
}

export interface SchedulerTickSummary {
  checked: number;
  sent: number;
  pending_approval: number;
  overdue: number;
  failed: number;
  skipped: boolean;
  skip_reason?: string;
  processed: SchedulerTickAction[];
  tick_at: string;
}

function formatLocalVietnam(date: Date): string {
  const parts = getLocalDateTimeParts(date);
  return `${parts.dateStr} ${parts.timeStr}:${String(parts.second).padStart(2, '0')}`;
}

export function createSchedulerModule(ctx: AppContext): ModuleDefinition {
  const router = Router();
  const intervalMs = parseIntervalMs();

  let timer: NodeJS.Timeout | null = null;
  let running = false;
  let isTickRunning = false;
  let lastTickAt: string | null = null;
  let lastSummary: SchedulerTickSummary | null = null;

  async function runTick(): Promise<SchedulerTickSummary> {
    const nowDate = ctx.now();
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();

    // Single-flight lock at scheduler level: prevent overlapping ticks
    if (isTickRunning) {
      ctx.logger.warn('Scheduler tick skipped: previous tick still running');
      return {
        checked: 0,
        sent: 0,
        pending_approval: 0,
        overdue: 0,
        failed: 0,
        skipped: true,
        skip_reason: 'tick_in_progress',
        processed: [],
        tick_at: nowIso,
      };
    }

    isTickRunning = true;
    const summary: SchedulerTickSummary = {
      checked: 0,
      sent: 0,
      pending_approval: 0,
      overdue: 0,
      failed: 0,
      skipped: false,
      processed: [],
      tick_at: nowIso,
    };

    try {
      const candidates = ctx.db
        .prepare(
          `SELECT l.id, l.class_id, c.name AS class_name, l.scheduled_send_at,
                  c.require_approval, c.active AS class_active
           FROM lessons l
           INNER JOIN classes c ON c.id = l.class_id
           WHERE l.status = 'scheduled'
           ORDER BY l.scheduled_send_at ASC, l.id ASC`,
        )
        .all() as unknown as CandidateRow[];

      const dueRows = candidates.filter((row) => {
        const scheduledMs = new Date(row.scheduled_send_at).getTime();
        return !Number.isNaN(scheduledMs) && scheduledMs <= nowMs;
      });

      summary.checked = dueRows.length;

      for (const row of dueRows) {
        if (row.class_active !== 1) {
          summary.processed.push({
            lesson_id: row.id,
            class_name: row.class_name,
            action: 'skipped',
            detail: 'Lớp học đang tạm tắt hoạt động',
          });
          continue;
        }

        const scheduledMs = new Date(row.scheduled_send_at).getTime();
        const diffMinutes = (nowMs - scheduledMs) / 60_000;

        // Rule 1: Overdue past threshold -> mark overdue, NEVER auto-send
        if (diffMinutes > ctx.config.overdueThresholdMinutes) {
          const reason = `Quá hạn gửi tự động (${Math.round(diffMinutes)} phút > ngưỡng ${ctx.config.overdueThresholdMinutes} phút).`;
          const res = ctx.db
            .prepare(
              `UPDATE lessons
               SET status = 'overdue', last_error = ?, updated_at = ?
               WHERE id = ? AND status = 'scheduled'`,
            )
            .run(reason, nowIso, row.id);

          if (Number(res.changes) === 1) {
            summary.overdue += 1;
            summary.processed.push({
              lesson_id: row.id,
              class_name: row.class_name,
              action: 'overdue',
              detail: reason,
            });
          } else {
            summary.processed.push({
              lesson_id: row.id,
              class_name: row.class_name,
              action: 'skipped',
              detail: 'status_changed',
            });
          }
          continue;
        }

        // Rule 2: Class requires manual approval -> transition to pending_approval, NEVER auto-send
        if (row.require_approval === 1) {
          const res = ctx.db
            .prepare(
              `UPDATE lessons
               SET status = 'pending_approval', updated_at = ?
               WHERE id = ? AND status = 'scheduled'`,
            )
            .run(nowIso, row.id);

          if (Number(res.changes) === 1) {
            summary.pending_approval += 1;
            summary.processed.push({
              lesson_id: row.id,
              class_name: row.class_name,
              action: 'pending_approval',
              detail: 'Chờ duyệt gửi tay',
            });
          } else {
            summary.processed.push({
              lesson_id: row.id,
              class_name: row.class_name,
              action: 'skipped',
              detail: 'status_changed',
            });
          }
          continue;
        }

        // Rule 3: Auto mode within threshold -> send via shared single-flight sendLessonById
        const outcome = await sendLessonById(ctx, row.id, { source: 'scheduler' });
        if (outcome.ok) {
          summary.sent += 1;
          summary.processed.push({
            lesson_id: row.id,
            class_name: row.class_name,
            action: 'sent',
          });
        } else if (
          outcome.code === 'ALREADY_SENT' ||
          outcome.code === 'SEND_IN_PROGRESS' ||
          outcome.code === 'INVALID_STATUS'
        ) {
          summary.processed.push({
            lesson_id: row.id,
            class_name: row.class_name,
            action: 'skipped',
            detail: outcome.code,
          });
        } else {
          summary.failed += 1;
          summary.processed.push({
            lesson_id: row.id,
            class_name: row.class_name,
            action: 'failed',
            detail: `${outcome.code}: ${outcome.error}`,
          });
        }
      }

      lastTickAt = nowIso;
      lastSummary = summary;
      return summary;
    } finally {
      isTickRunning = false;
    }
  }

  function buildStatusPayload() {
    const nowDate = ctx.now();
    return {
      running,
      tick_in_progress: isTickRunning,
      intervalMs,
      lastTickAt,
      lastSummary,
      overdueThresholdMinutes: ctx.config.overdueThresholdMinutes,
      timezone: TIMEZONE,
      currentTime: nowDate.toISOString(),
      currentTimeLocal: formatLocalVietnam(nowDate),
    };
  }

  router.get('/', (_req: Request, res: Response) => {
    res.status(200).json(buildStatusPayload());
  });

  router.get('/status', (_req: Request, res: Response) => {
    res.status(200).json(buildStatusPayload());
  });

  router.post('/tick', async (_req: Request, res: Response, next) => {
    try {
      const summary = await runTick();
      res.status(200).json({
        ...summary,
        scheduler: buildStatusPayload(),
      });
    } catch (err) {
      next(err);
    }
  });

  function start(): void {
    if (running) return;
    running = true;
    timer = setInterval(() => {
      void runTick().catch((err) => {
        ctx.logger.error('Scheduler tick failed', {
          message: err instanceof Error ? err.message : String(err),
        });
      });
    }, intervalMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    ctx.logger.info('Scheduler started', {
      intervalMs,
      timezone: TIMEZONE,
      overdueThresholdMinutes: ctx.config.overdueThresholdMinutes,
    });
  }

  function stop(): void {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    running = false;
  }

  return { router, start, stop };
}
