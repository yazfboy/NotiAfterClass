import fs from 'node:fs';
import { chromium, type BrowserContext, type Locator, type Page } from 'playwright';
import type {
  ZaloConnectionState,
  ZaloQrResult,
  ZaloSendInput,
  ZaloSendResult,
  ZaloSender,
  ZaloSessionStatus,
  ZaloTestSendInput,
} from '../../../../shared/src/contracts.js';
import type { Logger } from '../../core/logger.js';
import {
  captureLocatorPngDataUrl,
  createAsyncMutex,
  saveErrorScreenshot,
} from './utils.js';

export interface RealZaloSenderOptions {
  profileDir: string;
  screenshotsDir: string;
  now: () => Date;
  logger: Logger;
  zaloUrl?: string;
  headless?: boolean;
}

const DEFAULT_ZALO_REAL_URL = 'https://chat.zalo.me';

const QR_SELECTORS = [
  '.qrcode img',
  '[class*="qrcode"] canvas',
  '[class*="qrcode"] img',
  'canvas[class*="qr" i]',
  '.login-qr',
  'img[alt*="QR" i]',
  '[data-testid="qr-code"]',
];

const CONNECTED_SELECTORS = [
  '#contact-search-input',
  'input[data-id="txt_Main_Search"]',
  '#richInput',
  '[data-id="div_TabMsg"]',
  '#main-tab',
  '.conv-list',
];

const SEARCH_INPUT_SELECTORS = [
  '#contact-search-input',
  'input[data-id="txt_Main_Search"]',
  'input[placeholder*="Tìm kiếm" i]',
];

const RESULT_ITEM_SELECTORS = [
  '.list-friend-convo .conv-item',
  '.conv-item',
  '[id^="group-item-"]',
  '[id^="friend-item-"]',
];

const RESULT_TITLE_SELECTORS = [
  '.conv-item-title__name',
  '[data-testid="group-name"]',
  '.truncate',
];

const HEADER_TITLE_SELECTORS = [
  '.header-title',
  '#header .header-title',
  '[data-id="lbl_GroupName"]',
  '.thread-chat-title',
];

const MESSAGE_INPUT_SELECTORS = [
  '#richInput',
  'div[contenteditable="true"][id="richInput"]',
  '[data-id="txt_InputMsg"]',
  'div[contenteditable="true"]',
];

const SEND_BUTTON_SELECTORS = [
  '[data-translate-title="STR_SEND"]',
  '.send-msg-btn',
  'div[title="Gửi"]',
  'button[title="Gửi"]',
];

async function findFirstVisible(page: Page, selectors: string[]): Promise<Locator | null> {
  for (const selector of selectors) {
    const loc = page.locator(selector).first();
    try {
      if (await loc.isVisible({ timeout: 250 })) {
        return loc;
      }
    } catch {
      // continue checking next selector
    }
  }
  return null;
}

async function waitForConnectionState(
  page: Page,
  timeoutMs = 15_000,
): Promise<{ state: ZaloConnectionState; qrLocator: Locator | null }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const connected = await findFirstVisible(page, CONNECTED_SELECTORS);
    if (connected) {
      return { state: 'connected', qrLocator: null };
    }
    const qr = await findFirstVisible(page, QR_SELECTORS);
    if (qr) {
      return { state: 'qr_required', qrLocator: qr };
    }
    await page.waitForTimeout(400);
  }
  return { state: 'disconnected', qrLocator: null };
}

async function extractItemTitle(item: Locator): Promise<string> {
  for (const selector of RESULT_TITLE_SELECTORS) {
    const sub = item.locator(selector).first();
    try {
      if ((await sub.count()) > 0) {
        const text = (await sub.innerText({ timeout: 1_000 })).trim();
        if (text) return text.split('\n')[0].trim();
      }
    } catch {
      // try next selector
    }
  }
  try {
    const raw = (await item.innerText({ timeout: 1_000 })).trim();
    return raw.split('\n')[0]?.trim() ?? '';
  } catch {
    return '';
  }
}

async function insertMultilineText(page: Page, input: Locator, message: string): Promise<void> {
  await input.click();
  const normalized = message.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]) {
      await page.keyboard.insertText(lines[i]);
    }
    if (i < lines.length - 1) {
      await page.keyboard.press('Shift+Enter');
    }
  }
}

/**
 * Real Zalo Web driver using Playwright persistent Chromium profile.
 * Never logs cookies, session data, or credentials.
 */
export function createRealZaloSender(options: RealZaloSenderOptions): ZaloSender {
  const zaloUrl = options.zaloUrl?.trim() || process.env.ZALO_REAL_URL?.trim() || DEFAULT_ZALO_REAL_URL;
  const headless = options.headless ?? process.env.ZALO_HEADLESS !== 'false';
  const mutex = createAsyncMutex();

  let persistentContext: BrowserContext | null = null;
  let closed = false;

  async function ensurePersistentContext(): Promise<BrowserContext> {
    if (persistentContext) {
      return persistentContext;
    }
    fs.mkdirSync(options.profileDir, { recursive: true });
    const ctx = await chromium.launchPersistentContext(options.profileDir, {
      headless,
      viewport: { width: 1280, height: 800 },
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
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
        throw new Error('RealZaloSender đã đóng.');
      }
      const context = await ensurePersistentContext();
      const existingPages = context.pages();
      const page = existingPages[0] ?? (await context.newPage());
      if (!page.url().startsWith(zaloUrl)) {
        await page.goto(zaloUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      }
      return fn(page);
    });
  }

  async function sendViaRealZalo(input: ZaloSendInput): Promise<ZaloSendResult> {
    const targetGroup = input.groupName.trim();
    const messageText = input.message;

    if (!targetGroup) {
      return {
        ok: false,
        mode: 'real',
        dry_run: false,
        error_code: 'GROUP_NOT_FOUND',
        error_message: 'Tên nhóm Zalo không được để trống.',
      };
    }
    if (!messageText.trim()) {
      return {
        ok: false,
        mode: 'real',
        dry_run: false,
        error_code: 'SEND_FAILED',
        error_message: 'Nội dung tin nhắn không được để trống.',
      };
    }

    try {
      return await withPage(async (page) => {
        try {
          const { state } = await waitForConnectionState(page, 15_000);
          if (state !== 'connected') {
            const screenshotPath = await saveErrorScreenshot(page, options.screenshotsDir, 'real-not-logged-in');
            return {
              ok: false,
              mode: 'real',
              dry_run: false,
              error_code: 'NOT_LOGGED_IN',
              error_message:
                state === 'qr_required'
                  ? 'Zalo Web yêu cầu quét mã QR đăng nhập trước khi gửi.'
                  : 'Chưa kết nối được phiên đăng nhập Zalo Web.',
              screenshot_path: screenshotPath,
            };
          }

          const searchInput = await findFirstVisible(page, SEARCH_INPUT_SELECTORS);
          if (!searchInput) {
            const screenshotPath = await saveErrorScreenshot(page, options.screenshotsDir, 'real-no-search');
            return {
              ok: false,
              mode: 'real',
              dry_run: false,
              error_code: 'BROWSER_ERROR',
              error_message: 'Không tìm thấy ô tìm kiếm nhóm trên Zalo Web.',
              screenshot_path: screenshotPath,
            };
          }

          await searchInput.click();
          await searchInput.fill('');
          await searchInput.fill(targetGroup);
          await page.waitForTimeout(1_000);

          let matchedLocator: Locator | null = null;
          let exactCount = 0;

          for (const itemSelector of RESULT_ITEM_SELECTORS) {
            const items = page.locator(itemSelector);
            const count = await items.count();
            if (count === 0) continue;

            const exactMatches: Locator[] = [];
            const seenTitles = new Set<string>();
            for (let i = 0; i < count; i++) {
              const item = items.nth(i);
              if (!(await item.isVisible().catch(() => false))) continue;
              const title = await extractItemTitle(item);
              if (title === targetGroup) {
                exactMatches.push(item);
              } else if (title) {
                seenTitles.add(title);
              }
            }

            if (exactMatches.length > 0) {
              exactCount = exactMatches.length;
              matchedLocator = exactMatches[0];
              break;
            }
            if (seenTitles.size > 0) {
              break;
            }
          }

          if (exactCount === 0 || !matchedLocator) {
            const screenshotPath = await saveErrorScreenshot(page, options.screenshotsDir, 'real-group-not-found');
            return {
              ok: false,
              mode: 'real',
              dry_run: false,
              error_code: 'GROUP_NOT_FOUND',
              error_message: `Không tìm thấy nhóm Zalo khớp chính xác "${targetGroup}".`,
              screenshot_path: screenshotPath,
            };
          }

          if (exactCount > 1) {
            const screenshotPath = await saveErrorScreenshot(page, options.screenshotsDir, 'real-ambiguous-group');
            return {
              ok: false,
              mode: 'real',
              dry_run: false,
              error_code: 'AMBIGUOUS_GROUP',
              error_message: `Tìm thấy ${exactCount} nhóm Zalo trùng tên "${targetGroup}". Đã chặn gửi để tránh nhầm nhóm.`,
              screenshot_path: screenshotPath,
            };
          }

          await matchedLocator.click();
          await page.waitForTimeout(500);

          // Safety check: confirm active chat header strictly matches targetGroup if visible
          const headerEl = await findFirstVisible(page, HEADER_TITLE_SELECTORS);
          if (headerEl) {
            const headerText = (await headerEl.innerText({ timeout: 2_000 })).split('\n')[0]?.trim() ?? '';
            if (headerText && headerText !== targetGroup) {
              const screenshotPath = await saveErrorScreenshot(page, options.screenshotsDir, 'real-header-mismatch');
              return {
                ok: false,
                mode: 'real',
                dry_run: false,
                error_code: 'GROUP_NOT_FOUND',
                error_message: `Tiêu đề hội thoại "${headerText}" không khớp chính xác "${targetGroup}". Đã chặn gửi.`,
                screenshot_path: screenshotPath,
              };
            }
          }

          const composer = await findFirstVisible(page, MESSAGE_INPUT_SELECTORS);
          if (!composer) {
            const screenshotPath = await saveErrorScreenshot(page, options.screenshotsDir, 'real-no-composer');
            return {
              ok: false,
              mode: 'real',
              dry_run: false,
              error_code: 'SEND_FAILED',
              error_message: 'Không tìm thấy ô nhập tin nhắn trên Zalo Web.',
              screenshot_path: screenshotPath,
            };
          }

          await insertMultilineText(page, composer, messageText);

          const sendBtn = await findFirstVisible(page, SEND_BUTTON_SELECTORS);
          if (sendBtn) {
            await sendBtn.click();
          } else {
            await page.keyboard.press('Enter');
          }

          await page.waitForTimeout(800);

          const sentAt = options.now().toISOString();
          options.logger.info('RealZaloSender dispatched message', {
            mode: 'real',
            group: targetGroup,
            lessonId: input.lessonId ?? null,
          });

          return {
            ok: true,
            mode: 'real',
            dry_run: false,
            matched_group: targetGroup,
            sent_at: sentAt,
          };
        } catch (err) {
          const screenshotPath = await saveErrorScreenshot(page, options.screenshotsDir, 'real-send-error');
          const errMsg = err instanceof Error ? err.message : String(err);
          options.logger.error('RealZaloSender send failed', {
            mode: 'real',
            group: targetGroup,
            message: errMsg,
          });
          return {
            ok: false,
            mode: 'real',
            dry_run: false,
            error_code: 'BROWSER_ERROR',
            error_message: `Lỗi trình duyệt khi gửi qua Zalo Web: ${errMsg}`,
            screenshot_path: screenshotPath,
          };
        }
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      options.logger.error('RealZaloSender browser context error', { mode: 'real', message: errMsg });
      return {
        ok: false,
        mode: 'real',
        dry_run: false,
        error_code: 'BROWSER_ERROR',
        error_message: `Không thể mở profile Chromium Zalo Web: ${errMsg}`,
      };
    }
  }

  return {
    sendMessage: (input: ZaloSendInput) => sendViaRealZalo(input),
    testSend: (input: ZaloTestSendInput) => sendViaRealZalo(input),

    async getSessionStatus(): Promise<ZaloSessionStatus> {
      try {
        return await withPage(async (page) => {
          const { state } = await waitForConnectionState(page, 12_000);
          const message =
            state === 'connected'
              ? 'Đã kết nối Zalo Web.'
              : state === 'qr_required'
                ? 'Cần quét mã QR để đăng nhập Zalo Web.'
                : 'Chưa xác định được trạng thái đăng nhập Zalo Web.';
          return {
            mode: 'real',
            state,
            message,
            account_name: null,
            updated_at: options.now().toISOString(),
          };
        });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        return {
          mode: 'real',
          state: 'error',
          message: `Lỗi kiểm tra phiên Zalo Web: ${errMsg}`,
          account_name: null,
          updated_at: options.now().toISOString(),
        };
      }
    },

    async getQrCode(): Promise<ZaloQrResult> {
      try {
        return await withPage(async (page) => {
          const { state, qrLocator } = await waitForConnectionState(page, 15_000);
          if (state === 'connected') {
            return {
              state: 'connected',
              qr_data_url: null,
              message: 'Zalo Web đã đăng nhập, không cần quét mã QR.',
              updated_at: options.now().toISOString(),
            };
          }
          if (state !== 'qr_required' || !qrLocator) {
            return {
              state,
              qr_data_url: null,
              message: 'Không tìm thấy mã QR trên trang Zalo Web. Vui lòng thử lại.',
              updated_at: options.now().toISOString(),
            };
          }

          const qrDataUrl = await captureLocatorPngDataUrl(qrLocator);
          return {
            state: 'qr_required',
            qr_data_url: qrDataUrl,
            message: 'Mở ứng dụng Zalo trên điện thoại và quét mã QR này để đăng nhập.',
            updated_at: options.now().toISOString(),
          };
        });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        return {
          state: 'error',
          qr_data_url: null,
          message: `Không thể lấy mã QR từ Zalo Web: ${errMsg}`,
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
