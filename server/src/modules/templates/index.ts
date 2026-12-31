import type { DatabaseSync } from 'node:sqlite';
import { Router, type Request, type Response } from 'express';
import {
  DEFAULT_TEMPLATE_BODY,
  DEFAULT_TEMPLATE_NAME,
  TEMPLATE_VARIABLES,
  renderLessonMessage,
  type MessageTemplate,
  type RenderLessonInput,
} from '../../../../shared/src/index.js';
import { getClassById } from '../../core/classes.js';
import type { AppContext, ModuleDefinition } from '../../core/context.js';
import { runInTransaction } from '../../core/db.js';
import { HttpError } from '../../core/errors.js';

export {
  DEFAULT_TEMPLATE_BODY,
  DEFAULT_TEMPLATE_NAME,
  TEMPLATE_VARIABLES,
  renderLessonMessage,
  type RenderLessonInput,
};

export interface TemplateWithClass extends MessageTemplate {
  class_name: string | null;
}

interface TemplateRow {
  id: number;
  class_id: number | null;
  class_name?: string | null;
  name: string;
  body: string;
  is_active: number;
  created_at: string;
  updated_at: string;
}

interface UnsentLessonRow {
  id: number;
  class_id: number;
  class_name: string;
  lesson_date: string;
  topic: string;
  homework: string;
  notes: string;
  end_time: string;
  rendered_message: string;
}

function mapTemplateRow(row: TemplateRow): TemplateWithClass {
  return {
    id: row.id,
    class_id: row.class_id,
    class_name: row.class_name ?? null,
    name: row.name,
    body: row.body,
    is_active: row.is_active === 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function parseTemplateId(raw: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new HttpError(400, 'ID template không hợp lệ.', 'INVALID_ID');
  }
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new HttpError(400, 'ID template không hợp lệ.', 'INVALID_ID');
  }
  return id;
}

function parseOptionalClassId(value: unknown): number | null {
  if (value === undefined || value === null || value === '' || value === 'global') {
    return null;
  }
  const num = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value.trim()) : value;
  if (typeof num !== 'number' || !Number.isSafeInteger(num) || num <= 0) {
    throw new HttpError(400, 'ID lớp học không hợp lệ.', 'VALIDATION_ERROR');
  }
  return num;
}

function validateTemplateName(value: unknown): string {
  if (typeof value !== 'string') {
    throw new HttpError(400, 'Tên mẫu tin nhắn không hợp lệ.', 'VALIDATION_ERROR');
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new HttpError(400, 'Tên mẫu tin nhắn không được để trống.', 'VALIDATION_ERROR');
  }
  if (trimmed.length > 120) {
    throw new HttpError(400, 'Tên mẫu tin nhắn không được vượt quá 120 ký tự.', 'VALIDATION_ERROR');
  }
  return trimmed;
}

function validateTemplateBody(value: unknown): string {
  if (typeof value !== 'string') {
    throw new HttpError(400, 'Nội dung mẫu tin nhắn không hợp lệ.', 'VALIDATION_ERROR');
  }
  const normalized = value.replace(/\r\n/g, '\n').trim();
  if (!normalized) {
    throw new HttpError(400, 'Nội dung mẫu tin nhắn không được để trống.', 'VALIDATION_ERROR');
  }
  if (normalized.length > 4000) {
    throw new HttpError(400, 'Nội dung mẫu tin nhắn không được vượt quá 4000 ký tự.', 'VALIDATION_ERROR');
  }
  return normalized;
}

function validateIsActive(value: unknown, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') {
    throw new HttpError(400, 'Trường is_active phải là kiểu đúng/sai (boolean).', 'VALIDATION_ERROR');
  }
  return value;
}

export function ensureDefaultTemplate(db: DatabaseSync, nowIso: string): TemplateWithClass {
  const existing = db
    .prepare(
      `SELECT t.id, t.class_id, NULL AS class_name, t.name, t.body, t.is_active, t.created_at, t.updated_at
       FROM templates t
       WHERE t.class_id IS NULL
       ORDER BY t.is_active DESC, t.id ASC
       LIMIT 1`,
    )
    .get() as unknown as TemplateRow | undefined;

  if (existing) {
    return mapTemplateRow(existing);
  }

  const result = db
    .prepare(
      `INSERT INTO templates (class_id, name, body, is_active, created_at, updated_at)
       VALUES (NULL, ?, ?, 1, ?, ?)`,
    )
    .run(DEFAULT_TEMPLATE_NAME, DEFAULT_TEMPLATE_BODY, nowIso, nowIso);

  const created = db
    .prepare(
      `SELECT t.id, t.class_id, NULL AS class_name, t.name, t.body, t.is_active, t.created_at, t.updated_at
       FROM templates t
       WHERE t.id = ?`,
    )
    .get(Number(result.lastInsertRowid)) as unknown as TemplateRow;

  return mapTemplateRow(created);
}

function getVirtualDefaultTemplate(nowIso: string): TemplateWithClass {
  return {
    id: 0,
    class_id: null,
    class_name: null,
    name: DEFAULT_TEMPLATE_NAME,
    body: DEFAULT_TEMPLATE_BODY,
    is_active: true,
    created_at: nowIso,
    updated_at: nowIso,
  };
}

export function getEffectiveTemplateBody(db: DatabaseSync, classId: number | null): string {
  if (classId !== null) {
    const classTpl = db
      .prepare(
        `SELECT body FROM templates
         WHERE class_id = ? AND is_active = 1
         ORDER BY updated_at DESC, id DESC
         LIMIT 1`,
      )
      .get(classId) as { body: string } | undefined;
    if (classTpl?.body?.trim()) {
      return classTpl.body;
    }
  }

  const globalTpl = db
    .prepare(
      `SELECT body FROM templates
       WHERE class_id IS NULL AND is_active = 1
       ORDER BY updated_at DESC, id DESC
       LIMIT 1`,
    )
    .get() as { body: string } | undefined;

  return globalTpl?.body?.trim() ? globalTpl.body : DEFAULT_TEMPLATE_BODY;
}

export function getTemplateById(db: DatabaseSync, id: number): TemplateWithClass | null {
  const row = db
    .prepare(
      `SELECT t.id, t.class_id, c.name AS class_name, t.name, t.body, t.is_active, t.created_at, t.updated_at
       FROM templates t
       LEFT JOIN classes c ON c.id = t.class_id
       WHERE t.id = ?`,
    )
    .get(id) as unknown as TemplateRow | undefined;
  return row ? mapTemplateRow(row) : null;
}

function deactivateSiblings(db: DatabaseSync, classId: number | null, exceptId: number, nowIso: string): void {
  if (classId === null) {
    db.prepare(
      `UPDATE templates
       SET is_active = 0, updated_at = ?
       WHERE class_id IS NULL AND id != ? AND is_active = 1`,
    ).run(nowIso, exceptId);
  } else {
    db.prepare(
      `UPDATE templates
       SET is_active = 0, updated_at = ?
       WHERE class_id = ? AND id != ? AND is_active = 1`,
    ).run(nowIso, classId, exceptId);
  }
}

export function rerenderUnsentLessons(
  db: DatabaseSync,
  options: { classId: number | null; nowIso: string },
): number {
  const baseQuery = `
    SELECT l.id, l.class_id, c.name AS class_name, l.lesson_date, l.topic,
           l.homework, l.notes, l.end_time, l.rendered_message
    FROM lessons l
    INNER JOIN classes c ON c.id = l.class_id
    WHERE l.status IN ('scheduled', 'pending_approval', 'postponed', 'overdue', 'failed')
      AND (l.custom_message IS NULL OR TRIM(l.custom_message) = '')
  `;

  const rows = (
    options.classId === null
      ? db.prepare(baseQuery).all()
      : db.prepare(`${baseQuery} AND l.class_id = ?`).all(options.classId)
  ) as unknown as UnsentLessonRow[];

  const updateStmt = db.prepare(
    `UPDATE lessons
     SET rendered_message = ?, updated_at = ?
     WHERE id = ? AND status NOT IN ('sent', 'sending')`,
  );

  const bodyCache = new Map<number, string>();
  let updatedCount = 0;

  for (const row of rows) {
    let body = bodyCache.get(row.class_id);
    if (body === undefined) {
      body = getEffectiveTemplateBody(db, row.class_id);
      bodyCache.set(row.class_id, body);
    }

    const rendered = renderLessonMessage(
      {
        className: row.class_name,
        lessonDate: row.lesson_date,
        topic: row.topic,
        homework: row.homework,
        notes: row.notes,
        endTime: row.end_time,
      },
      body,
    );

    if (rendered !== row.rendered_message) {
      const res = updateStmt.run(rendered, options.nowIso, row.id);
      if (Number(res.changes) === 1) {
        updatedCount += 1;
      }
    }
  }

  return updatedCount;
}

export function createTemplatesModule(ctx: AppContext): ModuleDefinition {
  // Seed default global template once on startup if table has zero global templates
  ensureDefaultTemplate(ctx.db, ctx.now().toISOString());

  const router = Router();

  router.get('/', (req: Request, res: Response) => {
    const nowIso = ctx.now().toISOString();
    const rawClassId = req.query.classId;

    let rows: TemplateRow[];
    if (rawClassId === undefined || rawClassId === '') {
      rows = ctx.db
        .prepare(
          `SELECT t.id, t.class_id, c.name AS class_name, t.name, t.body, t.is_active, t.created_at, t.updated_at
           FROM templates t
           LEFT JOIN classes c ON c.id = t.class_id
           ORDER BY CASE WHEN t.class_id IS NULL THEN 0 ELSE 1 END, c.name COLLATE NOCASE ASC, t.is_active DESC, t.id ASC`,
        )
        .all() as unknown as TemplateRow[];
    } else if (rawClassId === 'global' || rawClassId === 'null') {
      rows = ctx.db
        .prepare(
          `SELECT t.id, t.class_id, NULL AS class_name, t.name, t.body, t.is_active, t.created_at, t.updated_at
           FROM templates t
           WHERE t.class_id IS NULL
           ORDER BY t.is_active DESC, t.id ASC`,
        )
        .all() as unknown as TemplateRow[];
    } else {
      const classId = parseOptionalClassId(String(rawClassId));
      rows = ctx.db
        .prepare(
          `SELECT t.id, t.class_id, c.name AS class_name, t.name, t.body, t.is_active, t.created_at, t.updated_at
           FROM templates t
           LEFT JOIN classes c ON c.id = t.class_id
           WHERE t.class_id = ?
           ORDER BY t.is_active DESC, t.id ASC`,
        )
        .all(classId) as unknown as TemplateRow[];
    }

    const activeGlobalRow = ctx.db
      .prepare(
        `SELECT t.id, t.class_id, NULL AS class_name, t.name, t.body, t.is_active, t.created_at, t.updated_at
         FROM templates t
         WHERE t.class_id IS NULL AND t.is_active = 1
         ORDER BY t.updated_at DESC, t.id DESC
         LIMIT 1`,
      )
      .get() as unknown as TemplateRow | undefined;

    res.status(200).json({
      default_template: activeGlobalRow ? mapTemplateRow(activeGlobalRow) : getVirtualDefaultTemplate(nowIso),
      variables: TEMPLATE_VARIABLES,
      templates: rows.map(mapTemplateRow),
    });
  });

  // Must stay BEFORE /:id
  router.post('/preview', (req: Request, res: Response) => {
    const input = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<string, unknown>;
    const classId = input.class_id !== undefined ? parseOptionalClassId(input.class_id) : null;
    const rawBody = typeof input.body === 'string' && input.body.trim() ? input.body : null;
    const templateBody = rawBody ?? getEffectiveTemplateBody(ctx.db, classId);

    const rendered = renderLessonMessage(
      {
        className: typeof input.class_name === 'string' ? input.class_name : '9A',
        lessonDate: typeof input.lesson_date === 'string' ? input.lesson_date : '2026-12-28',
        topic: typeof input.topic === 'string' ? input.topic : 'Định lý Viète',
        homework: typeof input.homework === 'string' ? input.homework : '',
        notes: typeof input.notes === 'string' ? input.notes : '',
        endTime: typeof input.end_time === 'string' ? input.end_time : '19:30',
      },
      templateBody,
    );

    res.status(200).json({
      rendered,
      template_body: templateBody,
    });
  });

  router.get('/:id', (req: Request, res: Response) => {
    const id = parseTemplateId(String(req.params.id));
    const tpl = getTemplateById(ctx.db, id);
    if (!tpl) {
      throw new HttpError(404, 'Không tìm thấy mẫu tin nhắn.', 'TEMPLATE_NOT_FOUND');
    }
    res.status(200).json({ template: tpl });
  });

  router.post('/', (req: Request, res: Response) => {
    if (typeof req.body !== 'object' || req.body === null) {
      throw new HttpError(400, 'Dữ liệu template không hợp lệ.', 'VALIDATION_ERROR');
    }
    const input = req.body as Record<string, unknown>;
    const classId = parseOptionalClassId(input.class_id);
    if (classId !== null && !getClassById(ctx.db, classId)) {
      throw new HttpError(404, 'Không tìm thấy lớp học được chọn.', 'CLASS_NOT_FOUND');
    }

    const name = validateTemplateName(input.name);
    const body = validateTemplateBody(input.body);
    const isActive = validateIsActive(input.is_active, true);
    const nowIso = ctx.now().toISOString();

    const { template, rerenderedCount } = runInTransaction(ctx.db, () => {
      const result = ctx.db
        .prepare(
          `INSERT INTO templates (class_id, name, body, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(classId, name, body, isActive ? 1 : 0, nowIso, nowIso);

      const createdId = Number(result.lastInsertRowid);
      if (isActive) {
        deactivateSiblings(ctx.db, classId, createdId, nowIso);
      }

      const count = isActive ? rerenderUnsentLessons(ctx.db, { classId, nowIso }) : 0;
      return {
        template: getTemplateById(ctx.db, createdId),
        rerenderedCount: count,
      };
    });

    res.status(201).json({
      template,
      rerendered_count: rerenderedCount,
    });
  });

  const handleUpdate = (req: Request, res: Response): void => {
    const id = parseTemplateId(String(req.params.id));
    if (typeof req.body !== 'object' || req.body === null) {
      throw new HttpError(400, 'Dữ liệu cập nhật template không hợp lệ.', 'VALIDATION_ERROR');
    }
    const input = req.body as Record<string, unknown>;
    const nowIso = ctx.now().toISOString();

    const { template, rerenderedCount } = runInTransaction(ctx.db, () => {
      const existing = getTemplateById(ctx.db, id);
      if (!existing) {
        throw new HttpError(404, 'Không tìm thấy mẫu tin nhắn.', 'TEMPLATE_NOT_FOUND');
      }

      const nextClassId =
        input.class_id !== undefined ? parseOptionalClassId(input.class_id) : existing.class_id;
      if (nextClassId !== null && !getClassById(ctx.db, nextClassId)) {
        throw new HttpError(404, 'Không tìm thấy lớp học được chọn.', 'CLASS_NOT_FOUND');
      }

      const nextName = input.name !== undefined ? validateTemplateName(input.name) : existing.name;
      const nextBody = input.body !== undefined ? validateTemplateBody(input.body) : existing.body;
      const nextIsActive = validateIsActive(input.is_active, existing.is_active);

      ctx.db
        .prepare(
          `UPDATE templates
           SET class_id = ?, name = ?, body = ?, is_active = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(nextClassId, nextName, nextBody, nextIsActive ? 1 : 0, nowIso, id);

      if (nextIsActive) {
        deactivateSiblings(ctx.db, nextClassId, id, nowIso);
      }

      let count = 0;
      if (existing.class_id === null || nextClassId === null) {
        count = rerenderUnsentLessons(ctx.db, { classId: null, nowIso });
      } else if (existing.class_id !== nextClassId) {
        count += rerenderUnsentLessons(ctx.db, { classId: existing.class_id, nowIso });
        count += rerenderUnsentLessons(ctx.db, { classId: nextClassId, nowIso });
      } else {
        count = rerenderUnsentLessons(ctx.db, { classId: nextClassId, nowIso });
      }

      return {
        template: getTemplateById(ctx.db, id),
        rerenderedCount: count,
      };
    });

    res.status(200).json({
      template,
      rerendered_count: rerenderedCount,
    });
  };

  router.put('/:id', handleUpdate);
  router.patch('/:id', handleUpdate);

  router.delete('/:id', (req: Request, res: Response) => {
    const id = parseTemplateId(String(req.params.id));
    const nowIso = ctx.now().toISOString();

    const rerenderedCount = runInTransaction(ctx.db, () => {
      const existing = getTemplateById(ctx.db, id);
      if (!existing) {
        throw new HttpError(404, 'Không tìm thấy mẫu tin nhắn.', 'TEMPLATE_NOT_FOUND');
      }

      if (existing.class_id === null) {
        const globalCount = Number(
          (ctx.db.prepare('SELECT COUNT(*) AS cnt FROM templates WHERE class_id IS NULL').get() as { cnt: number }).cnt,
        );
        if (globalCount <= 1) {
          throw new HttpError(
            409,
            'Không thể xóa mẫu chung mặc định cuối cùng. Hãy chỉnh sửa mẫu này hoặc tạo mẫu chung khác trước khi xóa.',
            'LAST_GLOBAL_TEMPLATE',
          );
        }
      }

      ctx.db.prepare('DELETE FROM templates WHERE id = ?').run(id);
      return existing.is_active
        ? rerenderUnsentLessons(ctx.db, { classId: existing.class_id, nowIso })
        : 0;
    });

    res.status(200).json({
      ok: true,
      id,
      rerendered_count: rerenderedCount,
    });
  });

  return { router };
}
