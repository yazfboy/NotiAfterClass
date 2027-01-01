import { useEffect, useState } from 'react';
import type { AuthUser, ZaloMode } from '../../shared/src/contracts.js';
import { ApiError, apiFetch, authApi, onUnauthorized } from './core/api.js';
import { ClassesView } from './core/ClassesView.js';
import { ConfirmModal } from './core/ConfirmModal.js';
import { DataManagerModal } from './core/DataManagerModal.js';
import { isDesktopEnvironment } from './core/desktopBridge.js';
import { ErrorBoundary } from './core/ErrorBoundary.js';
import {
  IconAlert,
  IconClasses,
  IconExcel,
  IconHome,
  IconQueue,
  IconSliders,
  IconTemplate,
  IconZalo,
} from './core/Icons.js';
import { LoginView } from './core/LoginView.js';
import { ExcelFeature } from './features/excel/index.js';
import { QueueFeature } from './features/queue/index.js';
import { TemplatesFeature } from './features/templates/index.js';
import { TodayFeature } from './features/today/index.js';
import { ZaloFeature } from './features/zalo/index.js';

type TabKey = 'today' | 'queue' | 'excel' | 'classes' | 'templates' | 'zalo';

const NAV_ITEMS: { key: TabKey; label: string; icon: typeof IconHome }[] = [
  { key: 'today', label: 'Hôm nay', icon: IconHome },
  { key: 'queue', label: 'Hàng đợi', icon: IconQueue },
  { key: 'excel', label: 'Nhập Excel', icon: IconExcel },
  { key: 'classes', label: 'Lớp học', icon: IconClasses },
  { key: 'templates', label: 'Template', icon: IconTemplate },
  { key: 'zalo', label: 'Kết nối Zalo & Nhật ký', icon: IconZalo },
];

export function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [desktopMode, setDesktopMode] = useState<boolean>(() => isDesktopEnvironment());
  const [zaloMode, setZaloMode] = useState<ZaloMode | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [activeTab, setActiveTab] = useState<TabKey>(() => (isDesktopEnvironment() ? 'today' : 'classes'));
  const [queueInitialStatus, setQueueInitialStatus] = useState<string>('all');
  const [dataManagerOpen, setDataManagerOpen] = useState(false);
  const [dataVersion, setDataVersion] = useState(0);
  const [globalNotice, setGlobalNotice] = useState<string | null>(null);
  const [confirmEnableReal, setConfirmEnableReal] = useState(false);
  const [switchingReal, setSwitchingReal] = useState(false);

  useEffect(() => {
    onUnauthorized(() => {
      if (!desktopMode) {
        setUser(null);
      }
    });
    return () => onUnauthorized(null);
  }, [desktopMode]);

  useEffect(() => {
    let active = true;
    Promise.all([
      authApi.health().catch(() => null),
      authApi.me().catch(() => null),
    ])
      .then(([healthRes, meRes]) => {
        if (!active) return;
        const isDesktop = isDesktopEnvironment() || Boolean(healthRes?.desktop_mode);
        setDesktopMode(isDesktop);
        if (healthRes?.zalo_mode) {
          setZaloMode(healthRes.zalo_mode);
        }
        if (isDesktop) {
          setActiveTab('today');
        }
        if (meRes?.user) {
          setUser(meRes.user);
        } else {
          setUser(null);
        }
      })
      .finally(() => {
        if (active) setCheckingAuth(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleLogout() {
    try {
      await authApi.logout();
    } catch {
      // Clear local state regardless
    } finally {
      setUser(null);
    }
  }

  function handleNavigate(tab: TabKey, options?: { status?: string }) {
    setGlobalNotice(null);
    if (tab === 'queue') {
      setQueueInitialStatus(options?.status ?? 'all');
    }
    setActiveTab(tab);
  }

  function handleDataChanged(message: string) {
    setDataVersion((v) => v + 1);
    setGlobalNotice(message);
    authApi
      .health()
      .then((h) => {
        if (h.zalo_mode) setZaloMode(h.zalo_mode);
      })
      .catch(() => {});
  }

  async function handleEnableRealMode() {
    setSwitchingReal(true);
    try {
      const res = await apiFetch<{ mode: ZaloMode }>('/api/zalo/mode', {
        method: 'PUT',
        body: JSON.stringify({ mode: 'real' }),
      });
      setZaloMode(res.mode);
      setDataVersion((v) => v + 1);
      setGlobalNotice('Đã chuyển sang chế độ Gửi Zalo thật. Hãy đảm bảo bạn đã quét QR Zalo Web trước khi đến giờ gửi.');
      setConfirmEnableReal(false);
    } catch (err) {
      setGlobalNotice(err instanceof ApiError ? err.message : 'Không thể chuyển sang chế độ Gửi Zalo thật.');
      setConfirmEnableReal(false);
    } finally {
      setSwitchingReal(false);
    }
  }

  if (checkingAuth) {
    return <div className="center-loading">Đang kiểm tra phiên đăng nhập...</div>;
  }

  if (!user) {
    return (
      <LoginView
        onSuccess={(loggedInUser) => {
          setUser(loggedInUser);
        }}
      />
    );
  }

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="header-inner">
          <div className="brand">
            <div className="brand-mark" aria-hidden="true">NA</div>
            <div>
              <p className="brand-title">NotiAfterClass</p>
              <p className="brand-sub">Tự động gửi thông báo sau buổi học qua Zalo</p>
            </div>
          </div>
          <div className="header-actions">
            {zaloMode && (
              <span
                className={`mode-pill ${zaloMode === 'real' ? 'mode-pill-real' : 'mode-pill-safe'}`}
                title="Chế độ gửi Zalo hiện tại"
              >
                {zaloMode === 'real' ? 'Zalo thật' : 'Chạy thử'}
              </span>
            )}
            <button
              className="btn btn-secondary btn-sm"
              type="button"
              data-testid="open-data-manager-btn"
              onClick={() => setDataManagerOpen(true)}
            >
              <IconSliders width={15} height={15} />
              Dọn dẹp / Reset
            </button>
            {desktopMode ? (
              <span className="user-pill">Desktop</span>
            ) : (
              <>
                <span className="user-pill">{user.username}</span>
                <button className="btn btn-secondary btn-sm" type="button" onClick={() => void handleLogout()}>
                  Đăng xuất
                </button>
              </>
            )}
          </div>
        </div>

        <nav className="app-nav" aria-label="Điều hướng chính">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.key}
                type="button"
                className={`nav-tab${activeTab === item.key ? ' active' : ''}`}
                aria-current={activeTab === item.key ? 'page' : undefined}
                onClick={() => handleNavigate(item.key)}
              >
                <Icon width={16} height={16} />
                {item.label}
              </button>
            );
          })}
        </nav>
      </header>

      <main className="app-main">
        {zaloMode === 'dry-run' && (
          <div className="dry-run-banner" role="status" data-testid="dry-run-warning-banner">
            <span className="dry-run-banner-text" style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <IconAlert width={18} height={18} />
              <span>
                Đang ở chế độ <strong>Chạy thử</strong> — Lịch đến giờ sẽ chỉ mô phỏng,{' '}
                <strong>chưa gửi vào Zalo thật</strong>.
              </span>
            </span>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              data-testid="banner-switch-real-btn"
              onClick={() => setConfirmEnableReal(true)}
            >
              Bật Gửi Zalo thật
            </button>
          </div>
        )}
        {globalNotice && (
          <div className="alert alert-success global-notice" role="status">
            <span>{globalNotice}</span>
            <button
              type="button"
              className="notice-dismiss"
              aria-label="Ẩn thông báo"
              onClick={() => setGlobalNotice(null)}
            >
              ✕
            </button>
          </div>
        )}
        <ErrorBoundary key={activeTab} fallbackTitle="Đã xảy ra lỗi khi hiển thị mục này">
          {activeTab === 'today' && (
            <TodayFeature
              key={`today-${dataVersion}`}
              onNavigate={handleNavigate}
              onOpenDataManager={() => setDataManagerOpen(true)}
              onDataChanged={handleDataChanged}
              onModeChange={(mode) => setZaloMode(mode)}
            />
          )}
          {activeTab === 'queue' && (
            <QueueFeature
              key={`queue-${dataVersion}-${queueInitialStatus}`}
              initialStatus={queueInitialStatus}
            />
          )}
          {activeTab === 'excel' && <ExcelFeature key={`excel-${dataVersion}`} />}
          {activeTab === 'classes' && <ClassesView key={`classes-${dataVersion}`} />}
          {activeTab === 'templates' && <TemplatesFeature key={`templates-${dataVersion}`} />}
          {activeTab === 'zalo' && (
            <ZaloFeature
              key={`zalo-${dataVersion}`}
              onModeChange={(mode) => setZaloMode(mode)}
            />
          )}
        </ErrorBoundary>
      </main>

      <DataManagerModal
        open={dataManagerOpen}
        onClose={() => setDataManagerOpen(false)}
        onDataChanged={handleDataChanged}
      />

      <ConfirmModal
        open={confirmEnableReal}
        title="Bật chế độ Gửi Zalo thật?"
        description={
          <p style={{ margin: 0 }}>
            Khi bật chế độ này, mọi buổi học đến giờ sẽ gửi thật vào đúng nhóm Zalo đã cấu hình. Hãy chắc chắn bạn đã quét mã QR và gửi thử nhóm Test thành công.
          </p>
        }
        confirmLabel="Bật Gửi Zalo thật"
        danger={false}
        busy={switchingReal}
        onCancel={() => setConfirmEnableReal(false)}
        onConfirm={() => void handleEnableRealMode()}
      />
    </div>
  );
}

export default App;
