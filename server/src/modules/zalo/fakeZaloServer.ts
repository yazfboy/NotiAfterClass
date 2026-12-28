import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import crypto from 'node:crypto';

export interface FakeZaloGroup {
  id: string;
  name: string;
}

export interface FakeZaloMessage {
  id: number;
  groupId: string;
  groupName: string;
  text: string;
  sentAt: string;
}

export interface FakeZaloAuthState {
  requireQrAuth: boolean;
  scanApproved: boolean;
  logoutNonce: string | null;
  accountName: string;
  qrToken: string;
}

export interface FakeZaloServerOptions {
  port?: number;
  host?: string;
  requireQrAuth?: boolean;
  accountName?: string;
}

export interface FakeZaloServerInstance {
  readonly url: string;
  readonly port: number;
  addGroup(name: string): FakeZaloGroup;
  setGroups(names: string[]): FakeZaloGroup[];
  getGroups(): FakeZaloGroup[];
  getMessages(groupName?: string): FakeZaloMessage[];
  setRequireQrAuth(enabled: boolean, options?: { resetAuth?: boolean }): FakeZaloAuthState;
  approveQrScan(accountName?: string): FakeZaloAuthState;
  logout(): FakeZaloAuthState;
  getAuthState(): FakeZaloAuthState;
  reset(options?: { includeAuth?: boolean }): void;
  close(): Promise<void>;
}

const FAKE_ZALO_HTML = `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Fake Zalo Web (Local Test)</title>
  <style>
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; height: 100%; font-family: 'Segoe UI', system-ui, sans-serif; background: #eef2f6; color: #0f172a; }
    .hidden { display: none !important; }
    .auth-loading { min-height: 100vh; display: flex; align-items: center; justify-content: center; color: #475569; font-size: 0.95rem; }
    .qr-screen { min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 20px; background: linear-gradient(135deg, #e8f1ff 0%, #f4f7fb 100%); }
    .qr-card { width: 100%; max-width: 390px; background: #fff; border: 1px solid #dbe2ea; border-radius: 16px; box-shadow: 0 12px 32px rgba(15,23,42,0.1); padding: 28px 24px; text-align: center; }
    .qr-brand { display: inline-flex; align-items: center; justify-content: center; padding: 5px 12px; border-radius: 999px; background: #0068ff; color: #fff; font-weight: 700; font-size: 0.85rem; margin-bottom: 12px; }
    .qr-title { margin: 0 0 6px; font-size: 1.18rem; font-weight: 700; }
    .qr-sub { margin: 0 0 18px; color: #475569; font-size: 0.88rem; }
    .qr-box { display: inline-flex; flex-direction: column; align-items: center; justify-content: center; padding: 16px; background: #fff; border: 2px solid #dbe2ea; border-radius: 12px; }
    .qr-box svg { display: block; width: 210px; height: 210px; }
    .qr-note { margin-top: 14px; font-size: 0.8rem; color: #64748b; }
    .shell { display: flex; height: 100vh; max-width: 1120px; margin: 0 auto; background: #fff; box-shadow: 0 2px 16px rgba(15,23,42,0.08); }
    .sidebar { width: 300px; border-right: 1px solid #dbe2ea; display: flex; flex-direction: column; background: #f8fafc; }
    .sidebar-header { padding: 14px 16px; background: #0068ff; color: #fff; font-weight: 700; font-size: 0.98rem; display: flex; justify-content: space-between; align-items: center; }
    .sidebar-account { font-size: 0.72rem; font-weight: 500; opacity: 0.92; }
    .search-box { padding: 10px 12px; border-bottom: 1px solid #dbe2ea; }
    .search-box input { width: 100%; padding: 8px 10px; border: 1px solid #cbd5e1; border-radius: 8px; font-size: 0.9rem; outline: none; }
    .search-box input:focus { border-color: #0068ff; box-shadow: 0 0 0 2px rgba(0,104,255,0.18); }
    .group-list { flex: 1; overflow-y: auto; padding: 6px; }
    .group-item { width: 100%; text-align: left; border: none; background: transparent; padding: 11px 12px; border-radius: 8px; cursor: pointer; font-size: 0.93rem; display: flex; align-items: center; gap: 10px; color: #0f172a; }
    .group-item:hover { background: #e8f0fe; }
    .group-item.active { background: #dbeafe; font-weight: 600; color: #0052cc; }
    .avatar { width: 34px; height: 34px; border-radius: 50%; background: #0068ff; color: #fff; display: inline-flex; align-items: center; justify-content: center; font-weight: 700; font-size: 0.85rem; flex-shrink: 0; }
    .empty-groups { padding: 20px 14px; text-align: center; color: #64748b; font-size: 0.88rem; }
    .chat-pane { flex: 1; display: flex; flex-direction: column; min-width: 0; }
    .chat-header { padding: 14px 18px; border-bottom: 1px solid #dbe2ea; font-weight: 700; font-size: 1rem; background: #fff; display: flex; justify-content: space-between; align-items: center; }
    .badge { font-size: 0.72rem; padding: 2px 8px; border-radius: 999px; background: #e0f2fe; color: #0369a1; font-weight: 600; }
    .message-list { flex: 1; overflow-y: auto; padding: 18px; background: #f1f5f9; display: flex; flex-direction: column; gap: 10px; }
    .message-item { align-self: flex-end; max-width: 78%; background: #e5efff; border: 1px solid #bfdbfe; border-radius: 12px; padding: 10px 14px; white-space: pre-wrap; word-break: break-word; font-size: 0.93rem; line-height: 1.45; }
    .empty-chat { margin: auto; color: #64748b; font-size: 0.92rem; text-align: center; }
    .composer { border-top: 1px solid #dbe2ea; padding: 12px 14px; display: flex; gap: 10px; background: #fff; align-items: flex-end; }
    .composer textarea { flex: 1; resize: none; min-height: 46px; max-height: 140px; padding: 9px 11px; border: 1px solid #cbd5e1; border-radius: 8px; font: inherit; font-size: 0.93rem; }
    .composer textarea:focus { outline: none; border-color: #0068ff; }
    .composer button { padding: 10px 18px; background: #0068ff; color: #fff; border: none; border-radius: 8px; font-weight: 600; cursor: pointer; font-size: 0.92rem; }
    .composer button:disabled { opacity: 0.5; cursor: not-allowed; }
  </style>
</head>
<body data-auth-state="loading">
  <div id="auth-loading" class="auth-loading">Đang kiểm tra phiên đăng nhập...</div>

  <div id="qr-screen" data-testid="qr-screen" class="qr-screen hidden">
    <div class="qr-card">
      <div class="qr-brand">Fake Zalo Web</div>
      <h1 class="qr-title">Đăng nhập bằng mã QR</h1>
      <p class="qr-sub">Mở ứng dụng Zalo (mô phỏng) để quét mã QR dưới đây và xác nhận đăng nhập.</p>
      <div id="qr-code" data-testid="qr-code" class="qr-box"></div>
      <div class="qr-note">Môi trường thử nghiệm cục bộ — không kết nối Zalo thật.</div>
    </div>
  </div>

  <div id="chat-shell" class="shell hidden">
    <aside class="sidebar">
      <div class="sidebar-header">
        <span>Fake Zalo Web</span>
        <span id="account-label" class="sidebar-account"></span>
      </div>
      <div class="search-box">
        <input id="group-search" data-testid="group-search" type="text" placeholder="Tìm kiếm nhóm..." autocomplete="off" />
      </div>
      <div id="group-list" data-testid="group-list" class="group-list"></div>
    </aside>
    <main class="chat-pane">
      <div class="chat-header">
        <span id="active-group-name" data-testid="active-group-name">Chưa chọn nhóm</span>
        <span class="badge">Môi trường thử nghiệm</span>
      </div>
      <div id="message-list" data-testid="message-list" class="message-list">
        <div class="empty-chat">Chọn một nhóm ở bên trái để xem hội thoại.</div>
      </div>
      <form id="composer-form" class="composer">
        <textarea id="message-input" data-testid="message-input" placeholder="Nhập tin nhắn..." disabled></textarea>
        <button id="send-button" data-testid="send-button" type="submit" disabled>Gửi</button>
      </form>
    </main>
  </div>

  <script>
    (function () {
      let groups = [];
      let activeGroup = null;
      let sending = false;
      let pollTimer = null;
      let groupsLoaded = false;

      const loadingEl = document.getElementById('auth-loading');
      const qrScreenEl = document.getElementById('qr-screen');
      const qrCodeEl = document.getElementById('qr-code');
      const chatShellEl = document.getElementById('chat-shell');
      const accountLabelEl = document.getElementById('account-label');
      const searchEl = document.getElementById('group-search');
      const groupListEl = document.getElementById('group-list');
      const activeGroupNameEl = document.getElementById('active-group-name');
      const messageListEl = document.getElementById('message-list');
      const messageInputEl = document.getElementById('message-input');
      const sendButtonEl = document.getElementById('send-button');
      const composerFormEl = document.getElementById('composer-form');

      function hasAuthCookie() {
        return document.cookie.split(';').some((part) => part.trim() === 'fake_zalo_logged_in=1');
      }

      async function syncCookie(loggedIn) {
        try {
          await fetch('/api/auth/cookie', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ loggedIn }),
          });
        } catch {
          // ignore
        }
      }

      function hashString(str) {
        let h = 2166136261;
        for (let i = 0; i < str.length; i++) {
          h ^= str.charCodeAt(i);
          h = Math.imul(h, 16777619);
        }
        return h >>> 0;
      }

      function isFinderCell(r, c, size) {
        const inTopLeft = r < 7 && c < 7;
        const inTopRight = r < 7 && c >= size - 7;
        const inBottomLeft = r >= size - 7 && c < 7;
        if (!inTopLeft && !inTopRight && !inBottomLeft) return null;
        const lr = inBottomLeft ? r - (size - 7) : r;
        const lc = inTopRight ? c - (size - 7) : c;
        if (lr === 0 || lr === 6 || lc === 0 || lc === 6) return true;
        if (lr >= 2 && lr <= 4 && lc >= 2 && lc <= 4) return true;
        return false;
      }

      function renderQrSvg(token) {
        const size = 21;
        const cell = 10;
        const pad = 10;
        const total = size * cell + pad * 2;
        let seed = hashString(token || 'fake-qr');
        const rects = [];
        for (let r = 0; r < size; r++) {
          for (let c = 0; c < size; c++) {
            const finder = isFinderCell(r, c, size);
            let dark = false;
            if (finder !== null) {
              dark = finder;
            } else if (
              (r < 8 && c < 8) ||
              (r < 8 && c >= size - 8) ||
              (r >= size - 8 && c < 8)
            ) {
              dark = false;
            } else {
              seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
              dark = (seed & 1) === 1;
            }
            if (dark) {
              rects.push(
                '<rect x="' + (pad + c * cell) + '" y="' + (pad + r * cell) + '" width="' + cell + '" height="' + cell + '" fill="#0f172a" />'
              );
            }
          }
        }
        qrCodeEl.innerHTML =
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + total + ' ' + total + '" role="img" aria-label="Mã QR đăng nhập Fake Zalo Web">' +
          '<rect width="' + total + '" height="' + total + '" fill="#ffffff" />' +
          rects.join('') +
          '</svg>';
        qrCodeEl.setAttribute('data-qr-ready', 'true');
      }

      function showQrScreen(qrToken) {
        document.body.setAttribute('data-auth-state', 'qr_required');
        loadingEl.classList.add('hidden');
        chatShellEl.classList.add('hidden');
        qrScreenEl.classList.remove('hidden');
        renderQrSvg(qrToken);
        if (!pollTimer) {
          pollTimer = setInterval(() => {
            void checkAuth(false);
          }, 800);
        }
      }

      async function showChatShell(accountName) {
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
        document.body.setAttribute('data-auth-state', 'connected');
        loadingEl.classList.add('hidden');
        qrScreenEl.classList.add('hidden');
        chatShellEl.classList.remove('hidden');
        accountLabelEl.textContent = accountName || 'Fake Zalo Account';
        if (!groupsLoaded) {
          groupsLoaded = true;
          await loadGroups();
        }
      }

      async function checkAuth(initial) {
        try {
          const res = await fetch('/api/auth/status');
          const auth = await res.json();

          if (!auth.requireQrAuth) {
            await showChatShell(auth.accountName || 'Fake Zalo Account');
            return;
          }

          if (auth.scanApproved) {
            localStorage.setItem('fake_zalo_logged_in', '1');
            localStorage.setItem('fake_zalo_account', auth.accountName || 'Fake Zalo Account');
            localStorage.setItem('fake_zalo_logout_nonce', auth.logoutNonce || '');
            await syncCookie(true);
            await showChatShell(auth.accountName || 'Fake Zalo Account');
            return;
          }

          const storedLoggedIn = localStorage.getItem('fake_zalo_logged_in') === '1' || hasAuthCookie();
          const storedNonce = localStorage.getItem('fake_zalo_logout_nonce') || '';
          const storedAccount = localStorage.getItem('fake_zalo_account') || auth.accountName || 'Fake Zalo Account';

          const isValidSession =
            storedLoggedIn && (auth.logoutNonce === null || storedNonce === auth.logoutNonce);

          if (isValidSession) {
            localStorage.setItem('fake_zalo_logged_in', '1');
            localStorage.setItem('fake_zalo_account', storedAccount);
            await showChatShell(storedAccount);
            return;
          }

          if (storedLoggedIn && !isValidSession) {
            localStorage.removeItem('fake_zalo_logged_in');
            localStorage.removeItem('fake_zalo_logout_nonce');
            localStorage.removeItem('fake_zalo_account');
            await syncCookie(false);
          }

          showQrScreen(auth.qrToken);
        } catch {
          if (initial) {
            loadingEl.textContent = 'Không thể kết nối Fake Zalo Web.';
          }
        }
      }

      function renderGroups() {
        const query = searchEl.value.trim().toLowerCase();
        const filtered = query
          ? groups.filter((g) => g.name.toLowerCase().includes(query))
          : groups;

        groupListEl.innerHTML = '';
        if (filtered.length === 0) {
          const empty = document.createElement('div');
          empty.className = 'empty-groups';
          empty.textContent = query ? 'Không tìm thấy nhóm phù hợp.' : 'Chưa có nhóm nào.';
          groupListEl.appendChild(empty);
          return;
        }

        for (const group of filtered) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'group-item' + (activeGroup && activeGroup.id === group.id ? ' active' : '');
          btn.setAttribute('data-testid', 'group-item');
          btn.setAttribute('data-group-id', group.id);
          btn.setAttribute('data-group-name', group.name);

          const avatar = document.createElement('span');
          avatar.className = 'avatar';
          avatar.textContent = group.name.trim().slice(0, 1).toUpperCase() || 'G';

          const label = document.createElement('span');
          label.className = 'group-name';
          label.textContent = group.name;

          btn.appendChild(avatar);
          btn.appendChild(label);
          btn.addEventListener('click', () => selectGroup(group));
          groupListEl.appendChild(btn);
        }
      }

      async function loadMessages(group) {
        messageListEl.removeAttribute('data-loaded-group-id');
        const res = await fetch('/api/messages?groupId=' + encodeURIComponent(group.id));
        const data = await res.json();
        const messages = Array.isArray(data.messages) ? data.messages : [];
        messageListEl.innerHTML = '';
        if (messages.length === 0) {
          const empty = document.createElement('div');
          empty.className = 'empty-chat';
          empty.textContent = 'Chưa có tin nhắn nào trong nhóm này.';
          messageListEl.appendChild(empty);
          messageListEl.setAttribute('data-loaded-group-id', group.id);
          return;
        }
        for (const msg of messages) {
          const bubble = document.createElement('div');
          bubble.className = 'message-item';
          bubble.setAttribute('data-testid', 'message-item');
          bubble.setAttribute('data-message-id', String(msg.id));
          bubble.textContent = msg.text;
          messageListEl.appendChild(bubble);
        }
        messageListEl.scrollTop = messageListEl.scrollHeight;
        messageListEl.setAttribute('data-loaded-group-id', group.id);
      }

      async function selectGroup(group) {
        activeGroup = group;
        activeGroupNameEl.textContent = group.name;
        activeGroupNameEl.setAttribute('data-active-group-id', group.id);
        messageListEl.removeAttribute('data-loaded-group-id');
        messageInputEl.disabled = false;
        sendButtonEl.disabled = false;
        renderGroups();
        await loadMessages(group);
      }

      async function loadGroups() {
        const res = await fetch('/api/groups');
        const data = await res.json();
        groups = Array.isArray(data.groups) ? data.groups : [];
        renderGroups();
      }

      searchEl.addEventListener('input', renderGroups);

      composerFormEl.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (!activeGroup || sending) return;
        const text = messageInputEl.value;
        if (!text.trim()) return;

        sending = true;
        sendButtonEl.disabled = true;
        try {
          const res = await fetch('/api/messages', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ groupId: activeGroup.id, text }),
          });
          if (res.ok) {
            messageInputEl.value = '';
            await loadMessages(activeGroup);
          }
        } finally {
          sending = false;
          sendButtonEl.disabled = false;
        }
      });

      void checkAuth(true);
    })();
  </script>
</body>
</html>`;

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw) as unknown;
        resolve(typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, payload: unknown, extraHeaders?: Record<string, string>): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

export async function createFakeZaloServer(options: FakeZaloServerOptions = {}): Promise<FakeZaloServerInstance> {
  const host = options.host ?? '127.0.0.1';
  const requestedPort = options.port ?? 0;

  let groups: FakeZaloGroup[] = [];
  let messages: FakeZaloMessage[] = [];
  let nextMessageId = 1;

  let requireQrAuth = options.requireQrAuth ?? false;
  let scanApproved = false;
  let logoutNonce: string | null = null;
  let accountName = options.accountName ?? 'Fake Zalo Account';
  let qrToken = `qr_${crypto.randomBytes(6).toString('hex')}`;

  function getAuthState(): FakeZaloAuthState {
    return {
      requireQrAuth,
      scanApproved,
      logoutNonce,
      accountName,
      qrToken,
    };
  }

  function setRequireQrAuth(enabled: boolean, opts: { resetAuth?: boolean } = {}): FakeZaloAuthState {
    requireQrAuth = enabled;
    if (enabled && (opts.resetAuth ?? false)) {
      scanApproved = false;
      logoutNonce = crypto.randomBytes(4).toString('hex');
      qrToken = `qr_${crypto.randomBytes(6).toString('hex')}`;
    } else if (!enabled) {
      scanApproved = false;
    }
    return getAuthState();
  }

  function approveQrScan(nextAccountName?: string): FakeZaloAuthState {
    if (nextAccountName && nextAccountName.trim()) {
      accountName = nextAccountName.trim();
    }
    scanApproved = true;
    return getAuthState();
  }

  function logout(): FakeZaloAuthState {
    requireQrAuth = true;
    scanApproved = false;
    logoutNonce = crypto.randomBytes(4).toString('hex');
    qrToken = `qr_${crypto.randomBytes(6).toString('hex')}`;
    return getAuthState();
  }

  function addGroup(name: string): FakeZaloGroup {
    const trimmed = name.trim();
    const existing = groups.find((g) => g.name === trimmed);
    if (existing) {
      return existing;
    }
    const created: FakeZaloGroup = {
      id: `grp_${crypto.randomBytes(6).toString('hex')}`,
      name: trimmed,
    };
    groups.push(created);
    return created;
  }

  function addGroupAllowDuplicate(name: string): FakeZaloGroup {
    const trimmed = name.trim();
    const created: FakeZaloGroup = {
      id: `grp_${crypto.randomBytes(6).toString('hex')}`,
      name: trimmed,
    };
    groups.push(created);
    return created;
  }

  function setGroups(names: string[]): FakeZaloGroup[] {
    groups = names
      .map((n) => n.trim())
      .filter(Boolean)
      .map((name) => ({
        id: `grp_${crypto.randomBytes(6).toString('hex')}`,
        name,
      }));
    return [...groups];
  }

  function getMessages(groupName?: string): FakeZaloMessage[] {
    if (groupName === undefined) return [...messages];
    const target = groupName.trim();
    return messages.filter((m) => m.groupName === target);
  }

  function reset(opts: { includeAuth?: boolean } = {}): void {
    groups = [];
    messages = [];
    nextMessageId = 1;
    if (opts.includeAuth) {
      requireQrAuth = options.requireQrAuth ?? false;
      scanApproved = false;
      logoutNonce = null;
      accountName = options.accountName ?? 'Fake Zalo Account';
      qrToken = `qr_${crypto.randomBytes(6).toString('hex')}`;
    }
  }

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? host}`);
      const pathname = reqUrl.pathname;
      const method = req.method ?? 'GET';

      if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': Buffer.byteLength(FAKE_ZALO_HTML),
        });
        res.end(FAKE_ZALO_HTML);
        return;
      }

      if (method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, {
          ok: true,
          groups: groups.length,
          messages: messages.length,
          requireQrAuth,
          scanApproved,
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/auth/status') {
        sendJson(res, 200, getAuthState());
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/require-qr') {
        const body = await readJsonBody(req);
        const enabled = body.enabled !== false;
        const resetAuth = body.resetAuth === true;
        sendJson(res, 200, setRequireQrAuth(enabled, { resetAuth }));
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/scan') {
        const body = await readJsonBody(req);
        const nextAccount = typeof body.accountName === 'string' ? body.accountName : undefined;
        sendJson(res, 200, approveQrScan(nextAccount));
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/logout') {
        sendJson(res, 200, logout(), {
          'Set-Cookie': 'fake_zalo_logged_in=; Max-Age=0; Path=/; SameSite=Lax',
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/cookie') {
        const body = await readJsonBody(req);
        const loggedIn = body.loggedIn === true;
        const cookieHeader = loggedIn
          ? 'fake_zalo_logged_in=1; Max-Age=31536000; Path=/; SameSite=Lax'
          : 'fake_zalo_logged_in=; Max-Age=0; Path=/; SameSite=Lax';
        sendJson(res, 200, { ok: true, loggedIn }, { 'Set-Cookie': cookieHeader });
        return;
      }

      if (method === 'GET' && pathname === '/api/groups') {
        sendJson(res, 200, { groups });
        return;
      }

      if (method === 'POST' && pathname === '/api/groups') {
        const body = await readJsonBody(req);
        if (Array.isArray(body.names)) {
          const added = body.names
            .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
            .map((item) => (body.allowDuplicates === true ? addGroupAllowDuplicate(item) : addGroup(item)));
          sendJson(res, 201, { groups: added });
          return;
        }
        if (typeof body.name === 'string' && body.name.trim()) {
          const created = body.allowDuplicates === true ? addGroupAllowDuplicate(body.name) : addGroup(body.name);
          sendJson(res, 201, { group: created });
          return;
        }
        sendJson(res, 400, { error: 'Thiếu tên nhóm hợp lệ.' });
        return;
      }

      if (method === 'PUT' && pathname === '/api/groups') {
        const body = await readJsonBody(req);
        if (!Array.isArray(body.names)) {
          sendJson(res, 400, { error: 'Trường names phải là mảng chuỗi.' });
          return;
        }
        const names = body.names.filter((item): item is string => typeof item === 'string');
        sendJson(res, 200, { groups: setGroups(names) });
        return;
      }

      if (method === 'GET' && pathname === '/api/messages') {
        const groupId = reqUrl.searchParams.get('groupId');
        const groupName = reqUrl.searchParams.get('groupName');
        if (groupId) {
          sendJson(res, 200, { messages: messages.filter((m) => m.groupId === groupId) });
          return;
        }
        if (groupName !== null) {
          sendJson(res, 200, { messages: getMessages(groupName) });
          return;
        }
        sendJson(res, 200, { messages });
        return;
      }

      if (method === 'POST' && pathname === '/api/messages') {
        const body = await readJsonBody(req);
        const text = typeof body.text === 'string' ? body.text : '';
        if (!text.trim()) {
          sendJson(res, 400, { error: 'Nội dung tin nhắn không được để trống.' });
          return;
        }

        let targetGroup: FakeZaloGroup | undefined;
        if (typeof body.groupId === 'string') {
          targetGroup = groups.find((g) => g.id === body.groupId);
        } else if (typeof body.groupName === 'string') {
          targetGroup = groups.find((g) => g.name === body.groupName?.toString().trim());
        }

        if (!targetGroup) {
          sendJson(res, 404, { error: 'Không tìm thấy nhóm trên Fake Zalo Web.' });
          return;
        }

        const msg: FakeZaloMessage = {
          id: nextMessageId++,
          groupId: targetGroup.id,
          groupName: targetGroup.name,
          text,
          sentAt: new Date().toISOString(),
        };
        messages.push(msg);
        sendJson(res, 201, { message: msg });
        return;
      }

      if (method === 'POST' && pathname === '/api/reset') {
        const body = await readJsonBody(req);
        reset({ includeAuth: body.includeAuth === true });
        sendJson(res, 200, { ok: true });
        return;
      }

      sendJson(res, 404, { error: 'Không tìm thấy đường dẫn trên Fake Zalo Web.' });
    } catch {
      sendJson(res, 500, { error: 'Lỗi nội bộ trên Fake Zalo Web.' });
    }
  });

  const boundPort = await new Promise<number>((resolve, reject) => {
    server.listen(requestedPort, host, () => {
      const addr = server.address();
      if (typeof addr === 'object' && addr) {
        resolve(addr.port);
      } else {
        reject(new Error('Could not bind Fake Zalo Web server port'));
      }
    });
    server.on('error', reject);
  });

  const url = `http://${host}:${boundPort}`;

  return {
    url,
    port: boundPort,
    addGroup,
    setGroups,
    getGroups: () => [...groups],
    getMessages,
    setRequireQrAuth,
    approveQrScan,
    logout,
    getAuthState,
    reset,
    async close() {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
