import type { DatabaseSync } from 'node:sqlite';
import {
  EXCEL_MODES,
  type ExcelColumnMapping,
  type ExcelMappingPreset,
  type ExcelMode,
} from '../../../../shared/src/contracts.js';
import { runInTransaction } from '../../core/db.js';
import { HttpError, isUniqueConstraintError } from '../../core/errors.js';

interface PresetRow {
  id: number;
  name: string;
  mode: ExcelMode;
  sheet_name: string | null;
  header_row: number;
  column_mapping_json: string;
  is_default: number;
  created_at: string;
  updated_at: string;
}

export const MAPPING_FIELD_KEYS: Array<keyof ExcelColumnMapping> = [
  'class_name',
  'lesson_date',
  'slot_index',
  'topic',
  'homework',
  'notes',
  'end_time',
];

const CAMEL_TO_SNAKE: Record<string, keyof ExcelColumnMapping> = {
  className: 'class_name',
  class_name: 'class_name',
  lessonDate: 'lesson_date',
  lesson_date: 'lesson_date',
  slotIndex: 'slot_index',
  slot_index: 'slot_index',
  topic: 'topic',
  homework: 'homework',
  notes: 'notes',
  endTime: 'end_time',
  end_time: 'end_time',
};

function mapPresetRow(row: PresetRow): ExcelMappingPreset {
  let parsed: Partial<ExcelColumnMapping> = {};
  try {
    const raw = JSON.parse(row.column_mapping_json);
    if (raw && typeof raw === 'object') {
      parsed = normalizeColumnMappingInput(raw as Record<string, unknown>, { allowMissingRequired: true });
    }
  } catch {
    parsed = {};
  }

  return {
    id: row.id,
    name: row.name,
    mode: row.mode,
    sheet_name: row.sheet_name,
    header_row: row.header_row,
    column_mapping: {
      ...(parsed.class_name ? { class_name: parsed.class_name } : {}),
      lesson_date: parsed.lesson_date ?? '',
      ...(parsed.slot_index ? { slot_index: parsed.slot_index } : {}),
      topic: parsed.topic ?? '',
      ...(parsed.homework ? { homework: parsed.homework } : {}),
      ...(parsed.notes ? { notes: parsed.notes } : {}),
      ...(parsed.end_time ? { end_time: parsed.end_time } : {}),
    },
    is_default: row.is_default === 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function parsePresetId(raw: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new HttpError(400, 'ID preset không hợp lệ.', 'INVALID_ID');
  }
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new HttpError(400, 'ID preset không hợp lệ.', 'INVALID_ID');
  }
  return id;
}

export function parseExcelMode(value: unknown, fallback?: ExcelMode): ExcelMode {
  if (value === undefined || value === null || value === '') {
    if (fallback) return fallback;
    throw new HttpError(400, 'Chế độ đọc Excel không hợp lệ (single_sheet hoặc multi_sheet).', 'VALIDATION_ERROR');
  }
  if (typeof value === 'string' && (EXCEL_MODES as readonly string[]).includes(value)) {
    return value as ExcelMode;
  }
  throw new HttpError(400, 'Chế độ đọc Excel phải là "single_sheet" hoặc "multi_sheet".', 'VALIDATION_ERROR');
}

export function parseHeaderRow(value: unknown, fallback?: number): number {
  if (value === undefined || value === null || value === '') {
    if (fallback !== undefined) return fallback;
    return 1;
  }
  const num = typeof value === 'string' ? Number(value.trim()) : value;
  if (typeof num !== 'number' || !Number.isInteger(num) || num < 1 || num > 50) {
    throw new HttpError(400, 'Dòng tiêu đề (header_row) phải là số nguyên từ 1 đến 50.', 'VALIDATION_ERROR');
  }
  return num;
}

export function normalizeColumnMappingInput(
  raw: unknown,
  options: { allowMissingRequired?: boolean; mode?: ExcelMode } = {},
): ExcelColumnMapping {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new HttpError(400, 'Cấu hình ánh xạ cột (column_mapping) không hợp lệ.', 'VALIDATION_ERROR');
  }

  const out: Partial<ExcelColumnMapping> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const mappedKey = CAMEL_TO_SNAKE[k];
    if (!mappedKey) continue;
    if (v === null || v === undefined) continue;
    if (typeof v !== 'string') {
      throw new HttpError(400, `Tên cột ánh xạ cho "${mappedKey}" phải là chuỗi ký tự.`, 'VALIDATION_ERROR');
    }
    const trimmed = v.trim();
    if (trimmed) {
      if (trimmed.length > 150) {
        throw new HttpError(400, `Tên cột ánh xạ cho "${mappedKey}" quá dài.`, 'VALIDATION_ERROR');
      }
      out[mappedKey] = trimmed;
    }
  }

  if (!options.allowMissingRequired) {
    const missing: string[] = [];
    if (options.mode === 'single_sheet' && !out.class_name) {
      missing.push('Lớp (class_name)');
    }
    if (!out.lesson_date) {
      missing.push('Ngày học (lesson_date)');
    }
    if (!out.topic) {
      missing.push('Nội dung (topic)');
    }
    if (missing.length > 0) {
      throw new HttpError(
        400,
        `Preset thiếu ánh xạ cột bắt buộc: ${missing.join(', ')}.`,
        'VALIDATION_ERROR',
      );
    }
  }

  return {
    ...(out.class_name ? { class_name: out.class_name } : {}),
    lesson_date: out.lesson_date ?? '',
    ...(out.slot_index ? { slot_index: out.slot_index } : {}),
    topic: out.topic ?? '',
    ...(out.homework ? { homework: out.homework } : {}),
    ...(out.notes ? { notes: out.notes } : {}),
    ...(out.end_time ? { end_time: out.end_time } : {}),
  };
}

function validateName(value: unknown): string {
  if (typeof value !== 'string') {
    throw new HttpError(400, 'Tên preset không hợp lệ.', 'VALIDATION_ERROR');
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new HttpError(400, 'Tên preset không được để trống.', 'VALIDATION_ERROR');
  }
  if (trimmed.length > 100) {
    throw new HttpError(400, 'Tên preset không được vượt quá 100 ký tự.', 'VALIDATION_ERROR');
  }
  return trimmed;
}

function validateSheetName(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') {
    throw new HttpError(400, 'Tên sheet không hợp lệ.', 'VALIDATION_ERROR');
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > 100) {
    throw new HttpError(400, 'Tên sheet không được vượt quá 100 ký tự.', 'VALIDATION_ERROR');
  }
  return trimmed;
}

export function listPresets(db: DatabaseSync): ExcelMappingPreset[] {
  const rows = db
    .prepare(
      `SELECT id, name, mode, sheet_name, header_row, column_mapping_json, is_default, created_at, updated_at
       FROM excel_presets
       ORDER BY is_default DESC, name COLLATE NOCASE ASC`,
    )
    .all() as unknown as PresetRow[];
  return rows.map(mapPresetRow);
}

export function getPresetById(db: DatabaseSync, id: number): ExcelMappingPreset | null {
  const row = db
    .prepare(
      `SELECT id, name, mode, sheet_name, header_row, column_mapping_json, is_default, created_at, updated_at
       FROM excel_presets
       WHERE id = ?`,
    )
    .get(id) as unknown as PresetRow | undefined;
  return row ? mapPresetRow(row) : null;
}

export function createPreset(db: DatabaseSync, body: unknown, nowIso: string): ExcelMappingPreset {
  if (typeof body !== 'object' || body === null) {
    throw new HttpError(400, 'Dữ liệu preset không hợp lệ.', 'VALIDATION_ERROR');
  }
  const input = body as Record<string, unknown>;
  const name = validateName(input.name);
  const mode = parseExcelMode(input.mode, 'single_sheet');
  const sheetName = mode === 'single_sheet' ? validateSheetName(input.sheet_name ?? input.sheetName) : null;
  const headerRow = parseHeaderRow(input.header_row ?? input.headerRow, 1);
  const rawMapping = input.column_mapping ?? input.columnMapping ?? input.mapping;
  const mapping = normalizeColumnMappingInput(rawMapping, { mode });
  const isDefault = input.is_default === true || input.isDefault === true;

  try {
    return runInTransaction(db, () => {
      const duplicate = db
        .prepare('SELECT id FROM excel_presets WHERE LOWER(name) = LOWER(?)')
        .get(name) as { id: number } | undefined;
      if (duplicate) {
        throw new HttpError(409, `Tên preset "${name}" đã tồn tại.`, 'PRESET_NAME_EXISTS');
      }

      if (isDefault) {
        db.prepare('UPDATE excel_presets SET is_default = 0 WHERE is_default = 1').run();
      }
      const result = db
        .prepare(
          `INSERT INTO excel_presets (name, mode, sheet_name, header_row, column_mapping_json, is_default, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          name,
          mode,
          sheetName,
          headerRow,
          JSON.stringify(mapping),
          isDefault ? 1 : 0,
          nowIso,
          nowIso,
        );
      return getPresetById(db, Number(result.lastInsertRowid))!;
    });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw new HttpError(409, `Tên preset "${name}" đã tồn tại.`, 'PRESET_NAME_EXISTS');
    }
    throw err;
  }
}

export function updatePreset(
  db: DatabaseSync,
  id: number,
  body: unknown,
  nowIso: string,
): ExcelMappingPreset {
  const existing = getPresetById(db, id);
  if (!existing) {
    throw new HttpError(404, 'Không tìm thấy preset ánh xạ cột.', 'PRESET_NOT_FOUND');
  }
  if (typeof body !== 'object' || body === null) {
    throw new HttpError(400, 'Dữ liệu cập nhật preset không hợp lệ.', 'VALIDATION_ERROR');
  }
  const input = body as Record<string, unknown>;

  const name = input.name !== undefined ? validateName(input.name) : existing.name;
  const mode = input.mode !== undefined ? parseExcelMode(input.mode) : existing.mode;

  const hasSheetUpdate = input.sheet_name !== undefined || input.sheetName !== undefined;
  const sheetName =
    mode === 'multi_sheet'
      ? null
      : hasSheetUpdate
        ? validateSheetName(input.sheet_name ?? input.sheetName)
        : existing.sheet_name;

  const hasHeaderUpdate = input.header_row !== undefined || input.headerRow !== undefined;
  const headerRow = hasHeaderUpdate
    ? parseHeaderRow(input.header_row ?? input.headerRow)
    : existing.header_row;

  const rawMapping = input.column_mapping ?? input.columnMapping ?? input.mapping;
  const mapping =
    rawMapping !== undefined
      ? normalizeColumnMappingInput(rawMapping, { mode })
      : normalizeColumnMappingInput(existing.column_mapping, { mode });

  const hasDefaultUpdate = input.is_default !== undefined || input.isDefault !== undefined;
  let isDefault = existing.is_default;
  if (hasDefaultUpdate) {
    const val = input.is_default ?? input.isDefault;
    if (typeof val !== 'boolean') {
      throw new HttpError(400, 'is_default phải là kiểu đúng/sai.', 'VALIDATION_ERROR');
    }
    isDefault = val;
  }

  try {
    return runInTransaction(db, () => {
      const duplicate = db
        .prepare('SELECT id FROM excel_presets WHERE LOWER(name) = LOWER(?) AND id != ?')
        .get(name, id) as { id: number } | undefined;
      if (duplicate) {
        throw new HttpError(409, `Tên preset "${name}" đã tồn tại.`, 'PRESET_NAME_EXISTS');
      }

      if (isDefault) {
        db.prepare('UPDATE excel_presets SET is_default = 0 WHERE is_default = 1 AND id != ?').run(id);
      }
      db.prepare(
        `UPDATE excel_presets
         SET name = ?, mode = ?, sheet_name = ?, header_row = ?, column_mapping_json = ?, is_default = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        name,
        mode,
        sheetName,
        headerRow,
        JSON.stringify(mapping),
        isDefault ? 1 : 0,
        nowIso,
        id,
      );
      return getPresetById(db, id)!;
    });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw new HttpError(409, `Tên preset "${name}" đã tồn tại.`, 'PRESET_NAME_EXISTS');
    }
    throw err;
  }
}

export function deletePreset(db: DatabaseSync, id: number): void {
  const existing = getPresetById(db, id);
  if (!existing) {
    throw new HttpError(404, 'Không tìm thấy preset ánh xạ cột.', 'PRESET_NOT_FOUND');
  }
  db.prepare('DELETE FROM excel_presets WHERE id = ?').run(id);
}
