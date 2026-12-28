import { useCallback, useEffect, useRef, useState } from 'react';
import type { ClassConfig, MessageTemplate } from '../../../../shared/src/contracts.js';
import { ApiError, apiFetch, classesApi } from '../../core/api.js';

interface TemplateItem extends MessageTemplate {
  class_name: string | null;
}

interface TemplatesResponse {
  default_template: TemplateItem;
  templates: TemplateItem[];
}

interface SaveTemplateResponse {
  template: TemplateItem;
  rerendered_count: number;
}

const DEFAULT_BODY_HINT = [
  'Lớp {{class_name}} – Nội dung buổi học ngày {{lesson_date}}',
  '',
  'Hôm nay lớp mình đã học: {{topic}}.',
  '{{#if homework}}',
  'Bài tập về nhà: {{homework}}',
  '{{/if}}',
  '{{#if notes}}',
  'Lời dặn: {{notes}}',
  '{{/if}}',
].join('\n');

const VARIABLE_CHIPS = [
  { label: 'Tên lớp', token: '{{class_name}}' },
  { label: 'Ngày học', token: '{{lesson_date}}' },
  { label: 'Giờ KT', token: '{{end_time}}' },
  { label: 'Nội dung', token: '{{topic}}' },
  { label: 'Bài tập', token: '{{homework}}' },
  { label: 'Lời dặn', token: '{{notes}}' },
] as const;

const CONDITIONAL_CHIPS = [
  {
    label: '+ Khối Bài tập (ẩn nếu trống)',
    snippet: '{{#if homework}}\nBài tập về nhà: {{homework}}\n{{/if}}',
  },
  {
    label: '+ Khối Lời dặn (ẩn nếu trống)',
    snippet: '{{#if notes}}\nLời dặn: {{notes}}\n{{/if}}',
  },
] as const;

function renderLocalPreview(
  body: string,
  sample: {
    class_name: string;
    lesson_date: string;
    end_time: string;
    topic: string;
    homework: string;
    notes: string;
  },
): string {
  const vars: Record<string, string> = {
    class_name: sample.class_name.trim(),
    lesson_date: sample.lesson_date.trim(),
    end_time: sample.end_time.trim(),
    topic: sample.topic.trim(),
    homework: sample.homework.trim(),
    notes: sample.notes.trim(),
  };

  let out = body;
  const condRegex = /\{\{#if\s+([a-z_]+)\s*\}\}\r?\n?([\s\S]*?)\{\{\/if\}\}\r?\n?/gi;
  let prev = '';
  let guard = 0;
  while (out !== prev && guard < 10) {
    prev = out;
    guard += 1;
    out = out.replace(condRegex, (_m, k: string, content: string) => {
      return (vars[k.toLowerCase()] ?? '').length > 0 ? content : '';
    });
  }

  out = out.replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (_m, k: string) => {
    const key = k.toLowerCase();
    return Object.prototype.hasOwnProperty.call(vars, key) ? vars[key] : '';
  });
  out = out.replace(/\{\s*([a-z_]+)\s*\}/gi, (_m, k: string) => {
    const key = k.toLowerCase();
    return Object.prototype.hasOwnProperty.call(vars, key) ? vars[key] : '';
  });

  return out
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function TemplatesFeature() {
  const [templates, setTemplates] = useState<TemplateItem[]>([]);
  const [classes, setClasses] = useState<ClassConfig[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  // Editor state
  const [editingId, setEditingId] = useState<number | null>(null);
  const [scope, setScope] = useState<string>('global');
  const [name, setName] = useState('');
  const [body, setBody] = useState(DEFAULT_BODY_HINT);
  const [isActive, setIsActive] = useState(true);
  const bodyRef = useRef<HTMLTextAreaElement | null>(null);

  // Live preview sample state
  const [sampleClassName, setSampleClassName] = useState('9A');
  const [sampleDate, setSampleDate] = useState('2026-12-28');
  const [sampleEndTime, setSampleEndTime] = useState('19:30');
  const [sampleTopic, setSampleTopic] = useState('Định lý Viète và ứng dụng');
  const [includeHomework, setIncludeHomework] = useState(true);
  const [sampleHomework, setSampleHomework] = useState('Bài 6–10 trang 45 SGK');
  const [includeNotes, setIncludeNotes] = useState(true);
  const [sampleNotes, setSampleNotes] = useState('Mang thước kẻ và compa buổi sau nhé!');
  const [previewText, setPreviewText] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [tplData, clsData] = await Promise.all([
        apiFetch<TemplatesResponse>('/api/templates'),
        classesApi.list().catch(() => ({ classes: [] as ClassConfig[] })),
      ]);
      setTemplates(tplData.templates);
      setClasses(clsData.classes);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Không thể tải danh sách template.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Update sample class name when scope switches to a specific class
  useEffect(() => {
    if (scope === 'global') return;
    const found = classes.find((c) => String(c.id) === scope);
    if (found) setSampleClassName(found.name);
  }, [scope, classes]);

  // Live preview via backend /api/templates/preview (debounced) + instant local fallback
  useEffect(() => {
    const sample = {
      class_name: sampleClassName,
      lesson_date: sampleDate,
      end_time: sampleEndTime,
      topic: sampleTopic,
      homework: includeHomework ? sampleHomework : '',
      notes: includeNotes ? sampleNotes : '',
    };

    setPreviewText(renderLocalPreview(body, sample));

    let cancelled = false;
    const timer = window.setTimeout(() => {
      setPreviewLoading(true);
      apiFetch<{ rendered: string }>('/api/templates/preview', {
        method: 'POST',
        body: JSON.stringify({
          body,
          ...sample,
        }),
      })
        .then((res) => {
          if (!cancelled) setPreviewText(res.rendered);
        })
        .catch(() => {
          // Keep instant local preview on transient error
        })
        .finally(() => {
          if (!cancelled) setPreviewLoading(false);
        });
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    body,
    sampleClassName,
    sampleDate,
    sampleEndTime,
    sampleTopic,
    includeHomework,
    sampleHomework,
    includeNotes,
    sampleNotes,
  ]);

  function resetEditor() {
    setEditingId(null);
    setScope('global');
    setName('');
    setBody(DEFAULT_BODY_HINT);
    setIsActive(true);
  }

  function startEdit(tpl: TemplateItem) {
    setEditingId(tpl.id);
    setScope(tpl.class_id === null ? 'global' : String(tpl.class_id));
    setName(tpl.name);
    setBody(tpl.body);
    setIsActive(tpl.is_active);
    setConfirmDeleteId(null);
    setError(null);
    setSuccess(null);
  }

  function insertAtCursor(snippet: string) {
    const el = bodyRef.current;
    if (!el) {
      setBody((prev) => `${prev}${prev.endsWith('\n') || !prev ? '' : '\n'}${snippet}`);
      return;
    }
    const start = el.selectionStart ?? body.length;
    const end = el.selectionEnd ?? body.length;
    const next = body.slice(0, start) + snippet + body.slice(end);
    setBody(next);
    window.requestAnimationFrame(() => {
      el.focus();
      const cursor = start + snippet.length;
      el.setSelectionRange(cursor, cursor);
    });
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      const payload = {
        class_id: scope === 'global' ? null : Number(scope),
        name: name.trim(),
        body,
        is_active: isActive,
      };
      let res: SaveTemplateResponse;
      if (editingId === null) {
        res = await apiFetch<SaveTemplateResponse>('/api/templates', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setSuccess(
          `Đã tạo mẫu "${res.template.name}".${res.rerendered_count > 0 ? ` Đã cập nhật lại ${res.rerendered_count} buổi chưa gửi.` : ''}`,
        );
      } else {
        res = await apiFetch<SaveTemplateResponse>(`/api/templates/${editingId}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        setSuccess(
          `Đã cập nhật mẫu "${res.template.name}".${res.rerendered_count > 0 ? ` Đã cập nhật lại ${res.rerendered_count} buổi chưa gửi.` : ''}`,
        );
      }
      resetEditor();
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Không thể lưu mẫu tin nhắn.');
    } finally {
      setSaving(false);
    }
  }

  async function handleActivate(tpl: TemplateItem) {
    setError(null);
    setSuccess(null);
    try {
      const res = await apiFetch<SaveTemplateResponse>(`/api/templates/${tpl.id}`, {
        method: 'PUT',
        body: JSON.stringify({ is_active: true }),
      });
      setSuccess(
        `Đã kích hoạt mẫu "${res.template.name}".${res.rerendered_count > 0 ? ` Đã cập nhật lại ${res.rerendered_count} buổi chưa gửi.` : ''}`,
      );
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Không thể kích hoạt mẫu tin nhắn.');
    }
  }

  async function handleDelete(id: number) {
    setError(null);
    setSuccess(null);
    setConfirmDeleteId(null);
    try {
      await apiFetch<{ ok: boolean }>(`/api/templates/${id}`, {
        method: 'DELETE',
      });
      if (editingId === id) {
        resetEditor();
      }
      setSuccess('Đã xóa mẫu tin nhắn.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Không thể xóa mẫu tin nhắn.');
    }
  }

  return (
    <section>
      <div className="page-header">
        <div>
          <h2 className="page-title">Mẫu tin nhắn (Template)</h2>
          <p className="page-desc">
            Quản lý mẫu chung cho toàn bộ lớp và mẫu riêng từng lớp. Các khối điều kiện tự động ẩn bài tập / lời dặn khi ô trống.
          </p>
        </div>
        <button className="btn btn-secondary" type="button" onClick={resetEditor}>
          + Tạo mẫu mới
        </button>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      {success && (
        <div className="alert alert-success" role="status">
          {success}
        </div>
      )}

      <div
        className="mb-16"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(300px, 100%), 1fr))',
          gap: 16,
          alignItems: 'start',
        }}
      >
        <form className="card" onSubmit={(e) => void handleSave(e)} data-testid="template-form">
          <h3 style={{ margin: '0 0 14px', fontSize: '1.05rem' }}>
            {editingId === null ? 'Tạo mẫu tin nhắn mới' : 'Chỉnh sửa mẫu tin nhắn'}
          </h3>

          <div className="form-field mb-16">
            <label htmlFor="tpl-scope">Phạm vi áp dụng</label>
            <select
              id="tpl-scope"
              className="input"
              value={scope}
              onChange={(e) => setScope(e.target.value)}
            >
              <option value="global">Mẫu chung (tất cả lớp chưa có mẫu riêng)</option>
              {classes.map((c) => (
                <option key={c.id} value={String(c.id)}>
                  Riêng lớp: {c.name} ({c.zalo_group_name})
                </option>
              ))}
            </select>
          </div>

          <div className="form-field mb-16">
            <label htmlFor="tpl-name">Tên mẫu</label>
            <input
              id="tpl-name"
              className="input"
              type="text"
              required
              placeholder="Ví dụ: Mẫu lớp 9A thân thiện"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className="form-field mb-16">
            <label htmlFor="tpl-body">Nội dung mẫu</label>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
              {VARIABLE_CHIPS.map((v) => (
                <button
                  key={v.token}
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => insertAtCursor(v.token)}
                  title={`Chèn ${v.token}`}
                >
                  {v.label}
                </button>
              ))}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
              {CONDITIONAL_CHIPS.map((c) => (
                <button
                  key={c.label}
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => insertAtCursor(c.snippet)}
                >
                  {c.label}
                </button>
              ))}
            </div>
            <textarea
              ref={bodyRef}
              id="tpl-body"
              className="input"
              rows={9}
              required
              style={{ fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', fontSize: '0.88rem' }}
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
            <span className="form-hint">
              Hỗ trợ cả <code>{'{{bien}}'}</code> và <code>{'{bien}'}</code>. Dùng{' '}
              <code>{'{{#if homework}}...{{/if}}'}</code> để ẩn đoạn khi trống.
            </span>
          </div>

          <label className="checkbox-row mb-16">
            <input
              type="checkbox"
              checked={isActive}
              onChange={(e) => setIsActive(e.target.checked)}
            />
            <span>Kích hoạt áp dụng ngay cho phạm vi này (tự cập nhật buổi chưa gửi)</span>
          </label>

          <div className="form-actions">
            {editingId !== null && (
              <button className="btn btn-secondary" type="button" onClick={resetEditor}>
                Hủy sửa
              </button>
            )}
            <button
              className="btn btn-primary"
              type="submit"
              data-testid="template-save-button"
              disabled={saving}
            >
              {saving ? 'Đang lưu...' : editingId === null ? 'Lưu mẫu mới' : 'Cập nhật mẫu'}
            </button>
          </div>
        </form>

        <div className="card" data-testid="template-live-preview-card">
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: 12,
            }}
          >
            <h3 style={{ margin: 0, fontSize: '1.05rem' }}>Xem trước trực tiếp (Live Preview)</h3>
            <span className="badge badge-primary">
              {previewLoading ? 'Đang cập nhật...' : 'Tức thời'}
            </span>
          </div>

          <div
            data-testid="template-live-preview"
            style={{
              whiteSpace: 'pre-wrap',
              background: 'var(--surface-muted)',
              border: '1px solid var(--border)',
              borderRadius: 'var(--radius-sm)',
              padding: '14px',
              minHeight: 140,
              fontSize: '0.94rem',
              lineHeight: 1.55,
              marginBottom: 14,
            }}
          >
            {previewText || '(Trống)'}
          </div>

          <div className="form-grid" style={{ gap: 10 }}>
            <div className="form-field">
              <label htmlFor="pv-class">Lớp thử</label>
              <input
                id="pv-class"
                className="input"
                type="text"
                value={sampleClassName}
                onChange={(e) => setSampleClassName(e.target.value)}
              />
            </div>
            <div className="form-field">
              <label htmlFor="pv-date">Ngày học thử</label>
              <input
                id="pv-date"
                className="input"
                type="date"
                value={sampleDate}
                onChange={(e) => setSampleDate(e.target.value)}
              />
            </div>
            <div className="form-field">
              <label htmlFor="pv-topic">Nội dung buổi học thử</label>
              <input
                id="pv-topic"
                className="input"
                type="text"
                value={sampleTopic}
                onChange={(e) => setSampleTopic(e.target.value)}
              />
            </div>
            <div className="form-field">
              <label htmlFor="pv-time">Giờ kết thúc thử</label>
              <input
                id="pv-time"
                className="input"
                type="time"
                value={sampleEndTime}
                onChange={(e) => setSampleEndTime(e.target.value)}
              />
            </div>
          </div>

          <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <label className="checkbox-row">
              <input
                type="checkbox"
                data-testid="toggle-sample-homework"
                checked={includeHomework}
                onChange={(e) => setIncludeHomework(e.target.checked)}
              />
              <span>Có bài tập về nhà</span>
            </label>
            {includeHomework && (
              <input
                className="input"
                type="text"
                aria-label="Bài tập về nhà mẫu"
                value={sampleHomework}
                onChange={(e) => setSampleHomework(e.target.value)}
              />
            )}

            <label className="checkbox-row">
              <input
                type="checkbox"
                data-testid="toggle-sample-notes"
                checked={includeNotes}
                onChange={(e) => setIncludeNotes(e.target.checked)}
              />
              <span>Có lời dặn</span>
            </label>
            {includeNotes && (
              <input
                className="input"
                type="text"
                aria-label="Lời dặn mẫu"
                value={sampleNotes}
                onChange={(e) => setSampleNotes(e.target.value)}
              />
            )}
          </div>
        </div>
      </div>

      <div className="card">
        <h3 style={{ margin: '0 0 12px', fontSize: '1.05rem' }}>Danh sách mẫu tin nhắn đã lưu</h3>
        {loading ? (
          <div className="empty-state">Đang tải danh sách template...</div>
        ) : templates.length === 0 ? (
          <div className="empty-state">
            Chưa có mẫu nào trong cơ sở dữ liệu. Hệ thống sẽ dùng mẫu mặc định tích hợp sẵn.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {templates.map((tpl) => (
              <article
                key={tpl.id}
                data-testid={`template-item-${tpl.id}`}
                style={{
                  border: '1px solid var(--border)',
                  borderRadius: 'var(--radius-sm)',
                  padding: 14,
                  background: tpl.is_active ? 'var(--surface)' : 'var(--surface-muted)',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    marginBottom: 8,
                  }}
                >
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                    <strong>{tpl.name}</strong>
                    <span className={tpl.class_id === null ? 'badge badge-primary' : 'badge badge-muted'}>
                      {tpl.class_id === null ? 'Mẫu chung' : `Lớp ${tpl.class_name ?? tpl.class_id}`}
                    </span>
                    <span className={tpl.is_active ? 'badge badge-success' : 'badge badge-muted'}>
                      {tpl.is_active ? 'Đang áp dụng' : 'Tắt'}
                    </span>
                  </div>

                  <div className="row-actions">
                    {!tpl.is_active && (
                      <button
                        className="btn btn-secondary btn-sm"
                        type="button"
                        onClick={() => void handleActivate(tpl)}
                      >
                        Áp dụng
                      </button>
                    )}
                    <button
                      className="btn btn-secondary btn-sm"
                      type="button"
                      data-testid={`edit-template-${tpl.id}`}
                      onClick={() => startEdit(tpl)}
                    >
                      Sửa
                    </button>
                    {confirmDeleteId === tpl.id ? (
                      <>
                        <button
                          className="btn btn-danger btn-sm"
                          type="button"
                          onClick={() => void handleDelete(tpl.id)}
                        >
                          Xác nhận xóa
                        </button>
                        <button
                          className="btn btn-secondary btn-sm"
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          Hủy
                        </button>
                      </>
                    ) : (
                      <button
                        className="btn btn-danger btn-sm"
                        type="button"
                        data-testid={`delete-template-${tpl.id}`}
                        onClick={() => setConfirmDeleteId(tpl.id)}
                      >
                        Xóa
                      </button>
                    )}
                  </div>
                </div>

                <pre
                  style={{
                    margin: 0,
                    whiteSpace: 'pre-wrap',
                    fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
                    fontSize: '0.84rem',
                    color: 'var(--text-muted)',
                    background: 'var(--surface-muted)',
                    padding: '10px 12px',
                    borderRadius: 6,
                    border: '1px solid var(--border)',
                  }}
                >
                  {tpl.body}
                </pre>
              </article>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

export default TemplatesFeature;
