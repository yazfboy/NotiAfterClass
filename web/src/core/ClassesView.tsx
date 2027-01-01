import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  DEFAULT_GRACE_MINUTES,
  type ClassConfig,
} from '../../../shared/src/contracts.js';
import { ApiError, classesApi } from './api.js';
import { ConfirmModal } from './ConfirmModal.js';
import { IconClasses, IconTrash } from './Icons.js';

interface ClassFormState {
  name: string;
  zalo_group_name: string;
  default_end_time: string;
  grace_minutes: string;
  require_approval: boolean;
  active: boolean;
}

const EMPTY_FORM: ClassFormState = {
  name: '',
  zalo_group_name: '',
  default_end_time: '19:30',
  grace_minutes: String(DEFAULT_GRACE_MINUTES),
  require_approval: false,
  active: true,
};

type DeleteDialogState =
  | { type: 'single'; item: ClassConfig }
  | { type: 'force_single'; item: ClassConfig }
  | { type: 'all' }
  | null;

export function ClassesView() {
  const [classes, setClasses] = useState<ClassConfig[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState<ClassFormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [deleteDialog, setDeleteDialog] = useState<DeleteDialogState>(null);
  const [deleting, setDeleting] = useState(false);

  const loadClasses = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await classesApi.list();
      setClasses(data.classes);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Không thể tải danh sách lớp học.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadClasses();
  }, [loadClasses]);

  function openCreate() {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setError(null);
    setSuccess(null);
    setShowForm(true);
  }

  function openEdit(item: ClassConfig) {
    setEditingId(item.id);
    setForm({
      name: item.name,
      zalo_group_name: item.zalo_group_name,
      default_end_time: item.default_end_time,
      grace_minutes: String(item.grace_minutes),
      require_approval: item.require_approval,
      active: item.active,
    });
    setError(null);
    setSuccess(null);
    setShowForm(true);
  }

  function closeForm() {
    setShowForm(false);
    setEditingId(null);
    setForm(EMPTY_FORM);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSuccess(null);

    const graceMinutes = Number(form.grace_minutes);
    if (!Number.isInteger(graceMinutes) || graceMinutes < 0 || graceMinutes > 1440) {
      setError('Khoảng chờ phải là số nguyên từ 0 đến 1440 phút.');
      return;
    }

    const payload = {
      name: form.name.trim(),
      zalo_group_name: form.zalo_group_name.trim(),
      default_end_time: form.default_end_time.trim(),
      grace_minutes: graceMinutes,
      require_approval: form.require_approval,
      active: form.active,
    };

    setSaving(true);
    try {
      if (editingId === null) {
        const res = await classesApi.create(payload);
        setClasses((prev) =>
          [...prev, res.class].sort((a, b) => a.name.localeCompare(b.name, 'vi')),
        );
        setSuccess(`Đã thêm lớp "${res.class.name}".`);
      } else {
        const res = await classesApi.update(editingId, payload);
        setClasses((prev) =>
          prev
            .map((item) => (item.id === editingId ? res.class : item))
            .sort((a, b) => a.name.localeCompare(b.name, 'vi')),
        );
        setSuccess(`Đã cập nhật lớp "${res.class.name}".`);
      }
      closeForm();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Không thể lưu thông tin lớp học.');
    } finally {
      setSaving(false);
    }
  }

  function handleDelete(item: ClassConfig) {
    setDeleteDialog({ type: 'single', item });
  }

  async function handleConfirmDelete() {
    if (!deleteDialog) return;
    setDeleting(true);
    setError(null);
    setSuccess(null);
    try {
      if (deleteDialog.type === 'single') {
        await classesApi.remove(deleteDialog.item.id);
        setClasses((prev) => prev.filter((row) => row.id !== deleteDialog.item.id));
        setSuccess(`Đã xóa lớp "${deleteDialog.item.name}".`);
        setDeleteDialog(null);
      } else if (deleteDialog.type === 'force_single') {
        const res = await classesApi.remove(deleteDialog.item.id, true);
        setClasses((prev) => prev.filter((row) => row.id !== deleteDialog.item.id));
        setSuccess(
          `Đã xóa lớp "${deleteDialog.item.name}" cùng ${res.deletedLessons ?? 0} buổi học liên kết.`,
        );
        setDeleteDialog(null);
      } else if (deleteDialog.type === 'all') {
        const res = await classesApi.removeAll();
        setClasses([]);
        setSuccess(
          `Đã xóa toàn bộ ${res.deletedClasses} lớp học (và ${res.deletedLessons} buổi học liên kết).`,
        );
        setDeleteDialog(null);
      }
    } catch (err) {
      if (
        deleteDialog.type === 'single' &&
        err instanceof ApiError &&
        err.code === 'CLASS_HAS_LESSONS'
      ) {
        setDeleteDialog({ type: 'force_single', item: deleteDialog.item });
        return;
      }
      setDeleteDialog(null);
      setError(err instanceof ApiError ? err.message : 'Không thể xóa lớp học.');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <section>
      <div className="page-header">
        <div>
          <h1 className="page-title">Quản lý lớp học &amp; nhóm Zalo</h1>
          <p className="page-desc">
            Gắn mỗi lớp với đúng tên nhóm trên Zalo để hệ thống gửi thông báo chính xác.
          </p>
        </div>
        <div className="page-header-actions">
          {classes.length > 0 && (
            <button
              className="btn btn-danger"
              type="button"
              data-testid="clear-all-classes-btn"
              disabled={deleting}
              onClick={() => setDeleteDialog({ type: 'all' })}
            >
              <IconTrash width={15} height={15} />
              Xóa toàn bộ lớp
            </button>
          )}
          <button className="btn btn-primary" type="button" onClick={openCreate}>
            + Thêm lớp học
          </button>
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

      {showForm && (
        <div className="card mb-16">
          <h3 style={{ marginTop: 0, marginBottom: 14, fontSize: '1.05rem' }}>
            {editingId === null ? 'Thêm lớp học mới' : 'Chỉnh sửa lớp học'}
          </h3>
          <form onSubmit={handleSubmit}>
            <div className="form-grid">
              <div className="form-field">
                <label htmlFor="class-name">Tên lớp *</label>
                <input
                  id="class-name"
                  className="input"
                  placeholder="Ví dụ: 9A"
                  value={form.name}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                  required
                />
              </div>

              <div className="form-field">
                <label htmlFor="zalo-group-name">Tên nhóm Zalo chính xác *</label>
                <input
                  id="zalo-group-name"
                  className="input"
                  placeholder="Ví dụ: Lớp 9A"
                  value={form.zalo_group_name}
                  onChange={(e) => setForm((f) => ({ ...f, zalo_group_name: e.target.value }))}
                  required
                />
                <span className="form-hint">Gõ giống hệt tên nhóm trên Zalo để tránh gửi nhầm.</span>
              </div>

              <div className="form-field">
                <label htmlFor="default-end-time">Giờ kết thúc mặc định (giờ VN) *</label>
                <input
                  id="default-end-time"
                  className="input"
                  type="time"
                  value={form.default_end_time}
                  onChange={(e) => setForm((f) => ({ ...f, default_end_time: e.target.value }))}
                  required
                />
              </div>

              <div className="form-field">
                <label htmlFor="grace-minutes">Khoảng chờ trước khi gửi (phút) *</label>
                <input
                  id="grace-minutes"
                  className="input"
                  type="number"
                  min={0}
                  max={1440}
                  step={1}
                  value={form.grace_minutes}
                  onChange={(e) => setForm((f) => ({ ...f, grace_minutes: e.target.value }))}
                  required
                />
              </div>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, marginTop: 14 }}>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={form.require_approval}
                  onChange={(e) => setForm((f) => ({ ...f, require_approval: e.target.checked }))}
                />
                <span>Chờ duyệt tay trước khi gửi</span>
              </label>

              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={form.active}
                  onChange={(e) => setForm((f) => ({ ...f, active: e.target.checked }))}
                />
                <span>Đang hoạt động</span>
              </label>
            </div>

            <div className="form-actions">
              <button className="btn btn-secondary" type="button" onClick={closeForm} disabled={saving}>
                Hủy
              </button>
              <button className="btn btn-primary" type="submit" disabled={saving}>
                {saving ? 'Đang lưu...' : editingId === null ? 'Tạo lớp học' : 'Lưu thay đổi'}
              </button>
            </div>
          </form>
        </div>
      )}

      <div className="card">
        {loading ? (
          <div className="empty-state">Đang tải danh sách lớp học...</div>
        ) : classes.length === 0 ? (
          <div className="empty-state">
            <div style={{ display: 'inline-flex', width: 44, height: 44, borderRadius: 12, background: 'var(--primary-soft)', color: 'var(--primary)', alignItems: 'center', justifyContent: 'center', marginBottom: 10 }}>
              <IconClasses width={22} height={22} />
            </div>
            <div>
              Chưa có lớp học nào. Bấm <strong>&ldquo;+ Thêm lớp học&rdquo;</strong> để bắt đầu.
            </div>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Tên lớp</th>
                  <th>Tên nhóm Zalo</th>
                  <th>Giờ kết thúc</th>
                  <th>Khoảng chờ</th>
                  <th>Chế độ gửi</th>
                  <th>Trạng thái</th>
                  <th style={{ width: 130 }}>Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {classes.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <strong>{item.name}</strong>
                    </td>
                    <td>
                      <span className="mono-tag">{item.zalo_group_name}</span>
                    </td>
                    <td>{item.default_end_time}</td>
                    <td>{item.grace_minutes} phút</td>
                    <td>
                      {item.require_approval ? (
                        <span className="badge badge-warning">Chờ duyệt tay</span>
                      ) : (
                        <span className="badge badge-primary">Tự động</span>
                      )}
                    </td>
                    <td>
                      {item.active ? (
                        <span className="badge badge-success">Hoạt động</span>
                      ) : (
                        <span className="badge badge-muted">Tạm tắt</span>
                      )}
                    </td>
                    <td>
                      <div className="row-actions">
                        <button
                          className="btn btn-secondary btn-sm"
                          type="button"
                          onClick={() => openEdit(item)}
                        >
                          Sửa
                        </button>
                        <button
                          className="btn btn-danger btn-sm"
                          type="button"
                          onClick={() => void handleDelete(item)}
                        >
                          Xóa
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ConfirmModal
        open={Boolean(deleteDialog)}
        title={
          deleteDialog?.type === 'single'
            ? `Xóa lớp "${deleteDialog.item.name}"?`
            : deleteDialog?.type === 'force_single'
              ? `Xóa luôn lớp "${deleteDialog.item.name}" và lịch học?`
              : 'Xóa toàn bộ lớp học?'
        }
        description={
          deleteDialog?.type === 'single' ? (
            <p style={{ margin: 0 }}>
              Bạn chắc chắn muốn xóa lớp <strong>{deleteDialog.item.name}</strong> (nhóm{' '}
              <strong>{deleteDialog.item.zalo_group_name}</strong>)?
            </p>
          ) : deleteDialog?.type === 'force_single' ? (
            <p style={{ margin: 0 }}>
              Lớp <strong>{deleteDialog.item.name}</strong> hiện đang có buổi học liên kết. Bạn có muốn xóa lớp này{' '}
              <strong>cùng toàn bộ buổi học của lớp</strong> không?
            </p>
          ) : (
            <p style={{ margin: 0 }}>
              Toàn bộ <strong>{classes.length}</strong> lớp học, cùng tất cả buổi học và mẫu tin riêng gắn với lớp sẽ bị xóa vĩnh viễn. Không thể hoàn tác!
            </p>
          )
        }
        confirmLabel={
          deleteDialog?.type === 'force_single'
            ? 'Xóa lớp & lịch học'
            : deleteDialog?.type === 'all'
              ? 'Xác nhận xóa toàn bộ lớp'
              : 'Xác nhận xóa'
        }
        busy={deleting}
        onCancel={() => setDeleteDialog(null)}
        onConfirm={() => void handleConfirmDelete()}
      />
    </section>
  );
}
