import type { DatabaseSync } from 'node:sqlite';
import { Router, type Request, type Response } from 'express';
import {
  LESSON_STATUSES,
  type Lesson,
  type LessonStatus,
  type ZaloErrorCode,
  type ZaloMode,
  type ZaloSendResult,
} from '../../../../shared/src/contracts.js';
import { getClassById } from '../../core/classes.js';
import { tryAcquireSharedOp, type AppContext, type ModuleDefinition } from '../../core/context.js';
import { runInTransaction } from '../../core/db.js';
import { HttpError } from '../../core/errors.js';
import { addMinutes, isValidIsoDate, vietnamLocalToDate } from '../../core/time.js';
import { getEffectiveTemplateBody, renderLessonMessage } from '../templates/index.js';

const HHMM_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;
const LOCAL_DATETIME_REGEX = /^(\d{4}-\d{2}-\d{2})[T\s](\d{2}:\d{2})(?::(\d{2}))?$/;
const HAS_TIMEZONE_REGEX = /(?:Z|[+-]\d{2}:\d{2})$/i;
const ISO_DATE_PREFIX_REGEX = /^(\d{4}-\d{2}-\d{2})T/;

const MAX_TOPIC_LENGTH = 500;
const MAX_HOMEWORK_LENGTH = 2000;
const MAX_NOTES_LENGTH = 2000;
const MAX_CUSTOM_MESSAGE_LENGTH = 4000;

/**
 * FIX-05: Recover lessons stuck in 'sending' from a previous crash/restart.
 * Marks them as 'failed' with a clear Vietnamese message — never auto-resets to 'scheduled'.
 */
export function recoverStuckSendingLessons(db: DatabaseSync, nowIso: string): number {
  const res = db
    .prepare(
      `UPDATE lessons
       SET status = 'failed',
           last_error = 'Tiến trình gửi bị gián đoạn do ứng dụng khởi động lại. Vui lòng kiểm tra nhóm Zalo trước khi gửi lại.',
           updated_at = ?
       WHERE status = 'sending'`,
    )
    .run(nowIso);
  return Number(res.changes);
}

// Shared per-database in-process single-flight lock so Scheduler & HTTP routes
// always coordinate on the exact same Set<number>.
const inFlightByDb = new WeakMap<DatabaseSync, Set<number>>();

function getInFlightSet(db: DatabaseSync): Set<number> {
  let set = inFlightByDb.get(db);
  if (!set) {
    set = new Set<number>();
    inFlightByDb.set(db, set);
  }
  return set;
}

interface LessonJoinedRow {
  id: number;
  class_id: number;
  class_name: string;
  zalo_group_name: string;
  lesson_date: string;
  slot_index: number;
  topic: string;
  homework: string;
  notes: string;
  end_time: string;
  scheduled_send_at: string;
  custom_message: string | null;
  rendered_message: string;
  status: LessonStatus;
  attempts: number;
  last_error: string | null;
  sent_at: string | null;
  source_sheet: string | null;
  source_row: number | null;
  last_send_mode: ZaloMode | null;
  last_send_dry_run: number | null;
  created_at: string;
  updated_at: string;
}

function mapLessonRow(row: LessonJoinedRow): Lesson {
  return {
    id: row.id,
    class_id: row.class_id,
    class_name: row.class_name,
    zalo_group_name: row.zalo_group_name,
    lesson_date: row.lesson_date,
    slot_index: row.slot_index,
    topic: row.topic,
    homework: row.homework,
    notes: row.notes,
    end_time: row.end_time,
    scheduled_send_at: row.scheduled_send_at,
    custom_message: row.custom_message,
    rendered_message: row.rendered_message,
    status: row.status,
    attempts: row.attempts,
    last_error: row.last_error,
    sent_at: row.sent_at,
    source_sheet: row.source_sheet,
    source_row: row.source_row,
    last_send_mode: row.last_send_mode ?? null,
    last_send_dry_run: row.last_send_dry_run === 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

const LESSON_SELECT_SQL = `
  SELECT
    l.id,
    l.class_id,
    c.name AS class_name,
    c.zalo_group_name AS zalo_group_name,
    l.lesson_date,
    l.slot_index,
    l.topic,
    l.homework,
    l.notes,
    l.end_time,
    l.scheduled_send_at,
    l.custom_message,
    l.rendered_message,
    l.status,
    l.attempts,
    l.last_error,
    l.sent_at,
    l.source_sheet,
    l.source_row,
    (SELECT sl.mode FROM send_logs sl WHERE sl.lesson_id = l.id AND sl.is_test = 0 ORDER BY sl.id DESC LIMIT 1) AS last_send_mode,
    (SELECT sl.dry_run FROM send_logs sl WHERE sl.lesson_id = l.id AND sl.is_test = 0 ORDER BY sl.id DESC LIMIT 1) AS last_send_dry_run,
    l.created_at,
    l.updated_at
  FROM lessons l
  INNER JOIN classes c ON c.id = l.class_id
`;

export interface LessonFilters {
  classId?: number;
  status?: LessonStatus;
  date?: string;
}

export function listLessons(db: DatabaseSync, filters?: LessonFilters): Lesson[] {
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (filters?.classId !== undefined) {
    clauses.push('l.class_id = ?');
    params.push(filters.classId);
  }
  if (filters?.status !== undefined) {
    clauses.push('l.status = ?');
    params.push(filters.status);
  }
  if (filters?.date !== undefined) {
    clauses.push('l.lesson_date = ?');
    params.push(filters.date);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db
    .prepare(
      `${LESSON_SELECT_SQL}
       ${whereSql}
       ORDER BY l.lesson_date ASC, l.slot_index ASC, l.id ASC`,
    )
    .all(...params) as unknown as LessonJoinedRow[];
  return rows.map(mapLessonRow);
}

export function getLessonById(db: DatabaseSync, id: number): Lesson | null {
  const row = db
    .prepare(
      `${LESSON_SELECT_SQL}
       WHERE l.id = ?`,
    )
    .get(id) as unknown as LessonJoinedRow | undefined;
  return row ? mapLessonRow(row) : null;
}

function parseId(raw: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new HttpError(400, 'ID buổi học không hợp lệ.', 'INVALID_ID');
  }
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new HttpError(400, 'ID buổi học không hợp lệ.', 'INVALID_ID');
  }
  return id;
}

/**
 * Parse a scheduled_send_at value into an ISO UTC timestamp.
 * Accepts ISO timestamps with timezone (Z or +07:00) OR local Vietnam
 * datetime strings (YYYY-MM-DDTHH:mm[:ss]) which are interpreted as Asia/Ho_Chi_Minh (+07:00).
 */
export function parseScheduledSendAt(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new HttpError(400, 'Thời gian gửi dự kiến không hợp lệ.', 'VALIDATION_ERROR');
  }
  const str = raw.trim();

  let parsed: Date;
  if (HAS_TIMEZONE_REGEX.test(str)) {
    const isoPrefix = ISO_DATE_PREFIX_REGEX.exec(str);
    if (!isoPrefix || !isValidIsoDate(isoPrefix[1])) {
      throw new HttpError(400, 'Ngày trong thời gian gửi dự kiến không hợp lệ.', 'VALIDATION_ERROR');
    }
    parsed = new Date(str);
  } else {
    const localMatch = LOCAL_DATETIME_REGEX.exec(str);
    if (!localMatch) {
      throw new HttpError(
        400,
        'Thời gian gửi dự kiến phải theo định dạng YYYY-MM-DDTHH:mm (giờ VN) hoặc ISO 8601.',
        'VALIDATION_ERROR',
      );
    }
    if (!isValidIsoDate(localMatch[1])) {
      throw new HttpError(400, 'Ngày trong thời gian gửi dự kiến không hợp lệ.', 'VALIDATION_ERROR');
    }
    const sec = localMatch[3] ?? '00';
    parsed = new Date(`${localMatch[1]}T${localMatch[2]}:${sec}+07:00`);
  }

  if (Number.isNaN(parsed.getTime())) {
    throw new HttpError(400, 'Thời gian gửi dự kiến không hợp lệ.', 'VALIDATION_ERROR');
  }
  return parsed.toISOString();
}

function insertSendLog(
  db: DatabaseSync,
  entry: {
    lesson_id: number;
    class_id: number;
    zalo_group_name: string;
    message: string;
    mode: ZaloMode;
    dry_run: boolean;
    status: 'sent' | 'failed';
    error_code: ZaloErrorCode | null;
    error_message: string | null;
    screenshot_path: string | null;
    created_at: string;
  },
): void {
  db.prepare(
    `INSERT INTO send_logs (
       lesson_id, class_id, zalo_group_name, message, mode, dry_run, is_test,
       status, error_code, error_message, screenshot_path, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
  ).run(
    entry.lesson_id,
    entry.class_id,
    entry.zalo_group_name,
    entry.message,
    entry.mode,
    entry.dry_run ? 1 : 0,
    entry.status,
    entry.error_code,
    entry.error_message,
    entry.screenshot_path,
    entry.created_at,
  );
}

export interface SendLessonOptions {
  source?: 'manual' | 'scheduler' | 'approve' | 'retry';
  confirmOverdue?: boolean;
}

export type SendLessonOutcome =
  | { ok: true; status: 200; lesson: Lesson; sendResult: ZaloSendResult }
  | {
      ok: false;
      status: number;
      code: string;
      error: string;
      lesson?: Lesson | null;
      sendResult?: ZaloSendResult;
    };

/**
 * Shared single-flight + SQLite atomic-claim sender used by:
 * - POST /api/lessons/:id/send
 * - POST /api/lessons/:id/approve
 * - POST /api/lessons/:id/retry
 * - Scheduler tick()
 */
export async function sendLessonById(
  ctx: AppContext,
  lessonId: number,
  options: SendLessonOptions = {},
): Promise<SendLessonOutcome> {
  const source = options.source ?? 'manual';
  const confirmOverdue = Boolean(options.confirmOverdue || source === 'retry');
  const runMode = ctx.config.zaloMode;
  const inFlight = getInFlightSet(ctx.db);

  const releaseActiveOp = tryAcquireSharedOp(ctx.db);
  if (!releaseActiveOp) {
    return {
      ok: false,
      status: 409,
      code: 'SEND_IN_PROGRESS',
      error: 'Hệ thống đang chuyển chế độ Zalo hoặc đặt lại dữ liệu. Vui lòng thử lại sau.',
    };
  }

  try {
    const lesson = getLessonById(ctx.db, lessonId);
    if (!lesson) {
      return {
        ok: false,
        status: 404,
        code: 'LESSON_NOT_FOUND',
        error: 'Không tìm thấy buổi học.',
      };
    }

    if (lesson.status === 'sent') {
      return {
        ok: false,
        status: 409,
        code: 'ALREADY_SENT',
        error: 'Buổi học này đã được gửi trước đó.',
        lesson,
      };
    }

    if (lesson.status === 'cancelled') {
      return {
        ok: false,
        status: 409,
        code: 'LESSON_CANCELLED',
        error: 'Buổi học đã bị hủy, không thể gửi.',
        lesson,
      };
    }

    if (source === 'scheduler' && lesson.status !== 'scheduled') {
      return {
        ok: false,
        status: 409,
        code: 'INVALID_STATUS',
        error: 'Chỉ tự động gửi buổi học ở trạng thái Chờ gửi (scheduled).',
        lesson,
      };
    }

    if (source === 'approve' && lesson.status !== 'pending_approval') {
      return {
        ok: false,
        status: 409,
        code: 'INVALID_STATUS',
        error: 'Chỉ duyệt gửi được buổi học đang ở trạng thái Chờ duyệt (pending_approval).',
        lesson,
      };
    }

    if (source === 'retry' && lesson.status !== 'failed' && lesson.status !== 'overdue') {
      return {
        ok: false,
        status: 409,
        code: 'INVALID_STATUS',
        error: 'Chỉ có thể gửi lại buổi học ở trạng thái Thất bại (failed) hoặc Quá hạn (overdue).',
        lesson,
      };
    }

    if (lesson.status === 'overdue' && !confirmOverdue) {
      return {
        ok: false,
        status: 409,
        code: 'OVERDUE_CONFIRM_REQUIRED',
        error: 'Buổi học đã quá hạn. Vui lòng xác nhận gửi lại trước khi gửi.',
        lesson,
      };
    }

    // Layer 1: In-process single-flight lock shared across Scheduler & HTTP routes
    if (inFlight.has(lessonId)) {
      return {
        ok: false,
        status: 409,
        code: 'SEND_IN_PROGRESS',
        error: 'Buổi học này đang được gửi. Vui lòng không bấm lại.',
        lesson,
      };
    }
    inFlight.add(lessonId);

    try {
      // Layer 2: Atomic claim in SQLite
      const claimTs = ctx.now().toISOString();
      const claimSql =
        source === 'scheduler'
          ? `UPDATE lessons
             SET status = 'sending', attempts = attempts + 1, updated_at = ?
             WHERE id = ? AND status = 'scheduled'`
          : source === 'approve'
            ? `UPDATE lessons
               SET status = 'sending', attempts = attempts + 1, updated_at = ?
               WHERE id = ? AND status = 'pending_approval'`
            : source === 'retry'
              ? `UPDATE lessons
                 SET status = 'sending', attempts = attempts + 1, updated_at = ?
                 WHERE id = ? AND status IN ('failed', 'overdue')`
              : `UPDATE lessons
                 SET status = 'sending', attempts = attempts + 1, updated_at = ?
                 WHERE id = ? AND status NOT IN ('sent', 'sending', 'cancelled')`;

      const claimResult = ctx.db.prepare(claimSql).run(claimTs, lessonId);

      if (Number(claimResult.changes) !== 1) {
        const current = getLessonById(ctx.db, lessonId);
        if (current?.status === 'sent') {
          return {
            ok: false,
            status: 409,
            code: 'ALREADY_SENT',
            error: 'Buổi học này đã được gửi trước đó.',
            lesson: current,
          };
        }
        if (current?.status === 'sending') {
          return {
            ok: false,
            status: 409,
            code: 'SEND_IN_PROGRESS',
            error: 'Buổi học này đang được gửi.',
            lesson: current,
          };
        }
        if (current?.status === 'cancelled') {
          return {
            ok: false,
            status: 409,
            code: 'LESSON_CANCELLED',
            error: 'Buổi học đã bị hủy, không thể gửi.',
            lesson: current,
          };
        }
        return {
          ok: false,
          status: 409,
          code: 'INVALID_STATUS',
          error: 'Không thể gửi buổi học ở trạng thái hiện tại.',
          lesson: current,
        };
      }

      // Resolve the latest message right at send time so active class/global templates always apply
      const hasCustomMessage = Boolean(lesson.custom_message && lesson.custom_message.trim());
      let messageToSend: string;
      if (hasCustomMessage) {
        messageToSend = lesson.custom_message!.trim();
      } else {
        const effectiveTemplate = getEffectiveTemplateBody(ctx.db, lesson.class_id);
        messageToSend = renderLessonMessage(
          {
            className: lesson.class_name ?? String(lesson.class_id),
            lessonDate: lesson.lesson_date,
            topic: lesson.topic,
            homework: lesson.homework,
            notes: lesson.notes,
            endTime: lesson.end_time,
          },
          effectiveTemplate,
        );
        if (messageToSend !== lesson.rendered_message) {
          ctx.db
            .prepare('UPDATE lessons SET rendered_message = ? WHERE id = ?')
            .run(messageToSend, lessonId);
        }
      }

      const groupName = (lesson.zalo_group_name ?? '').trim();

      let sendResult: ZaloSendResult;
      try {
        sendResult = await ctx.zaloSender.sendMessage({
          groupName,
          message: messageToSend,
          lessonId: lesson.id,
          classId: lesson.class_id,
        });
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : String(err);
        const failTs = ctx.now().toISOString();
        ctx.db
          .prepare(
            `UPDATE lessons
             SET status = 'failed', last_error = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(errorMessage, failTs, lessonId);

        insertSendLog(ctx.db, {
          lesson_id: lesson.id,
          class_id: lesson.class_id,
          zalo_group_name: groupName,
          message: messageToSend,
          mode: runMode,
          dry_run: runMode === 'dry-run',
          status: 'failed',
          error_code: 'SEND_FAILED',
          error_message: errorMessage,
          screenshot_path: null,
          created_at: failTs,
        });

        return {
          ok: false,
          status: 502,
          code: 'SEND_FAILED',
          error: errorMessage,
          lesson: getLessonById(ctx.db, lessonId),
        };
      }

      const doneTs = ctx.now().toISOString();

      if (sendResult.ok) {
        const sentAt = sendResult.sent_at ?? doneTs;
        ctx.db
          .prepare(
            `UPDATE lessons
             SET status = 'sent', sent_at = ?, last_error = NULL, updated_at = ?
             WHERE id = ?`,
          )
          .run(sentAt, doneTs, lessonId);

        insertSendLog(ctx.db, {
          lesson_id: lesson.id,
          class_id: lesson.class_id,
          zalo_group_name: sendResult.matched_group ?? groupName,
          message: messageToSend,
          mode: sendResult.mode,
          dry_run: sendResult.dry_run,
          status: 'sent',
          error_code: null,
          error_message: null,
          screenshot_path: sendResult.screenshot_path ?? null,
          created_at: doneTs,
        });

        return {
          ok: true,
          status: 200,
          lesson: getLessonById(ctx.db, lessonId)!,
          sendResult,
        };
      }

      const errCode = sendResult.error_code ?? 'SEND_FAILED';
      const errMsg = sendResult.error_message ?? 'Không thể gửi tin nhắn qua Zalo.';
      ctx.db
        .prepare(
          `UPDATE lessons
           SET status = 'failed', last_error = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(errMsg, doneTs, lessonId);

      insertSendLog(ctx.db, {
        lesson_id: lesson.id,
        class_id: lesson.class_id,
        zalo_group_name: groupName,
        message: messageToSend,
        mode: sendResult.mode,
        dry_run: sendResult.dry_run,
        status: 'failed',
        error_code: errCode,
        error_message: errMsg,
        screenshot_path: sendResult.screenshot_path ?? null,
        created_at: doneTs,
      });

      const httpStatus = errCode === 'GROUP_NOT_FOUND' || errCode === 'AMBIGUOUS_GROUP' ? 422 : 502;
      return {
        ok: false,
        status: httpStatus,
        code: errCode,
        error: errMsg,
        lesson: getLessonById(ctx.db, lessonId),
        sendResult,
      };
    } finally {
      inFlight.delete(lessonId);
    }
  } finally {
    releaseActiveOp();
  }
}

function respondWithSendOutcome(res: Response, outcome: SendLessonOutcome): void {
  if (outcome.ok) {
    res.status(200).json({
      lesson: outcome.lesson,
      send_result: outcome.sendResult,
    });
    return;
  }
  res.status(outcome.status).json({
    error: outcome.error,
    code: outcome.code,
    ...(outcome.lesson !== undefined ? { lesson: outcome.lesson } : {}),
    ...(outcome.sendResult !== undefined ? { send_result: outcome.sendResult } : {}),
  });
}

export function createLessonsModule(ctx: AppContext): ModuleDefinition {
  const router = Router();

  router.get('/', (req: Request, res: Response) => {
    const filters: LessonFilters = {};

    if (req.query.classId !== undefined && req.query.classId !== '') {
      filters.classId = parseId(String(req.query.classId));
    }

    if (req.query.status !== undefined && req.query.status !== '') {
      const rawStatus = String(req.query.status).trim();
      if (!(LESSON_STATUSES as readonly string[]).includes(rawStatus)) {
        throw new HttpError(400, 'Trạng thái lọc không hợp lệ.', 'VALIDATION_ERROR');
      }
      filters.status = rawStatus as LessonStatus;
    }

    if (req.query.date !== undefined && req.query.date !== '') {
      const rawDate = String(req.query.date).trim();
      if (!isValidIsoDate(rawDate)) {
        throw new HttpError(400, 'Ngày lọc phải là ngày hợp lệ theo định dạng YYYY-MM-DD.', 'VALIDATION_ERROR');
      }
      filters.date = rawDate;
    }

    res.status(200).json({ lessons: listLessons(ctx.db, filters) });
  });

  router.get('/:id', (req: Request, res: Response) => {
    const id = parseId(String(req.params.id));
    const lesson = getLessonById(ctx.db, id);
    if (!lesson) {
      throw new HttpError(404, 'Không tìm thấy buổi học.', 'LESSON_NOT_FOUND');
    }
    res.status(200).json({ lesson });
  });

  const handleUpdate = (req: Request, res: Response): void => {
    const id = parseId(String(req.params.id));
    const existing = getLessonById(ctx.db, id);
    if (!existing) {
      throw new HttpError(404, 'Không tìm thấy buổi học.', 'LESSON_NOT_FOUND');
    }
    if (existing.status === 'sent') {
      throw new HttpError(409, 'Không thể sửa buổi học đã gửi.', 'ALREADY_SENT');
    }
    if (existing.status === 'sending') {
      throw new HttpError(409, 'Không thể sửa buổi học đang trong quá trình gửi.', 'SEND_IN_PROGRESS');
    }
    if (typeof req.body !== 'object' || req.body === null) {
      throw new HttpError(400, 'Dữ liệu cập nhật buổi học không hợp lệ.', 'VALIDATION_ERROR');
    }

    const input = req.body as Record<string, unknown>;

    let nextTopic = existing.topic;
    if (input.topic !== undefined) {
      if (typeof input.topic !== 'string' || !input.topic.trim()) {
        throw new HttpError(400, 'Nội dung buổi học không được để trống.', 'VALIDATION_ERROR');
      }
      const trimmed = input.topic.trim();
      if (trimmed.length > MAX_TOPIC_LENGTH) {
        throw new HttpError(400, `Nội dung buổi học không được vượt quá ${MAX_TOPIC_LENGTH} ký tự.`, 'VALIDATION_ERROR');
      }
      nextTopic = trimmed;
    }

    let nextHomework = existing.homework;
    if (input.homework !== undefined) {
      if (input.homework === null) {
        nextHomework = '';
      } else if (typeof input.homework === 'string') {
        const trimmed = input.homework.trim();
        if (trimmed.length > MAX_HOMEWORK_LENGTH) {
          throw new HttpError(400, `Bài tập về nhà không được vượt quá ${MAX_HOMEWORK_LENGTH} ký tự.`, 'VALIDATION_ERROR');
        }
        nextHomework = trimmed;
      } else {
        throw new HttpError(400, 'Bài tập về nhà không hợp lệ.', 'VALIDATION_ERROR');
      }
    }

    let nextNotes = existing.notes;
    if (input.notes !== undefined) {
      if (input.notes === null) {
        nextNotes = '';
      } else if (typeof input.notes === 'string') {
        const trimmed = input.notes.trim();
        if (trimmed.length > MAX_NOTES_LENGTH) {
          throw new HttpError(400, `Lời dặn không được vượt quá ${MAX_NOTES_LENGTH} ký tự.`, 'VALIDATION_ERROR');
        }
        nextNotes = trimmed;
      } else {
        throw new HttpError(400, 'Lời dặn không hợp lệ.', 'VALIDATION_ERROR');
      }
    }

    let nextEndTime = existing.end_time;
    if (input.end_time !== undefined) {
      if (typeof input.end_time !== 'string' || !HHMM_REGEX.test(input.end_time.trim())) {
        throw new HttpError(400, 'Giờ kết thúc phải theo định dạng HH:mm.', 'VALIDATION_ERROR');
      }
      nextEndTime = input.end_time.trim();
    }

    let nextScheduledSendAt = existing.scheduled_send_at;
    if (input.scheduled_send_at !== undefined) {
      nextScheduledSendAt = parseScheduledSendAt(input.scheduled_send_at);
    } else if (input.recalculate_send_at === true && nextEndTime !== existing.end_time) {
      const cls = getClassById(ctx.db, existing.class_id);
      const graceMinutes = cls?.grace_minutes ?? 15;
      nextScheduledSendAt = addMinutes(
        vietnamLocalToDate(existing.lesson_date, nextEndTime),
        graceMinutes,
      ).toISOString();
    }

    let nextCustomMessage = existing.custom_message;
    if (input.custom_message !== undefined) {
      if (input.custom_message === null) {
        nextCustomMessage = null;
      } else if (typeof input.custom_message === 'string') {
        const trimmed = input.custom_message.replace(/\r\n/g, '\n').trim();
        if (trimmed.length > MAX_CUSTOM_MESSAGE_LENGTH) {
          throw new HttpError(
            400,
            `Tin nhắn tùy chỉnh không được vượt quá ${MAX_CUSTOM_MESSAGE_LENGTH} ký tự.`,
            'VALIDATION_ERROR',
          );
        }
        nextCustomMessage = trimmed.length > 0 ? trimmed : null;
      } else {
        throw new HttpError(400, 'Tin nhắn tùy chỉnh không hợp lệ.', 'VALIDATION_ERROR');
      }
    }

    const effectiveTemplate = getEffectiveTemplateBody(ctx.db, existing.class_id);
    const nextRenderedMessage = renderLessonMessage(
      {
        className: existing.class_name ?? String(existing.class_id),
        lessonDate: existing.lesson_date,
        topic: nextTopic,
        homework: nextHomework,
        notes: nextNotes,
        endTime: nextEndTime,
      },
      effectiveTemplate,
    );

    const nowIso = ctx.now().toISOString();
    const resDb = ctx.db
      .prepare(
        `UPDATE lessons
         SET topic = ?, homework = ?, notes = ?, end_time = ?,
             scheduled_send_at = ?, custom_message = ?, rendered_message = ?,
             updated_at = ?
         WHERE id = ? AND status NOT IN ('sent', 'sending')`,
      )
      .run(
        nextTopic,
        nextHomework,
        nextNotes,
        nextEndTime,
        nextScheduledSendAt,
        nextCustomMessage,
        nextRenderedMessage,
        nowIso,
        id,
      );

    if (Number(resDb.changes) !== 1) {
      throw new HttpError(409, 'Không thể cập nhật buổi học vì trạng thái đã thay đổi.', 'INVALID_STATUS');
    }

    res.status(200).json({ lesson: getLessonById(ctx.db, id) });
  };

  router.patch('/:id', handleUpdate);
  router.put('/:id', handleUpdate);

  router.post('/:id/postpone', (req: Request, res: Response) => {
    const id = parseId(String(req.params.id));
    const existing = getLessonById(ctx.db, id);
    if (!existing) {
      throw new HttpError(404, 'Không tìm thấy buổi học.', 'LESSON_NOT_FOUND');
    }
    if (existing.status === 'sent') {
      throw new HttpError(409, 'Không thể hoãn buổi học đã gửi.', 'ALREADY_SENT');
    }
    if (existing.status === 'sending') {
      throw new HttpError(409, 'Không thể hoãn buổi học đang gửi.', 'SEND_IN_PROGRESS');
    }
    if (existing.status === 'cancelled') {
      throw new HttpError(409, 'Buổi học đã bị hủy. Hãy khôi phục lịch trước khi hoãn.', 'LESSON_CANCELLED');
    }

    const body = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<string, unknown>;
    const nextScheduledSendAt =
      body.scheduled_send_at !== undefined && body.scheduled_send_at !== null && body.scheduled_send_at !== ''
        ? parseScheduledSendAt(body.scheduled_send_at)
        : existing.scheduled_send_at;

    const nowIso = ctx.now().toISOString();
    const resDb = ctx.db
      .prepare(
        `UPDATE lessons
         SET status = 'postponed', scheduled_send_at = ?, updated_at = ?
         WHERE id = ? AND status NOT IN ('sent', 'sending', 'cancelled')`,
      )
      .run(nextScheduledSendAt, nowIso, id);

    if (Number(resDb.changes) !== 1) {
      throw new HttpError(409, 'Không thể hoãn buổi học ở trạng thái hiện tại.', 'INVALID_STATUS');
    }

    res.status(200).json({ lesson: getLessonById(ctx.db, id) });
  });

  router.post('/:id/resume', (req: Request, res: Response) => {
    const id = parseId(String(req.params.id));
    const existing = getLessonById(ctx.db, id);
    if (!existing) {
      throw new HttpError(404, 'Không tìm thấy buổi học.', 'LESSON_NOT_FOUND');
    }
    if (existing.status === 'sent') {
      throw new HttpError(409, 'Không thể khôi phục lịch buổi học đã gửi.', 'ALREADY_SENT');
    }
    if (existing.status === 'sending') {
      throw new HttpError(409, 'Buổi học đang được gửi.', 'SEND_IN_PROGRESS');
    }

    const body = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<string, unknown>;
    const nextScheduledSendAt =
      body.scheduled_send_at !== undefined && body.scheduled_send_at !== null && body.scheduled_send_at !== ''
        ? parseScheduledSendAt(body.scheduled_send_at)
        : existing.scheduled_send_at;

    const nowIso = ctx.now().toISOString();
    const resDb = ctx.db
      .prepare(
        `UPDATE lessons
         SET status = 'scheduled', scheduled_send_at = ?, last_error = NULL, updated_at = ?
         WHERE id = ? AND status NOT IN ('sent', 'sending')`,
      )
      .run(nextScheduledSendAt, nowIso, id);

    if (Number(resDb.changes) !== 1) {
      throw new HttpError(409, 'Không thể khôi phục lịch ở trạng thái hiện tại.', 'INVALID_STATUS');
    }

    res.status(200).json({ lesson: getLessonById(ctx.db, id) });
  });

  router.post('/:id/cancel', (req: Request, res: Response) => {
    const id = parseId(String(req.params.id));
    const existing = getLessonById(ctx.db, id);
    if (!existing) {
      throw new HttpError(404, 'Không tìm thấy buổi học.', 'LESSON_NOT_FOUND');
    }
    if (existing.status === 'sent') {
      throw new HttpError(409, 'Không thể hủy buổi học đã gửi.', 'ALREADY_SENT');
    }
    if (existing.status === 'sending') {
      throw new HttpError(409, 'Không thể hủy buổi học đang gửi.', 'SEND_IN_PROGRESS');
    }

    const nowIso = ctx.now().toISOString();
    const resDb = ctx.db
      .prepare(
        `UPDATE lessons
         SET status = 'cancelled', updated_at = ?
         WHERE id = ? AND status NOT IN ('sent', 'sending')`,
      )
      .run(nowIso, id);

    if (Number(resDb.changes) !== 1) {
      throw new HttpError(409, 'Không thể hủy buổi học ở trạng thái hiện tại.', 'INVALID_STATUS');
    }

    res.status(200).json({ lesson: getLessonById(ctx.db, id) });
  });

  router.post('/:id/approve', async (req: Request, res: Response, next) => {
    try {
      const id = parseId(String(req.params.id));
      const outcome = await sendLessonById(ctx, id, { source: 'approve' });
      respondWithSendOutcome(res, outcome);
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/retry', async (req: Request, res: Response, next) => {
    try {
      const id = parseId(String(req.params.id));
      const outcome = await sendLessonById(ctx, id, { source: 'retry', confirmOverdue: true });
      respondWithSendOutcome(res, outcome);
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/send', async (req: Request, res: Response, next) => {
    try {
      const id = parseId(String(req.params.id));
      const body = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<string, unknown>;
      const outcome = await sendLessonById(ctx, id, {
        source: 'manual',
        confirmOverdue: body.confirmOverdue === true,
      });
      respondWithSendOutcome(res, outcome);
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/reopen-dry-run', (req: Request, res: Response) => {
    const id = parseId(String(req.params.id));
    const body = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<string, unknown>;
    const providedScheduledAt =
      body.scheduled_send_at !== undefined && body.scheduled_send_at !== null && body.scheduled_send_at !== ''
        ? parseScheduledSendAt(body.scheduled_send_at)
        : null;

    const reopenedLesson = runInTransaction(ctx.db, () => {
      const existing = getLessonById(ctx.db, id);
      if (!existing) {
        throw new HttpError(404, 'Không tìm thấy buổi học.', 'LESSON_NOT_FOUND');
      }
      if (existing.status !== 'sent' || existing.last_send_dry_run !== true) {
        throw new HttpError(
          409,
          'Chỉ có thể mở lại buổi học đã gửi ở chế độ Chạy thử (Dry-run).',
          'NOT_DRY_RUN_SENT',
        );
      }

      const cls = getClassById(ctx.db, existing.class_id);
      const nextScheduledSendAt = providedScheduledAt ?? existing.scheduled_send_at;
      const nowDate = ctx.now();
      const nowIso = nowDate.toISOString();
      const scheduledMs = new Date(nextScheduledSendAt).getTime();
      const isPastDue = !Number.isNaN(scheduledMs) && scheduledMs <= nowDate.getTime();
      const nextStatus: LessonStatus =
        cls?.require_approval || isPastDue ? 'pending_approval' : 'scheduled';

      const resDb = ctx.db
        .prepare(
          `UPDATE lessons
           SET status = ?, scheduled_send_at = ?, sent_at = NULL, last_error = NULL, updated_at = ?
           WHERE id = ? AND status = 'sent'`,
        )
        .run(nextStatus, nextScheduledSendAt, nowIso, id);

      if (Number(resDb.changes) !== 1) {
        throw new HttpError(409, 'Không thể mở lại buổi học ở trạng thái hiện tại.', 'INVALID_STATUS');
      }

      return getLessonById(ctx.db, id);
    });

    res.status(200).json({ lesson: reopenedLesson });
  });

  router.delete('/', (req: Request, res: Response) => {
    const rawScope = String(req.query.scope ?? 'all').trim().toLowerCase();
    const scope = rawScope === 'done' ? 'completed' : rawScope;

    if (scope !== 'all' && scope !== 'completed') {
      throw new HttpError(
        400,
        'Phạm vi xóa không hợp lệ. Chỉ chấp nhận: all, completed, done.',
        'VALIDATION_ERROR',
      );
    }

    if (scope === 'all') {
      const inFlight = getInFlightSet(ctx.db);
      const sendingRow = ctx.db
        .prepare("SELECT COUNT(*) AS cnt FROM lessons WHERE status = 'sending'")
        .get() as { cnt: number };
      if (inFlight.size > 0 || sendingRow.cnt > 0) {
        throw new HttpError(
          409,
          'Đang có buổi học trong quá trình gửi. Vui lòng đợi gửi xong rồi thử lại.',
          'SEND_IN_PROGRESS',
        );
      }
      const deletedLessons = Number(ctx.db.prepare('DELETE FROM lessons').run().changes);
      res.status(200).json({ ok: true, scope: 'all', deletedLessons });
      return;
    }

    const deletedLessons = Number(
      ctx.db.prepare("DELETE FROM lessons WHERE status IN ('sent', 'cancelled')").run().changes,
    );
    res.status(200).json({ ok: true, scope: 'completed', deletedLessons });
  });

  router.delete('/:id', (req: Request, res: Response) => {
    const id = parseId(String(req.params.id));
    const existing = getLessonById(ctx.db, id);
    if (!existing) {
      throw new HttpError(404, 'Không tìm thấy buổi học.', 'LESSON_NOT_FOUND');
    }
    if (existing.status === 'sending' || getInFlightSet(ctx.db).has(id)) {
      throw new HttpError(409, 'Không thể xóa buổi học đang gửi.', 'SEND_IN_PROGRESS');
    }

    const delRes = ctx.db.prepare("DELETE FROM lessons WHERE id = ? AND status <> 'sending'").run(id);
    if (Number(delRes.changes) !== 1) {
      throw new HttpError(409, 'Không thể xóa buổi học đang gửi.', 'SEND_IN_PROGRESS');
    }
    res.status(200).json({ ok: true, id });
  });

  return { router };
}
