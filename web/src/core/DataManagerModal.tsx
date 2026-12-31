import { useCallback, useEffect, useState } from 'react';
import type { SystemDataSummary } from '../../../shared/src/contracts.js';
import { ApiError, classesApi, lessonsApi, systemApi } from './api.js';
import { ConfirmModal } from './ConfirmModal.js';
import { useModalFocus } from './useModalFocus.js';

export interface DataManagerModalProps {
  open: boolean;
  onClose: () => void;
  onDataChanged: (message: string) => void;
}

type PendingAction = 'clear_done' | 'clear_lessons' | 'clear_classes' | 'reset_app' | null;

const LAST_EXCEL_PATH_KEY = 'nac_last_excel_path';
const LAST_EXCEL_NAME_KEY = 'nac_last_excel_name';

export function DataManagerModal({ open, onClose, onDataChanged }: DataManagerModalProps) {
  const [summary, setSummary] = useState<SystemDataSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<PendingAction>(null);
  const [resetZaloProfile, setResetZaloProfile] = useState(false);
  const [busy, setBusy] = useState(false);

  const loadSummary = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await systemApi.summary();
      setSummary(res.summary);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Không thể tải thống kê dữ liệu.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setFeedback(null);
    setError(null);
    setPendingAction(null);
    setResetZaloProfile(false);
    void loadSummary();
  }, [open, loadSummary]);

  const dialogRef = useModalFocus<HTMLDivElement>(open, {
    active: open && !pendingAction,
    onEscape: () => {
      if (!busy && !pendingAction) onClose();
    },
  });

  if (!open) return null;

  async function executePendingAction() {
    if (!pendingAction) return;
    setBusy(true);
    setError(null);
    setFeedback(null);

    try {
      let msg = '';
      if (pendingAction === 'clear_done') {
        const res = await lessonsApi.removeCompleted();
        msg = `Đã xóa ${res.deletedLessons} buổi học đã hoàn tất / đã hủy.`;
      } else if (pendingAction === 'clear_lessons') {
        const res = await lessonsApi.removeAll();
        msg = `Đã xóa toàn bộ ${res.deletedLessons} buổi học trong lịch. Danh sách lớp và mẫu tin vẫn được giữ nguyên.`;
      } else if (pendingAction === 'clear_classes') {
        const res = await classesApi.removeAll();
        msg = `Đã xóa toàn bộ ${res.deletedClasses} lớp học (và ${res.deletedLessons} buổi học liên kết).`;
      } else if (pendingAction === 'reset_app') {
        const res = (await systemApi.reset({
          confirm: true,
          resetZaloProfile,
        })) as typeof systemApi.reset extends (...args: never[]) => Promise<infer R>
          ? R & { warning?: string }
          : never;
        try {
          localStorage.removeItem(LAST_EXCEL_PATH_KEY);
          localStorage.removeItem(LAST_EXCEL_NAME_KEY);
        } catch {
          // ignore storage errors
        }
        const warningText = res.warning?.trim();
        msg =
          `Đã đặt lại ứng dụng về như mới (${res.cleared.classes} lớp, ${res.cleared.lessons} buổi học, ${res.cleared.logs} nhật ký)` +
          (res.cleared.zaloProfileCleared ? ' và đã xóa phiên đăng nhập Zalo.' : '.') +
          (warningText ? ` Lưu ý: ${warningText}` : '');

        setPendingAction(null);
        setResetZaloProfile(false);
        if (warningText) {
          setError(warningText);
          setFeedback(msg);
        } else {
          setFeedback(msg);
        }
        await loadSummary();
        onDataChanged(msg);
        return;
      }

      setPendingAction(null);
      setResetZaloProfile(false);
      setFeedback(msg);
      await loadSummary();
      onDataChanged(msg);
    } catch (err) {
      setPendingAction(null);
      setError(err instanceof ApiError ? err.message : 'Thao tác xóa dữ liệu thất bại.');
    } finally {
      setBusy(false);
    }
  }

  const confirmConfig = (() => {
    if (pendingAction === 'clear_done') {
      return {
        title: 'Xóa các buổi học đã xong?',
        description: (
          <p style={{ margin: 0 }}>
            Thao tác này sẽ xóa <strong>{summary?.completedLessons ?? 0}</strong> buổi ở trạng thái{' '}
            <strong>Đã gửi</strong> hoặc <strong>Đã hủy</strong>. Các buổi đang chờ gửi, chờ duyệt hoặc hoãn vẫn giữ nguyên.
          </p>
        ),
        confirmLabel: 'Xác nhận xóa',
      };
    }
    if (pendingAction === 'clear_lessons') {
      return {
        title: 'Xóa toàn bộ lịch học?',
        description: (
          <p style={{ margin: 0 }}>
            Toàn bộ <strong>{summary?.lessons ?? 0}</strong> buổi học trong hàng đợi sẽ bị xóa vĩnh viễn. Danh sách lớp học và mẫu tin nhắn vẫn được giữ lại.
          </p>
        ),
        confirmLabel: 'Xác nhận xóa toàn bộ lịch',
      };
    }
    if (pendingAction === 'clear_classes') {
      return {
        title: 'Xóa toàn bộ lớp học?',
        description: (
          <p style={{ margin: 0 }}>
            Toàn bộ <strong>{summary?.classes ?? 0}</strong> lớp học, cùng <strong>{summary?.lessons ?? 0}</strong> buổi học và mẫu tin riêng của lớp sẽ bị xóa vĩnh viễn. Không thể hoàn tác!
          </p>
        ),
        confirmLabel: 'Xác nhận xóa toàn bộ lớp',
      };
    }
    if (pendingAction === 'reset_app') {
      return {
        title: 'Reset toàn bộ app về như mới?',
        description: (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <p style={{ margin: 0 }}>
              Thao tác này sẽ xóa sạch dữ liệu để bạn bắt đầu lại từ đầu:
            </p>
            <ul className="modal-list">
              <li><strong>{summary?.classes ?? 0}</strong> lớp học</li>
              <li><strong>{summary?.lessons ?? 0}</strong> buổi học</li>
              <li>
                <strong>{summary?.templates ?? 0}</strong> mẫu tin tùy chỉnh (và khôi phục mẫu mặc định về gốc)
              </li>
              <li><strong>{summary?.presets ?? 0}</strong> cấu hình map cột Excel</li>
              <li><strong>{summary?.logs ?? 0}</strong> nhật ký gửi &amp; ảnh chụp lỗi</li>
            </ul>
            <p style={{ margin: 0, color: 'var(--danger)', fontWeight: 600 }}>
              Hành động này không thể hoàn tác.
            </p>
          </div>
        ),
        confirmLabel: 'Xác nhận reset app',
      };
    }
    return null;
  })();

  return (
    <>
      <div
        className="modal-backdrop"
        role="dialog"
        aria-modal={pendingAction ? undefined : true}
        aria-hidden={Boolean(pendingAction)}
        aria-labelledby="data-manager-title"
        data-testid="data-manager-modal"
        onClick={() => {
          if (!busy && !pendingAction) onClose();
        }}
      >
        <div ref={dialogRef} className="modal-card" tabIndex={-1} onClick={(e) => e.stopPropagation()}>
          <div className="modal-header">
            <div>
              <h3 id="data-manager-title" className="modal-title">
                Dọn dẹp &amp; Reset dữ liệu
              </h3>
              <p className="modal-subtitle">
                Mọi thao tác xóa đều có bước xác nhận trước khi thực hiện.
              </p>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={onClose}
              disabled={busy}
              aria-label="Đóng cửa sổ dọn dẹp"
            >
              Đóng
            </button>
          </div>

          <div className="modal-body">
            {error && (
              <div className="alert alert-error" role="alert" style={{ marginBottom: 12 }}>
                {error}
              </div>
            )}
            {feedback && (
              <div className="alert alert-success" role="status" style={{ marginBottom: 12 }}>
                {feedback}
              </div>
            )}

            <div className="dm-summary-grid">
              <div className="dm-summary-chip">
                <span>Lớp học</span>
                <strong>{loading ? '…' : (summary?.classes ?? 0)}</strong>
              </div>
              <div className="dm-summary-chip">
                <span>Tổng buổi học</span>
                <strong>{loading ? '…' : (summary?.lessons ?? 0)}</strong>
              </div>
              <div className="dm-summary-chip">
                <span>Buổi đã xong</span>
                <strong>{loading ? '…' : (summary?.completedLessons ?? 0)}</strong>
              </div>
              <div className="dm-summary-chip">
                <span>Nhật ký gửi</span>
                <strong>{loading ? '…' : (summary?.logs ?? 0)}</strong>
              </div>
            </div>

            <div className="dm-action-list">
              <div className="dm-action-row">
                <div>
                  <strong>Xóa các buổi đã xong</strong>
                  <p>Dọn các buổi Đã gửi / Đã hủy cho danh sách gọn hơn. Giữ nguyên lịch sắp tới.</p>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  data-testid="dm-clear-done-lessons"
                  disabled={loading || busy || (summary?.completedLessons ?? 0) === 0}
                  onClick={() => setPendingAction('clear_done')}
                >
                  Xóa ({summary?.completedLessons ?? 0})
                </button>
              </div>

              <div className="dm-action-row">
                <div>
                  <strong>Xóa toàn bộ lịch học</strong>
                  <p>Xóa tất cả buổi học trong hàng đợi. Vẫn giữ danh sách lớp và mẫu tin nhắn.</p>
                </div>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  data-testid="dm-clear-all-lessons"
                  disabled={loading || busy || (summary?.lessons ?? 0) === 0}
                  onClick={() => setPendingAction('clear_lessons')}
                >
                  Xóa toàn bộ lịch
                </button>
              </div>

              <div className="dm-action-row">
                <div>
                  <strong>Xóa toàn bộ lớp học</strong>
                  <p>Xóa tất cả lớp cùng lịch học và mẫu tin riêng gắn với từng lớp.</p>
                </div>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  data-testid="dm-clear-all-classes"
                  disabled={loading || busy || (summary?.classes ?? 0) === 0}
                  onClick={() => setPendingAction('clear_classes')}
                >
                  Xóa toàn bộ lớp
                </button>
              </div>

              <div className="dm-action-row dm-action-danger">
                <div>
                  <strong>Reset toàn bộ app về như mới</strong>
                  <p>
                    Xóa sạch lớp học, lịch học, mẫu tùy chỉnh (khôi phục mẫu mặc định về gốc), preset Excel, nhật ký và cài đặt.
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn-danger-solid btn-sm"
                  data-testid="dm-reset-app"
                  disabled={loading || busy}
                  onClick={() => setPendingAction('reset_app')}
                >
                  Reset app
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <ConfirmModal
        open={Boolean(pendingAction && confirmConfig)}
        title={confirmConfig?.title ?? ''}
        description={confirmConfig?.description ?? null}
        confirmLabel={confirmConfig?.confirmLabel ?? 'Xác nhận'}
        busy={busy}
        checkboxLabel={
          pendingAction === 'reset_app'
            ? 'Xóa luôn phiên đăng nhập Zalo (cần quét QR lại)'
            : undefined
        }
        checkboxChecked={resetZaloProfile}
        onCheckboxChange={pendingAction === 'reset_app' ? setResetZaloProfile : undefined}
        onCancel={() => {
          setPendingAction(null);
          setResetZaloProfile(false);
        }}
        onConfirm={() => void executePendingAction()}
      />
    </>
  );
}
