import ExcelJS from 'exceljs';
import type {
  ClassConfig,
  ExcelColumnMapping,
  ExcelMode,
} from '../../../../shared/src/contracts.js';
import { HttpError } from '../../core/errors.js';
import { isValidCalendarYmd } from '../../core/time.js';

export const MAX_SHEETS = 50;
export const MAX_ROWS_PER_SHEET = 5000;
export const MAX_COLS = 100;

export type ColumnKey = keyof ExcelColumnMapping;

export const COLUMN_LABELS: Record<ColumnKey, string> = {
  class_name: 'Lớp',
  lesson_date: 'Ngày học',
  slot_index: 'Ca',
  topic: 'Nội dung',
  homework: 'Bài tập',
  notes: 'Lời dặn',
  end_time: 'Giờ kết thúc',
};

export const HEADER_ALIASES: Record<ColumnKey, string[]> = {
  class_name: ['lop', 'class', 'class_name', 'classname', 'ten lop', 'ma lop'],
  lesson_date: ['ngay hoc', 'ngay', 'date', 'lesson_date', 'lessondate', 'ngay day'],
  slot_index: ['ca', 'slot', 'slot_index', 'slotindex', 'buoi', 'ca hoc'],
  topic: ['noi dung', 'chu de', 'topic', 'bai hoc', 'content', 'noi dung buoi hoc'],
  homework: ['bai tap', 'btvn', 'bai tap ve nha', 'homework', 'nhiem vu'],
  notes: ['loi dan', 'ghi chu', 'dan do', 'notes', 'note', 'luu y'],
  end_time: ['gio ket thuc', 'end_time', 'endtime', 'gio hoc', 'gio kt', 'gio tan'],
};

const GUIDE_SHEET_NAMES = new Set([
  'huong dan',
  'guide',
  'instruction',
  'instructions',
  'readme',
  'ghi chu',
  'note',
  'notes',
]);

const DATE_ISO_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_DMY_REGEX = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/;
const TIME_HHMM_REGEX = /^(\d{1,2}):(\d{2})(?::\d{2})?$/;

export interface ExcelRowError {
  sheet: string;
  row: number;
  message: string;
}

export interface ParsedLessonRow {
  sheet: string;
  row: number;
  cls: ClassConfig;
  lesson_date: string;
  slot_index: number;
  topic: string;
  homework: string;
  notes: string;
  end_time: string;
}

export interface InspectedSheet {
  name: string;
  row_count: number;
  is_guide: boolean;
  matched_class_id: number | null;
  matched_class_name: string | null;
  suggested_header_row: number;
  headers: string[];
  sample_rows: Array<Record<string, string>>;
  suggested_mapping: Partial<ExcelColumnMapping>;
}

export function normalizeText(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

export function isGuideSheetName(name: string): boolean {
  return GUIDE_SHEET_NAMES.has(normalizeText(name));
}

export function unwrapCellValue(value: ExcelJS.CellValue): unknown {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value;
  if (typeof value === 'object') {
    if ('error' in value && value.error !== undefined) {
      // Formula error cell (e.g. #REF!, #DIV/0!, #VALUE!) — never emit "[object Object]".
      return null;
    }
    if ('result' in value && value.result !== undefined) {
      if (
        typeof value.result === 'object' &&
        value.result !== null &&
        'error' in value.result
      ) {
        return null;
      }
      return value.result;
    }
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text).join('');
    }
    if ('text' in value && typeof value.text === 'string') {
      return value.text;
    }
  }
  return value;
}

export function cellToString(value: ExcelJS.CellValue): string {
  const unwrapped = unwrapCellValue(value);
  if (unwrapped === null || unwrapped === undefined) return '';
  if (unwrapped instanceof Date) {
    if (Number.isNaN(unwrapped.getTime())) return '';
    // Excel time-only cells often use 1899-12-30 or 1899-12-31
    if (unwrapped.getUTCFullYear() <= 1900) {
      const hh = String(unwrapped.getUTCHours()).padStart(2, '0');
      const mm = String(unwrapped.getUTCMinutes()).padStart(2, '0');
      return `${hh}:${mm}`;
    }
    const y = unwrapped.getUTCFullYear();
    const m = String(unwrapped.getUTCMonth() + 1).padStart(2, '0');
    const d = String(unwrapped.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(unwrapped).trim();
}

export function parseLessonDate(value: ExcelJS.CellValue): string | null {
  const unwrapped = unwrapCellValue(value);
  if (unwrapped instanceof Date && !Number.isNaN(unwrapped.getTime())) {
    const y = unwrapped.getUTCFullYear();
    if (y < 1970 || y > 2100) {
      return null;
    }
    const m = String(unwrapped.getUTCMonth() + 1).padStart(2, '0');
    const d = String(unwrapped.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const str = String(unwrapped ?? '').trim();
  if (!str) return null;

  const isoMatch = DATE_ISO_REGEX.exec(str);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    return isValidCalendarYmd(year, month, day) ? str : null;
  }

  const dmyMatch = DATE_DMY_REGEX.exec(str);
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const month = Number(dmyMatch[2]);
    const year = Number(dmyMatch[3]);
    if (!isValidCalendarYmd(year, month, day)) return null;
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  return null;
}

export function parseEndTime(value: ExcelJS.CellValue): string | null {
  const unwrapped = unwrapCellValue(value);
  if (unwrapped === null || unwrapped === undefined || unwrapped === '') return null;

  if (unwrapped instanceof Date && !Number.isNaN(unwrapped.getTime())) {
    const hh = String(unwrapped.getUTCHours()).padStart(2, '0');
    const mm = String(unwrapped.getUTCMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
  }

  if (typeof unwrapped === 'number' && Number.isFinite(unwrapped) && unwrapped >= 0 && unwrapped < 1) {
    const totalMinutes = Math.round(unwrapped * 24 * 60);
    const hh = String(Math.floor(totalMinutes / 60) % 24).padStart(2, '0');
    const mm = String(totalMinutes % 60).padStart(2, '0');
    return `${hh}:${mm}`;
  }

  const str = String(unwrapped).trim();
  if (!str) return null;
  const match = TIME_HHMM_REGEX.exec(str);
  if (!match) return null;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function parseSlotIndex(value: ExcelJS.CellValue): number {
  const str = cellToString(value);
  if (!str) return 1;
  const num = Number(str);
  if (!Number.isInteger(num) || num < 1) return Number.NaN;
  return num;
}

export function isRowEmpty(row: ExcelJS.Row, columnCount: number): boolean {
  const maxCol = Math.min(columnCount, MAX_COLS);
  let empty = true;
  row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
    if (!empty || colNumber > maxCol) return;
    if (cellToString(cell.value).length > 0) {
      empty = false;
    }
  });
  return empty;
}

export interface HeaderInfo {
  headers: string[];
  colByHeader: Map<string, number>;
  colByNormalized: Map<string, number>;
  headerByCol: Map<number, string>;
}

export function readHeaderInfo(worksheet: ExcelJS.Worksheet, headerRowNum: number): HeaderInfo {
  const row = worksheet.getRow(headerRowNum);
  const headers: string[] = [];
  const colByHeader = new Map<string, number>();
  const colByNormalized = new Map<string, number>();
  const headerByCol = new Map<number, string>();

  row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
    if (colNumber > MAX_COLS) return;
    const label = cellToString(cell.value);
    if (!label) return;
    headers.push(label);
    headerByCol.set(colNumber, label);
    const lower = label.toLowerCase();
    if (!colByHeader.has(lower)) {
      colByHeader.set(lower, colNumber);
    }
    const norm = normalizeText(label);
    if (norm && !colByNormalized.has(norm)) {
      colByNormalized.set(norm, colNumber);
    }
  });

  return { headers, colByHeader, colByNormalized, headerByCol };
}

export function autoDetectMapping(headerInfo: HeaderInfo): Partial<ExcelColumnMapping> {
  const mapping: Partial<ExcelColumnMapping> = {};
  for (const header of headerInfo.headers) {
    const norm = normalizeText(header);
    if (!norm) continue;
    for (const key of Object.keys(HEADER_ALIASES) as ColumnKey[]) {
      if (mapping[key]) continue;
      if (HEADER_ALIASES[key].includes(norm)) {
        mapping[key] = header;
        break;
      }
    }
  }
  return mapping;
}

export function detectBestHeaderRow(worksheet: ExcelJS.Worksheet): number {
  const maxScan = Math.min(Math.max(worksheet.rowCount, 1), 8);
  let bestRow = 1;
  let bestScore = -1;
  let bestNonEmpty = -1;

  for (let r = 1; r <= maxScan; r++) {
    const info = readHeaderInfo(worksheet, r);
    const detected = autoDetectMapping(info);
    const score = Object.keys(detected).length;
    const nonEmpty = info.headers.length;
    if (score > bestScore || (score === bestScore && score === 0 && nonEmpty > bestNonEmpty)) {
      bestScore = score;
      bestRow = r;
      bestNonEmpty = nonEmpty;
    }
  }

  return bestRow;
}

export function resolveColumnIndices(
  headerInfo: HeaderInfo,
  overrideMapping: Partial<ExcelColumnMapping> | null,
): {
  indices: Partial<Record<ColumnKey, number>>;
  appliedMapping: Partial<ExcelColumnMapping>;
  unresolvedExplicit: Array<{ field: ColumnKey; headerName: string }>;
} {
  const auto = autoDetectMapping(headerInfo);
  const indices: Partial<Record<ColumnKey, number>> = {};
  const appliedMapping: Partial<ExcelColumnMapping> = {};
  const unresolvedExplicit: Array<{ field: ColumnKey; headerName: string }> = [];

  for (const key of Object.keys(HEADER_ALIASES) as ColumnKey[]) {
    const explicitHeader = overrideMapping?.[key]?.trim();
    if (explicitHeader) {
      const col =
        headerInfo.colByHeader.get(explicitHeader.toLowerCase()) ??
        headerInfo.colByNormalized.get(normalizeText(explicitHeader));
      if (col !== undefined) {
        indices[key] = col;
        appliedMapping[key] = headerInfo.headerByCol.get(col) ?? explicitHeader;
      } else {
        appliedMapping[key] = explicitHeader;
        unresolvedExplicit.push({ field: key, headerName: explicitHeader });
      }
    } else if (!overrideMapping && auto[key]) {
      const autoHeader = auto[key]!;
      const col =
        headerInfo.colByHeader.get(autoHeader.toLowerCase()) ??
        headerInfo.colByNormalized.get(normalizeText(autoHeader));
      if (col !== undefined) {
        indices[key] = col;
        appliedMapping[key] = autoHeader;
      }
    }
  }

  return { indices, appliedMapping, unresolvedExplicit };
}

export async function loadWorkbookFromBuffer(buffer: Buffer): Promise<ExcelJS.Workbook> {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw new HttpError(400, 'Không thể đọc file .xlsx. Vui lòng kiểm tra file không bị hỏng.', 'INVALID_XLSX');
  }
  if (workbook.worksheets.length === 0) {
    throw new HttpError(400, 'File Excel không có sheet dữ liệu nào.', 'EMPTY_WORKBOOK');
  }
  if (workbook.worksheets.length > MAX_SHEETS) {
    throw new HttpError(
      400,
      `File Excel vượt quá giới hạn ${MAX_SHEETS} sheet.`,
      'EXCEL_LIMIT_EXCEEDED',
    );
  }
  return workbook;
}

export function extractSampleRows(
  worksheet: ExcelJS.Worksheet,
  headerRowNum: number,
  headerInfo: HeaderInfo,
  limit = 5,
): Array<Record<string, string>> {
  const samples: Array<Record<string, string>> = [];
  const maxCol = Math.min(
    Math.max(worksheet.columnCount, ...Array.from(headerInfo.headerByCol.keys()), 0),
    MAX_COLS,
  );
  worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber <= headerRowNum || samples.length >= limit) return;
    if (isRowEmpty(row, maxCol)) return;
    const obj: Record<string, string> = {};
    for (const [col, header] of headerInfo.headerByCol.entries()) {
      if (!(header in obj)) {
        obj[header] = cellToString(row.getCell(col).value);
      }
    }
    samples.push(obj);
  });
  return samples;
}

export function inspectWorkbook(
  workbook: ExcelJS.Workbook,
  classes: ClassConfig[],
  options: { sheetName?: string | null; headerRow?: number | null } = {},
): {
  suggested_mode: ExcelMode;
  sheets: InspectedSheet[];
  active_sheet: string;
  header_row: number;
  headers: string[];
  sample_rows: Array<Record<string, string>>;
  suggested_mapping: Partial<ExcelColumnMapping>;
} {
  const classByName = new Map(classes.map((c) => [c.name.trim().toLowerCase(), c]));
  const sheets: InspectedSheet[] = workbook.worksheets.map((ws) => {
    const isGuide = isGuideSheetName(ws.name);
    const matchedClass = classByName.get(ws.name.trim().toLowerCase()) ?? null;
    const suggestedHeaderRow = options.headerRow ?? detectBestHeaderRow(ws);
    const headerInfo = readHeaderInfo(ws, suggestedHeaderRow);
    const suggestedMapping = autoDetectMapping(headerInfo);
    const sampleRows = extractSampleRows(ws, suggestedHeaderRow, headerInfo, 5);
    return {
      name: ws.name,
      row_count: ws.rowCount,
      is_guide: isGuide,
      matched_class_id: matchedClass?.id ?? null,
      matched_class_name: matchedClass?.name ?? null,
      suggested_header_row: suggestedHeaderRow,
      headers: headerInfo.headers,
      sample_rows: sampleRows,
      suggested_mapping: suggestedMapping,
    };
  });

  const nonGuideSheets = sheets.filter((s) => !s.is_guide);
  const classMatchedSheetCount = nonGuideSheets.filter((s) => s.matched_class_id !== null).length;
  const suggestedMode: ExcelMode =
    nonGuideSheets.length >= 2 && classMatchedSheetCount >= 1 ? 'multi_sheet' : 'single_sheet';

  const active =
    (options.sheetName ? sheets.find((s) => s.name === options.sheetName) : undefined) ??
    nonGuideSheets[0] ??
    sheets[0];

  return {
    suggested_mode: suggestedMode,
    sheets,
    active_sheet: active.name,
    header_row: active.suggested_header_row,
    headers: active.headers,
    sample_rows: active.sample_rows,
    suggested_mapping: active.suggested_mapping,
  };
}

export interface ParseWorkbookOptions {
  mode: ExcelMode;
  sheetName?: string | null;
  selectedSheets?: string[] | null;
  headerRow: number;
  mapping?: Partial<ExcelColumnMapping> | null;
  classes: ClassConfig[];
}

export interface ParseWorkbookResult {
  mode: ExcelMode;
  header_row: number;
  sheet_names: string[];
  processed_sheets: string[];
  skipped_sheets: string[];
  headers: string[];
  applied_mapping: ExcelColumnMapping;
  parsedRows: ParsedLessonRow[];
  errors: ExcelRowError[];
}

export function parseWorkbookLessons(
  workbook: ExcelJS.Workbook,
  options: ParseWorkbookOptions,
): ParseWorkbookResult {
  const { mode, headerRow, classes } = options;
  const classByName = new Map(classes.map((c) => [c.name.trim().toLowerCase(), c]));
  const sheetNames = workbook.worksheets.map((ws) => ws.name);
  const processedSheets: string[] = [];
  const skippedSheets: string[] = [];
  const errors: ExcelRowError[] = [];
  const parsedRows: ParsedLessonRow[] = [];
  const seenKeys = new Set<string>();

  const hasExplicitMapping =
    options.mapping !== null &&
    options.mapping !== undefined &&
    Object.values(options.mapping).some((v) => typeof v === 'string' && v.trim().length > 0);
  const overrideMapping = hasExplicitMapping ? options.mapping! : null;

  let targetWorksheets: ExcelJS.Worksheet[] = [];

  if (mode === 'single_sheet') {
    if (options.sheetName) {
      const found = workbook.worksheets.find((ws) => ws.name === options.sheetName);
      if (!found) {
        throw new HttpError(400, `Không tìm thấy sheet "${options.sheetName}" trong file Excel.`, 'SHEET_NOT_FOUND');
      }
      targetWorksheets = [found];
    } else {
      const firstDataSheet = workbook.worksheets.find((ws) => !isGuideSheetName(ws.name)) ?? workbook.worksheets[0];
      targetWorksheets = [firstDataSheet];
    }
    for (const ws of workbook.worksheets) {
      if (!targetWorksheets.includes(ws)) {
        skippedSheets.push(ws.name);
      }
    }
  } else {
    const selectedSet =
      options.selectedSheets && options.selectedSheets.length > 0
        ? new Set(options.selectedSheets.map((s) => s.trim()))
        : null;
    for (const ws of workbook.worksheets) {
      if (selectedSet) {
        if (selectedSet.has(ws.name.trim())) {
          targetWorksheets.push(ws);
        } else {
          skippedSheets.push(ws.name);
        }
      } else if (isGuideSheetName(ws.name)) {
        skippedSheets.push(ws.name);
      } else {
        targetWorksheets.push(ws);
      }
    }
  }

  let primaryHeaders: string[] = [];
  let primaryAppliedMapping: Partial<ExcelColumnMapping> = {};

  for (const worksheet of targetWorksheets) {
    const headerInfo = readHeaderInfo(worksheet, headerRow);
    if (primaryHeaders.length === 0) {
      primaryHeaders = headerInfo.headers;
    }

    const { indices, appliedMapping, unresolvedExplicit } = resolveColumnIndices(
      headerInfo,
      overrideMapping,
    );

    if (Object.keys(primaryAppliedMapping).length === 0) {
      primaryAppliedMapping = appliedMapping;
    }

    const missingRequired: string[] = [];
    if (mode === 'single_sheet' && !indices.class_name) {
      missingRequired.push(COLUMN_LABELS.class_name);
    }
    if (!indices.lesson_date) {
      missingRequired.push(COLUMN_LABELS.lesson_date);
    }
    if (!indices.topic) {
      missingRequired.push(COLUMN_LABELS.topic);
    }

    if (missingRequired.length > 0) {
      const detailUnresolved = unresolvedExplicit
        .filter((u) => (mode === 'single_sheet' || u.field !== 'class_name') && !indices[u.field])
        .map((u) => `${COLUMN_LABELS[u.field]} ("${u.headerName}")`)
        .join(', ');
      const message = detailUnresolved
        ? `Thiếu cột bắt buộc hoặc tên cột không khớp dòng tiêu đề ${headerRow}: ${detailUnresolved}.`
        : `Thiếu cột bắt buộc trong dòng tiêu đề ${headerRow}: ${missingRequired.join(', ')}.`;

      if (mode === 'single_sheet') {
        throw new HttpError(400, message, 'MISSING_COLUMNS');
      }
      errors.push({ sheet: worksheet.name, row: headerRow, message });
      skippedSheets.push(worksheet.name);
      continue;
    }

    // Warn via row errors if user explicitly mapped optional columns that don't exist in sheet
    const badOptional = unresolvedExplicit.filter(
      (u) => u.field !== 'lesson_date' && u.field !== 'topic' && (mode === 'single_sheet' || u.field !== 'class_name'),
    );
    for (const bad of badOptional) {
      errors.push({
        sheet: worksheet.name,
        row: headerRow,
        message: `Cột "${bad.headerName}" ánh xạ cho "${COLUMN_LABELS[bad.field]}" không tồn tại trong dòng tiêu đề ${headerRow}.`,
      });
    }

    // In multi_sheet mode, sheet name must match an existing class
    let sheetClass: ClassConfig | null = null;
    if (mode === 'multi_sheet') {
      const foundCls = classByName.get(worksheet.name.trim().toLowerCase());
      if (!foundCls) {
        errors.push({
          sheet: worksheet.name,
          row: headerRow,
          message: `Không tìm thấy lớp "${worksheet.name.trim()}" tương ứng với tên sheet trong danh sách lớp học.`,
        });
        skippedSheets.push(worksheet.name);
        continue;
      }
      sheetClass = foundCls;
    }

    processedSheets.push(worksheet.name);

    const maxCol = Math.min(
      Math.max(
        worksheet.columnCount,
        ...Object.values(indices).filter((n): n is number => typeof n === 'number'),
        0,
      ),
      MAX_COLS,
    );

    if (worksheet.actualColumnCount > MAX_COLS) {
      throw new HttpError(
        400,
        `Sheet "${worksheet.name}" vượt quá giới hạn ${MAX_COLS} cột.`,
        'EXCEL_LIMIT_EXCEEDED',
      );
    }

    let seenNonEmptyDataRows = 0;

    worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (rowNumber <= headerRow) return;
      if (isRowEmpty(row, maxCol)) return;

      seenNonEmptyDataRows += 1;
      if (seenNonEmptyDataRows > MAX_ROWS_PER_SHEET) {
        throw new HttpError(
          400,
          `Sheet "${worksheet.name}" vượt quá giới hạn ${MAX_ROWS_PER_SHEET} dòng dữ liệu.`,
          'EXCEL_LIMIT_EXCEEDED',
        );
      }

      let cls: ClassConfig | null = sheetClass;
      if (mode === 'single_sheet') {
        const classNameRaw = cellToString(row.getCell(indices.class_name!).value);
        if (!classNameRaw) {
          errors.push({ sheet: worksheet.name, row: rowNumber, message: 'Thiếu tên lớp.' });
          return;
        }
        cls = classByName.get(classNameRaw.toLowerCase()) ?? null;
        if (!cls) {
          errors.push({
            sheet: worksheet.name,
            row: rowNumber,
            message: `Không tìm thấy lớp "${classNameRaw}" trong danh sách lớp học.`,
          });
          return;
        }
      }

      if (!cls) return;

      const lessonDate = parseLessonDate(row.getCell(indices.lesson_date!).value);
      if (!lessonDate) {
        errors.push({
          sheet: worksheet.name,
          row: rowNumber,
          message: 'Ngày học không hợp lệ (dùng YYYY-MM-DD hoặc DD/MM/YYYY).',
        });
        return;
      }

      const slotIndex = indices.slot_index ? parseSlotIndex(row.getCell(indices.slot_index).value) : 1;
      if (!Number.isInteger(slotIndex) || slotIndex < 1) {
        errors.push({
          sheet: worksheet.name,
          row: rowNumber,
          message: 'Ca học phải là số nguyên dương (mặc định 1).',
        });
        return;
      }

      const topic = cellToString(row.getCell(indices.topic!).value);
      if (!topic) {
        errors.push({
          sheet: worksheet.name,
          row: rowNumber,
          message: 'Nội dung buổi học không được để trống.',
        });
        return;
      }

      const homework = indices.homework ? cellToString(row.getCell(indices.homework).value) : '';
      const notes = indices.notes ? cellToString(row.getCell(indices.notes).value) : '';

      const rawEndTimeCell = indices.end_time ? row.getCell(indices.end_time).value : null;
      let endTime = cls.default_end_time;
      if (indices.end_time && cellToString(rawEndTimeCell).length > 0) {
        const parsedTime = parseEndTime(rawEndTimeCell);
        if (!parsedTime) {
          errors.push({
            sheet: worksheet.name,
            row: rowNumber,
            message: 'Giờ kết thúc không hợp lệ (dùng HH:mm).',
          });
          return;
        }
        endTime = parsedTime;
      }

      const dedupeKey = `${cls.id}|${lessonDate}|${slotIndex}`;
      if (seenKeys.has(dedupeKey)) {
        errors.push({
          sheet: worksheet.name,
          row: rowNumber,
          message: `Trùng buổi học (Lớp ${cls.name}, ngày ${lessonDate}, ca ${slotIndex}) với dòng trước trong cùng file.`,
        });
        return;
      }
      seenKeys.add(dedupeKey);

      parsedRows.push({
        sheet: worksheet.name,
        row: rowNumber,
        cls,
        lesson_date: lessonDate,
        slot_index: slotIndex,
        topic,
        homework,
        notes,
        end_time: endTime,
      });
    });
  }

  return {
    mode,
    header_row: headerRow,
    sheet_names: sheetNames,
    processed_sheets: processedSheets,
    skipped_sheets: skippedSheets,
    headers: primaryHeaders,
    applied_mapping: {
      ...(primaryAppliedMapping.class_name ? { class_name: primaryAppliedMapping.class_name } : {}),
      lesson_date: primaryAppliedMapping.lesson_date ?? '',
      ...(primaryAppliedMapping.slot_index ? { slot_index: primaryAppliedMapping.slot_index } : {}),
      topic: primaryAppliedMapping.topic ?? '',
      ...(primaryAppliedMapping.homework ? { homework: primaryAppliedMapping.homework } : {}),
      ...(primaryAppliedMapping.notes ? { notes: primaryAppliedMapping.notes } : {}),
      ...(primaryAppliedMapping.end_time ? { end_time: primaryAppliedMapping.end_time } : {}),
    },
    parsedRows,
    errors,
  };
}
