import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ClassConfig,
  SendLog,
  ZaloConnectionState,
  ZaloMode,
  ZaloSessionStatus,
} from '../../../../shared/src/contracts.js';
import { ApiError, apiFetch, classesApi, notifyUnauthorized, systemApi } from '../../core/api.js';
import { ConfirmModal } from '../../core/ConfirmModal.js';
import { useModalFocus } from '../../core/useModalFocus.js';

interface ExtendedZaloStatus extends ZaloSessionStatus {
  hasProfile?: boolean;
  has_profile?: boolean;
  profileLabel?: string;
  browserLabel?: string | null;
  checkedAt?: string;
}

interface QrApiResponse {
  state: ZaloConnectionState;
  qr_data_url: string | null;
  qrImageDataUrl?: string | null;
  message: string;
  updated_at: string;
  checkedAt?: string;
}

interface SendLogItem extends SendLog {
  class_name?: string | null;
  className?: string | null;
  screenshot_url?: string | null;
  screenshotUrl?: string | null;
}

interface TestSendResponse {
  ok: boolean;
  error?: string;
  code?: string;
  errorCode?: string;
  errorMessage?: string;
  screenshotPath?: string | null;
  screenshotUrl?: string | null;
  log?: SendLogItem;
}

const STATE_META: Record<ZaloConnectionState, { label: string; className: string }> = {
  connected: { label: 'Đã kết nối', className: 'badge badge-success' },
  qr_required: { label: 'Cần quét QR', className: 'badge badge-warning' },
  disconnected: { label: 'Chưa kết nối', className: 'badge badge-muted' },
  error: { label: 'Lỗi kết nối', className: 'badge zalo-badge-danger' },
};

const MODE_LABELS: Record<ZaloMode, string> = {
  fake: 'Fake Zalo Web (Local)',
  'dry-run': 'Dry-Run (Mô phỏng)',
  real: 'Zalo Web thật',
};

function formatVnDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(d);
}

export interface ZaloFeatureProps {
  onModeChange?: (mode: ZaloMode) => void;
}

export function ZaloFeature({ onModeChange }: ZaloFeatureProps) {
  const [status, setStatus] = useState<ExtendedZaloStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);

  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [qrMessage, setQrMessage] = useState<string | null>(null);
  const [qrLoading, setQrLoading] = useState(false);
  const [fakeActionLoading, setFakeActionLoading] = useState(false);
  const [banner, setBanner] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);

  const [classes, setClasses] = useState<ClassConfig[]>([]);

  // Test send state
  const [testGroupName, setTestGroupName] = useState('');
  const [testMessage, setTestMessage] = useState(
    '🔔 Tin nhắn gửi thử từ NotiAfterClass. Nếu bạn nhận được tin này, kết nối nhóm Zalo đã hoạt động chính xác!',
  );
  const [savingGroup, setSavingGroup] = useState(false);
  const [testSending, setTestSending] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
    errorCode?: string | null;
    screenshotUrl?: string | null;
  } | null>(null);

  // Logs state
  const [logs, setLogs] = useState<SendLogItem[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [filterClassId, setFilterClassId] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [filterType, setFilterType] = useState('');
  const [filterMode, setFilterMode] = useState('');
  const [confirmDialog, setConfirmDialog] = useState<'real_mode' | 'clear_logs' | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  // Screenshot modal
  const [modalImage, setModalImage] = useState<{ url: string; title: string } | null>(null);

  const mountedRef = useRef(true);
  const prevStateRef = useRef<ZaloConnectionState | null>(null);
  const statusInFlightRef = useRef(false);
  const logsReqIdRef = useRef(0);

  const screenshotModalRef = useModalFocus<HTMLDivElement>(Boolean(modalImage), {
    onEscape: () => setModalImage(null),
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadStatus = useCallback(async (silent = false) => {
    if (statusInFlightRef.current && silent) return;
    statusInFlightRef.current = true;
    if (!silent) setStatusLoading(true);
    setStatusError(null);
    try {
      const data = await apiFetch<{ status: ExtendedZaloStatus }>('/api/zalo/status');
      if (!mountedRef.current) return;
      const next = data.status;
      if (prevStateRef.current === 'qr_required' && next.state === 'connected') {
        setQrDataUrl(null);
        setQrMessage(null);
        setBanner({ type: 'success', text: 'Đăng nhập Zalo Web thành công!' });
      }
      prevStateRef.current = next.state;
      setStatus(next);
    } catch (err) {
      if (!mountedRef.current) return;
      setStatusError(err instanceof Error ? err.message : 'Không thể kiểm tra trạng thái Zalo.');
    } finally {
      statusInFlightRef.current = false;
      if (mountedRef.current && !silent) setStatusLoading(false);
    }
  }, []);

  const loadQrCode = useCallback(async () => {
    setQrLoading(true);
    setBanner(null);
    try {
      const data = await apiFetch<QrApiResponse>('/api/zalo/qr');
      if (!mountedRef.current) return;
      const imageUrl = data.qr_data_url ?? data.qrImageDataUrl ?? null;
      setQrDataUrl(imageUrl);
      setQrMessage(data.message);
      setStatus((prev) =>
        prev
          ? {
              ...prev,
              state: data.state,
              message: data.message,
              updated_at: data.updated_at,
              checkedAt: data.checkedAt ?? data.updated_at,
            }
          : prev,
      );
      prevStateRef.current = data.state;
    } catch (err) {
      if (!mountedRef.current) return;
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Không thể lấy mã QR.',
      });
    } finally {
      if (mountedRef.current) setQrLoading(false);
    }
  }, []);

  const loadLogs = useCallback(
    async (overrides?: { classId?: string; status?: string; type?: string; mode?: string }) => {
      const reqId = ++logsReqIdRef.current;
      setLogsLoading(true);
      try {
        const params = new URLSearchParams();
        const cls = overrides?.classId ?? filterClassId;
        const st = overrides?.status ?? filterStatus;
        const tp = overrides?.type ?? filterType;
        const md = overrides?.mode ?? filterMode;

        if (cls) params.set('classId', cls);
        if (st) params.set('status', st);
        if (tp === 'test') params.set('isTest', 'true');
        if (tp === 'lesson') params.set('isTest', 'false');
        if (md) params.set('mode', md);

        const qs = params.toString();
        const data = await apiFetch<{ logs: SendLogItem[] }>(`/api/zalo/logs${qs ? `?${qs}` : ''}`);
        if (!mountedRef.current || reqId !== logsReqIdRef.current) return;
        setLogs(data.logs);
      } catch (err) {
        if (!mountedRef.current || reqId !== logsReqIdRef.current) return;
        setBanner({
          type: 'error',
          text: err instanceof Error ? err.message : 'Không thể tải nhật ký gửi.',
        });
      } finally {
        if (mountedRef.current && reqId === logsReqIdRef.current) setLogsLoading(false);
      }
    },
    [filterClassId, filterStatus, filterType, filterMode],
  );

  useEffect(() => {
    void loadStatus();
    void loadLogs();
    void (async () => {
      try {
        const [clsRes, setRes] = await Promise.all([
          classesApi.list(),
          apiFetch<{ default_test_group_name?: string; defaultTestGroupName?: string }>('/api/zalo/settings'),
        ]);
        if (!mountedRef.current) return;
        setClasses(clsRes.classes);
        const saved = setRes.default_test_group_name ?? setRes.defaultTestGroupName ?? '';
        if (saved) setTestGroupName(saved);
      } catch {
        // Non-blocking initial load
      }
    })();
  }, [loadStatus, loadLogs]);

  // Auto-poll status sequentially while waiting for QR scan
  useEffect(() => {
    if (status?.state !== 'qr_required') return undefined;
    let cancelled = false;
    let timerId: number | null = null;

    const scheduleNext = () => {
      if (cancelled || !mountedRef.current) return;
      timerId = window.setTimeout(async () => {
        if (cancelled || !mountedRef.current) return;
        await loadStatus(true);
        scheduleNext();
      }, 3000);
    };

    scheduleNext();

    return () => {
      cancelled = true;
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
    };
  }, [status?.state, loadStatus]);

  async function handleFakeQrAction(action: 'require-qr' | 'scan' | 'disable-qr') {
    setFakeActionLoading(true);
    setBanner(null);
    try {
      await apiFetch('/api/zalo/fake/qr-mode', {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      await loadStatus();
      if (action === 'require-qr') {
        await loadQrCode();
        setBanner({ type: 'info', text: 'Đã bật chế độ yêu cầu quét QR trên Fake Zalo Web.' });
      } else if (action === 'scan') {
        setQrDataUrl(null);
        setQrMessage(null);
        setBanner({ type: 'success', text: 'Đã mô phỏng quét QR thành công!' });
      } else {
        setQrDataUrl(null);
        setQrMessage(null);
        setBanner({ type: 'info', text: 'Đã tắt yêu cầu QR trên Fake Zalo Web.' });
      }
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Thao tác mô phỏng QR thất bại.',
      });
    } finally {
      setFakeActionLoading(false);
    }
  }

  async function handleSaveTestGroup() {
    setSavingGroup(true);
    setBanner(null);
    try {
      const res = await apiFetch<{ default_test_group_name: string }>('/api/zalo/settings', {
        method: 'PUT',
        body: JSON.stringify({ default_test_group_name: testGroupName }),
      });
      setTestGroupName(res.default_test_group_name);
      setBanner({ type: 'success', text: 'Đã lưu tên nhóm Test mặc định.' });
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Không thể lưu tên nhóm Test.',
      });
    } finally {
      setSavingGroup(false);
    }
  }

  async function handleTestSend(e: React.FormEvent) {
    e.preventDefault();
    const trimmedGroup = testGroupName.trim();
    if (!trimmedGroup) {
      setTestResult({ ok: false, message: 'Vui lòng nhập tên nhóm Zalo Test.' });
      return;
    }
    if (!testMessage.trim()) {
      setTestResult({ ok: false, message: 'Vui lòng nhập nội dung tin gửi thử.' });
      return;
    }

    setTestSending(true);
    setTestResult(null);
    const controller = new AbortController();
    let timedOut = false;
    const timeoutMs = 45_000;
    const timer = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    try {
      const res = await fetch('/api/zalo/test-send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ groupName: trimmedGroup, message: testMessage }),
        signal: controller.signal,
      });
      const data = (await res.json().catch(() => ({}))) as TestSendResponse;

      if (res.status === 401) {
        notifyUnauthorized();
        setTestResult({
          ok: false,
          message: data.error || 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.',
          errorCode: data.code || 'UNAUTHORIZED',
        });
        return;
      }

      if (res.ok && data.ok) {
        setTestResult({
          ok: true,
          message: `Đã gửi thử thành công tới "${trimmedGroup}"${status?.mode === 'dry-run' ? ' (dry-run mô phỏng)' : ''}.`,
        });
      } else {
        setTestResult({
          ok: false,
          message: data.errorMessage || data.error || `Gửi thử thất bại (${res.status}).`,
          errorCode: data.errorCode || data.code || null,
          screenshotUrl: data.screenshotUrl || null,
        });
      }
      await loadLogs();
    } catch (err) {
      if (timedOut) {
        setTestResult({
          ok: false,
          message: 'Yêu cầu gửi thử quá thời gian chờ (45 giây). Vui lòng kiểm tra nhật ký và thử lại.',
          errorCode: 'TIMEOUT',
        });
      } else {
        setTestResult({
          ok: false,
          message: err instanceof Error ? err.message : 'Gửi thử thất bại.',
        });
      }
      await loadLogs();
    } finally {
      window.clearTimeout(timer);
      setTestSending(false);
    }
  }

  async function executeSwitchMode(targetMode: 'dry-run' | 'real') {
    setBanner(null);
    setStatusError(null);
    try {
      const data = await apiFetch<{ mode: ZaloMode; status: ExtendedZaloStatus }>('/api/zalo/mode', {
        method: 'PUT',
        body: JSON.stringify({ mode: targetMode }),
      });
      setStatus(data.status);
      onModeChange?.(data.mode);
      setQrDataUrl(null);
      setBanner({
        type: 'success',
        text:
          targetMode === 'real'
            ? 'Đã chuyển sang chế độ Zalo Web thật. Bấm "Lấy / Cập nhật mã QR" để đăng nhập.'
            : 'Đã chuyển về chế độ Chạy thử (Dry-run) an toàn.',
      });
    } catch (err) {
      setStatusError(err instanceof ApiError ? err.message : 'Không thể chuyển chế độ Zalo.');
    }
  }

  async function handleSwitchMode(targetMode: 'dry-run' | 'real') {
    if (!status || status.mode === targetMode) return;
    if (targetMode === 'real') {
      setConfirmDialog('real_mode');
      return;
    }
    await executeSwitchMode(targetMode);
  }

  async function handleConfirmDialogSubmit() {
    if (!confirmDialog) return;
    setConfirmBusy(true);
    try {
      if (confirmDialog === 'real_mode') {
        await executeSwitchMode('real');
      } else if (confirmDialog === 'clear_logs') {
        const res = await systemApi.clearLogs();
        setLogs([]);
        setBanner({
          type: 'success',
          text: `Đã xóa ${res.deletedLogs} dòng nhật ký và ${res.deletedScreenshots} ảnh chụp lỗi.`,
        });
      }
    } catch (err) {
      setStatusError(err instanceof ApiError ? err.message : 'Thao tác thất bại.');
    } finally {
      setConfirmBusy(false);
      setConfirmDialog(null);
    }
  }

  async function handleOpenZaloWindow() {
    setBanner(null);
    setStatusError(null);
    try {
      const res = await apiFetch<{ ok: boolean; message: string }>('/api/zalo/open-window', {
        method: 'POST',
      });
      setBanner({
        type: 'info',
        text: res.message,
      });
    } catch (err) {
      setStatusError(err instanceof ApiError ? err.message : 'Không thể mở cửa sổ Zalo Web.');
    }
  }

  const stateInfo = status ? STATE_META[status.state] : STATE_META.disconnected;
  const hasProfile = status?.hasProfile ?? status?.has_profile ?? false;

  return (
    <div className="zalo-page">
      <style>{`
        .zalo-page { display: flex; flex-direction: column; gap: 20px; }
        .zalo-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 20px; }
        .zalo-status-row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-bottom: 10px; }
        .zalo-meta { display: flex; flex-wrap: wrap; gap: 14px; font-size: 0.85rem; color: var(--text-muted); margin-top: 8px; }
        .zalo-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
        .zalo-fake-bar { margin-top: 14px; padding-top: 12px; border-top: 1px dashed var(--border); display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
        .zalo-fake-label { font-size: 0.82rem; font-weight: 600; color: var(--text-muted); margin-right: 4px; }
        .zalo-qr-wrap { display: flex; flex-direction: column; align-items: center; gap: 12px; padding: 16px; background: var(--surface-muted); border: 1px solid var(--border); border-radius: var(--radius-sm); text-align: center; }
        .zalo-qr-img { width: 220px; height: 220px; object-fit: contain; background: #fff; border: 1px solid var(--border); border-radius: 10px; padding: 8px; }
        .zalo-badge-danger { background: var(--danger-soft); color: var(--danger); }
        .zalo-filter-bar { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)) auto; gap: 10px; align-items: end; margin-bottom: 16px; }
        .zalo-msg-preview { max-width: 280px; white-space: pre-wrap; word-break: break-word; overflow-wrap: anywhere; font-size: 0.84rem; color: var(--text); }
        .zalo-badges-col { display: flex; flex-wrap: wrap; gap: 4px; }
        .zalo-input-group { display: flex; gap: 8px; }
        .zalo-input-group .input { flex: 1; min-width: 0; }
        .zalo-modal-backdrop { position: fixed; inset: 0; background: rgba(15, 23, 42, 0.55); display: flex; align-items: center; justify-content: center; padding: 20px; z-index: 60; }
        .zalo-modal { width: 100%; max-width: 820px; max-height: 90vh; background: var(--surface); border-radius: var(--radius); box-shadow: var(--shadow-lg); display: flex; flex-direction: column; overflow: hidden; }
        .zalo-modal-header { padding: 14px 18px; border-bottom: 1px solid var(--border); display: flex; align-items: center; justify-content: space-between; gap: 12px; }
        .zalo-modal-body { padding: 16px; overflow: auto; background: var(--surface-muted); text-align: center; }
        .zalo-modal-body img { max-width: 100%; height: auto; border-radius: 8px; border: 1px solid var(--border); background: #fff; }
        @media (max-width: 900px) {
          .zalo-grid { grid-template-columns: 1fr; }
          .zalo-filter-bar { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        }
        @media (max-width: 560px) {
          .zalo-filter-bar { grid-template-columns: 1fr; }
          .zalo-input-group { flex-direction: column; }
        }
      `}</style>

      <div className="page-header">
        <div>
          <h1 className="page-title">Kết nối Zalo &amp; Nhật ký gửi</h1>
          <p className="page-desc">
            Quản lý phiên đăng nhập Zalo Web, quét mã QR từ xa, gửi thử nhóm Test và theo dõi toàn bộ nhật ký gửi.
          </p>
        </div>
      </div>

      {banner && (
        <div
          className={`alert ${banner.type === 'success' ? 'alert-success' : banner.type === 'error' ? 'alert-error' : 'alert-info'}`}
          role={banner.type === 'error' ? 'alert' : 'status'}
          data-testid="zalo-banner"
        >
          {banner.text}
        </div>
      )}

      {statusError && (
        <div className="alert alert-error" role="alert">
          {statusError}
        </div>
      )}

      <div className="zalo-grid">
        {/* Card 1: Connection status + QR */}
        <section className="card" data-testid="zalo-status-card">
          <h3 style={{ margin: '0 0 12px', fontSize: '1.05rem' }}>Trạng thái kết nối Zalo</h3>

          <div className="zalo-status-row">
            <span className={stateInfo.className} data-testid="zalo-state-badge">
              {stateInfo.label}
            </span>
            {status && (
              <span className="badge badge-primary" data-testid="zalo-mode-badge">
                {MODE_LABELS[status.mode] ?? status.mode}
              </span>
            )}
            {status?.browserLabel && (
              <span className="badge badge-muted">
                Trình duyệt: {status.browserLabel}
              </span>
            )}
            <span className="badge badge-muted">
              {hasProfile ? 'Đã có profile' : 'Chưa tạo profile'}
            </span>
          </div>

          {status && status.mode !== 'fake' && (
            <div className="zalo-actions" style={{ marginTop: 8, marginBottom: 4 }}>
              <button
                type="button"
                className={`btn btn-sm ${status.mode === 'dry-run' ? 'btn-primary' : 'btn-secondary'}`}
                disabled={status.mode === 'dry-run'}
                onClick={() => void handleSwitchMode('dry-run')}
              >
                Chạy thử (Dry-run)
              </button>
              <button
                type="button"
                className={`btn btn-sm ${status.mode === 'real' ? 'btn-primary' : 'btn-secondary'}`}
                disabled={status.mode === 'real'}
                onClick={() => void handleSwitchMode('real')}
              >
                Zalo Web thật
              </button>
            </div>
          )}

          <p style={{ margin: '0', fontSize: '0.92rem', color: 'var(--text)' }}>
            {status?.message ?? (statusLoading ? 'Đang kiểm tra kết nối...' : 'Chưa có thông tin trạng thái.')}
          </p>

          <div className="zalo-meta">
            <span>Tài khoản: <strong>{status?.account_name || '—'}</strong></span>
            <span>Kiểm tra lúc: <strong>{formatVnDateTime(status?.checkedAt ?? status?.updated_at)}</strong></span>
          </div>

          <div className="zalo-actions">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void loadStatus()}
              disabled={statusLoading}
              data-testid="zalo-refresh-status"
            >
              {statusLoading ? 'Đang kiểm tra...' : 'Làm mới trạng thái'}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void loadQrCode()}
              disabled={qrLoading}
              data-testid="zalo-fetch-qr"
            >
              {qrLoading ? 'Đang tải QR (5–10s)...' : 'Lấy / Cập nhật mã QR'}
            </button>
            {status?.mode === 'real' && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void handleOpenZaloWindow()}
                data-testid="zalo-open-window"
              >
                Mở cửa sổ Zalo Web
              </button>
            )}
          </div>

          {status?.mode === 'fake' && (
            <div className="zalo-fake-bar">
              <span className="zalo-fake-label">Mô phỏng QR (Fake):</span>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void handleFakeQrAction('require-qr')}
                disabled={fakeActionLoading}
                data-testid="fake-require-qr"
              >
                Yêu cầu QR
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void handleFakeQrAction('scan')}
                disabled={fakeActionLoading}
                data-testid="fake-scan-qr"
              >
                Mô phỏng quét QR
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void handleFakeQrAction('disable-qr')}
                disabled={fakeActionLoading}
                data-testid="fake-disable-qr"
              >
                Tắt yêu cầu QR
              </button>
            </div>
          )}

          {(status?.state === 'qr_required' || qrDataUrl) && (
            <div className="zalo-qr-wrap" style={{ marginTop: 16 }} data-testid="zalo-qr-panel">
              <div style={{ fontWeight: 600, fontSize: '0.94rem' }}>Quét mã QR để đăng nhập Zalo Web</div>
              {qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt="Mã QR đăng nhập Zalo Web"
                  className="zalo-qr-img"
                  data-testid="zalo-qr-image"
                />
              ) : (
                <div style={{ fontSize: '0.88rem', color: 'var(--text-muted)' }}>
                  Nhấn &ldquo;Lấy / Cập nhật mã QR&rdquo; để hiển thị ảnh QR mới nhất từ trình duyệt.
                </div>
              )}
              {qrMessage && (
                <div style={{ fontSize: '0.84rem', color: 'var(--text-muted)' }}>{qrMessage}</div>
              )}
              {status?.state === 'qr_required' && (
                <div style={{ fontSize: '0.8rem', color: 'var(--primary)' }}>
                  Đang tự động kiểm tra trạng thái đăng nhập mỗi 3 giây...
                </div>
              )}
            </div>
          )}
        </section>

        {/* Card 2: Test Send */}
        <section className="card" data-testid="zalo-test-send-card">
          <h3 style={{ margin: '0 0 6px', fontSize: '1.05rem' }}>Gửi thử vào nhóm Test</h3>
          <p style={{ margin: '0 0 14px', fontSize: '0.86rem', color: 'var(--text-muted)' }}>
            Kiểm tra khớp tên nhóm Zalo chính xác trước khi gửi thật. Thao tác này <strong>không ảnh hưởng</strong> đến lịch học của các lớp.
          </p>

          <form onSubmit={handleTestSend} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="form-field">
              <label htmlFor="zalo-test-group">Tên nhóm Zalo Test (khớp chính xác)</label>
              <div className="zalo-input-group">
                <input
                  id="zalo-test-group"
                  data-testid="zalo-test-group-input"
                  className="input"
                  type="text"
                  placeholder="Ví dụ: Nhóm Test Thông Báo"
                  value={testGroupName}
                  onChange={(e) => setTestGroupName(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => void handleSaveTestGroup()}
                  disabled={savingGroup}
                  data-testid="zalo-save-test-group"
                >
                  {savingGroup ? 'Đang lưu...' : 'Lưu'}
                </button>
              </div>
              <span className="form-hint">Hệ thống ghi nhớ tên nhóm Test trong cài đặt để dùng lại.</span>
            </div>

            <div className="form-field">
              <label htmlFor="zalo-test-message">Nội dung tin gửi thử</label>
              <textarea
                id="zalo-test-message"
                data-testid="zalo-test-message-input"
                className="input"
                rows={4}
                value={testMessage}
                onChange={(e) => setTestMessage(e.target.value)}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={testSending}
                data-testid="zalo-test-send-button"
              >
                {testSending ? 'Đang gửi thử...' : 'Gửi thử'}
              </button>
            </div>
          </form>

          {testResult && (
            <div
              className={`alert ${testResult.ok ? 'alert-success' : 'alert-error'}`}
              role={testResult.ok ? 'status' : 'alert'}
              style={{ marginTop: 14, marginBottom: 0 }}
              data-testid="zalo-test-send-result"
            >
              <div>
                {testResult.errorCode && <strong>[{testResult.errorCode}] </strong>}
                {testResult.message}
              </div>
              {testResult.screenshotUrl && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  style={{ marginTop: 8 }}
                  onClick={() =>
                    setModalImage({
                      url: testResult.screenshotUrl!,
                      title: `Ảnh lỗi (${testResult.errorCode ?? 'FAILED'})`,
                    })
                  }
                >
                  Xem ảnh chụp lỗi
                </button>
              )}
            </div>
          )}
        </section>
      </div>

      {/* Card 3: Send Logs */}
      <section className="card" data-testid="zalo-logs-card">
        <div className="page-header" style={{ marginBottom: 14 }}>
          <div>
            <h3 style={{ margin: 0, fontSize: '1.05rem' }}>Nhật ký gửi</h3>
            <p style={{ margin: '2px 0 0', fontSize: '0.84rem', color: 'var(--text-muted)' }}>
              Lịch sử các lần gửi tự động, gửi tay và gửi thử.
            </p>
          </div>
          <div className="page-header-actions">
            <span className="badge badge-muted">{logs.length} bản ghi</span>
            {logs.length > 0 && (
              <button
                type="button"
                className="btn btn-danger btn-sm"
                data-testid="clear-logs-btn"
                disabled={confirmBusy}
                onClick={() => setConfirmDialog('clear_logs')}
              >
                Xóa nhật ký
              </button>
            )}
          </div>
        </div>

        <div className="zalo-filter-bar">
          <div className="form-field">
            <label htmlFor="log-filter-class">Lớp học</label>
            <select
              id="log-filter-class"
              data-testid="log-filter-class"
              className="input"
              value={filterClassId}
              onChange={(e) => {
                const v = e.target.value;
                setFilterClassId(v);
                void loadLogs({ classId: v });
              }}
            >
              <option value="">Tất cả lớp</option>
              {classes.map((cls) => (
                <option key={cls.id} value={String(cls.id)}>
                  {cls.name} ({cls.zalo_group_name})
                </option>
              ))}
            </select>
          </div>

          <div className="form-field">
            <label htmlFor="log-filter-status">Trạng thái</label>
            <select
              id="log-filter-status"
              data-testid="log-filter-status"
              className="input"
              value={filterStatus}
              onChange={(e) => {
                const v = e.target.value;
                setFilterStatus(v);
                void loadLogs({ status: v });
              }}
            >
              <option value="">Tất cả trạng thái</option>
              <option value="sent">Thành công (sent)</option>
              <option value="failed">Thất bại (failed)</option>
            </select>
          </div>

          <div className="form-field">
            <label htmlFor="log-filter-type">Loại gửi</label>
            <select
              id="log-filter-type"
              data-testid="log-filter-type"
              className="input"
              value={filterType}
              onChange={(e) => {
                const v = e.target.value;
                setFilterType(v);
                void loadLogs({ type: v });
              }}
            >
              <option value="">Tất cả loại</option>
              <option value="lesson">Buổi học</option>
              <option value="test">Gửi thử (Test)</option>
            </select>
          </div>

          <div className="form-field">
            <label htmlFor="log-filter-mode">Chế độ</label>
            <select
              id="log-filter-mode"
              data-testid="log-filter-mode"
              className="input"
              value={filterMode}
              onChange={(e) => {
                const v = e.target.value;
                setFilterMode(v);
                void loadLogs({ mode: v });
              }}
            >
              <option value="">Tất cả chế độ</option>
              <option value="fake">fake</option>
              <option value="dry-run">dry-run</option>
              <option value="real">real</option>
            </select>
          </div>

          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void loadLogs()}
            disabled={logsLoading}
            data-testid="log-refresh-button"
          >
            {logsLoading ? 'Đang tải...' : 'Tải lại'}
          </button>
        </div>

        <div className="table-wrap">
          <table className="data-table" data-testid="zalo-logs-table">
            <thead>
              <tr>
                <th>Thời gian (VN)</th>
                <th>Nhóm Zalo / Lớp</th>
                <th>Loại &amp; Chế độ</th>
                <th>Trạng thái</th>
                <th>Nội dung</th>
                <th>Lỗi / Ảnh chụp</th>
              </tr>
            </thead>
            <tbody>
              {logs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="empty-state">
                    {logsLoading ? 'Đang tải nhật ký gửi...' : 'Chưa có nhật ký gửi phù hợp với bộ lọc.'}
                  </td>
                </tr>
              ) : (
                logs.map((log) => {
                  const classLabel = log.class_name ?? log.className ?? null;
                  const shotUrl =
                    log.screenshot_url ??
                    log.screenshotUrl ??
                    (log.screenshot_path ? `/api/zalo/screenshots/${encodeURIComponent(log.screenshot_path)}` : null);
                  return (
                    <tr key={log.id} data-testid={`send-log-row-${log.id}`}>
                      <td style={{ whiteSpace: 'nowrap', fontSize: '0.84rem' }}>
                        {formatVnDateTime(log.created_at)}
                      </td>
                      <td>
                        <div style={{ fontWeight: 600 }}>{log.zalo_group_name}</div>
                        <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                          {classLabel ? `Lớp ${classLabel}` : log.is_test ? 'Nhóm Test' : '—'}
                        </div>
                      </td>
                      <td>
                        <div className="zalo-badges-col">
                          <span className="badge badge-primary">{log.mode}</span>
                          {log.dry_run && <span className="badge badge-warning">dry_run</span>}
                          {log.is_test && <span className="badge badge-muted">Gửi thử</span>}
                        </div>
                      </td>
                      <td>
                        <span className={log.status === 'sent' ? 'badge badge-success' : 'badge zalo-badge-danger'}>
                          {log.status === 'sent' ? 'Thành công' : 'Thất bại'}
                        </span>
                      </td>
                      <td>
                        <div className="zalo-msg-preview" title={log.message}>
                          {log.message.length > 120 ? `${log.message.slice(0, 120)}...` : log.message}
                        </div>
                      </td>
                      <td>
                        {log.error_code && (
                          <div style={{ marginBottom: 4 }}>
                            <span className="mono-tag">{log.error_code}</span>
                          </div>
                        )}
                        {log.error_message && (
                          <div style={{ fontSize: '0.8rem', color: 'var(--danger)', maxWidth: 220 }}>
                            {log.error_message}
                          </div>
                        )}
                        {shotUrl && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            style={{ marginTop: 6 }}
                            onClick={() =>
                              setModalImage({
                                url: shotUrl,
                                title: `Ảnh lỗi #${log.id} (${log.error_code ?? 'FAILED'})`,
                              })
                            }
                            data-testid={`view-screenshot-${log.id}`}
                          >
                            Xem ảnh
                          </button>
                        )}
                        {!log.error_code && !log.error_message && !shotUrl && (
                          <span style={{ color: 'var(--text-muted)', fontSize: '0.82rem' }}>—</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {modalImage && (
        <div
          className="zalo-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={modalImage.title}
          data-testid="zalo-screenshot-modal"
          onClick={() => setModalImage(null)}
        >
          <div
            ref={screenshotModalRef}
            className="zalo-modal"
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="zalo-modal-header">
              <strong>{modalImage.title}</strong>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setModalImage(null)}
              >
                Đóng
              </button>
            </div>
            <div className="zalo-modal-body">
              <img src={modalImage.url} alt={modalImage.title} />
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        open={Boolean(confirmDialog)}
        title={confirmDialog === 'real_mode' ? 'Chuyển sang Zalo Web thật?' : 'Xóa toàn bộ nhật ký gửi?'}
        description={
          confirmDialog === 'real_mode' ? (
            <p style={{ margin: 0 }}>
              Hệ thống sẽ mở trình duyệt thật để đăng nhập <strong>chat.zalo.me</strong>. Bạn nên quét QR và gửi thử nhóm Test trước khi bật cho các lớp thật.
            </p>
          ) : (
            <p style={{ margin: 0 }}>
              Xóa toàn bộ <strong>{logs.length}</strong> dòng nhật ký và ảnh chụp lỗi đính kèm? Lịch học và lớp học không bị ảnh hưởng.
            </p>
          )
        }
        confirmLabel={confirmDialog === 'real_mode' ? 'Chuyển sang Zalo thật' : 'Xác nhận xóa'}
        danger={confirmDialog === 'clear_logs'}
        busy={confirmBusy}
        onCancel={() => setConfirmDialog(null)}
        onConfirm={() => void handleConfirmDialogSubmit()}
      />
    </div>
  );
}

export default ZaloFeature;
