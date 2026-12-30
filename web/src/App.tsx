import { useEffect, useState } from 'react';
import type { AuthUser } from '../../shared/src/contracts.js';
import { authApi, onUnauthorized } from './core/api.js';
import { ClassesView } from './core/ClassesView.js';
import { isDesktopEnvironment } from './core/desktopBridge.js';
import { LoginView } from './core/LoginView.js';
import { ExcelFeature } from './features/excel/index.js';
import { QueueFeature } from './features/queue/index.js';
import { TemplatesFeature } from './features/templates/index.js';
import { TodayFeature } from './features/today/index.js';
import { ZaloFeature } from './features/zalo/index.js';

type TabKey = 'today' | 'queue' | 'excel' | 'classes' | 'templates' | 'zalo';

const NAV_ITEMS: { key: TabKey; label: string }[] = [
  { key: 'today', label: 'Hôm nay' },
  { key: 'queue', label: 'Hàng đợi' },
  { key: 'excel', label: 'Nhập Excel' },
  { key: 'classes', label: 'Lớp học' },
  { key: 'templates', label: 'Template' },
  { key: 'zalo', label: 'Kết nối Zalo & Nhật ký' },
];

export function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [desktopMode, setDesktopMode] = useState<boolean>(() => isDesktopEnvironment());
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [activeTab, setActiveTab] = useState<TabKey>(() => (isDesktopEnvironment() ? 'today' : 'classes'));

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
              <p className="brand-sub">Thông báo sau buổi học qua Zalo • Giờ VN (UTC+7)</p>
            </div>
          </div>
          <div className="header-actions">
            {desktopMode ? (
              <span className="user-pill">App Desktop • Chạy nền</span>
            ) : (
              <>
                <span className="user-pill">Tài khoản: {user.username}</span>
                <button className="btn btn-secondary btn-sm" type="button" onClick={() => void handleLogout()}>
                  Đăng xuất
                </button>
              </>
            )}
          </div>
        </div>

        <nav className="app-nav" aria-label="Điều hướng chính">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.key}
              type="button"
              className={`nav-tab${activeTab === item.key ? ' active' : ''}`}
              aria-current={activeTab === item.key ? 'page' : undefined}
              onClick={() => setActiveTab(item.key)}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </header>

      <main className="app-main">
        {activeTab === 'today' && <TodayFeature onNavigate={setActiveTab} />}
        {activeTab === 'queue' && <QueueFeature />}
        {activeTab === 'excel' && <ExcelFeature />}
        {activeTab === 'classes' && <ClassesView />}
        {activeTab === 'templates' && <TemplatesFeature />}
        {activeTab === 'zalo' && <ZaloFeature />}
      </main>
    </div>
  );
}

export default App;
