import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  LESSON_STATUSES,
  TIMEZONE,
  type ClassConfig,
  type Lesson,
  type LessonStatus,
} from '../../../../shared/src/contracts.js';
import { ApiError, apiFetch, classesApi } from '../../core/api.js';

interface SendLessonResponse {
  lesson: Lesson;
}

interface SchedulerStatus {
  running: boolean;
  tick_in_progress: boolean;
  intervalMs: number;
  lastTickAt: string | null;
  overdueThresholdMinutes: number;
  timezone: string;
  currentTime: string;
  currentTimeLocal: string;
}

interface SchedulerTickResponse {
  checked: number;
  sent: number;
  pending_approval: number;
  overdue: number;
  failed: number;
  skipped: boolean;
  skip_reason?: string;
  scheduler: SchedulerStatus;
}

const STATUS_META: Record<LessonStatus, { label: string; className: string; style?: React.CSSProperties }> = {
  scheduled: { label: 'Chờ gửi', className: 'badge badge-primary' },
  pending_approval: { label: 'Chờ duyệt', className: 'badge badge-warning' },
  postponed: { label: 'Đã hoãn', className: 'badge badge-muted' },
  cancelled: { label: 'Đã hủy', className: 'badge badge-muted' },
  sending: { label: 'Đang gửi...', className: 'badge badge-warning' },
  sent: { label: 'Đã gửi', className: 'badge badge-success' },
  failed: {
    label: 'Gửi lỗi',
    className: 'badge',
    style: { background: 'var(--danger-soft)', color: 'var(--danger)' },
  },
  overdue: {
    label: 'Quá hạn',
    className: 'badge',
    style: { background: 'var(--danger-soft)', color: 'var(--danger)' },
  },
};

function formatVietnamTime(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: TIMEZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date);
}

function isoToVietnamDatetimeLocal(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  const hh = map.hour === '24' ? '00' : map.hour;
  return `${map.year}-${map.month}-${map.day}T${hh}:${map.minute}`;
}

async function copyTextSafe(text: string): Promise<boolean> {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below for HTTP local origins
    }
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

interface EditDraft {
  id: number;
  topic: string;
  homework: string;
  notes: string;
  end_time: string;
  scheduled_send_at_local: string;
  custom_message: string;
}

type ConfirmAction =
  | { id: number; type: 'retry_overdue' | 'retry_failed' | 'cancel' }
  | null;

export function QueueFeature() {
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [classes, setClasses] = useState<ClassConfig[]>([]);
  const [scheduler, setScheduler] = useState<SchedulerStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [ticking, setTicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<number | null>(null);

  const [classFilter, setClassFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');

  const [editDraft, setEditDraft] = useState<EditDraft | null>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [lessonsData, classesData, schedulerData] = await Promise.all([
        apiFetch<{ lessons: Lesson[] }>('/api/lessons'),
        classesApi.list().catch(() => ({ classes: [] as ClassConfig[] })),
        apiFetch<SchedulerStatus>('/api/scheduler/status').catch(() => null),
      ]);
      setLessons(lessonsData.lessons);
      setClasses(classesData.classes);
      if (schedulerData) setScheduler(schedulerData);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Không thể tải danh sách buổi học.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  function replaceLesson(updated: Lesson) {
    setLessons((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
  }

  async function refreshLessonsQuietly() {
    try {
      const refreshed = await apiFetch<{ lessons: Lesson[] }>('/api/lessons');
      setLessons(refreshed.lessons);
    } catch {
      // Ignore secondary refresh errors
    }
  }

  async function handleRunTick() {
    setTicking(true);
    setError(null);
    setSuccess(null);
    try {
      const result = await apiFetch<SchedulerTickResponse>('/api/scheduler/tick', {
        method: 'POST',
      });
      setScheduler(result.scheduler);
      await refreshLessonsQuietly();
      if (result.skipped) {
        setSuccess('Lượt kiểm tra lịch trước vẫn đang chạy, đã bỏ qua lượt trùng.');
      } else {
        setSuccess(
          `Đã kiểm tra ${result.checked} buổi đến hạn: ${result.sent} đã gửi, ${result.pending_approval} chờ duyệt, ${result.overdue} quá hạn, ${result.failed} lỗi.`,
        );
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Không thể chạy kiểm tra lịch tự động.');
    } finally {
      setTicking(false);
    }
  }

  async function handleSendAction(
    lesson: Lesson,
    endpoint: 'send' | 'approve' | 'retry',
    body?: Record<string, unknown>,
  ) {
    if (busyId !== null || lesson.status === 'sent' || lesson.status === 'sending') {
      return;
    }

    setBusyId(lesson.id);
    setConfirmAction(null);
    setError(null);
    setSuccess(null);

    try {
      const data = await apiFetch<SendLessonResponse>(`/api/lessons/${lesson.id}/${endpoint}`, {
        method: 'POST',
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      replaceLesson(data.lesson);
      const label =
        endpoint === 'approve'
          ? 'Đã duyệt và gửi'
          : endpoint === 'retry'
            ? 'Đã gửi lại'
            : 'Đã gửi';
      setSuccess(
        `${label} thông báo lớp "${data.lesson.class_name ?? lesson.class_id}" vào nhóm "${data.lesson.zalo_group_name ?? ''}".`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gửi tin nhắn thất bại.');
      await refreshLessonsQuietly();
    } finally {
      setBusyId(null);
    }
  }

  async function handleStatusAction(lesson: Lesson, endpoint: 'postpone' | 'resume' | 'cancel') {
    if (busyId !== null) return;
    setBusyId(lesson.id);
    setConfirmAction(null);
    setError(null);
    setSuccess(null);
    try {
      const data = await apiFetch<{ lesson: Lesson }>(`/api/lessons/${lesson.id}/${endpoint}`, {
        method: 'POST',
      });
      replaceLesson(data.lesson);
      const actionMsg =
        endpoint === 'postpone'
          ? 'Đã hoãn gửi tự động'
          : endpoint === 'resume'
            ? 'Đã khôi phục lịch gửi'
            : 'Đã hủy thông báo';
      setSuccess(`${actionMsg} buổi học lớp "${data.lesson.class_name ?? lesson.class_id}" (${data.lesson.lesson_date}).`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Không thể cập nhật trạng thái buổi học.');
      await refreshLessonsQuietly();
    } finally {
      setBusyId(null);
    }
  }

  function openEdit(lesson: Lesson) {
    setConfirmAction(null);
    setError(null);
    setSuccess(null);
    setEditDraft({
      id: lesson.id,
      topic: lesson.topic,
      homework: lesson.homework,
      notes: lesson.notes,
      end_time: lesson.end_time,
      scheduled_send_at_local: isoToVietnamDatetimeLocal(lesson.scheduled_send_at),
      custom_message: lesson.custom_message ?? '',
    });
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editDraft) return;
    setSavingEdit(true);
    setError(null);
    setSuccess(null);
    try {
      const payload: Record<string, unknown> = {
        topic: editDraft.topic,
        homework: editDraft.homework,
        notes: editDraft.notes,
        end_time: editDraft.end_time,
        custom_message: editDraft.custom_message.trim() ? editDraft.custom_message : null,
      };
      if (editDraft.scheduled_send_at_local) {
        payload.scheduled_send_at = editDraft.scheduled_send_at_local;
      }
      const data = await apiFetch<{ lesson: Lesson }>(`/api/lessons/${editDraft.id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      replaceLesson(data.lesson);
      setEditDraft(null);
      setSuccess(`Đã lưu thay đổi cho buổi học lớp "${data.lesson.class_name ?? data.lesson.class_id}".`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Không thể lưu thay đổi buổi học.');
    } finally {
      setSavingEdit(false);
    }
  }

  async function handleCopy(lesson: Lesson) {
    const text =
      lesson.custom_message && lesson.custom_message.trim()
        ? lesson.custom_message
        : lesson.rendered_message;
    const ok = await copyTextSafe(text);
    if (ok) {
      setCopiedId(lesson.id);
      setTimeout(() => {
        setCopiedId((prev) => (prev === lesson.id ? null : prev));
      }, 2000);
    } else {
      setError('Không thể tự động sao chép. Bạn hãy chọn và copy nội dung thủ công.');
    }
  }

  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = { all: lessons.length };
    for (const s of LESSON_STATUSES) counts[s] = 0;
    for (const l of lessons) {
      if (classFilter !== 'all' && String(l.class_id) !== classFilter) continue;
      counts[l.status] = (counts[l.status] ?? 0) + 1;
    }
    if (classFilter !== 'all') {
      counts.all = lessons.filter((l) => String(l.class_id) === classFilter).length;
    }
    return counts;
  }, [lessons, classFilter]);

  const filteredLessons = useMemo(() => {
    return lessons.filter((l) => {
      if (classFilter !== 'all' && String(l.class_id) !== classFilter) return false;
      if (statusFilter !== 'all' && l.status !== statusFilter) return false;
      return true;
    });
  }, [lessons, classFilter, statusFilter]);

  return (
    <section>
      <div className="page-header">
        <div>
          <h2 className="page-title">Hàng đợi thông báo buổi học</h2>
          <p className="page-desc">
            Sửa nội dung, hoãn/hủy, duyệt gửi, gửi ngay hoặc sao chép tin nhắn dự phòng. Lịch chạy theo giờ VN ({TIMEZONE}).
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            className="btn btn-secondary"
            type="button"
            data-testid="scheduler-tick-button"
            onClick={() => void handleRunTick()}
            disabled={ticking || loading}
          >
            {ticking ? 'Đang kiểm tra...' : 'Kiểm tra lịch ngay'}
          </button>
          <button
            className="btn btn-secondary"
            type="button"
            onClick={() => void loadAll()}
            disabled={loading}
          >
            {loading ? 'Đang tải...' : 'Làm mới'}
          </button>
        </div>
      </div>

      {scheduler && (
        <div
          className="card mb-16"
          data-testid="scheduler-status-bar"
          style={{
            padding: '12px 16px',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            background: 'var(--surface-muted)',
          }}
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, fontSize: '0.88rem' }}>
            <span className={scheduler.running ? 'badge badge-success' : 'badge badge-muted'}>
              {scheduler.running ? 'Lịch tự động: Đang bật' : 'Lịch tự động: Tắt (chỉ thủ công)'}
            </span>
            <span>Ngưỡng quá hạn: <strong>{scheduler.overdueThresholdMinutes} phút</strong></span>
            <span style={{ color: 'var(--text-muted)' }}>
              Giờ VN: {scheduler.currentTimeLocal}
            </span>
          </div>
          <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
            Lần quét cuối: {scheduler.lastTickAt ? formatVietnamTime(scheduler.lastTickAt) : 'Chưa chạy'}
          </span>
        </div>
      )}

      <div
        className="card mb-16"
        style={{
          padding: '14px 16px',
          display: 'flex',
          flexWrap: 'wrap',
          gap: 12,
          alignItems: 'flex-end',
        }}
      >
        <div className="form-field" style={{ minWidth: 'min(180px, 100%)', flex: '1 1 180px' }}>
          <label htmlFor="queue-filter-class">Lọc theo lớp</label>
          <select
            id="queue-filter-class"
            className="input"
            value={classFilter}
            onChange={(e) => setClassFilter(e.target.value)}
          >
            <option value="all">Tất cả lớp</option>
            {classes.map((c) => (
              <option key={c.id} value={String(c.id)}>
                {c.name}
              </option>
            ))}
          </select>
        </div>

        <div className="form-field" style={{ minWidth: 'min(200px, 100%)', flex: '1 1 200px' }}>
          <label htmlFor="queue-filter-status">Lọc theo trạng thái</label>
          <select
            id="queue-filter-status"
            className="input"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="all">Tất cả trạng thái ({statusCounts.all})</option>
            {LESSON_STATUSES.map((st) => (
              <option key={st} value={st}>
                {STATUS_META[st].label} ({statusCounts[st] ?? 0})
              </option>
            ))}
          </select>
        </div>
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

      {loading ? (
        <div className="card">
          <div className="empty-state">Đang tải danh sách buổi học...</div>
        </div>
      ) : filteredLessons.length === 0 ? (
        <div className="card">
          <div className="empty-state">
            {lessons.length === 0 ? (
              <>
                Chưa có buổi học nào trong hàng đợi. Hãy vào mục <strong>&ldquo;Nhập Excel&rdquo;</strong> để tải file buổi học.
              </>
            ) : (
              'Không có buổi học nào khớp bộ lọc hiện tại.'
            )}
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {filteredLessons.map((lesson) => {
            const st = STATUS_META[lesson.status] ?? {
              label: lesson.status,
              className: 'badge badge-muted',
            };
            const isBusyThis = busyId === lesson.id || lesson.status === 'sending';
            const isAnyBusy = busyId !== null;
            const isSent = lesson.status === 'sent';
            const isCancelled = lesson.status === 'cancelled';
            const isEditing = editDraft?.id === lesson.id;
            const previewText =
              lesson.custom_message && lesson.custom_message.trim()
                ? lesson.custom_message
                : lesson.rendered_message;

            const showConfirmHere = confirmAction?.id === lesson.id ? confirmAction : null;

            return (
              <article
                key={lesson.id}
                className="card"
                data-testid={`lesson-card-${lesson.id}`}
                data-lesson-date={lesson.lesson_date}
                data-lesson-status={lesson.status}
              >
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                    marginBottom: 12,
                  }}
                >
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                    <strong style={{ fontSize: '1.05rem' }}>
                      Lớp {lesson.class_name ?? lesson.class_id}
                    </strong>
                    <span className="mono-tag">{lesson.zalo_group_name ?? '—'}</span>
                    <span style={{ color: 'var(--text-muted)', fontSize: '0.88rem' }}>
                      {lesson.lesson_date} • Ca {lesson.slot_index} • Kết thúc {lesson.end_time}
                    </span>
                    <span
                      className={st.className}
                      style={st.style}
                      data-testid={`lesson-status-${lesson.id}`}
                    >
                      {st.label}
                    </span>
                    {lesson.custom_message && (
                      <span className="badge badge-primary" title="Tin nhắn đã được chỉnh sửa thủ công">
                        Đã sửa tay
                      </span>
                    )}
                  </div>

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                    {lesson.status === 'pending_approval' && (
                      <button
                        className="btn btn-primary btn-sm"
                        type="button"
                        data-testid={`approve-lesson-${lesson.id}`}
                        disabled={isAnyBusy}
                        onClick={() => void handleSendAction(lesson, 'approve')}
                      >
                        {isBusyThis ? 'Đang gửi...' : 'Duyệt gửi'}
                      </button>
                    )}

                    {(lesson.status === 'scheduled' || isSent || lesson.status === 'sending') && (
                      <button
                        className="btn btn-primary btn-sm"
                        type="button"
                        data-testid={`send-lesson-${lesson.id}`}
                        disabled={isSent || isBusyThis || isAnyBusy}
                        onClick={() => void handleSendAction(lesson, 'send')}
                      >
                        {isSent ? 'Đã gửi' : isBusyThis ? 'Đang gửi...' : 'Gửi ngay'}
                      </button>
                    )}

                    {(lesson.status === 'failed' || lesson.status === 'overdue') && (
                      <button
                        className="btn btn-primary btn-sm"
                        type="button"
                        data-testid={`retry-lesson-${lesson.id}`}
                        disabled={isAnyBusy}
                        onClick={() =>
                          setConfirmAction({
                            id: lesson.id,
                            type: lesson.status === 'overdue' ? 'retry_overdue' : 'retry_failed',
                          })
                        }
                      >
                        Gửi lại
                      </button>
                    )}

                    {(lesson.status === 'postponed' || lesson.status === 'cancelled') && (
                      <button
                        className="btn btn-secondary btn-sm"
                        type="button"
                        data-testid={`resume-lesson-${lesson.id}`}
                        disabled={isAnyBusy}
                        onClick={() => void handleStatusAction(lesson, 'resume')}
                      >
                        Khôi phục lịch
                      </button>
                    )}

                    {(lesson.status === 'scheduled' ||
                      lesson.status === 'pending_approval' ||
                      lesson.status === 'overdue' ||
                      lesson.status === 'failed') && (
                      <button
                        className="btn btn-secondary btn-sm"
                        type="button"
                        data-testid={`postpone-lesson-${lesson.id}`}
                        disabled={isAnyBusy}
                        onClick={() => void handleStatusAction(lesson, 'postpone')}
                      >
                        Hoãn
                      </button>
                    )}

                    {!isSent && !isBusyThis && (
                      <button
                        className="btn btn-secondary btn-sm"
                        type="button"
                        data-testid={`edit-lesson-${lesson.id}`}
                        disabled={isAnyBusy}
                        onClick={() => (isEditing ? setEditDraft(null) : openEdit(lesson))}
                      >
                        {isEditing ? 'Đóng sửa' : 'Sửa'}
                      </button>
                    )}

                    {!isSent && !isCancelled && !isBusyThis && (
                      <button
                        className="btn btn-danger btn-sm"
                        type="button"
                        data-testid={`cancel-lesson-${lesson.id}`}
                        disabled={isAnyBusy}
                        onClick={() => setConfirmAction({ id: lesson.id, type: 'cancel' })}
                      >
                        Hủy
                      </button>
                    )}

                    <button
                      className="btn btn-secondary btn-sm"
                      type="button"
                      data-testid={`copy-lesson-${lesson.id}`}
                      onClick={() => void handleCopy(lesson)}
                    >
                      {copiedId === lesson.id ? 'Đã copy!' : 'Copy tin'}
                    </button>
                  </div>
                </div>

                {showConfirmHere && (
                  <div
                    className="alert alert-error"
                    role="region"
                    aria-label="Xác nhận thao tác"
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                    }}
                  >
                    <span>
                      {showConfirmHere.type === 'retry_overdue' &&
                        'Buổi học này đã quá hạn ngưỡng tự động. Bạn có chắc muốn gửi lại vào nhóm Zalo ngay bây giờ?'}
                      {showConfirmHere.type === 'retry_failed' &&
                        'Bạn có chắc muốn thử gửi lại thông báo này vào nhóm Zalo?'}
                      {showConfirmHere.type === 'cancel' &&
                        'Bạn có chắc muốn hủy thông báo buổi học này? Hệ thống sẽ không tự gửi nữa.'}
                    </span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        className="btn btn-secondary btn-sm"
                        type="button"
                        onClick={() => setConfirmAction(null)}
                      >
                        Không
                      </button>
                      {showConfirmHere.type === 'cancel' ? (
                        <button
                          className="btn btn-danger btn-sm"
                          type="button"
                          data-testid={`confirm-cancel-${lesson.id}`}
                          onClick={() => void handleStatusAction(lesson, 'cancel')}
                        >
                          Xác nhận hủy
                        </button>
                      ) : (
                        <button
                          className="btn btn-primary btn-sm"
                          type="button"
                          data-testid={`confirm-retry-${lesson.id}`}
                          onClick={() =>
                            void handleSendAction(lesson, 'retry', { confirmOverdue: true })
                          }
                        >
                          Xác nhận gửi lại
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {isEditing && editDraft ? (
                  <form
                    onSubmit={(e) => void handleSaveEdit(e)}
                    data-testid={`edit-form-${lesson.id}`}
                    style={{
                      background: 'var(--surface-muted)',
                      border: '1px solid var(--border)',
                      borderRadius: 'var(--radius-sm)',
                      padding: 14,
                    }}
                  >
                    <div className="form-grid">
                      <div className="form-field">
                        <label htmlFor={`edit-topic-${lesson.id}`}>Nội dung buổi học</label>
                        <input
                          id={`edit-topic-${lesson.id}`}
                          className="input"
                          type="text"
                          required
                          value={editDraft.topic}
                          onChange={(e) =>
                            setEditDraft((prev) => (prev ? { ...prev, topic: e.target.value } : prev))
                          }
                        />
                      </div>
                      <div className="form-field">
                        <label htmlFor={`edit-end-time-${lesson.id}`}>Giờ kết thúc (HH:mm)</label>
                        <input
                          id={`edit-end-time-${lesson.id}`}
                          className="input"
                          type="time"
                          required
                          value={editDraft.end_time}
                          onChange={(e) =>
                            setEditDraft((prev) => (prev ? { ...prev, end_time: e.target.value } : prev))
                          }
                        />
                      </div>
                      <div className="form-field">
                        <label htmlFor={`edit-homework-${lesson.id}`}>Bài tập về nhà</label>
                        <input
                          id={`edit-homework-${lesson.id}`}
                          className="input"
                          type="text"
                          placeholder="Để trống để tự ẩn mục này"
                          value={editDraft.homework}
                          onChange={(e) =>
                            setEditDraft((prev) => (prev ? { ...prev, homework: e.target.value } : prev))
                          }
                        />
                      </div>
                      <div className="form-field">
                        <label htmlFor={`edit-notes-${lesson.id}`}>Lời dặn</label>
                        <input
                          id={`edit-notes-${lesson.id}`}
                          className="input"
                          type="text"
                          placeholder="Để trống để tự ẩn mục này"
                          value={editDraft.notes}
                          onChange={(e) =>
                            setEditDraft((prev) => (prev ? { ...prev, notes: e.target.value } : prev))
                          }
                        />
                      </div>
                      <div className="form-field" style={{ gridColumn: '1 / -1' }}>
                        <label htmlFor={`edit-send-at-${lesson.id}`}>
                          Giờ gửi dự kiến (giờ Việt Nam UTC+7)
                        </label>
                        <input
                          id={`edit-send-at-${lesson.id}`}
                          className="input"
                          type="datetime-local"
                          value={editDraft.scheduled_send_at_local}
                          onChange={(e) =>
                            setEditDraft((prev) =>
                              prev ? { ...prev, scheduled_send_at_local: e.target.value } : prev,
                            )
                          }
                        />
                      </div>
                      <div className="form-field" style={{ gridColumn: '1 / -1' }}>
                        <label htmlFor={`edit-custom-msg-${lesson.id}`}>
                          Tin nhắn tùy chỉnh (tùy chọn)
                        </label>
                        <textarea
                          id={`edit-custom-msg-${lesson.id}`}
                          className="input"
                          rows={4}
                          placeholder="Để trống nếu muốn hệ thống tự soạn theo Template của lớp..."
                          value={editDraft.custom_message}
                          onChange={(e) =>
                            setEditDraft((prev) =>
                              prev ? { ...prev, custom_message: e.target.value } : prev,
                            )
                          }
                        />
                        <span className="form-hint">
                          Khi để trống ô này và lưu, hệ thống tự tạo lại tin nhắn từ Nội dung / Bài tập / Lời dặn theo Template đang áp dụng.
                        </span>
                      </div>
                    </div>

                    <div className="form-actions">
                      <button
                        className="btn btn-secondary btn-sm"
                        type="button"
                        onClick={() => setEditDraft(null)}
                        disabled={savingEdit}
                      >
                        Hủy bỏ
                      </button>
                      <button
                        className="btn btn-primary btn-sm"
                        type="submit"
                        data-testid={`save-edit-${lesson.id}`}
                        disabled={savingEdit}
                      >
                        {savingEdit ? 'Đang lưu...' : 'Lưu thay đổi'}
                      </button>
                    </div>
                  </form>
                ) : (
                  <div
                    data-testid={`lesson-preview-${lesson.id}`}
                    style={{
                      whiteSpace: 'pre-wrap',
                      background: 'var(--surface-muted)',
                      border: '1px solid var(--border)',
                      borderRadius: 'var(--radius-sm)',
                      padding: '12px 14px',
                      fontSize: '0.92rem',
                      lineHeight: 1.5,
                    }}
                  >
                    {previewText}
                  </div>
                )}

                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 16,
                    marginTop: 10,
                    fontSize: '0.82rem',
                    color: 'var(--text-muted)',
                  }}
                >
                  <span>Dự kiến gửi (giờ VN): {formatVietnamTime(lesson.scheduled_send_at)}</span>
                  <span>Lần thử: {lesson.attempts}</span>
                  {lesson.sent_at && (
                    <span
                      style={{ color: 'var(--success)', fontWeight: 600 }}
                      data-testid={`lesson-sent-at-${lesson.id}`}
                    >
                      Đã gửi lúc: {formatVietnamTime(lesson.sent_at)}
                    </span>
                  )}
                </div>

                {lesson.last_error && (
                  <div
                    className="alert alert-error"
                    style={{ marginTop: 10, marginBottom: 0, fontSize: '0.85rem' }}
                  >
                    Ghi chú lỗi: {lesson.last_error}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

export default QueueFeature;
