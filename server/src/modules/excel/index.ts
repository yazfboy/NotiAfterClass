import multer from 'multer';
import { Router, type NextFunction, type Request, type Response } from 'express';
import type {
  ExcelColumnMapping,
  ExcelMode,
  Lesson,
  LessonStatus,
} from '../../../../shared/src/contracts.js';
import { listClasses } from '../../core/classes.js';
import type { AppContext, ModuleDefinition } from '../../core/context.js';
import { runInTransaction } from '../../core/db.js';
import { HttpError } from '../../core/errors.js';
import { addMinutes, vietnamLocalToDate } from '../../core/time.js';
import { getLessonById, listLessons } from '../lessons/index.js';
import { getEffectiveTemplateBody, renderLessonMessage } from '../templates/index.js';
import {
  inspectWorkbook,
  loadWorkbookFromBuffer,
  parseWorkbookLessons,
} from './parser.js';
import {
  createPreset,
  deletePreset,
  getPresetById,
  listPresets,
  normalizeColumnMappingInput,
  parseExcelMode,
  parseHeaderRow,
  parsePresetId,
  updatePreset,
} from './presets.js';
import { buildTemplateWorkbookBuffer, TEMPLATE_FILENAME } from './template.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024,
    files: 1,
    fields: 20,
    fieldSize: 64 * 1024,
  },
});

function hasZipMagicBytes(buffer: Buffer): boolean {
  return (
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    buffer[2] === 0x03 &&
    buffer[3] === 0x04
  );
}

function handleSingleFileUpload(req: Request, res: Response, next: NextFunction): void {
  upload.single('file')(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        next(new HttpError(400, 'File Excel vượt quá giới hạn dung lượng 10MB.', 'FILE_TOO_LARGE'));
        return;
      }
      next(new HttpError(400, `Lỗi tải file lên: ${err.message}`, 'UPLOAD_ERROR'));
      return;
    }
    if (err) {
      next(err);
      return;
    }
    next();
  });
}

function assertXlsxFile(req: Request): Express.Multer.File {
  const file = req.file;
  if (!file || !file.buffer || file.buffer.length === 0) {
    throw new HttpError(400, 'Vui lòng chọn file Excel (.xlsx) để tải lên.', 'MISSING_FILE');
  }
  if (!file.originalname.toLowerCase().endsWith('.xlsx')) {
    throw new HttpError(400, 'Chỉ hỗ trợ file định dạng .xlsx.', 'INVALID_FILE_TYPE');
  }
  if (!hasZipMagicBytes(file.buffer)) {
    throw new HttpError(
      400,
      'Nội dung file không đúng định dạng Excel .xlsx hợp lệ (sai chữ ký ZIP).',
      'INVALID_FILE_TYPE',
    );
  }
  return file;
}

function parseOptionalString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function parseSelectedSheets(value: unknown): string[] | null {
  if (value === undefined || value === null || value === '') return null;
  if (Array.isArray(value)) {
    const cleaned = value.map((v) => String(v).trim()).filter(Boolean);
    return cleaned.length > 0 ? cleaned : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (!Array.isArray(parsed)) {
          throw new HttpError(400, 'selectedSheets phải là mảng tên sheet.', 'VALIDATION_ERROR');
        }
        const cleaned = parsed.map((v) => String(v).trim()).filter(Boolean);
        return cleaned.length > 0 ? cleaned : null;
      } catch (err) {
        if (err instanceof HttpError) throw err;
        throw new HttpError(400, 'selectedSheets JSON không hợp lệ.', 'VALIDATION_ERROR');
      }
    }
    const split = trimmed.split(',').map((s) => s.trim()).filter(Boolean);
    return split.length > 0 ? split : null;
  }
  throw new HttpError(400, 'selectedSheets không hợp lệ.', 'VALIDATION_ERROR');
}

function parseOptionalMapping(body: Record<string, unknown>): Partial<ExcelColumnMapping> | null {
  const raw = body.mapping ?? body.columnMapping ?? body.column_mapping;
  if (raw === undefined || raw === null || raw === '') return null;
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      throw new HttpError(400, 'Cấu hình mapping JSON không hợp lệ.', 'VALIDATION_ERROR');
    }
  }
  return normalizeColumnMappingInput(obj, { allowMissingRequired: true });
}

interface ResolvedParseParams {
  mode: ExcelMode;
  sheetName: string | null;
  selectedSheets: string[] | null;
  headerRow: number;
  mapping: Partial<ExcelColumnMapping> | null;
  presetId: number | null;
}

function resolveParseParams(ctx: AppContext, body: Record<string, unknown>): ResolvedParseParams {
  const rawPresetId = parseOptionalString(body.presetId ?? body.preset_id);
  let preset = null;
  let presetId: number | null = null;
  if (rawPresetId) {
    presetId = parsePresetId(rawPresetId);
    preset = getPresetById(ctx.db, presetId);
    if (!preset) {
      throw new HttpError(404, 'Không tìm thấy preset ánh xạ cột đã chọn.', 'PRESET_NOT_FOUND');
    }
  }

  const mode = parseExcelMode(body.mode, preset?.mode ?? 'single_sheet');
  const rawSheetName = parseOptionalString(body.sheetName ?? body.sheet_name);
  const sheetName = mode === 'single_sheet' ? (rawSheetName ?? preset?.sheet_name ?? null) : null;
  const selectedSheets =
    mode === 'multi_sheet' ? parseSelectedSheets(body.selectedSheets ?? body.selected_sheets) : null;

  const rawHeaderRow = body.headerRow ?? body.header_row;
  const headerRow = parseHeaderRow(rawHeaderRow, preset?.header_row ?? 1);

  const explicitMapping = parseOptionalMapping(body);
  const mapping = explicitMapping ?? (preset ? preset.column_mapping : null);

  return {
    mode,
    sheetName,
    selectedSheets,
    headerRow,
    mapping,
    presetId,
  };
}

interface PreviewItem {
  action: 'new' | 'update' | 'skippedSent';
  sheet: string;
  row: number;
  class_id: number;
  class_name: string;
  lesson_date: string;
  slot_index: number;
  end_time: string;
  topic: string;
  homework: string;
  notes: string;
  existing_status: LessonStatus | null;
  next_status: LessonStatus;
  has_custom_message: boolean;
  rendered_message: string;
  effective_message: string;
}

export function createExcelModule(ctx: AppContext): ModuleDefinition {
  const router = Router();

  router.get('/', (_req: Request, res: Response) => {
    res.status(200).json({ module: 'excel', status: 'ready' });
  });

  // --- Download standard Excel template (.xlsx) ---
  router.get('/template', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const classes = listClasses(ctx.db);
      const buffer = await buildTemplateWorkbookBuffer(classes, ctx.now());
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${TEMPLATE_FILENAME}"`,
      );
      res.setHeader('Content-Length', String(buffer.length));
      res.status(200).send(buffer);
    } catch (err) {
      next(err);
    }
  });

  // --- CRUD for excel_presets ---
  router.get('/presets', (_req: Request, res: Response) => {
    res.status(200).json({ presets: listPresets(ctx.db) });
  });

  router.get('/presets/:id', (req: Request, res: Response) => {
    const id = parsePresetId(String(req.params.id));
    const preset = getPresetById(ctx.db, id);
    if (!preset) {
      throw new HttpError(404, 'Không tìm thấy preset ánh xạ cột.', 'PRESET_NOT_FOUND');
    }
    res.status(200).json({ preset });
  });

  router.post('/presets', (req: Request, res: Response) => {
    const preset = createPreset(ctx.db, req.body, ctx.now().toISOString());
    res.status(201).json({ preset });
  });

  const handleUpdatePreset = (req: Request, res: Response): void => {
    const id = parsePresetId(String(req.params.id));
    const preset = updatePreset(ctx.db, id, req.body, ctx.now().toISOString());
    res.status(200).json({ preset });
  };

  router.put('/presets/:id', handleUpdatePreset);
  router.patch('/presets/:id', handleUpdatePreset);

  router.delete('/presets/:id', (req: Request, res: Response) => {
    const id = parsePresetId(String(req.params.id));
    deletePreset(ctx.db, id);
    res.status(200).json({ ok: true, id });
  });

  // --- Inspect uploaded workbook (sheets, headers, sample rows, auto-mapping) ---
  router.post(
    '/inspect',
    handleSingleFileUpload,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const file = assertXlsxFile(req);
        const body = (req.body ?? {}) as Record<string, unknown>;
        const sheetName = parseOptionalString(body.sheetName ?? body.sheet_name);
        const rawHeaderRow = body.headerRow ?? body.header_row;
        const headerRow =
          rawHeaderRow !== undefined && rawHeaderRow !== null && rawHeaderRow !== ''
            ? parseHeaderRow(rawHeaderRow)
            : null;

        const workbook = await loadWorkbookFromBuffer(file.buffer);
        const classes = listClasses(ctx.db);
        const inspected = inspectWorkbook(workbook, classes, { sheetName, headerRow });

        res.status(200).json({
          file_name: file.originalname,
          ...inspected,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // --- Preview import without writing anything to SQLite ---
  router.post(
    '/preview',
    handleSingleFileUpload,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const file = assertXlsxFile(req);
        const body = (req.body ?? {}) as Record<string, unknown>;
        const params = resolveParseParams(ctx, body);
        const workbook = await loadWorkbookFromBuffer(file.buffer);
        const classes = listClasses(ctx.db);

        const parsed = parseWorkbookLessons(workbook, {
          mode: params.mode,
          sheetName: params.sheetName,
          selectedSheets: params.selectedSheets,
          headerRow: params.headerRow,
          mapping: params.mapping,
          classes,
        });

        const templateCache = new Map<number, string>();
        const getTpl = (classId: number): string => {
          if (!templateCache.has(classId)) {
            templateCache.set(classId, getEffectiveTemplateBody(ctx.db, classId));
          }
          return templateCache.get(classId)!;
        };

        let newCount = 0;
        let updateCount = 0;
        let skippedSentCount = 0;
        const items: PreviewItem[] = [];

        const existingStmt = ctx.db.prepare(
          `SELECT id, status, custom_message
           FROM lessons
           WHERE class_id = ? AND lesson_date = ? AND slot_index = ?`,
        );

        for (const r of parsed.parsedRows) {
          const existing = existingStmt.get(r.cls.id, r.lesson_date, r.slot_index) as
            | { id: number; status: LessonStatus; custom_message: string | null }
            | undefined;

          const renderedMessage = renderLessonMessage(
            {
              className: r.cls.name,
              lessonDate: r.lesson_date,
              topic: r.topic,
              homework: r.homework,
              notes: r.notes,
              endTime: r.end_time,
            },
            getTpl(r.cls.id),
          );

          const trimmedCustom = existing?.custom_message?.trim() ?? '';
          const hasCustomMessage = trimmedCustom.length > 0;
          const effectiveMessage = hasCustomMessage ? trimmedCustom : renderedMessage;

          if (!existing) {
            newCount += 1;
            const nextStatus: LessonStatus = r.cls.require_approval
              ? 'pending_approval'
              : 'scheduled';
            items.push({
              action: 'new',
              sheet: r.sheet,
              row: r.row,
              class_id: r.cls.id,
              class_name: r.cls.name,
              lesson_date: r.lesson_date,
              slot_index: r.slot_index,
              end_time: r.end_time,
              topic: r.topic,
              homework: r.homework,
              notes: r.notes,
              existing_status: null,
              next_status: nextStatus,
              has_custom_message: false,
              rendered_message: renderedMessage,
              effective_message: renderedMessage,
            });
          } else if (existing.status === 'sent' || existing.status === 'sending') {
            skippedSentCount += 1;
            items.push({
              action: 'skippedSent',
              sheet: r.sheet,
              row: r.row,
              class_id: r.cls.id,
              class_name: r.cls.name,
              lesson_date: r.lesson_date,
              slot_index: r.slot_index,
              end_time: r.end_time,
              topic: r.topic,
              homework: r.homework,
              notes: r.notes,
              existing_status: existing.status,
              next_status: existing.status,
              has_custom_message: hasCustomMessage,
              rendered_message: renderedMessage,
              effective_message: effectiveMessage,
            });
          } else {
            updateCount += 1;
            items.push({
              action: 'update',
              sheet: r.sheet,
              row: r.row,
              class_id: r.cls.id,
              class_name: r.cls.name,
              lesson_date: r.lesson_date,
              slot_index: r.slot_index,
              end_time: r.end_time,
              topic: r.topic,
              homework: r.homework,
              notes: r.notes,
              existing_status: existing.status,
              next_status: existing.status,
              has_custom_message: hasCustomMessage,
              rendered_message: renderedMessage,
              effective_message: effectiveMessage,
            });
          }
        }

        const errorCount = parsed.errors.length;
        res.status(200).json({
          mode: parsed.mode,
          header_row: parsed.header_row,
          sheet_names: parsed.sheet_names,
          processed_sheets: parsed.processed_sheets,
          skipped_sheets: parsed.skipped_sheets,
          headers: parsed.headers,
          applied_mapping: parsed.applied_mapping,
          summary: {
            total: newCount + updateCount + skippedSentCount + errorCount,
            newCount,
            updateCount,
            skippedSentCount,
            errorCount,
          },
          items,
          errors: parsed.errors,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // --- Actual import / upsert (backward compatible with Phase 1B simple upload) ---
  router.post(
    '/upload',
    handleSingleFileUpload,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const file = assertXlsxFile(req);
        const body = (req.body ?? {}) as Record<string, unknown>;
        const params = resolveParseParams(ctx, body);
        const workbook = await loadWorkbookFromBuffer(file.buffer);
        const classes = listClasses(ctx.db);

        const parsed = parseWorkbookLessons(workbook, {
          mode: params.mode,
          sheetName: params.sheetName,
          selectedSheets: params.selectedSheets,
          headerRow: params.headerRow,
          mapping: params.mapping,
          classes,
        });

        const templateCache = new Map<number, string>();
        const getTpl = (classId: number): string => {
          if (!templateCache.has(classId)) {
            templateCache.set(classId, getEffectiveTemplateBody(ctx.db, classId));
          }
          return templateCache.get(classId)!;
        };

        let inserted = 0;
        let updated = 0;
        let skippedSent = 0;
        const touchedLessonIds: number[] = [];
        const nowIso = ctx.now().toISOString();

        const findStmt = ctx.db.prepare(
          `SELECT id, status, custom_message
           FROM lessons
           WHERE class_id = ? AND lesson_date = ? AND slot_index = ?`,
        );

        const insertStmt = ctx.db.prepare(
          `INSERT INTO lessons (
             class_id, lesson_date, slot_index, topic, homework, notes,
             end_time, scheduled_send_at, custom_message, rendered_message,
             status, attempts, last_error, sent_at, source_sheet, source_row,
             created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 0, NULL, NULL, ?, ?, ?, ?)`,
        );

        const updateStmt = ctx.db.prepare(
          `UPDATE lessons
           SET topic = ?, homework = ?, notes = ?, end_time = ?,
               scheduled_send_at = ?, rendered_message = ?,
               source_sheet = ?, source_row = ?, updated_at = ?
           WHERE id = ? AND status NOT IN ('sent', 'sending')`,
        );

        runInTransaction(ctx.db, () => {
          for (const r of parsed.parsedRows) {
            const scheduledSendAt = addMinutes(
              vietnamLocalToDate(r.lesson_date, r.end_time),
              r.cls.grace_minutes,
            ).toISOString();

            const renderedMessage = renderLessonMessage(
              {
                className: r.cls.name,
                lessonDate: r.lesson_date,
                topic: r.topic,
                homework: r.homework,
                notes: r.notes,
                endTime: r.end_time,
              },
              getTpl(r.cls.id),
            );

            const existing = findStmt.get(r.cls.id, r.lesson_date, r.slot_index) as
              | { id: number; status: LessonStatus; custom_message: string | null }
              | undefined;

            if (!existing) {
              const initialStatus: LessonStatus = r.cls.require_approval
                ? 'pending_approval'
                : 'scheduled';
              const result = insertStmt.run(
                r.cls.id,
                r.lesson_date,
                r.slot_index,
                r.topic,
                r.homework,
                r.notes,
                r.end_time,
                scheduledSendAt,
                renderedMessage,
                initialStatus,
                r.sheet,
                r.row,
                nowIso,
                nowIso,
              );
              inserted += 1;
              touchedLessonIds.push(Number(result.lastInsertRowid));
            } else if (existing.status === 'sent' || existing.status === 'sending') {
              // Never reset or overwrite a lesson that is already sent or currently sending
              skippedSent += 1;
              touchedLessonIds.push(existing.id);
            } else {
              const updateRes = updateStmt.run(
                r.topic,
                r.homework,
                r.notes,
                r.end_time,
                scheduledSendAt,
                renderedMessage,
                r.sheet,
                r.row,
                nowIso,
                existing.id,
              );
              if (Number(updateRes.changes) === 0) {
                skippedSent += 1;
              } else {
                updated += 1;
              }
              touchedLessonIds.push(existing.id);
            }
          }
        });

        const lessons: Lesson[] =
          touchedLessonIds.length > 0
            ? touchedLessonIds
                .map((id) => getLessonById(ctx.db, id))
                .filter((item): item is Lesson => item !== null)
            : listLessons(ctx.db);

        res.status(200).json({
          inserted,
          updated,
          skippedSent,
          errors: parsed.errors,
          lessons,
          mode: parsed.mode,
          processed_sheets: parsed.processed_sheets,
          skipped_sheets: parsed.skipped_sheets,
          summary: {
            total: inserted + updated + skippedSent + parsed.errors.length,
            newCount: inserted,
            updateCount: updated,
            skippedSentCount: skippedSent,
            errorCount: parsed.errors.length,
          },
        });
      } catch (err) {
        next(err);
      }
    },
  );

  return { router };
}
