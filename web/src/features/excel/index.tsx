import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import type {
  ExcelColumnMapping,
  ExcelMappingPreset,
  ExcelMode,
  LessonStatus,
} from '../../../../shared/src/contracts.js';
import { ApiError } from '../../core/api.js';
import { IconDownload, IconUpload } from '../../core/Icons.js';
import {
  excelApi,
  type ExcelInspectResponse,
  type ExcelPreviewResponse,
  type ExcelUploadResponse,
} from './api.js';

type MappingField = keyof ExcelColumnMapping;

interface FieldSpec {
  key: MappingField;
  label: string;
  requiredInSingle: boolean;
  requiredInMulti: boolean;
  hint: string;
}

const MAPPING_FIELDS: FieldSpec[] = [
  {
    key: 'class_name',
    label: 'Lớp',
    requiredInSingle: true,
    requiredInMulti: false,
    hint: 'Bắt buộc ở chế độ 1 sheet chung',
  },
  {
    key: 'lesson_date',
    label: 'Ngày học',
    requiredInSingle: true,
    requiredInMulti: true,
    hint: 'YYYY-MM-DD hoặc DD/MM/YYYY',
  },
  {
    key: 'slot_index',
    label: 'Ca',
    requiredInSingle: false,
    requiredInMulti: false,
    hint: 'Mặc định 1 nếu bỏ trống',
  },
  {
    key: 'topic',
    label: 'Nội dung',
    requiredInSingle: true,
    requiredInMulti: true,
    hint: 'Nội dung chính của buổi học',
  },
  {
    key: 'homework',
    label: 'Bài tập',
    requiredInSingle: false,
    requiredInMulti: false,
    hint: 'Tự ẩn khi để trống',
  },
  {
    key: 'notes',
    label: 'Lời dặn',
    requiredInSingle: false,
    requiredInMulti: false,
    hint: 'Tự ẩn khi để trống',
  },
  {
    key: 'end_time',
    label: 'Giờ kết thúc',
    requiredInSingle: false,
    requiredInMulti: false,
    hint: 'HH:mm, mặc định lấy theo lớp',
  },
];

const EMPTY_MAPPING: ExcelColumnMapping = {
  class_name: '',
  lesson_date: '',
  slot_index: '',
  topic: '',
  homework: '',
  notes: '',
  end_time: '',
};

const STATUS_LABELS: Record<LessonStatus, { label: string; className: string }> = {
  scheduled: { label: 'Chờ gửi', className: 'badge badge-primary' },
  pending_approval: { label: 'Chờ duyệt', className: 'badge badge-warning' },
  postponed: { label: 'Đã hoãn', className: 'badge badge-muted' },
  cancelled: { label: 'Đã hủy', className: 'badge badge-muted' },
  sending: { label: 'Đang gửi...', className: 'badge badge-warning' },
  sent: { label: 'Đã gửi', className: 'badge badge-success' },
  failed: { label: 'Gửi lỗi', className: 'badge badge-warning' },
  overdue: { label: 'Quá hạn', className: 'badge badge-warning' },
};

const ACTION_BADGES: Record<'new' | 'update' | 'skippedSent', { label: string; className: string }> = {
  new: { label: 'Mới', className: 'badge badge-primary' },
  update: { label: 'Cập nhật', className: 'badge badge-warning' },
  skippedSent: { label: 'Bỏ qua (đã gửi)', className: 'badge badge-success' },
};

function sanitizeMapping(raw: Partial<ExcelColumnMapping>): ExcelColumnMapping {
  const result: ExcelColumnMapping = {
    lesson_date: raw.lesson_date?.trim() ?? '',
    topic: raw.topic?.trim() ?? '',
  };
  if (raw.class_name?.trim()) result.class_name = raw.class_name.trim();
  if (raw.slot_index?.trim()) result.slot_index = raw.slot_index.trim();
  if (raw.homework?.trim()) result.homework = raw.homework.trim();
  if (raw.notes?.trim()) result.notes = raw.notes.trim();
  if (raw.end_time?.trim()) result.end_time = raw.end_time.trim();
  return result;
}

function hasAnyMappingValue(mapping: ExcelColumnMapping): boolean {
  return Object.values(mapping).some((val) => typeof val === 'string' && val.trim().length > 0);
}

export function ExcelFeature() {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [inspectData, setInspectData] = useState<ExcelInspectResponse | null>(null);
  const [inspecting, setInspecting] = useState(false);

  const [mode, setMode] = useState<ExcelMode>('single_sheet');
  const [sheetName, setSheetName] = useState<string>('');
  const [selectedSheets, setSelectedSheets] = useState<string[]>([]);
  const [headerRow, setHeaderRow] = useState<number>(1);
  const [headerRowDraft, setHeaderRowDraft] = useState<string>('1');
  const [mapping, setMapping] = useState<ExcelColumnMapping>({ ...EMPTY_MAPPING });
  const [mappingTouched, setMappingTouched] = useState(false);

  const [presets, setPresets] = useState<ExcelMappingPreset[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState<string>('');
  const [presetName, setPresetName] = useState<string>('');
  const [savingPreset, setSavingPreset] = useState(false);

  const [downloadingTemplate, setDownloadingTemplate] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [uploading, setUploading] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [preview, setPreview] = useState<ExcelPreviewResponse | null>(null);
  const [result, setResult] = useState<ExcelUploadResponse | null>(null);

  const inspectReqIdRef = useRef(0);

  useEffect(() => {
    let active = true;
    excelApi
      .listPresets()
      .then((data) => {
        if (active) setPresets(data.presets);
      })
      .catch(() => {
        // Ignore silent preset load error on mount
      });
    return () => {
      active = false;
    };
  }, []);

  const availableHeaders = useMemo(() => {
    if (!inspectData) return [] as string[];
    const targetSheet =
      mode === 'single_sheet'
        ? inspectData.sheets.find((s) => s.name === sheetName) ?? inspectData.sheets[0]
        : inspectData.sheets.find((s) => selectedSheets.includes(s.name) && !s.is_guide) ??
          inspectData.sheets.find((s) => !s.is_guide) ??
          inspectData.sheets[0];
    return targetSheet?.headers ?? inspectData.headers;
  }, [inspectData, mode, sheetName, selectedSheets]);

  async function runInspect(
    file: File,
    opts: {
      sheetName?: string;
      headerRow?: number;
      applySuggestedMode?: boolean;
      applySuggestedMapping?: boolean;
      resetSelectedSheets?: boolean;
    } = {},
  ) {
    const reqId = ++inspectReqIdRef.current;
    setInspecting(true);
    try {
      const data = await excelApi.inspect(file, {
        sheetName: opts.sheetName,
        headerRow: opts.headerRow,
      });
      if (reqId !== inspectReqIdRef.current) return;
      setInspectData(data);

      if (opts.applySuggestedMode) {
        setMode(data.suggested_mode);
      }
      if (!opts.sheetName) {
        setSheetName(data.active_sheet);
      }
      if (opts.headerRow === undefined) {
        setHeaderRow(data.header_row);
        setHeaderRowDraft(String(data.header_row));
      }
      if (opts.resetSelectedSheets) {
        setSelectedSheets(data.sheets.filter((s) => !s.is_guide).map((s) => s.name));
      } else {
        setSelectedSheets((prev) => {
          const validNames = new Set(data.sheets.map((s) => s.name));
          const preserved = prev.filter((name) => validNames.has(name));
          return preserved.length > 0
            ? preserved
            : data.sheets.filter((s) => !s.is_guide).map((s) => s.name);
        });
      }
      if (opts.applySuggestedMapping) {
        setMapping({ ...EMPTY_MAPPING, ...data.suggested_mapping });
        setMappingTouched(false);
      }
    } catch (err) {
      if (reqId !== inspectReqIdRef.current) return;
      // Don't block direct upload if inspect fails, just show info
      setError(err instanceof ApiError ? err.message : 'Không thể đọc cấu trúc file Excel.');
    } finally {
      if (reqId === inspectReqIdRef.current) {
        setInspecting(false);
      }
    }
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null;
    setSelectedFile(file);
    setError(null);
    setNotice(null);
    setPreview(null);
    setResult(null);

    if (file) {
      const preset = presets.find((p) => String(p.id) === selectedPresetId);
      if (preset) {
        void runInspect(file, {
          sheetName: preset.sheet_name ?? undefined,
          headerRow: preset.header_row,
          applySuggestedMode: false,
          applySuggestedMapping: false,
          resetSelectedSheets: true,
        });
      } else {
        void runInspect(file, {
          applySuggestedMode: true,
          applySuggestedMapping: true,
          resetSelectedSheets: true,
        });
      }
    } else {
      setInspectData(null);
      setSheetName('');
      setSelectedSheets([]);
      if (!selectedPresetId) {
        setMapping({ ...EMPTY_MAPPING });
        setMappingTouched(false);
      }
    }
  }

  function handleModeChange(nextMode: ExcelMode) {
    setMode(nextMode);
    setPreview(null);
    setNotice(null);
  }

  function handleSheetChange(nextSheet: string) {
    setSheetName(nextSheet);
    setPreview(null);
    if (selectedFile) {
      void runInspect(selectedFile, {
        sheetName: nextSheet,
        headerRow,
        applySuggestedMode: false,
        applySuggestedMapping: !selectedPresetId && !mappingTouched,
      });
    }
  }

  function handleHeaderRowChange(raw: string) {
    setHeaderRowDraft(raw);
    const trimmed = raw.trim();
    if (!trimmed) return;
    const parsed = Number(trimmed);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 50) return;
    setHeaderRow(parsed);
    setPreview(null);
    if (selectedFile) {
      void runInspect(selectedFile, {
        sheetName: mode === 'single_sheet' ? sheetName || undefined : undefined,
        headerRow: parsed,
        applySuggestedMode: false,
        applySuggestedMapping: !selectedPresetId && !mappingTouched,
        resetSelectedSheets: false,
      });
    }
  }

  function handleHeaderRowBlur() {
    const trimmed = headerRowDraft.trim();
    const parsed = Number(trimmed);
    if (!trimmed || !Number.isInteger(parsed) || parsed < 1 || parsed > 50) {
      setHeaderRowDraft(String(headerRow));
    } else {
      setHeaderRowDraft(String(parsed));
    }
  }

  function toggleMultiSheet(name: string) {
    setPreview(null);
    setSelectedSheets((prev) =>
      prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name],
    );
  }

  function handleMappingFieldChange(field: MappingField, value: string) {
    setMapping((prev) => ({ ...prev, [field]: value }));
    setMappingTouched(true);
    setPreview(null);
  }

  function handleSelectPreset(presetIdStr: string) {
    setSelectedPresetId(presetIdStr);
    setPreview(null);
    setError(null);
    setNotice(null);

    if (!presetIdStr) {
      setPresetName('');
      if (inspectData) {
        setMode(inspectData.suggested_mode);
        setSheetName(inspectData.active_sheet);
        setHeaderRow(inspectData.header_row);
        setHeaderRowDraft(String(inspectData.header_row));
        setMapping({ ...EMPTY_MAPPING, ...inspectData.suggested_mapping });
      } else {
        setMapping({ ...EMPTY_MAPPING });
      }
      setMappingTouched(false);
      return;
    }

    const preset = presets.find((p) => String(p.id) === presetIdStr);
    if (!preset) return;
    setMode(preset.mode);
    setSheetName(preset.sheet_name ?? '');
    setHeaderRow(preset.header_row);
    setHeaderRowDraft(String(preset.header_row));
    setMapping({ ...EMPTY_MAPPING, ...preset.column_mapping });
    setPresetName(preset.name);
    setMappingTouched(true);
  }

  async function handleSavePreset() {
    const trimmedName = presetName.trim();
    if (!trimmedName) {
      setError('Vui lòng nhập tên preset trước khi lưu.');
      return;
    }
    const cleanMap = sanitizeMapping(mapping);
    if (mode === 'single_sheet' && !cleanMap.class_name) {
      setError('Preset chế độ 1 sheet chung cần chọn cột "Lớp".');
      return;
    }
    if (!cleanMap.lesson_date || !cleanMap.topic) {
      setError('Preset cần chọn ít nhất cột "Ngày học" và "Nội dung".');
      return;
    }

    setSavingPreset(true);
    setError(null);
    setNotice(null);
    try {
      const payload = {
        name: trimmedName,
        mode,
        sheet_name: mode === 'single_sheet' ? (sheetName.trim() || null) : null,
        header_row: headerRow,
        column_mapping: cleanMap,
      };
      const existingSelected = presets.find((p) => String(p.id) === selectedPresetId);
      if (existingSelected && existingSelected.name.toLowerCase() === trimmedName.toLowerCase()) {
        const { preset } = await excelApi.updatePreset(existingSelected.id, payload);
        setPresets((prev) => prev.map((p) => (p.id === preset.id ? preset : p)));
        setNotice(`Đã cập nhật preset "${preset.name}".`);
      } else {
        const { preset } = await excelApi.createPreset(payload);
        setPresets((prev) => [...prev, preset].sort((a, b) => a.name.localeCompare(b.name)));
        setSelectedPresetId(String(preset.id));
        setNotice(`Đã lưu preset mới "${preset.name}".`);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Không thể lưu preset.');
    } finally {
      setSavingPreset(false);
    }
  }

  async function handleDeletePreset() {
    const target = presets.find((p) => String(p.id) === selectedPresetId);
    if (!target) return;
    setSavingPreset(true);
    setError(null);
    setNotice(null);
    try {
      await excelApi.deletePreset(target.id);
      setPresets((prev) => prev.filter((p) => p.id !== target.id));
      setSelectedPresetId('');
      setPresetName('');
      setNotice(`Đã xóa preset "${target.name}".`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Không thể xóa preset.');
    } finally {
      setSavingPreset(false);
    }
  }

  async function handleDownloadTemplate() {
    setDownloadingTemplate(true);
    setError(null);
    try {
      await excelApi.downloadTemplate();
      setNotice('Đã tải file Excel mẫu (mau-thong-bao-lop-hoc.xlsx).');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Không thể tải file Excel mẫu.');
    } finally {
      setDownloadingTemplate(false);
    }
  }

  function buildFormData(): FormData {
    const formData = new FormData();
    formData.append('file', selectedFile!);
    formData.append('mode', mode);
    formData.append('headerRow', String(headerRow));
    if (selectedPresetId) {
      formData.append('presetId', selectedPresetId);
    }
    if (mode === 'single_sheet' && sheetName) {
      formData.append('sheetName', sheetName);
    }
    if (mode === 'multi_sheet' && selectedSheets.length > 0) {
      formData.append('selectedSheets', JSON.stringify(selectedSheets));
    }
    // Send explicit mapping only when user customized it or selected a preset
    if (mappingTouched || selectedPresetId) {
      const cleanMap = sanitizeMapping(mapping);
      if (hasAnyMappingValue(cleanMap)) {
        formData.append('mapping', JSON.stringify(cleanMap));
      }
    }
    return formData;
  }

  async function handlePreview() {
    if (!selectedFile) {
      setError('Vui lòng chọn file Excel (.xlsx) trước khi xem trước.');
      return;
    }
    setPreviewing(true);
    setError(null);
    setNotice(null);
    try {
      const data = await excelApi.preview(buildFormData());
      setPreview(data);
    } catch (err) {
      setPreview(null);
      setError(err instanceof ApiError ? err.message : 'Không thể xem trước file Excel.');
    } finally {
      setPreviewing(false);
    }
  }

  async function handleUpload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedFile) {
      setError('Vui lòng chọn file Excel (.xlsx) trước khi nhập.');
      return;
    }

    setUploading(true);
    setError(null);
    setNotice(null);
    setResult(null);

    try {
      const data = await excelApi.upload(buildFormData());
      setResult(data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Không thể nhập file Excel.');
    } finally {
      setUploading(false);
    }
  }

  return (
    <section>
      <div className="page-header">
        <div>
          <h1 className="page-title">Nhập dữ liệu từ Excel</h1>
          <p className="page-desc">
            Chọn file .xlsx (1 sheet chung hoặc nhiều sheet theo từng lớp). Các buổi đã gửi sẽ luôn được giữ nguyên.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-secondary"
          data-testid="excel-download-template"
          onClick={() => void handleDownloadTemplate()}
          disabled={downloadingTemplate}
        >
          <IconDownload width={16} height={16} />
          {downloadingTemplate ? 'Đang tải...' : 'Tải file Excel mẫu (.xlsx)'}
        </button>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      {notice && (
        <div className="alert alert-info" role="status">
          {notice}
        </div>
      )}

      <form onSubmit={handleUpload}>
        {/* Step 1: File & sheet mode */}
        <div className="card mb-16">
          <h3 style={{ margin: '0 0 12px', fontSize: '1.05rem' }}>1. Chọn file Excel (.xlsx)</h3>
          <div className="excel-upload-box" style={{ marginBottom: 16 }}>
            <div className="excel-upload-box-head">
              <IconUpload width={18} height={18} />
              <label htmlFor="excel-file-input" style={{ fontWeight: 600, fontSize: '0.92rem', cursor: 'pointer' }}>
                Chọn file buổi học (.xlsx) từ máy tính
              </label>
            </div>
            <input
              id="excel-file-input"
              data-testid="excel-file-input"
              className="input"
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              onChange={handleFileChange}
            />
            <span className="form-hint">
              {selectedFile
                ? `Đã chọn: ${selectedFile.name} (${Math.max(1, Math.round(selectedFile.size / 1024))} KB)${inspecting ? ' — đang đọc cấu trúc...' : ''}`
                : 'Chỉ nhận file Excel đuôi .xlsx. Nếu dùng file mẫu chuẩn thì không cần chỉnh cột ở mục 2.'}
            </span>
          </div>

          <div className="form-grid">
            <div className="form-field">
              <label htmlFor="excel-mode-select">Chế độ sheet</label>
              <select
                id="excel-mode-select"
                data-testid="excel-mode-select"
                className="input"
                value={mode}
                onChange={(e) => handleModeChange(e.target.value as ExcelMode)}
              >
                <option value="single_sheet">1 sheet chung (có cột Lớp)</option>
                <option value="multi_sheet">Nhiều sheet (mỗi lớp 1 sheet)</option>
              </select>
            </div>

            <div className="form-field">
              <label htmlFor="excel-header-row-input">Dòng tiêu đề</label>
              <input
                id="excel-header-row-input"
                data-testid="excel-header-row-input"
                className="input"
                type="number"
                min={1}
                max={50}
                value={headerRowDraft}
                onChange={(e) => handleHeaderRowChange(e.target.value)}
                onBlur={handleHeaderRowBlur}
              />
            </div>

            {mode === 'single_sheet' && (
              <div className="form-field">
                <label htmlFor="excel-sheet-select">Sheet dữ liệu</label>
                {inspectData && inspectData.sheets.length > 0 ? (
                  <select
                    id="excel-sheet-select"
                    data-testid="excel-sheet-select"
                    className="input"
                    value={sheetName}
                    onChange={(e) => handleSheetChange(e.target.value)}
                  >
                    {inspectData.sheets.map((s) => (
                      <option key={s.name} value={s.name}>
                        {s.name} ({Math.max(0, s.row_count - headerRow)} dòng){s.is_guide ? ' — hướng dẫn' : ''}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    id="excel-sheet-select"
                    data-testid="excel-sheet-select"
                    className="input"
                    type="text"
                    placeholder="Mặc định: sheet dữ liệu đầu tiên"
                    value={sheetName}
                    onChange={(e) => setSheetName(e.target.value)}
                  />
                )}
              </div>
            )}
          </div>

          {mode === 'multi_sheet' && inspectData && inspectData.sheets.length > 0 && (
            <fieldset className="excel-fieldset" style={{ marginTop: 14 }}>
              <legend className="excel-legend">
                Chọn các sheet cần nhập (tên sheet sẽ khớp với tên lớp):
              </legend>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                {inspectData.sheets.map((s) => {
                  const checked = selectedSheets.includes(s.name);
                  return (
                    <label
                      key={s.name}
                      className="checkbox-row"
                      style={{
                        padding: '6px 10px',
                        borderRadius: 8,
                        border: '1px solid var(--border)',
                        background: checked ? 'var(--primary-soft)' : 'var(--surface-muted)',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleMultiSheet(s.name)}
                      />
                      <span>{s.name}</span>
                      {s.is_guide ? (
                        <span className="badge badge-muted">Hướng dẫn</span>
                      ) : s.matched_class_id ? (
                        <span className="badge badge-success">Khớp lớp {s.matched_class_name}</span>
                      ) : (
                        <span className="badge badge-warning">Chưa có lớp</span>
                      )}
                    </label>
                  );
                })}
              </div>
            </fieldset>
          )}
        </div>

        {/* Step 2: Preset & flexible column mapping (calm soft card) */}
        <div className="card-soft mb-16">
          <h3 style={{ margin: '0 0 4px', fontSize: '1.02rem' }}>2. Tùy chỉnh cột &amp; mẫu đã lưu (tùy chọn)</h3>
          <p style={{ margin: '0 0 14px', fontSize: '0.84rem', color: 'var(--text-muted)' }}>
            Nếu dùng file Excel mẫu chuẩn, bạn có thể bấm thẳng <strong>Nhập file Excel</strong> bên dưới mà không cần chỉnh gì.
          </p>
          <div className="form-grid" style={{ marginBottom: 14 }}>
            <div className="form-field">
              <label htmlFor="excel-preset-select">Dùng lại mẫu cột đã lưu</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <select
                  id="excel-preset-select"
                  data-testid="excel-preset-select"
                  className="input"
                  value={selectedPresetId}
                  onChange={(e) => handleSelectPreset(e.target.value)}
                >
                  <option value="">-- Tự động nhận diện --</option>
                  {presets.map((p) => (
                    <option key={p.id} value={String(p.id)}>
                      {p.name} ({p.mode === 'multi_sheet' ? 'Nhiều sheet' : '1 sheet'})
                    </option>
                  ))}
                </select>
                {selectedPresetId && (
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    data-testid="excel-preset-delete-button"
                    onClick={() => void handleDeletePreset()}
                    disabled={savingPreset}
                  >
                    Xóa
                  </button>
                )}
              </div>
            </div>

            <div className="form-field">
              <label htmlFor="excel-preset-name-input">Lưu cấu hình hiện tại thành preset</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  id="excel-preset-name-input"
                  data-testid="excel-preset-name-input"
                  className="input"
                  type="text"
                  placeholder="Ví dụ: File điểm danh cô Lan"
                  value={presetName}
                  onChange={(e) => setPresetName(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  data-testid="excel-preset-save-button"
                  onClick={() => void handleSavePreset()}
                  disabled={savingPreset}
                  style={{ whiteSpace: 'nowrap' }}
                >
                  {savingPreset ? 'Đang lưu...' : 'Lưu preset'}
                </button>
              </div>
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(min(210px, 100%), 1fr))',
              gap: 12,
            }}
          >
            {MAPPING_FIELDS.map((field) => {
              const isRequired = mode === 'single_sheet' ? field.requiredInSingle : field.requiredInMulti;
              const currentValue = mapping[field.key] ?? '';
              const showAsDisabled = mode === 'multi_sheet' && field.key === 'class_name';
              return (
                <div key={field.key} className="form-field">
                  <label htmlFor={`excel-map-${field.key}`}>
                    {field.label} {isRequired ? '*' : ''}
                  </label>
                  {availableHeaders.length > 0 ? (
                    <select
                      id={`excel-map-${field.key}`}
                      data-testid={`excel-map-${field.key}`}
                      className="input"
                      value={currentValue}
                      disabled={showAsDisabled}
                      onChange={(e) => handleMappingFieldChange(field.key, e.target.value)}
                    >
                      <option value="">{showAsDisabled ? '(Lấy từ tên sheet)' : '-- Bỏ qua --'}</option>
                      {currentValue && !availableHeaders.includes(currentValue) && (
                        <option value={currentValue}>{currentValue} (không có trong file)</option>
                      )}
                      {availableHeaders.map((header) => (
                        <option key={header} value={header}>
                          {header}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      id={`excel-map-${field.key}`}
                      data-testid={`excel-map-${field.key}`}
                      className="input"
                      type="text"
                      disabled={showAsDisabled}
                      placeholder={showAsDisabled ? 'Lấy từ tên sheet' : 'Tự nhận diện nếu để trống'}
                      value={currentValue}
                      onChange={(e) => handleMappingFieldChange(field.key, e.target.value)}
                    />
                  )}
                  <span className="form-hint">{field.hint}</span>
                </div>
              );
            })}
          </div>

          <div className="form-actions" style={{ flexWrap: 'wrap' }}>
            <button
              className="btn btn-secondary"
              type="button"
              data-testid="excel-preview-button"
              onClick={() => void handlePreview()}
              disabled={previewing || uploading || !selectedFile}
            >
              {previewing ? 'Đang xem trước...' : 'Xem trước'}
            </button>
            <button
              className="btn btn-primary"
              type="submit"
              data-testid="excel-upload-button"
              disabled={uploading || previewing || !selectedFile}
            >
              {uploading ? 'Đang nhập file...' : 'Nhập file Excel'}
            </button>
          </div>
        </div>
      </form>

      {/* Preview output (read-only, nothing written to DB yet) */}
      {preview && (
        <div className="card mb-16" data-testid="excel-preview-summary">
          <div className="page-header" style={{ marginBottom: 12 }}>
            <div>
              <h3 style={{ margin: 0, fontSize: '1.05rem' }}>Kết quả xem trước (chưa ghi dữ liệu)</h3>
              <p className="page-desc">
                Sheet xử lý: {preview.processed_sheets.length > 0 ? preview.processed_sheets.join(', ') : 'Không có'}
                {preview.skipped_sheets.length > 0 ? ` · Bỏ qua: ${preview.skipped_sheets.join(', ')}` : ''}
              </p>
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
              gap: 12,
              marginBottom: preview.errors.length > 0 || preview.items.length > 0 ? 18 : 0,
            }}
          >
            <div style={{ padding: '12px 14px', borderRadius: 8, background: 'var(--primary-soft)' }}>
              <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Dòng mới</div>
              <div style={{ fontSize: '1.4rem', fontWeight: 700, color: 'var(--primary)' }} data-testid="preview-new">
                {preview.summary.newCount}
              </div>
            </div>
            <div style={{ padding: '12px 14px', borderRadius: 8, background: 'var(--warning-soft)' }}>
              <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Cập nhật</div>
              <div style={{ fontSize: '1.4rem', fontWeight: 700, color: 'var(--warning)' }} data-testid="preview-update">
                {preview.summary.updateCount}
              </div>
            </div>
            <div style={{ padding: '12px 14px', borderRadius: 8, background: 'var(--success-soft)' }}>
              <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Bỏ qua (đã gửi)</div>
              <div style={{ fontSize: '1.4rem', fontWeight: 700, color: 'var(--success)' }} data-testid="preview-skipped">
                {preview.summary.skippedSentCount}
              </div>
            </div>
            <div
              style={{
                padding: '12px 14px',
                borderRadius: 8,
                background: preview.summary.errorCount > 0 ? 'var(--danger-soft)' : 'var(--surface-muted)',
                border: preview.summary.errorCount > 0 ? '1px solid #fecaca' : '1px solid var(--border)',
              }}
            >
              <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Dòng lỗi</div>
              <div
                style={{
                  fontSize: '1.4rem',
                  fontWeight: 700,
                  color: preview.summary.errorCount > 0 ? 'var(--danger)' : 'var(--text)',
                }}
                data-testid="preview-errors"
              >
                {preview.summary.errorCount}
              </div>
            </div>
          </div>

          {preview.errors.length > 0 && (
            <div style={{ marginBottom: preview.items.length > 0 ? 18 : 0 }} data-testid="excel-preview-errors">
              <h4 style={{ margin: '0 0 8px', fontSize: '0.95rem', color: 'var(--danger)' }}>
                Lỗi theo dòng / sheet ({preview.errors.length})
              </h4>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Sheet</th>
                      <th>Dòng</th>
                      <th>Mô tả lỗi</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.errors.map((errItem, idx) => (
                      <tr key={`${errItem.sheet}-${errItem.row}-${idx}`}>
                        <td>{errItem.sheet}</td>
                        <td>{errItem.row}</td>
                        <td>{errItem.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {preview.items.length > 0 && (
            <div data-testid="excel-preview-table">
              <h4 style={{ margin: '0 0 8px', fontSize: '0.95rem' }}>
                Chi tiết buổi học hợp lệ ({preview.items.length})
              </h4>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Thao tác</th>
                      <th>Sheet / Dòng</th>
                      <th>Lớp</th>
                      <th>Ngày / Ca</th>
                      <th>Giờ KT</th>
                      <th>Nội dung</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.items.map((item) => {
                      const badge = ACTION_BADGES[item.action];
                      const existingSt = item.existing_status
                        ? (STATUS_LABELS[item.existing_status] ?? {
                            label: item.existing_status,
                            className: 'badge badge-muted',
                          })
                        : null;
                      const nextSt = item.next_status
                        ? (STATUS_LABELS[item.next_status] ?? {
                            label: item.next_status,
                            className: 'badge badge-muted',
                          })
                        : null;
                      const existingNeedsCaution =
                        item.existing_status === 'overdue' ||
                        item.existing_status === 'failed' ||
                        item.existing_status === 'cancelled' ||
                        item.existing_status === 'postponed';
                      return (
                        <tr key={`${item.sheet}-${item.row}-${item.class_id}-${item.lesson_date}-${item.slot_index}`}>
                          <td>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' }}>
                              <span className={badge.className}>{badge.label}</span>
                              {existingSt && (
                                <span
                                  className={existingNeedsCaution ? 'badge badge-danger-soft' : existingSt.className}
                                  title="Trạng thái hiện tại của buổi học trong hệ thống"
                                >
                                  Hiện: {existingSt.label}
                                </span>
                              )}
                              {nextSt && item.action !== 'skippedSent' && (
                                <span
                                  className={nextSt.className}
                                  title="Trạng thái sau khi nhập file Excel"
                                >
                                  Sau: {nextSt.label}
                                </span>
                              )}
                              {item.has_custom_message && (
                                <span
                                  className="badge badge-warning"
                                  data-testid="preview-custom-message-warning"
                                  title="Buổi học này đang có tin nhắn sửa tay — tin sửa tay sẽ ghi đè nội dung nhập từ Excel"
                                >
                                  ⚠ Có sửa tay
                                </span>
                              )}
                            </div>
                          </td>
                          <td>
                            {item.sheet} · #{item.row}
                          </td>
                          <td>
                            <strong>{item.class_name}</strong>
                          </td>
                          <td>
                            {item.lesson_date} · Ca {item.slot_index}
                          </td>
                          <td>{item.end_time}</td>
                          <td>
                            <div className="excel-preview-topic">{item.topic}</div>
                            {(item.homework || item.notes) && (
                              <div className="excel-preview-meta">
                                {item.homework ? `BT: ${item.homework}` : ''}
                                {item.homework && item.notes ? ' · ' : ''}
                                {item.notes ? `Lời dặn: ${item.notes}` : ''}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Actual import summary (backward compatible with Phase 1B test IDs) */}
      {result && (
        <div className="card mb-16" data-testid="excel-upload-summary">
          <div className="alert alert-success" role="status" style={{ marginBottom: 16 }}>
            Đã xử lý file Excel: <strong>{result.inserted}</strong> buổi mới,{' '}
            <strong>{result.updated}</strong> cập nhật,{' '}
            <strong>{result.skippedSent}</strong> bỏ qua (đã gửi/đang gửi),{' '}
            <strong>{result.errors.length}</strong> lỗi.
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
              gap: 12,
              marginBottom: result.errors.length > 0 || result.lessons.length > 0 ? 18 : 0,
            }}
          >
            <div style={{ padding: '12px 14px', borderRadius: 8, background: 'var(--primary-soft)' }}>
              <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Thêm mới</div>
              <div style={{ fontSize: '1.4rem', fontWeight: 700, color: 'var(--primary)' }} data-testid="summary-inserted">
                {result.inserted}
              </div>
            </div>
            <div style={{ padding: '12px 14px', borderRadius: 8, background: 'var(--surface-muted)', border: '1px solid var(--border)' }}>
              <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Cập nhật</div>
              <div style={{ fontSize: '1.4rem', fontWeight: 700 }} data-testid="summary-updated">
                {result.updated}
              </div>
            </div>
            <div style={{ padding: '12px 14px', borderRadius: 8, background: 'var(--success-soft)' }}>
              <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Bỏ qua (đã gửi)</div>
              <div style={{ fontSize: '1.4rem', fontWeight: 700, color: 'var(--success)' }} data-testid="summary-skipped">
                {result.skippedSent}
              </div>
            </div>
            <div
              style={{
                padding: '12px 14px',
                borderRadius: 8,
                background: result.errors.length > 0 ? 'var(--danger-soft)' : 'var(--surface-muted)',
                border: result.errors.length > 0 ? '1px solid #fecaca' : '1px solid var(--border)',
              }}
            >
              <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Dòng lỗi</div>
              <div
                style={{
                  fontSize: '1.4rem',
                  fontWeight: 700,
                  color: result.errors.length > 0 ? 'var(--danger)' : 'var(--text)',
                }}
                data-testid="summary-errors"
              >
                {result.errors.length}
              </div>
            </div>
          </div>

          {result.errors.length > 0 && (
            <div style={{ marginBottom: result.lessons.length > 0 ? 18 : 0 }}>
              <h3 style={{ margin: '0 0 8px', fontSize: '0.98rem', color: 'var(--danger)' }}>
                Chi tiết lỗi từng dòng
              </h3>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Sheet</th>
                      <th>Dòng</th>
                      <th>Mô tả lỗi</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.errors.map((errItem, idx) => (
                      <tr key={`${errItem.sheet}-${errItem.row}-${idx}`}>
                        <td>{errItem.sheet}</td>
                        <td>{errItem.row}</td>
                        <td>{errItem.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {result.lessons.length > 0 && (
            <div>
              <h3 style={{ margin: '0 0 8px', fontSize: '0.98rem' }}>
                Các buổi học đã xử lý ({result.lessons.length})
              </h3>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Lớp</th>
                      <th>Ngày học</th>
                      <th>Ca</th>
                      <th>Nội dung</th>
                      <th>Trạng thái</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.lessons.map((lesson) => {
                      const st = STATUS_LABELS[lesson.status] ?? {
                        label: lesson.status,
                        className: 'badge badge-muted',
                      };
                      return (
                        <tr key={lesson.id}>
                          <td>
                            <strong>{lesson.class_name ?? lesson.class_id}</strong>
                          </td>
                          <td>{lesson.lesson_date}</td>
                          <td>{lesson.slot_index}</td>
                          <td>{lesson.topic}</td>
                          <td>
                            <span className={st.className}>{st.label}</span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

export default ExcelFeature;
