import type {
  ExcelColumnMapping,
  ExcelMappingPreset,
  ExcelMode,
  Lesson,
  LessonStatus,
} from '../../../../shared/src/contracts.js';
import { ApiError, apiFetch, notifyUnauthorized } from '../../core/api.js';

export interface ExcelRowError {
  sheet: string;
  row: number;
  message: string;
}

export interface ExcelSummary {
  total: number;
  newCount: number;
  updateCount: number;
  skippedSentCount: number;
  errorCount: number;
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

export interface ExcelInspectResponse {
  file_name: string;
  suggested_mode: ExcelMode;
  sheets: InspectedSheet[];
  active_sheet: string;
  header_row: number;
  headers: string[];
  sample_rows: Array<Record<string, string>>;
  suggested_mapping: Partial<ExcelColumnMapping>;
}

export interface ExcelPreviewItem {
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
  has_custom_message?: boolean;
  rendered_message: string;
}

export interface ExcelPreviewResponse {
  mode: ExcelMode;
  header_row: number;
  sheet_names: string[];
  processed_sheets: string[];
  skipped_sheets: string[];
  headers: string[];
  applied_mapping: ExcelColumnMapping;
  summary: ExcelSummary;
  items: ExcelPreviewItem[];
  errors: ExcelRowError[];
}

export interface ExcelUploadResponse {
  inserted: number;
  updated: number;
  skippedSent: number;
  errors: ExcelRowError[];
  lessons: Lesson[];
  mode?: ExcelMode;
  processed_sheets?: string[];
  skipped_sheets?: string[];
  summary?: ExcelSummary;
}

export interface SavePresetPayload {
  name: string;
  mode: ExcelMode;
  sheet_name: string | null;
  header_row: number;
  column_mapping: ExcelColumnMapping;
  is_default?: boolean;
}

export const excelApi = {
  async downloadTemplate(): Promise<void> {
    const res = await fetch('/api/excel/template', {
      method: 'GET',
      credentials: 'include',
    });
    if (res.status === 401) {
      const errData = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
      notifyUnauthorized();
      throw new ApiError(
        401,
        errData.error || 'Phiên đăng nhập đã hết hạn.',
        errData.code || 'UNAUTHORIZED',
      );
    }
    if (!res.ok) {
      const errData = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
      throw new ApiError(
        res.status,
        errData.error || 'Không thể tải file Excel mẫu.',
        errData.code || 'DOWNLOAD_ERROR',
      );
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'mau-thong-bao-lop-hoc.xlsx';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },

  listPresets: () => apiFetch<{ presets: ExcelMappingPreset[] }>('/api/excel/presets'),

  createPreset: (payload: SavePresetPayload) =>
    apiFetch<{ preset: ExcelMappingPreset }>('/api/excel/presets', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updatePreset: (id: number, payload: Partial<SavePresetPayload>) =>
    apiFetch<{ preset: ExcelMappingPreset }>(`/api/excel/presets/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deletePreset: (id: number) =>
    apiFetch<{ ok: boolean; id: number }>(`/api/excel/presets/${id}`, {
      method: 'DELETE',
    }),

  inspect: (file: File, options: { sheetName?: string; headerRow?: number } = {}) => {
    const formData = new FormData();
    formData.append('file', file);
    if (options.sheetName) formData.append('sheetName', options.sheetName);
    if (options.headerRow !== undefined) formData.append('headerRow', String(options.headerRow));
    return apiFetch<ExcelInspectResponse>('/api/excel/inspect', {
      method: 'POST',
      body: formData,
    });
  },

  preview: (formData: FormData) =>
    apiFetch<ExcelPreviewResponse>('/api/excel/preview', {
      method: 'POST',
      body: formData,
    }),

  upload: (formData: FormData) =>
    apiFetch<ExcelUploadResponse>('/api/excel/upload', {
      method: 'POST',
      body: formData,
    }),
};
