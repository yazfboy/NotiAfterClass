import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  shell,
  Tray,
} from 'electron';
import { createApp, type AppInstance } from '../server/src/app.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isSmokeTest = process.env.NAC_DESKTOP_SMOKE === '1';

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let backend: AppInstance | null = null;
let serverUrl = '';
let isQuitting = false;
let closingBackend = false;
let shownTrayHint = false;

const MAX_EXCEL_BYTES = 10 * 1024 * 1024; // 10 MB

function getTrustedOrigin(): string | null {
  if (!serverUrl) return null;
  try {
    return new URL(serverUrl).origin;
  } catch {
    return null;
  }
}

function assertTrustedIpcSender(event: Electron.IpcMainInvokeEvent): void {
  const trustedOrigin = getTrustedOrigin();
  const senderUrl = event.senderFrame?.url;
  if (!trustedOrigin || !senderUrl) {
    throw new Error('Untrusted IPC sender');
  }
  let parsed: URL;
  try {
    parsed = new URL(senderUrl);
  } catch {
    throw new Error('Untrusted IPC sender');
  }
  if (parsed.origin !== trustedOrigin) {
    throw new Error('Untrusted IPC sender');
  }
}

function toAllowlistKey(filePath: string): string {
  const resolved = path.resolve(filePath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function getAllowlistFilePath(dataDir: string): string {
  return path.join(dataDir, 'allowed-excel.json');
}

function loadAllowedExcelPaths(allowlistFile: string): Set<string> {
  try {
    const raw = fs.readFileSync(allowlistFile, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(
      parsed
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => toAllowlistKey(item)),
    );
  } catch {
    return new Set();
  }
}

async function saveAllowedExcelPaths(allowlistFile: string, allowlist: Set<string>): Promise<void> {
  await fs.promises.mkdir(path.dirname(allowlistFile), { recursive: true });
  await fs.promises.writeFile(allowlistFile, JSON.stringify(Array.from(allowlist), null, 2), 'utf8');
}

function getAppRoot(): string {
  // dist/desktop/main.js -> app root is two levels up
  return path.resolve(__dirname, '../..');
}

function getAssetPath(filename: string): string {
  return path.join(getAppRoot(), 'desktop', 'assets', filename);
}

function getDataDir(): string {
  const override = process.env.NAC_DATA_DIR?.trim();
  if (override) return path.resolve(override);
  return path.join(app.getPath('userData'), 'data');
}

function getAutoStartEnabled(): boolean {
  try {
    return app.getLoginItemSettings().openAtLogin;
  } catch {
    return false;
  }
}

function refreshTrayMenu(): void {
  if (tray && !tray.isDestroyed()) {
    tray.setContextMenu(buildTrayMenu());
  }
}

function setAutoStartEnabled(enabled: boolean): boolean {
  try {
    app.setLoginItemSettings({
      openAtLogin: enabled,
    });
    const actual = app.getLoginItemSettings().openAtLogin;
    refreshTrayMenu();
    return actual;
  } catch {
    refreshTrayMenu();
    return false;
  }
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
}

function createWindow(): void {
  const iconPath = getAssetPath('icon.png');
  const icon = fs.existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : undefined;

  mainWindow = new BrowserWindow({
    width: 1220,
    height: 820,
    minWidth: 920,
    minHeight: 640,
    title: 'NotiAfterClass — Thông báo lớp học Zalo',
    icon,
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(getAppRoot(), 'desktop', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.setMenuBarVisibility(false);

  const consoleErrors: string[] = [];
  mainWindow.webContents.on('console-message', (event, legacyLevel, legacyMessage) => {
    const maybeDetails = event as { level?: unknown; message?: unknown };
    if (typeof maybeDetails?.level === 'string') {
      if (maybeDetails.level === 'error' && typeof maybeDetails.message === 'string') {
        consoleErrors.push(maybeDetails.message);
      }
      return;
    }
    const maybeSecondDetails = legacyLevel as unknown as { level?: unknown; message?: unknown };
    if (
      typeof maybeSecondDetails === 'object' &&
      maybeSecondDetails !== null &&
      typeof maybeSecondDetails.level === 'string'
    ) {
      if (maybeSecondDetails.level === 'error' && typeof maybeSecondDetails.message === 'string') {
        consoleErrors.push(maybeSecondDetails.message);
      }
      return;
    }
    if (typeof legacyLevel === 'number' && legacyLevel >= 3 && typeof legacyMessage === 'string') {
      consoleErrors.push(legacyMessage);
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        void shell.openExternal(parsed.toString());
      }
    } catch {
      // ignore invalid URLs
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    const trustedOrigin = getTrustedOrigin();
    if (!trustedOrigin) {
      event.preventDefault();
      return;
    }
    try {
      const parsed = new URL(targetUrl);
      if (parsed.origin !== trustedOrigin) {
        event.preventDefault();
      }
    } catch {
      event.preventDefault();
    }
  });

  mainWindow.once('ready-to-show', () => {
    if (!isSmokeTest && mainWindow) {
      mainWindow.show();
    }
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting && !isSmokeTest) {
      event.preventDefault();
      mainWindow?.hide();
      if (!shownTrayHint && tray && process.platform === 'win32') {
        shownTrayHint = true;
        tray.displayBalloon({
          title: 'NotiAfterClass vẫn đang chạy nền',
          content: 'Ứng dụng thu nhỏ xuống khay hệ thống để tự động gửi thông báo đúng giờ. Nhấp đúp icon để mở lại.',
        });
      }
    }
  });

  if (serverUrl) {
    void mainWindow.loadURL(serverUrl);
  }

  if (isSmokeTest) {
    const smokeLogPath = process.env.NAC_SMOKE_LOG?.trim();
    const writeSmoke = (line: string) => {
      process.stdout.write(line + '\n');
      if (smokeLogPath) {
        fs.appendFileSync(smokeLogPath, line + '\n', 'utf8');
      }
    };

    mainWindow.webContents.once('did-finish-load', async () => {
      try {
        await new Promise((r) => setTimeout(r, 1200));
        const healthRes = await fetch(`${serverUrl}/api/health`);
        const health = (await healthRes.json()) as { ok?: boolean; desktop_mode?: boolean; zalo_mode?: string };
        const pageInfo = (await mainWindow!.webContents.executeJavaScript(
          `({ title: document.title, text: document.body.innerText.slice(0, 400), hasToday: document.body.innerText.includes('Tổng quan hôm nay'), hasDesktopBridge: Boolean(window.notiDesktop?.isDesktop) })`,
        )) as { title: string; text: string; hasToday: boolean; hasDesktopBridge: boolean };

        const ok =
          healthRes.ok &&
          health.ok === true &&
          health.desktop_mode === true &&
          pageInfo.hasToday &&
          pageInfo.hasDesktopBridge &&
          consoleErrors.length === 0;

        writeSmoke(
          JSON.stringify({
            status: ok ? 'DESKTOP_SMOKE_OK' : 'DESKTOP_SMOKE_FAIL',
            version: app.getVersion(),
            health,
            pageInfo: { title: pageInfo.title, hasToday: pageInfo.hasToday, hasDesktopBridge: pageInfo.hasDesktopBridge },
            consoleErrors,
          }),
        );

        isQuitting = true;
        if (backend) {
          const instance = backend;
          backend = null;
          await instance.close();
        }
        app.exit(ok ? 0 : 1);
      } catch (err) {
        writeSmoke(
          JSON.stringify({
            status: 'DESKTOP_SMOKE_FAIL',
            error: err instanceof Error ? err.message : String(err),
          }),
        );
        isQuitting = true;
        if (backend) {
          const instance = backend;
          backend = null;
          await instance.close().catch(() => {});
        }
        app.exit(1);
      }
    });
  }
}

function buildTrayMenu(): Menu {
  return Menu.buildFromTemplate([
    {
      label: 'Mở NotiAfterClass',
      click: () => showMainWindow(),
    },
    {
      label: 'Kiểm tra lịch gửi ngay',
      click: async () => {
        if (!serverUrl) return;
        try {
          const res = await fetch(`${serverUrl}/api/scheduler/tick`, { method: 'POST' });
          if (!res.ok) {
            let detail = `Mã lỗi HTTP ${res.status}`;
            try {
              const errBody = (await res.json()) as { error?: string; message?: string };
              if (errBody?.error || errBody?.message) {
                detail = String(errBody.error || errBody.message);
              }
            } catch {
              // ignore non-JSON error body
            }
            if (tray && process.platform === 'win32') {
              tray.displayBalloon({
                title: 'Không thể kiểm tra lịch gửi',
                content: detail,
              });
            }
            return;
          }
          const data = (await res.json()) as { sent?: number; pending_approval?: number; overdue?: number; failed?: number };
          if (tray && process.platform === 'win32') {
            tray.displayBalloon({
              title: 'Đã kiểm tra lịch gửi',
              content: `Đã gửi: ${data.sent ?? 0} | Chờ duyệt: ${data.pending_approval ?? 0} | Quá hạn: ${data.overdue ?? 0} | Lỗi: ${data.failed ?? 0}`,
            });
          }
        } catch (err) {
          if (tray && process.platform === 'win32') {
            tray.displayBalloon({
              title: 'Không thể kiểm tra lịch gửi',
              content: err instanceof Error ? err.message : 'Lỗi kết nối tới dịch vụ nền.',
            });
          }
        }
      },
    },
    { type: 'separator' },
    {
      label: 'Khởi động cùng Windows',
      type: 'checkbox',
      checked: getAutoStartEnabled(),
      click: (menuItem) => {
        setAutoStartEnabled(menuItem.checked);
      },
    },
    {
      label: 'Mở thư mục dữ liệu',
      click: () => {
        void shell.openPath(getDataDir());
      },
    },
    { type: 'separator' },
    {
      label: 'Thoát hoàn toàn',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
}

function createTray(): void {
  const trayPath = getAssetPath('tray.png');
  const fallbackPath = getAssetPath('icon.png');
  const imgPath = fs.existsSync(trayPath) ? trayPath : fallbackPath;
  const img = nativeImage.createFromPath(imgPath);
  tray = new Tray(img);
  tray.setToolTip('NotiAfterClass — Tự động gửi thông báo lớp học Zalo');
  tray.setContextMenu(buildTrayMenu());
  tray.on('double-click', () => showMainWindow());
}

function registerIpc(dataDir: string): void {
  const allowlistFile = getAllowlistFilePath(dataDir);
  const allowedExcelPaths = loadAllowedExcelPaths(allowlistFile);

  ipcMain.handle('desktop:get-version', (event) => {
    assertTrustedIpcSender(event);
    return app.getVersion();
  });

  ipcMain.handle('desktop:pick-excel', async (event) => {
    assertTrustedIpcSender(event);
    const win = mainWindow ?? BrowserWindow.getFocusedWindow() ?? undefined;
    const opts: Electron.OpenDialogOptions = {
      title: 'Chọn file Excel buổi học (.xlsx)',
      properties: ['openFile'],
      filters: [{ name: 'Excel Workbook', extensions: ['xlsx'] }],
    };
    const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    const resolved = path.resolve(result.filePaths[0]);
    if (!resolved.toLowerCase().endsWith('.xlsx')) {
      dialog.showErrorBox('File không hợp lệ', 'Chỉ hỗ trợ file định dạng .xlsx.');
      return null;
    }
    try {
      const stat = await fs.promises.stat(resolved);
      if (!stat.isFile()) {
        dialog.showErrorBox('File không hợp lệ', 'Đường dẫn đã chọn không phải là file.');
        return null;
      }
      if (stat.size > MAX_EXCEL_BYTES) {
        dialog.showErrorBox('File quá lớn', 'File Excel vượt quá giới hạn 10 MB.');
        return null;
      }
      const buf = await fs.promises.readFile(resolved);
      allowedExcelPaths.add(toAllowlistKey(resolved));
      await saveAllowedExcelPaths(allowlistFile, allowedExcelPaths);
      return {
        path: resolved,
        name: path.basename(resolved),
        data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
      };
    } catch (err) {
      dialog.showErrorBox(
        'Không thể đọc file Excel',
        err instanceof Error ? err.message : 'Đã xảy ra lỗi khi đọc file.',
      );
      return null;
    }
  });

  ipcMain.handle('desktop:read-excel', async (event, filePath: unknown) => {
    assertTrustedIpcSender(event);
    if (typeof filePath !== 'string' || !filePath.trim()) {
      return { ok: false, path: '', name: '', error: 'Đường dẫn file không hợp lệ.' };
    }
    const resolved = path.resolve(filePath);
    if (!resolved.toLowerCase().endsWith('.xlsx')) {
      return { ok: false, path: resolved, name: path.basename(resolved), error: 'Chỉ hỗ trợ file định dạng .xlsx.' };
    }
    if (!allowedExcelPaths.has(toAllowlistKey(resolved))) {
      return {
        ok: false,
        path: resolved,
        name: path.basename(resolved),
        error: 'File này chưa được chọn qua hộp thoại của ứng dụng. Vui lòng chọn lại file Excel.',
      };
    }
    try {
      const stat = await fs.promises.stat(resolved);
      if (!stat.isFile()) {
        return { ok: false, path: resolved, name: path.basename(resolved), error: 'Đường dẫn không phải là file hợp lệ.' };
      }
      if (stat.size > MAX_EXCEL_BYTES) {
        return { ok: false, path: resolved, name: path.basename(resolved), error: 'File Excel vượt quá giới hạn 10 MB.' };
      }
      const buf = await fs.promises.readFile(resolved);
      return {
        ok: true,
        path: resolved,
        name: path.basename(resolved),
        data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
      };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'ENOENT') {
        return {
          ok: false,
          path: resolved,
          name: path.basename(resolved),
          error: `Không tìm thấy file "${path.basename(resolved)}". File có thể đã bị di chuyển hoặc đổi tên.`,
        };
      }
      return {
        ok: false,
        path: resolved,
        name: path.basename(resolved),
        error: err instanceof Error ? err.message : 'Không thể đọc file Excel.',
      };
    }
  });

  ipcMain.handle('desktop:open-data-folder', async (event) => {
    assertTrustedIpcSender(event);
    await fs.promises.mkdir(dataDir, { recursive: true });
    await shell.openPath(dataDir);
    return true;
  });

  ipcMain.handle('desktop:get-auto-start', (event) => {
    assertTrustedIpcSender(event);
    return getAutoStartEnabled();
  });

  ipcMain.handle('desktop:set-auto-start', (event, enabled: unknown) => {
    assertTrustedIpcSender(event);
    return setAutoStartEnabled(Boolean(enabled));
  });
}

async function bootstrap(): Promise<void> {
  const dataDir = getDataDir();
  const webDistDir = path.join(getAppRoot(), 'dist', 'web');
  fs.mkdirSync(dataDir, { recursive: true });

  backend = createApp({
    host: '127.0.0.1',
    port: 0,
    dataDir,
    webDistDir,
    desktopMode: true,
    disableScheduler: isSmokeTest,
    silentLogs: isSmokeTest,
  });

  const { port } = await backend.start();
  serverUrl = `http://127.0.0.1:${port}`;

  registerIpc(dataDir);
  if (!isSmokeTest) {
    createTray();
  }
  createWindow();
}

const gotSingleLock = isSmokeTest ? true : app.requestSingleInstanceLock();

if (!gotSingleLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMainWindow();
  });

  app.whenReady().then(() => {
    void bootstrap().catch((err) => {
      if (isSmokeTest) {
        process.stderr.write(`DESKTOP_SMOKE_BOOTSTRAP_ERROR: ${err instanceof Error ? err.stack || err.message : String(err)}\n`);
        app.exit(1);
        return;
      }
      dialog.showErrorBox(
        'NotiAfterClass không thể khởi động',
        err instanceof Error ? err.message : String(err),
      );
      app.quit();
    });
  });

  app.on('before-quit', (event) => {
    isQuitting = true;
    if (backend !== null) {
      event.preventDefault();
      if (closingBackend) return;
      closingBackend = true;
      const instance = backend;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 10_000);
        if (typeof timer.unref === 'function') timer.unref();
      });
      void Promise.race([
        instance.close().catch(() => {}),
        timeout,
      ]).finally(() => {
        if (timer) clearTimeout(timer);
        backend = null;
        closingBackend = false;
        app.quit();
      });
    }
  });

  app.on('window-all-closed', () => {
    if (isQuitting || isSmokeTest) {
      app.quit();
    }
  });
}
