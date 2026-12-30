import fs from 'node:fs';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import type {
  ZaloQrResult,
  ZaloSendInput,
  ZaloSendResult,
  ZaloSender,
  ZaloSessionStatus,
  ZaloTestSendInput,
} from '../../../../shared/src/contracts.js';
import type { Logger } from '../../core/logger.js';
import { resolveBrowserLaunchOptions } from './browserLauncher.js';
import {
  captureLocatorPngDataUrl,
  createAsyncMutex,
  normalizeText,
  saveErrorScreenshot,
} from './utils.js';

export interface FakeZaloSenderOptions {
  getBaseUrl: () => string | null;
  screenshotsDir: string;
  profileDir?: string;
  now: () => Date;
  logger: Logger;
  headless?: boolean;
}

export function createFakeZaloSender(options: FakeZaloSenderOptions): ZaloSender {
  const headless = options.headless ?? true;
  const mutex = createAsyncMutex();

  let persistentContext: BrowserContext | null = null;
  let closed = false;

  async function ensurePersistentContext(): Promise<BrowserContext> {
    if (persistentContext) {
      return persistentContext;
    }
    const profileDir = options.profileDir!;
    fs.mkdirSync(profileDir, { recursive: true });
    const resolved = resolveBrowserLaunchOptions();
    const ctx = await chromium.launchPersistentContext(profileDir, {
      headless,
      viewport: { width: 1280, height: 800 },
      ...(resolved.executablePath ? { executablePath: resolved.executablePath } : {}),
    });
    ctx.on('close', () => {
      if (persistentContext === ctx) {
        persistentContext = null;
      }
    });
    persistentContext = ctx;
    return ctx;
  }

  async function withPage<T>(fn: (page: Page) => Promise<T>): Promise<T> {
    return mutex.runExclusive(async () => {
      if (closed) {
        throw new Error('FakeZaloSender đã đóng.');
      }

      if (options.profileDir) {
        const context = await ensurePersistentContext();
        const page = await context.newPage();
        try {
          return await fn(page);
        } finally {
          await page.close().catch(() => {});
        }
      }

      let browser: Browser | null = null;
      let page: Page | null = null;
      try {
        const resolved = resolveBrowserLaunchOptions();
        browser = await chromium.launch({
          headless,
          ...(resolved.executablePath ? { executablePath: resolved.executablePath } : {}),
        });
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        page = await context.newPage();
        return await fn(page);
      } finally {
        if (page) {
          await page.close().catch(() => {});
        }
        if (browser) {
          await browser.close().catch(() => {});
        }
      }
    });
  }

  async function navigateAndCheckAuth(page: Page, baseUrl: string): Promise<'connected' | 'qr_required'> {
    await page.goto(baseUrl, { waitUntil: 'networkidle', timeout: 15_000 });
    await page.waitForSelector('body[data-auth-state="connected"], body[data-auth-state="qr_required"]', {
      timeout: 10_000,
    });
    const state = await page.getAttribute('body', 'data-auth-state');
    return state === 'qr_required' ? 'qr_required' : 'connected';
  }

  async function sendViaPlaywright(input: ZaloSendInput): Promise<ZaloSendResult> {
    const baseUrl = options.getBaseUrl();
    if (!baseUrl) {
      return {
        ok: false,
        mode: 'fake',
        dry_run: false,
        error_code: 'NOT_LOGGED_IN',
        error_message: 'Fake Zalo Web local chưa khởi động hoặc chưa cấu hình URL.',
      };
    }

    const targetGroup = input.groupName.trim();
    const messageText = input.message;
    if (!targetGroup) {
      return {
        ok: false,
        mode: 'fake',
        dry_run: false,
        error_code: 'GROUP_NOT_FOUND',
        error_message: 'Tên nhóm Zalo không được để trống.',
      };
    }
    if (!messageText.trim()) {
      return {
        ok: false,
        mode: 'fake',
        dry_run: false,
        error_code: 'SEND_FAILED',
        error_message: 'Nội dung tin nhắn không được để trống.',
      };
    }

    try {
      return await withPage(async (page) => {
        try {
          const authState = await navigateAndCheckAuth(page, baseUrl);
          if (authState === 'qr_required') {
            const screenshotPath = await saveErrorScreenshot(page, options.screenshotsDir, 'fake-not-logged-in');
            return {
              ok: false,
              mode: 'fake',
              dry_run: false,
              error_code: 'NOT_LOGGED_IN',
              error_message: 'Fake Zalo Web đang yêu cầu quét mã QR đăng nhập trước khi gửi.',
              screenshot_path: screenshotPath,
            };
          }

          // Wait until initial group list fetch has rendered (either items or empty message)
          await page.waitForSelector('[data-testid="group-item"], .empty-groups', { timeout: 10_000 });

          const searchInput = page.locator('[data-testid="group-search"]');
          await searchInput.fill(targetGroup);

          // Re-query rendered items after synchronous input filter
          const groupItems = page.locator('[data-testid="group-item"]');
          const totalVisible = await groupItems.count();

          const exactMatchIndices: number[] = [];
          for (let i = 0; i < totalVisible; i++) {
            const item = groupItems.nth(i);
            const rawName = (await item.getAttribute('data-group-name')) ?? (await item.textContent()) ?? '';
            if (rawName.trim() === targetGroup) {
              exactMatchIndices.push(i);
            }
          }

          if (exactMatchIndices.length === 0) {
            const screenshotPath = await saveErrorScreenshot(page, options.screenshotsDir, 'fake-group-not-found');
            return {
              ok: false,
              mode: 'fake',
              dry_run: false,
              error_code: 'GROUP_NOT_FOUND',
              error_message: `Không tìm thấy nhóm Zalo khớp chính xác "${targetGroup}".`,
              screenshot_path: screenshotPath,
            };
          }

          if (exactMatchIndices.length > 1) {
            const screenshotPath = await saveErrorScreenshot(page, options.screenshotsDir, 'fake-ambiguous-group');
            return {
              ok: false,
              mode: 'fake',
              dry_run: false,
              error_code: 'AMBIGUOUS_GROUP',
              error_message: `Tìm thấy ${exactMatchIndices.length} nhóm Zalo trùng tên "${targetGroup}". Đã chặn gửi để tránh nhầm nhóm.`,
              screenshot_path: screenshotPath,
            };
          }

          // Click the single exact-matched group
          const targetGroupEl = groupItems.nth(exactMatchIndices[0]);
          const targetGroupId = (await targetGroupEl.getAttribute('data-group-id')) ?? '';
          await targetGroupEl.click();

          // Verify active chat header matches targetGroup AND message history for this group finished loading
          await page.waitForFunction(
            (args: { expectedName: string; expectedId: string }) => {
              const headerEl = document.querySelector('[data-testid="active-group-name"]');
              const listEl = document.querySelector('[data-testid="message-list"]');
              if (!headerEl || !listEl) return false;
              const nameMatches = (headerEl.textContent ?? '').trim() === args.expectedName;
              const loadedId = listEl.getAttribute('data-loaded-group-id') ?? '';
              return nameMatches && (!args.expectedId || loadedId === args.expectedId);
            },
            { expectedName: targetGroup, expectedId: targetGroupId },
            { timeout: 10_000 },
          );

          const messageItems = page.locator('[data-testid="message-item"]');
          const beforeCount = await messageItems.count();

          const messageInput = page.locator('[data-testid="message-input"]');
          await messageInput.waitFor({ state: 'visible', timeout: 10_000 });
          await messageInput.fill(messageText);

          const sendButton = page.locator('[data-testid="send-button"]');
          await sendButton.click();

          // Confirm new message appeared in the DOM with exact expected text
          await page.waitForFunction(
            (args: { prevCount: number; expectedText: string }) => {
              const items = document.querySelectorAll('[data-testid="message-item"]');
              if (items.length !== args.prevCount + 1) return false;
              const last = items[items.length - 1];
              const actual = (last.textContent ?? '').replace(/\r\n/g, '\n').trim();
              return actual === args.expectedText;
            },
            { prevCount: beforeCount, expectedText: normalizeText(messageText) },
            { timeout: 10_000 },
          );

          const sentAt = options.now().toISOString();
          options.logger.info('FakeZaloSender delivered message via Playwright Chromium', {
            group: targetGroup,
            lessonId: input.lessonId ?? null,
          });

          return {
            ok: true,
            mode: 'fake',
            dry_run: false,
            matched_group: targetGroup,
            sent_at: sentAt,
          };
        } catch (err) {
          const screenshotPath = await saveErrorScreenshot(page, options.screenshotsDir, 'fake-send-error');
          const errMsg = err instanceof Error ? err.message : String(err);
          options.logger.error('FakeZaloSender failed', {
            group: targetGroup,
            message: errMsg,
          });
          return {
            ok: false,
            mode: 'fake',
            dry_run: false,
            error_code: 'BROWSER_ERROR',
            error_message: `Lỗi Playwright khi gửi qua Fake Zalo Web: ${errMsg}`,
            screenshot_path: screenshotPath,
          };
        }
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      options.logger.error('FakeZaloSender browser launch error', { message: errMsg });
      return {
        ok: false,
        mode: 'fake',
        dry_run: false,
        error_code: 'BROWSER_ERROR',
        error_message: `Không thể khởi tạo trình duyệt Playwright: ${errMsg}`,
      };
    }
  }

  return {
    sendMessage: (input: ZaloSendInput) => sendViaPlaywright(input),
    testSend: (input: ZaloTestSendInput) => sendViaPlaywright(input),

    async getSessionStatus(): Promise<ZaloSessionStatus> {
      const baseUrl = options.getBaseUrl();
      if (!baseUrl) {
        return {
          mode: 'fake',
          state: 'disconnected',
          message: 'Fake Zalo Web local chưa khởi động.',
          account_name: null,
          updated_at: options.now().toISOString(),
        };
      }

      try {
        return await withPage(async (page) => {
          const authState = await navigateAndCheckAuth(page, baseUrl);
          if (authState === 'qr_required') {
            return {
              mode: 'fake',
              state: 'qr_required',
              message: 'Fake Zalo Web đang yêu cầu quét mã QR để đăng nhập.',
              account_name: null,
              updated_at: options.now().toISOString(),
            };
          }

          const accountName = await page.evaluate(() => {
            try {
              return localStorage.getItem('fake_zalo_account') || 'Fake Zalo Account';
            } catch {
              return 'Fake Zalo Account';
            }
          });

          return {
            mode: 'fake',
            state: 'connected',
            message: `Fake Zalo Web local đang kết nối tại ${baseUrl}`,
            account_name: accountName,
            updated_at: options.now().toISOString(),
          };
        });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        return {
          mode: 'fake',
          state: 'error',
          message: `Không thể kiểm tra trạng thái Fake Zalo Web: ${errMsg}`,
          account_name: null,
          updated_at: options.now().toISOString(),
        };
      }
    },

    async getQrCode(): Promise<ZaloQrResult> {
      const baseUrl = options.getBaseUrl();
      if (!baseUrl) {
        return {
          state: 'disconnected',
          qr_data_url: null,
          message: 'Fake Zalo Web local chưa khởi động.',
          updated_at: options.now().toISOString(),
        };
      }

      try {
        return await withPage(async (page) => {
          const authState = await navigateAndCheckAuth(page, baseUrl);
          if (authState === 'connected') {
            return {
              state: 'connected',
              qr_data_url: null,
              message: 'Fake Zalo Web đã đăng nhập, không cần quét mã QR.',
              updated_at: options.now().toISOString(),
            };
          }

          const qrLocator = page.locator('[data-testid="qr-code"]');
          await qrLocator.waitFor({ state: 'visible', timeout: 10_000 });
          await page.waitForSelector('[data-testid="qr-code"][data-qr-ready="true"] svg', {
            timeout: 10_000,
          });
          const qrDataUrl = await captureLocatorPngDataUrl(qrLocator);

          return {
            state: 'qr_required',
            qr_data_url: qrDataUrl,
            message: 'Đã lấy mã QR từ Fake Zalo Web. Hãy xác nhận quét mã để đăng nhập.',
            updated_at: options.now().toISOString(),
          };
        });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        return {
          state: 'error',
          qr_data_url: null,
          message: `Không thể lấy mã QR từ Fake Zalo Web: ${errMsg}`,
          updated_at: options.now().toISOString(),
        };
      }
    },

    async close(): Promise<void> {
      closed = true;
      await mutex.runExclusive(async () => {
        if (persistentContext) {
          const ctx = persistentContext;
          persistentContext = null;
          await ctx.close().catch(() => {});
        }
      });
    },
  };
}
