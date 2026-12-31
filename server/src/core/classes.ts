import type { DatabaseSync } from 'node:sqlite';
import { Router, type Request, type Response } from 'express';
import {
  DEFAULT_GRACE_MINUTES,
  type ClassConfig,
  type ClassInput,
  type ClassUpdateInput,
} from '../../../shared/src/contracts.js';
import { runInTransaction } from './db.js';
import {
  HttpError,
  isForeignKeyConstraintError,
  isUniqueConstraintError,
} from './errors.js';

const HHMM_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;

interface ClassRow {
  id: number;
  name: string;
  zalo_group_name: string;
  default_end_time: string;
  grace_minutes: number;
  require_approval: number;
  active: number;
  created_at: string;
  updated_at: string;
}

function mapClassRow(row: ClassRow): ClassConfig {
  return {
    id: row.id,
    name: row.name,
    zalo_group_name: row.zalo_group_name,
    default_end_time: row.default_end_time,
    grace_minutes: row.grace_minutes,
    require_approval: row.require_approval === 1,
    active: row.active === 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function parseId(raw: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new HttpError(400, 'ID lớp học không hợp lệ.', 'INVALID_ID');
  }
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new HttpError(400, 'ID lớp học không hợp lệ.', 'INVALID_ID');
  }
  return id;
}

function validateNonEmptyString(value: unknown, fieldLabel: string, maxLen: number): string {
  if (typeof value !== 'string') {
    throw new HttpError(400, `${fieldLabel} không hợp lệ.`, 'VALIDATION_ERROR');
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new HttpError(400, `${fieldLabel} không được để trống.`, 'VALIDATION_ERROR');
  }
  if (trimmed.length > maxLen) {
    throw new HttpError(400, `${fieldLabel} không được vượt quá ${maxLen} ký tự.`, 'VALIDATION_ERROR');
  }
  return trimmed;
}

function validateEndTime(value: unknown): string {
  if (typeof value !== 'string' || !HHMM_REGEX.test(value.trim())) {
    throw new HttpError(400, 'Giờ kết thúc phải theo định dạng HH:mm (ví dụ 19:30).', 'VALIDATION_ERROR');
  }
  return value.trim();
}

function validateGraceMinutes(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 1440) {
    throw new HttpError(400, 'Khoảng chờ phải là số nguyên từ 0 đến 1440 phút.', 'VALIDATION_ERROR');
  }
  return value;
}

function validateBoolean(value: unknown, fieldLabel: string): boolean {
  if (typeof value !== 'boolean') {
    throw new HttpError(400, `${fieldLabel} phải là kiểu đúng/sai.`, 'VALIDATION_ERROR');
  }
  return value;
}

function validateCreateInput(body: unknown): Required<ClassInput> {
  if (typeof body !== 'object' || body === null) {
    throw new HttpError(400, 'Dữ liệu lớp học không hợp lệ.', 'VALIDATION_ERROR');
  }
  const input = body as Record<string, unknown>;
  return {
    name: validateNonEmptyString(input.name, 'Tên lớp', 100),
    zalo_group_name: validateNonEmptyString(input.zalo_group_name, 'Tên nhóm Zalo', 150),
    default_end_time: validateEndTime(input.default_end_time),
    grace_minutes:
      input.grace_minutes === undefined ? DEFAULT_GRACE_MINUTES : validateGraceMinutes(input.grace_minutes),
    require_approval:
      input.require_approval === undefined
        ? false
        : validateBoolean(input.require_approval, 'Chờ duyệt tay'),
    active: input.active === undefined ? true : validateBoolean(input.active, 'Trạng thái hoạt động'),
  };
}

function validateUpdateInput(body: unknown): ClassUpdateInput {
  if (typeof body !== 'object' || body === null) {
    throw new HttpError(400, 'Dữ liệu cập nhật lớp học không hợp lệ.', 'VALIDATION_ERROR');
  }
  const input = body as Record<string, unknown>;
  const update: ClassUpdateInput = {};

  if (input.name !== undefined) {
    update.name = validateNonEmptyString(input.name, 'Tên lớp', 100);
  }
  if (input.zalo_group_name !== undefined) {
    update.zalo_group_name = validateNonEmptyString(input.zalo_group_name, 'Tên nhóm Zalo', 150);
  }
  if (input.default_end_time !== undefined) {
    update.default_end_time = validateEndTime(input.default_end_time);
  }
  if (input.grace_minutes !== undefined) {
    update.grace_minutes = validateGraceMinutes(input.grace_minutes);
  }
  if (input.require_approval !== undefined) {
    update.require_approval = validateBoolean(input.require_approval, 'Chờ duyệt tay');
  }
  if (input.active !== undefined) {
    update.active = validateBoolean(input.active, 'Trạng thái hoạt động');
  }

  return update;
}

export function listClasses(db: DatabaseSync): ClassConfig[] {
  const rows = db
    .prepare(
      `SELECT id, name, zalo_group_name, default_end_time, grace_minutes, require_approval, active, created_at, updated_at
       FROM classes
       ORDER BY name COLLATE NOCASE ASC`,
    )
    .all() as unknown as ClassRow[];
  return rows.map(mapClassRow);
}

export function getClassById(db: DatabaseSync, id: number): ClassConfig | null {
  const row = db
    .prepare(
      `SELECT id, name, zalo_group_name, default_end_time, grace_minutes, require_approval, active, created_at, updated_at
       FROM classes
       WHERE id = ?`,
    )
    .get(id) as unknown as ClassRow | undefined;
  return row ? mapClassRow(row) : null;
}

export function createClassesRouter(db: DatabaseSync, now: () => Date): Router {
  const router = Router();

  router.get('/', (_req: Request, res: Response) => {
    res.status(200).json({ classes: listClasses(db) });
  });

  router.get('/:id', (req: Request, res: Response) => {
    const id = parseId(String(req.params.id));
    const item = getClassById(db, id);
    if (!item) {
      throw new HttpError(404, 'Không tìm thấy lớp học.', 'CLASS_NOT_FOUND');
    }
    res.status(200).json({ class: item });
  });

  router.post('/', (req: Request, res: Response) => {
    const data = validateCreateInput(req.body);
    const ts = now().toISOString();
    try {
      const result = db
        .prepare(
          `INSERT INTO classes (name, zalo_group_name, default_end_time, grace_minutes, require_approval, active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          data.name,
          data.zalo_group_name,
          data.default_end_time,
          data.grace_minutes,
          data.require_approval ? 1 : 0,
          data.active ? 1 : 0,
          ts,
          ts,
        );
      const created = getClassById(db, Number(result.lastInsertRowid));
      res.status(201).json({ class: created });
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        throw new HttpError(409, `Tên lớp "${data.name}" đã tồn tại.`, 'CLASS_NAME_EXISTS');
      }
      throw err;
    }
  });

  const handleUpdate = (req: Request, res: Response): void => {
    const id = parseId(String(req.params.id));
    const existing = getClassById(db, id);
    if (!existing) {
      throw new HttpError(404, 'Không tìm thấy lớp học.', 'CLASS_NOT_FOUND');
    }
    const patch = validateUpdateInput(req.body);
    const next: Required<ClassInput> = {
      name: patch.name ?? existing.name,
      zalo_group_name: patch.zalo_group_name ?? existing.zalo_group_name,
      default_end_time: patch.default_end_time ?? existing.default_end_time,
      grace_minutes: patch.grace_minutes ?? existing.grace_minutes,
      require_approval: patch.require_approval ?? existing.require_approval,
      active: patch.active ?? existing.active,
    };
    const ts = now().toISOString();
    try {
      db.prepare(
        `UPDATE classes
         SET name = ?, zalo_group_name = ?, default_end_time = ?, grace_minutes = ?, require_approval = ?, active = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        next.name,
        next.zalo_group_name,
        next.default_end_time,
        next.grace_minutes,
        next.require_approval ? 1 : 0,
        next.active ? 1 : 0,
        ts,
        id,
      );
      const updated = getClassById(db, id);
      res.status(200).json({ class: updated });
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        throw new HttpError(409, `Tên lớp "${next.name}" đã tồn tại.`, 'CLASS_NAME_EXISTS');
      }
      throw err;
    }
  };

  router.put('/:id', handleUpdate);
  router.patch('/:id', handleUpdate);

  router.delete('/', (req: Request, res: Response) => {
    const confirmed = String(req.query.confirm ?? '').toLowerCase() === 'true';
    if (!confirmed) {
      throw new HttpError(
        400,
        'Cần truyền ?confirm=true để xác nhận xóa toàn bộ lớp học và buổi học.',
        'CONFIRMATION_REQUIRED',
      );
    }

    const { deletedClasses, deletedLessons } = runInTransaction(db, () => {
      const sendingRow = db
        .prepare("SELECT COUNT(*) AS cnt FROM lessons WHERE status = 'sending'")
        .get() as { cnt: number };
      if (sendingRow.cnt > 0) {
        throw new HttpError(
          409,
          'Đang có buổi học trong quá trình gửi. Vui lòng đợi gửi xong rồi thử lại.',
          'SEND_IN_PROGRESS',
        );
      }

      const lessonsRemoved = Number(db.prepare('DELETE FROM lessons').run().changes);
      const classesRemoved = Number(db.prepare('DELETE FROM classes').run().changes);
      return { deletedClasses: classesRemoved, deletedLessons: lessonsRemoved };
    });

    res.status(200).json({ ok: true, deletedClasses, deletedLessons });
  });

  router.delete('/:id', (req: Request, res: Response) => {
    const id = parseId(String(req.params.id));
    const existing = getClassById(db, id);
    if (!existing) {
      throw new HttpError(404, 'Không tìm thấy lớp học.', 'CLASS_NOT_FOUND');
    }
    const force = String(req.query.force ?? '').toLowerCase() === 'true';

    if (force) {
      const deletedLessons = runInTransaction(db, () => {
        const sendingRow = db
          .prepare("SELECT COUNT(*) AS cnt FROM lessons WHERE class_id = ? AND status = 'sending'")
          .get(id) as { cnt: number };
        if (sendingRow.cnt > 0) {
          throw new HttpError(
            409,
            'Lớp này đang có buổi học trong quá trình gửi. Vui lòng đợi gửi xong.',
            'SEND_IN_PROGRESS',
          );
        }

        const count = Number(db.prepare('DELETE FROM lessons WHERE class_id = ?').run(id).changes);
        db.prepare('DELETE FROM classes WHERE id = ?').run(id);
        return count;
      });

      res.status(200).json({ ok: true, id, deletedLessons });
      return;
    }

    try {
      db.prepare('DELETE FROM classes WHERE id = ?').run(id);
      res.status(200).json({ ok: true, id });
    } catch (err) {
      if (isForeignKeyConstraintError(err)) {
        throw new HttpError(
          409,
          'Không thể xóa lớp học đang có buổi học liên kết. Hãy tắt hoạt động của lớp thay vì xóa.',
          'CLASS_HAS_LESSONS',
        );
      }
      throw err;
    }
  });

  return router;
}
