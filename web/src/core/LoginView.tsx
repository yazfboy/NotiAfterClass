import { useState, type FormEvent } from 'react';
import type { AuthUser } from '../../../shared/src/contracts.js';
import { ApiError, authApi } from './api.js';
import { isStaticDemoMode } from './demoBackend.js';

interface LoginViewProps {
  onSuccess: (user: AuthUser) => void;
}

export function LoginView({ onSuccess }: LoginViewProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const demoMode = isStaticDemoMode();

  async function doLogin(u: string, p: string) {
    setError(null);
    setSubmitting(true);
    try {
      const res = await authApi.login(u.trim(), p);
      setPassword('');
      onSuccess(res.user);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Không thể kết nối tới máy chủ.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await doLogin(username, password);
  }

  return (
    <main className="login-shell">
      <section className="login-card" aria-labelledby="login-heading">
        <div className="login-header">
          <div className="brand-mark" aria-hidden="true">NA</div>
          <h1 id="login-heading" className="login-title">NotiAfterClass</h1>
          <p className="login-sub">Đăng nhập quản trị để điều phối thông báo lớp học qua Zalo</p>
        </div>

        {error && (
          <div className="alert alert-error" role="alert">
            {error}
          </div>
        )}

        <form className="login-form" onSubmit={handleSubmit}>
          <div className="form-field">
            <label htmlFor="login-username">Tên đăng nhập</label>
            <input
              id="login-username"
              name="username"
              className="input"
              type="text"
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
              autoFocus
            />
          </div>

          <div className="form-field">
            <label htmlFor="login-password">Mật khẩu</label>
            <input
              id="login-password"
              name="password"
              className="input"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>

          <button className="btn btn-primary" type="submit" disabled={submitting}>
            {submitting ? 'Đang đăng nhập...' : 'Đăng nhập'}
          </button>

          {demoMode && (
            <div className="alert alert-info" style={{ marginTop: 12, fontSize: 13 }}>
              <p style={{ margin: '0 0 8px' }}>
                <strong>Bản Demo tĩnh (GitHub Pages):</strong> Dữ liệu lưu trên trình duyệt của bạn và mô phỏng gửi Zalo (không kết nối Zalo thật).
                Tài khoản thử: <code>admin</code> / <code>admin123</code>.
              </p>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={submitting}
                onClick={() => void doLogin('admin', 'admin123')}
              >
                Đăng nhập nhanh (Demo)
              </button>
            </div>
          )}
        </form>
      </section>
    </main>
  );
}
