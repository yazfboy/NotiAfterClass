import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  TIMEZONE,
  type ClassConfig,
  type Lesson,
  type ZaloConnectionState,
  type ZaloMode,
  type ZaloSessionStatus,
} from '../../../../shared/src/contracts.js';
import { ApiError, apiFetch, classesApi, lessonsApi } from '../../core/api.js';
import { ConfirmModal } from '../../core/ConfirmModal.js';
import { getDesktopBridge } from '../../core/desktopBridge.js';
import {
  IconAlert,
  IconCheck,
  IconClock,
  IconCopy,
  IconDownload,
  IconFolder,
  IconQr,
  IconRefresh,
  IconSend,
  IconShield,
  IconTrash,
  IconUpload,
  IconZalo,
} from '../../core/Icons.js';
import { excelApi, type ExcelUploadResponse } from '../excel/api.js';

type NavTab = 'today' | 'queue' | 'excel' | 'classes' | 'templates' | 'zalo';

interface ExtendedZaloStatus extends ZaloSessionStatus {
  browserLabel?: string | null;
}

interface TodayFeatureProps {
  onNavigate: (tab: NavTab, options?: { status?: string }) => void;
  onOpenDataManager?: () => void;
  onDataChanged?: (message: string) => void;
  onModeChange?: (mode: ZaloMode) => void;
}

const LAST_EXCEL_PATH_KEY = 'nac_last_excel_path';
const LAST_EXCEL_NAME_KEY = 'nac_last_excel_name';

function formatVnShort(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: TIMEZONE,
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
}

function getZaloBadge(state: ZaloConnectionState, mode: ZaloMode): { label: string; className: string } {
  if (mode === 'dry-run') {
    return { label: 'Chạy thử an toàn (không gửi thật)', className: 'badge badge-primary' };
  }
  if (state === 'connected') {
    return { label: 'Đã kết nối Zalo', className: 'badge badge-success' };
  }
  if (state === 'qr_required') {
    return { label: 'Cần quét mã QR', className: 'badge badge-warning' };
  }
  if (state === 'error') {
    return { label: 'Lỗi kết nối Zalo', className: 'badge today-badge-danger' };
  }
  return { label: 'Chưa kết nối Zalo', className: 'badge badge-muted' };
}

export function TodayFeature({
  onNavigate,
  onOpenDataManager,
  onDataChanged,
  onModeChange,
}: TodayFeatureProps) {
  const desktop = getDesktopBridge();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [classes, setClasses] = useState<ClassConfig[]>([]);
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [zaloStatus, setZaloStatus] = useState<ExtendedZaloStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);

  const [switchingMode, setSwitchingMode] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState<
    | { type: 'real_mode' }
    | { type: 'retry_lesson'; lesson: Lesson }
    | { type: 'clear_done' }
    | { type: 'clear_all_lessons' }
    | null
  >(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [ticking, setTicking] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [lastUpload, setLastUpload] = useState<ExcelUploadResponse | null>(null);
  const [busyLessonId, setBusyLessonId] = useState<number | null>(null);
  const [copiedId, setCopiedId] = useState<number | null>(null);

  const [lastExcelPath, setLastExcelPath] = useState<string>(() => {
    try {
      return localStorage.getItem(LAST_EXCEL_PATH_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [lastExcelName, setLastExcelName] = useState<string>(() => {
    try {
      return localStorage.getItem(LAST_EXCEL_NAME_KEY) ?? '';
    } catch {
      return '';
    }
  });

  const [autoStart, setAutoStart] = useState(false);
  const [appVersion, setAppVersion] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [clsRes, lesRes, zaloRes] = await Promise.all([
        classesApi.list(),
        apiFetch<{ lessons: Lesson[] }>('/api/lessons'),
        apiFetch<{ status: ExtendedZaloStatus }>('/api/zalo/status').catch(() => null),
      ]);
      setClasses(clsRes.classes);
      setLessons(lesRes.lessons);
      if (zaloRes) {
        setZaloStatus(zaloRes.status);
      }
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Không thể tải dữ liệu tổng quan.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (!desktop) return;
    void desktop.getAutoStart().then(setAutoStart).catch(() => {});
    void desktop.getVersion().then(setAppVersion).catch(() => {});
  }, [desktop]);

  const counts = useMemo(() => {
    let scheduled = 0;
    let pendingApproval = 0;
    let sent = 0;
    let completed = 0;
    let attention = 0;
    for (const l of lessons) {
      if (l.status === 'scheduled' || l.status === 'sending') scheduled += 1;
      else if (l.status === 'pending_approval') pendingApproval += 1;
      else if (l.status === 'sent') {
        sent += 1;
        completed += 1;
      } else if (l.status === 'cancelled') {
        completed += 1;
      } else if (l.status === 'overdue' || l.status === 'failed') attention += 1;
    }
    return { scheduled, pendingApproval, sent, completed, attention };
  }, [lessons]);

  const { actionItems, totalActionItems } = useMemo(() => {
    const order: Record<string, number> = {
      pending_approval: 0,
      overdue: 1,
      failed: 2,
      scheduled: 3,
      sending: 4,
    };
    const allActionable = lessons
      .filter((l) => l.status in order)
      .sort(
        (a, b) =>
          (order[a.status] ?? 9) - (order[b.status] ?? 9) ||
          a.scheduled_send_at.localeCompare(b.scheduled_send_at),
      );
    return {
      actionItems: allActionable.slice(0, 6),
      totalActionItems: allActionable.length,
    };
  }, [lessons]);

  async function executeSwitchMode(targetMode: 'dry-run' | 'real') {
    setSwitchingMode(true);
    setBanner(null);
    try {
      const res = await apiFetch<{ mode: ZaloMode; status: ExtendedZaloStatus }>('/api/zalo/mode', {
        method: 'PUT',
        body: JSON.stringify({ mode: targetMode }),
      });
      setZaloStatus(res.status);
      onModeChange?.(res.mode);
      setBanner({
        type: 'success',
        text:
          targetMode === 'real'
            ? 'Đã chuyển sang chế độ Gửi Zalo thật. Hãy kiểm tra kết nối QR trước khi gửi.'
            : 'Đã chuyển về chế độ Chạy thử an toàn (không gửi tin thật vào Zalo).',
      });
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Không thể chuyển chế độ Zalo.',
      });
    } finally {
      setSwitchingMode(false);
    }
  }

  async function handleSwitchMode(targetMode: 'dry-run' | 'real') {
    if (!zaloStatus || zaloStatus.mode === targetMode) return;
    if (targetMode === 'real') {
      setConfirmDialog({ type: 'real_mode' });
      return;
    }
    await executeSwitchMode(targetMode);
  }

  async function handleTickNow() {
    setTicking(true);
    setBanner(null);
    try {
      const res = await apiFetch<{ checked: number; sent: number; pending_approval: number; overdue: number; failed: number }>(
        '/api/scheduler/tick',
        { method: 'POST' },
      );
      setBanner({
        type: 'info',
        text: `Đã kiểm tra lịch gửi: ${res.sent} đã gửi, ${res.pending_approval} chờ duyệt, ${res.overdue} quá hạn, ${res.failed} lỗi.`,
      });
      await loadAll();
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Không thể kiểm tra lịch gửi.',
      });
    } finally {
      setTicking(false);
    }
  }

  async function uploadExcelFile(file: File, rememberedPath?: string) {
    if (!file.name.toLowerCase().endsWith('.xlsx')) {
      setBanner({ type: 'error', text: 'Vui lòng chọn đúng file Excel định dạng .xlsx.' });
      return;
    }
    setUploading(true);
    setBanner(null);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await excelApi.upload(form);
      setLastUpload(res);
      if (rememberedPath) {
        setLastExcelPath(rememberedPath);
        setLastExcelName(file.name);
        try {
          localStorage.setItem(LAST_EXCEL_PATH_KEY, rememberedPath);
          localStorage.setItem(LAST_EXCEL_NAME_KEY, file.name);
        } catch {
          // ignore
        }
      }
      const errNote = res.errors.length > 0 ? `, ${res.errors.length} dòng lỗi (xem tab Nhập Excel để map cột)` : '';
      setBanner({
        type: res.errors.length > 0 ? 'info' : 'success',
        text: `Đã đọc file "${file.name}": thêm mới ${res.inserted}, cập nhật ${res.updated}, bỏ qua đã gửi ${res.skippedSent}${errNote}.`,
      });
      await loadAll();
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Không thể nhập file Excel.',
      });
    } finally {
      setUploading(false);
    }
  }

  async function handlePickExcel() {
    if (desktop) {
      try {
        const picked = await desktop.pickExcelFile();
        if (!picked) return;
        const file = new File([picked.data], picked.name, {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        });
        await uploadExcelFile(file, picked.path);
      } catch (err) {
        setBanner({
          type: 'error',
          text:
            err instanceof Error
              ? `Không thể mở hộp thoại chọn file Excel: ${err.message}`
              : 'Không thể mở hộp thoại chọn file Excel.',
        });
      }
      return;
    }
    fileInputRef.current?.click();
  }

  async function handleReloadLastExcel() {
    if (!desktop || !lastExcelPath) return;
    try {
      const res = await desktop.readExcelFile(lastExcelPath);
      if (!res.ok || !res.data) {
        setBanner({ type: 'error', text: res.error || 'Không đọc lại được file Excel gần nhất.' });
        return;
      }
      const file = new File([res.data], res.name, {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      await uploadExcelFile(file, res.path);
    } catch (err) {
      setBanner({
        type: 'error',
        text:
          err instanceof Error
            ? `Không thể đọc lại file Excel gần nhất: ${err.message}`
            : 'Không thể đọc lại file Excel gần nhất.',
      });
    }
  }

  async function executeLessonAction(lesson: Lesson, action: 'send' | 'approve' | 'postpone' | 'retry') {
    setBusyLessonId(lesson.id);
    setBanner(null);
    try {
      const body = action === 'send' || action === 'retry' ? { confirmOverdue: lesson.status === 'overdue' } : undefined;
      await apiFetch(`/api/lessons/${lesson.id}/${action}`, {
        method: 'POST',
        body: body ? JSON.stringify(body) : undefined,
      });
      setBanner({
        type: 'success',
        text:
          action === 'postpone'
            ? `Đã hoãn buổi học lớp ${lesson.class_name ?? ''}.`
            : `Đã gửi thông báo lớp ${lesson.class_name ?? ''}!`,
      });
      await loadAll();
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Thao tác thất bại.',
      });
    } finally {
      setBusyLessonId(null);
    }
  }

  async function handleLessonAction(lesson: Lesson, action: 'send' | 'approve' | 'postpone' | 'retry') {
    if (action === 'retry' || lesson.status === 'overdue') {
      setConfirmDialog({ type: 'retry_lesson', lesson });
      return;
    }
    await executeLessonAction(lesson, action);
  }

  async function handleConfirmDialogSubmit() {
    if (!confirmDialog) return;
    setConfirmBusy(true);
    try {
      if (confirmDialog.type === 'real_mode') {
        await executeSwitchMode('real');
      } else if (confirmDialog.type === 'retry_lesson') {
        await executeLessonAction(confirmDialog.lesson, 'retry');
      } else if (confirmDialog.type === 'clear_done') {
        const res = await lessonsApi.removeCompleted();
        const msg = `Đã xóa ${res.deletedLessons} buổi học đã hoàn tất / đã hủy.`;
        setBanner({ type: 'success', text: msg });
        onDataChanged?.(msg);
        await loadAll();
      } else if (confirmDialog.type === 'clear_all_lessons') {
        const res = await lessonsApi.removeAll();
        const msg = `Đã xóa toàn bộ ${res.deletedLessons} buổi học trong lịch.`;
        setBanner({ type: 'success', text: msg });
        onDataChanged?.(msg);
        await loadAll();
      }
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Thao tác thất bại.',
      });
    } finally {
      setConfirmBusy(false);
      setConfirmDialog(null);
    }
  }

  async function handleCopy(lesson: Lesson) {
    const textToCopy = lesson.custom_message?.trim() || lesson.rendered_message;
    try {
      await navigator.clipboard.writeText(textToCopy);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = textToCopy;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopiedId(lesson.id);
    setTimeout(() => setCopiedId((prev) => (prev === lesson.id ? null : prev)), 1500);
  }

  async function handleToggleAutoStart(next: boolean) {
    if (!desktop) return;
    try {
      const saved = await desktop.setAutoStart(next);
      setAutoStart(saved);
      setBanner({
        type: 'info',
        text: saved
          ? 'Đã bật tự động khởi động cùng Windows.'
          : 'Đã tắt tự động khởi động cùng Windows.',
      });
    } catch (err) {
      setBanner({
        type: 'error',
        text:
          err instanceof Error
            ? `Không thể cập nhật tự động khởi động: ${err.message}`
            : 'Không thể cập nhật tự động khởi động cùng Windows.',
      });
    }
  }

  async function handleOpenDataFolder() {
    if (!desktop) return;
    try {
      await desktop.openDataFolder();
    } catch (err) {
      setBanner({
        type: 'error',
        text:
          err instanceof Error
            ? `Không thể mở thư mục dữ liệu: ${err.message}`
            : 'Không thể mở thư mục dữ liệu.',
      });
    }
  }

  const badge = zaloStatus
    ? getZaloBadge(zaloStatus.state, zaloStatus.mode)
    : { label: 'Đang kiểm tra...', className: 'badge badge-muted' };

  return (
    <div className="today-page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Tổng quan hôm nay</h1>
          <p className="page-desc">
            Nạp file Excel, kiểm tra lịch gửi và quản lý thông báo Zalo một cách gọn gàng.
          </p>
        </div>
        <div className="today-header-actions">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={ticking}
            onClick={() => void handleTickNow()}
          >
            <IconRefresh width={15} height={15} />
            {ticking ? 'Đang kiểm tra...' : 'Kiểm tra lịch ngay'}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => onNavigate('zalo')}
          >
            <IconQr width={15} height={15} />
            Quét QR / Kết nối Zalo
          </button>
        </div>
      </div>

      {banner && (
        <div
          className={`alert ${banner.type === 'success' ? 'alert-success' : banner.type === 'error' ? 'alert-error' : 'alert-info'}`}
          role={banner.type === 'error' ? 'alert' : 'status'}
        >
          {banner.text}
        </div>
      )}

      {/* First-run 3-step onboarding */}
      {!loading && classes.length === 0 && (
        <section className="card today-onboarding">
          <h2 style={{ margin: '0 0 12px', fontSize: '1.05rem', fontWeight: 700 }}>
            Bắt đầu nhanh trong 3 bước đơn giản
          </h2>
          <div className="today-steps-grid">
            <button type="button" className="today-step-card" onClick={() => onNavigate('classes')}>
              <span className="today-step-num">1</span>
              <strong>Thêm lớp học &amp; tên nhóm Zalo</strong>
              <span>Nhập giống hệt tên nhóm trên Zalo để gửi đúng lớp.</span>
            </button>
            <button type="button" className="today-step-card" onClick={() => void handlePickExcel()}>
              <span className="today-step-num">2</span>
              <strong>Nạp file Excel buổi học</strong>
              <span>Tải file mẫu chuẩn hoặc kéo-thả file .xlsx đang dùng.</span>
            </button>
            <button type="button" className="today-step-card" onClick={() => onNavigate('zalo')}>
              <span className="today-step-num">3</span>
              <strong>Quét QR Zalo &amp; gửi thử</strong>
              <span>Thử trước với chế độ Chạy thử an toàn hoặc nhóm Test riêng.</span>
            </button>
          </div>
        </section>
      )}

      {/* Calm 2-column layout */}
      <div className="today-layout">
        <div className="today-col-main">
          {/* Drag-and-drop 1-click Excel import */}
          <section
            className={`card today-dropzone${dragging ? ' dragging' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              const dropped = e.dataTransfer.files?.[0];
              if (dropped) {
                void uploadExcelFile(dropped);
              }
            }}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx"
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) void uploadExcelFile(f);
              }}
            />
            <div className="today-dropzone-head" style={{ marginBottom: 14 }}>
              <div className="today-dropzone-icon">
                <IconUpload width={22} height={22} />
              </div>
              <div>
                <h2 style={{ margin: '0 0 4px', fontSize: '1.05rem', fontWeight: 700 }}>
                  Nạp nhanh file Excel (.xlsx)
                </h2>
                <p style={{ margin: 0, fontSize: '0.88rem', color: 'var(--text-muted)' }}>
                  Kéo-thả file vào khung này hoặc bấm chọn file. Cần chọn cột riêng? Mở mục{' '}
                  <button type="button" className="today-link-btn" onClick={() => onNavigate('excel')}>
                    Nhập Excel
                  </button>
                  .
                </p>
              </div>
            </div>
            <div className="today-dropzone-actions">
              <button
                type="button"
                className="btn btn-primary"
                disabled={uploading}
                onClick={() => void handlePickExcel()}
              >
                <IconUpload width={16} height={16} />
                {uploading ? 'Đang đọc file...' : 'Chọn file Excel (.xlsx)'}
              </button>
              {desktop && lastExcelPath && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={uploading}
                  title={lastExcelPath}
                  onClick={() => void handleReloadLastExcel()}
                >
                  Đọc lại: {lastExcelName || 'file gần nhất'}
                </button>
              )}
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void excelApi.downloadTemplate()}
              >
                <IconDownload width={15} height={15} />
                Tải file mẫu
              </button>
            </div>
            {lastUpload && (
              <div className="today-upload-summary" role="status" data-testid="today-upload-summary">
                Kết quả gần nhất: <strong>+{lastUpload.inserted}</strong> mới · <strong>{lastUpload.updated}</strong> cập nhật ·{' '}
                <strong>{lastUpload.skippedSent}</strong> bỏ qua (đã gửi) ·{' '}
                <strong style={{ color: lastUpload.errors.length > 0 ? 'var(--danger)' : 'inherit' }}>
                  {lastUpload.errors.length}
                </strong>{' '}
                lỗi.
              </div>
            )}
          </section>

          {/* Actionable lessons */}
          <section className="card">
            <div className="today-section-head">
              <h2 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700 }}>Việc cần xử lý hôm nay</h2>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => onNavigate('queue')}>
                Xem tất cả →
              </button>
            </div>

            {loading ? (
              <p className="empty-state">Đang tải dữ liệu...</p>
            ) : actionItems.length === 0 ? (
              <p className="empty-state">Hiện không có buổi học nào đang chờ gửi. Mọi thứ đã gọn gàng!</p>
            ) : (
              <div className="today-lesson-list">
                {actionItems.map((lesson) => {
                  const busy = busyLessonId === lesson.id;
                  const isCustomMessage = Boolean(lesson.custom_message?.trim());
                  const displayMessage = lesson.custom_message?.trim() || lesson.rendered_message;
                  return (
                    <article key={lesson.id} className="today-lesson-item" style={{ background: 'var(--surface)' }}>
                      <div className="today-lesson-top">
                        <div className="today-lesson-meta">
                          <strong>Lớp {lesson.class_name ?? lesson.class_id}</strong>
                          <span className="today-meta-text">→ {lesson.zalo_group_name}</span>
                          <span className="today-meta-text">• Hẹn gửi: {formatVnShort(lesson.scheduled_send_at)}</span>
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                          {isCustomMessage && (
                            <span className="badge badge-primary" title="Tin nhắn đã được chỉnh sửa thủ công">
                              Đã sửa tay
                            </span>
                          )}
                          <span
                            className={`badge ${
                              lesson.status === 'pending_approval'
                                ? 'badge-warning'
                                : lesson.status === 'overdue' || lesson.status === 'failed'
                                  ? 'today-badge-danger'
                                  : 'badge-primary'
                            }`}
                          >
                            {lesson.status === 'pending_approval'
                              ? 'Chờ duyệt'
                              : lesson.status === 'overdue'
                                ? 'Quá hạn'
                                : lesson.status === 'failed'
                                  ? 'Gửi lỗi'
                                  : lesson.status === 'sending'
                                    ? 'Đang gửi...'
                                    : 'Chờ gửi'}
                          </span>
                        </div>
                      </div>
                      <div className="today-lesson-preview zalo-bubble-preview">{displayMessage}</div>
                      <div className="today-lesson-actions">
                        {lesson.status === 'pending_approval' && (
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={busy}
                            onClick={() => void handleLessonAction(lesson, 'approve')}
                          >
                            <IconSend width={14} height={14} />
                            Duyệt &amp; Gửi ngay
                          </button>
                        )}
                        {lesson.status === 'scheduled' && (
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={busy}
                            onClick={() => void handleLessonAction(lesson, 'send')}
                          >
                            <IconSend width={14} height={14} />
                            Gửi ngay
                          </button>
                        )}
                        {(lesson.status === 'overdue' || lesson.status === 'failed') && (
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={busy}
                            onClick={() => void handleLessonAction(lesson, 'retry')}
                          >
                            <IconRefresh width={14} height={14} />
                            Gửi lại
                          </button>
                        )}
                        {lesson.status !== 'sending' && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            disabled={busy}
                            onClick={() => void handleLessonAction(lesson, 'postpone')}
                          >
                            Hoãn
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => void handleCopy(lesson)}
                        >
                          <IconCopy width={14} height={14} />
                          {copiedId === lesson.id ? 'Đã copy!' : 'Copy tin'}
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
            {!loading && totalActionItems > 6 && (
              <div className="today-more-hint" data-testid="today-more-actions-hint">
                <span>
                  Hiển thị 6 / {totalActionItems} buổi cần xử lý.
                </span>{' '}
                <button
                  type="button"
                  className="today-link-btn"
                  onClick={() => onNavigate('queue')}
                >
                  Xem tất cả trong Hàng đợi
                </button>
              </div>
            )}
          </section>
        </div>

        <aside className="today-col-side">
          {/* Status + 1-click mode toggle */}
          <section className="card today-status-card-stacked" data-testid="today-status-card">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: '0.96rem' }}>
                <IconZalo width={17} height={17} />
                Chế độ gửi Zalo
              </span>
              {appVersion && (
                <span className="today-meta-text">v{appVersion}</span>
              )}
            </div>

            <div>
              <span className={badge.className} data-testid="today-zalo-badge">{badge.label}</span>
            </div>

            <div className="today-mode-switch today-mode-switch-full" role="group" aria-label="Chế độ gửi Zalo">
              <button
                type="button"
                className={`today-mode-btn${zaloStatus?.mode !== 'real' ? ' active-safe' : ''}`}
                disabled={switchingMode || zaloStatus?.mode === 'dry-run'}
                onClick={() => void handleSwitchMode('dry-run')}
              >
                Chạy thử an toàn
              </button>
              <button
                type="button"
                className={`today-mode-btn${zaloStatus?.mode === 'real' ? ' active-real' : ''}`}
                disabled={switchingMode || zaloStatus?.mode === 'real'}
                onClick={() => void handleSwitchMode('real')}
              >
                Gửi Zalo thật
              </button>
            </div>

            {zaloStatus?.browserLabel && (
              <span className="today-meta-text" style={{ fontSize: '0.8rem' }}>
                Trình duyệt tự động: <strong>{zaloStatus.browserLabel}</strong>
              </span>
            )}
          </section>

          {/* Summary counters (clickable 2x2 tiles) */}
          <section className="today-stats-2x2" aria-label="Thống kê nhanh">
            <button
              type="button"
              className="card today-stat today-stat-btn"
              onClick={() => onNavigate('queue', { status: 'scheduled' })}
            >
              <div className="today-stat-top">
                <span className="today-stat-label">Chờ gửi tự động</span>
                <span className="today-stat-icon is-primary"><IconClock width={16} height={16} /></span>
              </div>
              <strong className="today-stat-value" style={{ color: 'var(--primary)' }}>{counts.scheduled}</strong>
            </button>
            <button
              type="button"
              className="card today-stat today-stat-btn"
              onClick={() => onNavigate('queue', { status: 'pending_approval' })}
            >
              <div className="today-stat-top">
                <span className="today-stat-label">Chờ bạn duyệt</span>
                <span className="today-stat-icon is-warning"><IconShield width={16} height={16} /></span>
              </div>
              <strong className="today-stat-value" style={{ color: 'var(--warning)' }}>{counts.pendingApproval}</strong>
            </button>
            <button
              type="button"
              className="card today-stat today-stat-btn"
              onClick={() => onNavigate('queue', { status: 'sent' })}
            >
              <div className="today-stat-top">
                <span className="today-stat-label">Đã gửi thành công</span>
                <span className="today-stat-icon is-success"><IconCheck width={16} height={16} /></span>
              </div>
              <strong className="today-stat-value" style={{ color: 'var(--success)' }}>{counts.sent}</strong>
            </button>
            <button
              type="button"
              className="card today-stat today-stat-btn"
              onClick={() => onNavigate('queue', { status: 'attention' })}
            >
              <div className="today-stat-top">
                <span className="today-stat-label">Quá hạn / Cần xem</span>
                <span className="today-stat-icon is-danger"><IconAlert width={16} height={16} /></span>
              </div>
              <strong className="today-stat-value" style={{ color: counts.attention > 0 ? 'var(--danger)' : 'var(--text-muted)' }}>
                {counts.attention}
              </strong>
            </button>
          </section>

          {/* Quick data cleanup controls */}
          <section className="card-soft today-cleanup-vertical" data-testid="today-cleanup-card">
            <div>
              <strong style={{ fontSize: '0.94rem', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <IconTrash width={15} height={15} />
                Quản lý dữ liệu nhanh
              </strong>
              <p style={{ margin: '3px 0 0', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                Luôn hỏi xác nhận trước khi xóa.
              </p>
            </div>
            <div className="today-cleanup-actions">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={counts.completed === 0 || confirmBusy}
                onClick={() => setConfirmDialog({ type: 'clear_done' })}
              >
                Xóa buổi đã xong ({counts.completed})
              </button>
              <button
                type="button"
                className="btn btn-danger btn-sm"
                disabled={lessons.length === 0 || confirmBusy}
                onClick={() => setConfirmDialog({ type: 'clear_all_lessons' })}
              >
                Xóa toàn bộ lịch
              </button>
              {onOpenDataManager && (
                <button
                  type="button"
                  className="btn btn-danger-solid btn-sm"
                  onClick={onOpenDataManager}
                >
                  Reset app về như mới
                </button>
              )}
            </div>
          </section>

          {/* Desktop utilities */}
          {desktop && (
            <section className="card today-desktop-bar" data-testid="today-desktop-bar">
              <label className="today-autostart-label" style={{ fontSize: '0.86rem' }}>
                <input
                  type="checkbox"
                  checked={autoStart}
                  onChange={(e) => void handleToggleAutoStart(e.target.checked)}
                />
                <span>Khởi động cùng Windows (chạy ngầm ở khay hệ thống)</span>
              </label>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void handleOpenDataFolder()}
              >
                <IconFolder width={15} height={15} />
                Mở thư mục dữ liệu
              </button>
            </section>
          )}
        </aside>
      </div>

      <ConfirmModal
        open={Boolean(confirmDialog)}
        title={
          confirmDialog?.type === 'real_mode'
            ? 'Chuyển sang Gửi Zalo thật?'
            : confirmDialog?.type === 'retry_lesson'
              ? 'Gửi lại buổi học này?'
              : confirmDialog?.type === 'clear_done'
                ? 'Xóa các buổi đã xong?'
                : 'Xóa toàn bộ lịch học?'
        }
        description={
          confirmDialog?.type === 'real_mode' ? (
            <p style={{ margin: 0 }}>
              Khi bật chế độ này, các buổi đến hạn sẽ gửi thật vào đúng nhóm Zalo đã cấu hình. Bạn nên quét QR và gửi thử nhóm Test trước khi bật tự gửi.
            </p>
          ) : confirmDialog?.type === 'retry_lesson' ? (
            <p style={{ margin: 0 }}>
              Buổi học lớp <strong>{confirmDialog.lesson.class_name ?? ''}</strong> ngày{' '}
              <strong>{confirmDialog.lesson.lesson_date}</strong> đã quá hạn hoặc lỗi. Gửi lại ngay?
            </p>
          ) : confirmDialog?.type === 'clear_done' ? (
            <p style={{ margin: 0 }}>
              Xóa <strong>{counts.completed}</strong> buổi học ở trạng thái Đã gửi / Đã hủy?
            </p>
          ) : (
            <p style={{ margin: 0 }}>
              Toàn bộ <strong>{lessons.length}</strong> buổi học trong hàng đợi sẽ bị xóa vĩnh viễn. Danh sách lớp vẫn giữ nguyên.
            </p>
          )
        }
        confirmLabel={
          confirmDialog?.type === 'real_mode'
            ? 'Bật Zalo thật'
            : confirmDialog?.type === 'retry_lesson'
              ? 'Gửi lại ngay'
              : 'Xác nhận xóa'
        }
        danger={confirmDialog?.type !== 'real_mode' && confirmDialog?.type !== 'retry_lesson'}
        busy={confirmBusy}
        onCancel={() => setConfirmDialog(null)}
        onConfirm={() => void handleConfirmDialogSubmit()}
      />
    </div>
  );
}
