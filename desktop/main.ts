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
let shownTrayHint = false;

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

function setAutoStartEnabled(enabled: boolean): boolean {
  try {
    app.setLoginItemSettings({
      openAtLogin: enabled,
    });
    return app.getLoginItemSettings().openAtLogin;
  } catch {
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
  mainWindow.webContents.on('console-message', (_event, level, message) => {
    if (level >= 3) {
      consoleErrors.push(message);
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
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
        if (backend) await backend.close();
        app.exit(ok ? 0 : 1);
      } catch (err) {
        writeSmoke(
          JSON.stringify({
            status: 'DESKTOP_SMOKE_FAIL',
            error: err instanceof Error ? err.message : String(err),
          }),
        );
        isQuitting = true;
        if (backend) await backend.close().catch(() => {});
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
          const data = (await res.json()) as { sent?: number; pending_approval?: number; overdue?: number; failed?: number };
          if (tray && process.platform === 'win32') {
            tray.displayBalloon({
              title: 'Đã kiểm tra lịch gửi',
              content: `Đã gửi: ${data.sent ?? 0} | Chờ duyệt: ${data.pending_approval ?? 0} | Quá hạn: ${data.overdue ?? 0} | Lỗi: ${data.failed ?? 0}`,
            });
          }
        } catch {
          // ignore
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
  ipcMain.handle('desktop:get-version', () => app.getVersion());

  ipcMain.handle('desktop:pick-excel', async () => {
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
    const filePath = result.filePaths[0];
    const buf = fs.readFileSync(filePath);
    return {
      path: filePath,
      name: path.basename(filePath),
      data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
    };
  });

  ipcMain.handle('desktop:read-excel', async (_event, filePath: unknown) => {
    if (typeof filePath !== 'string' || !filePath.trim()) {
      return { ok: false, path: '', name: '', error: 'Đường dẫn file không hợp lệ.' };
    }
    const resolved = path.resolve(filePath);
    if (!resolved.toLowerCase().endsWith('.xlsx')) {
      return { ok: false, path: resolved, name: path.basename(resolved), error: 'Chỉ hỗ trợ file định dạng .xlsx.' };
    }
    if (!fs.existsSync(resolved)) {
      return { ok: false, path: resolved, name: path.basename(resolved), error: `Không tìm thấy file "${path.basename(resolved)}". File có thể đã bị di chuyển hoặc đổi tên.` };
    }
    try {
      const buf = fs.readFileSync(resolved);
      return {
        ok: true,
        path: resolved,
        name: path.basename(resolved),
        data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
      };
    } catch (err) {
      return {
        ok: false,
        path: resolved,
        name: path.basename(resolved),
        error: err instanceof Error ? err.message : 'Không thể đọc file Excel.',
      };
    }
  });

  ipcMain.handle('desktop:open-data-folder', async () => {
    fs.mkdirSync(dataDir, { recursive: true });
    await shell.openPath(dataDir);
    return true;
  });

  ipcMain.handle('desktop:get-auto-start', () => getAutoStartEnabled());
  ipcMain.handle('desktop:set-auto-start', (_event, enabled: unknown) => setAutoStartEnabled(Boolean(enabled)));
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

  app.on('before-quit', async (event) => {
    if (backend && !isQuitting) {
      isQuitting = true;
      event.preventDefault();
      try {
        await backend.close();
      } catch {
        // ignore close error on shutdown
      }
      backend = null;
      app.quit();
    } else if (backend) {
      const b = backend;
      backend = null;
      await b.close().catch(() => {});
    }
  });

  app.on('window-all-closed', () => {
    if (isQuitting || isSmokeTest) {
      app.quit();
    }
  });
}
