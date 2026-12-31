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
import { resolveBrowserLaunchOptions } from './browserLauncher.js';
import {
  captureLocatorPngDataUrl,
  composerMatchesMessage,
  createAsyncMutex,
  normalizeGroupName,
  saveErrorScreenshot,
} from './utils.js';

export interface RealZaloSenderOptions {
  profileDir: string;
  screenshotsDir: string;
  now: () => Date;
  logger: Logger;
  zaloUrl?: string;
  headless?: boolean;
  userAgent?: string | null;
}

const DEFAULT_ZALO_REAL_URL = 'https://chat.zalo.me';

function getChromiumArgs(): string[] {
  const args = ['--disable-dev-shm-usage'];
  if (process.platform === 'linux' || process.env.ZALO_CHROMIUM_NO_SANDBOX === 'true') {
    args.unshift('--no-sandbox');
  }
  return args;
}

const QR_SELECTORS = [
  '.qr-container svg',
  '.qrcode svg',
  '[class*="qr-container"] svg',
  '[class*="qrcode"] svg',
  '.qr-container',
  '.qrcode img',
  '[class*="qrcode"] canvas',
  '[class*="qrcode"] img',
  'canvas[class*="qr" i]',
  '.login-qr',
  'img[alt*="QR" i]',
  '[data-testid="qr-code"]',
];

const QR_EXPIRED_SELECTORS = [
  '.qrcode-expired a',
  '.qrcode-expired button',
];

function isOnZaloOrigin(currentUrl: string, targetUrl: string): boolean {
  if (!currentUrl || currentUrl === 'about:blank') return false;
  if (currentUrl.startsWith(targetUrl)) return true;
  try {
    const cur = new URL(currentUrl);
    const tgt = new URL(targetUrl);
    if (cur.origin === tgt.origin) return true;
    const isTargetZalo = tgt.hostname === 'chat.zalo.me' || tgt.hostname.endsWith('.zalo.me');
    if (isTargetZalo && (cur.hostname === 'chat.zalo.me' || cur.hostname === 'id.zalo.me')) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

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
];

const MESSAGE_BUBBLE_SELECTORS = [
  '.chat-message',
  '.card--text',
  '.msg-item',
  '[data-id^="div_LastReceivedMsg"]',
  '[data-id^="div_SentMsg"]',
];

const SEND_BUTTON_SELECTORS = [
  '[data-id="btn_Chat_Send"]',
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

async function clearComposer(page: Page, input: Locator): Promise<void> {
  await input.click();
  await page.waitForTimeout(80);
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Backspace');
  await page.waitForTimeout(80);
}

async function readComposerText(input: Locator): Promise<string> {
  return input.innerText({ timeout: 2_000 }).catch(() => '');
}

async function insertMultilineText(
  page: Page,
  input: Locator,
  message: string,
): Promise<{ ok: boolean; actualText: string }> {
  const normalized = message.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  // Strategy 1: Native clipboard paste (Control+V)
  try {
    await clearComposer(page, input);
    const wrote = await page
      .evaluate(async (text) => {
        if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
          return false;
        }
        await navigator.clipboard.writeText(text);
        return true;
      }, normalized)
      .catch(() => false);
    if (wrote) {
      await page.keyboard.press('Control+V');
      await page.waitForTimeout(300);
      const actualText = await readComposerText(input);
      if (composerMatchesMessage(actualText, normalized)) {
        return { ok: true, actualText };
      }
    }
  } catch {
    // Fall through to Strategy 2
  }

  // Strategy 2: Synthetic ClipboardEvent('paste') with DataTransfer
  try {
    await clearComposer(page, input);
    await input.evaluate((el, text) => {
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      const evt = new ClipboardEvent('paste', {
        clipboardData: dt,
        bubbles: true,
        cancelable: true,
      });
      el.dispatchEvent(evt);
    }, normalized);
    await page.waitForTimeout(300);
    const actualText = await readComposerText(input);
    if (composerMatchesMessage(actualText, normalized)) {
      return { ok: true, actualText };
    }
  } catch {
    // Fall through to Strategy 3
  }

  // Strategy 3: Paced line-by-line input (Shift down + Enter + Shift up with settle delay)
  try {
    await clearComposer(page, input);
    const lines = normalized.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]) {
        await page.keyboard.insertText(lines[i]);
        await page.waitForTimeout(80);
      }
      if (i < lines.length - 1) {
        await page.keyboard.down('Shift');
        await page.keyboard.press('Enter');
        await page.keyboard.up('Shift');
        await page.waitForTimeout(120);
      }
    }
    await page.waitForTimeout(250);
    const actualText = await readComposerText(input);
    if (composerMatchesMessage(actualText, normalized)) {
      return { ok: true, actualText };
    }
    return { ok: false, actualText };
  } catch {
    const actualText = await readComposerText(input);
    return { ok: false, actualText };
  }
}

/**
 * Real Zalo Web driver using Playwright persistent Chromium profile.
 * Never logs cookies, session data, or credentials.
 */
async function countMessageBubbles(page: Page): Promise<number> {
  let maxCount = 0;
  for (const selector of MESSAGE_BUBBLE_SELECTORS) {
    try {
      const count = await page.locator(selector).count();
      if (count > maxCount) maxCount = count;
    } catch {
      // ignore selector error
    }
  }
  return maxCount;
}

export function createRealZaloSender(options: RealZaloSenderOptions): ZaloSender {
  const zaloUrl = options.zaloUrl?.trim() || process.env.ZALO_REAL_URL?.trim() || DEFAULT_ZALO_REAL_URL;
  const headless = options.headless ?? process.env.ZALO_HEADLESS !== 'false';
  const userAgent =
    options.userAgent !== undefined
      ? options.userAgent?.trim() || null
      : process.env.ZALO_USER_AGENT?.trim() || null;
  const mutex = createAsyncMutex();

  let persistentContext: BrowserContext | null = null;
  let interactiveContext: BrowserContext | null = null;
  let closed = false;

  async function closeHeadlessContext(): Promise<void> {
    if (persistentContext) {
      const ctx = persistentContext;
      persistentContext = null;
      await ctx.close().catch(() => {});
    }
  }

  async function ensureHeadlessContext(): Promise<BrowserContext> {
    if (persistentContext) {
      return persistentContext;
    }
    fs.mkdirSync(options.profileDir, { recursive: true });
    const resolved = resolveBrowserLaunchOptions();
    const ctx = await chromium.launchPersistentContext(options.profileDir, {
      headless,
      viewport: { width: 1280, height: 800 },
      ...(userAgent ? { userAgent } : {}),
      args: getChromiumArgs(),
      ...(resolved.executablePath ? { executablePath: resolved.executablePath } : {}),
    });
    ctx.on('close', () => {
      if (persistentContext === ctx) {
        persistentContext = null;
      }
    });
    try {
      await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], {
        origin: new URL(zaloUrl).origin,
      });
    } catch {
      // Non-fatal; fallback strategies remain active
    }
    persistentContext = ctx;
    return ctx;
  }

  async function withBackgroundPage<T>(fn: (page: Page) => Promise<T>): Promise<T> {
    return mutex.runExclusive(async () => {
      if (closed) {
        throw new Error('RealZaloSender đã đóng.');
      }
      const context = await ensureHeadlessContext();
      const existingPages = context.pages();
      const page = existingPages[0] ?? (await context.newPage());
      if (!isOnZaloOrigin(page.url(), zaloUrl)) {
        await page.goto(zaloUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      }
      return fn(page);
    });
  }

  async function sendViaRealZalo(input: ZaloSendInput): Promise<ZaloSendResult> {
    const targetGroup = normalizeGroupName(input.groupName);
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

    if (interactiveContext) {
      return {
        ok: false,
        mode: 'real',
        dry_run: false,
        error_code: 'NOT_LOGGED_IN',
        error_message:
          'Cửa sổ đăng nhập Zalo Web đang mở. Vui lòng hoàn tất đăng nhập và đóng cửa sổ trước khi gửi tự động.',
      };
    }

    try {
      return await withBackgroundPage(async (page) => {
        try {
          if (interactiveContext) {
            return {
              ok: false,
              mode: 'real',
              dry_run: false,
              error_code: 'NOT_LOGGED_IN',
              error_message:
                'Cửa sổ đăng nhập Zalo Web đang mở. Vui lòng hoàn tất đăng nhập và đóng cửa sổ trước khi gửi tự động.',
            };
          }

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

          // Poll for search results up to 5s instead of fixed 1s sleep.
          let matchedLocator: Locator | null = null;
          let exactCount = 0;
          const searchDeadline = Date.now() + 5_000;

          while (Date.now() < searchDeadline) {
            for (const itemSelector of RESULT_ITEM_SELECTORS) {
              const items = page.locator(itemSelector);
              const count = await items.count();
              if (count === 0) continue;

              const exactMatches: Locator[] = [];
              const seenTitles = new Set<string>();
              for (let i = 0; i < count; i++) {
                const item = items.nth(i);
                if (!(await item.isVisible().catch(() => false))) continue;
                const title = normalizeGroupName(await extractItemTitle(item));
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

            if (exactCount > 0) {
              break;
            }
            await page.waitForTimeout(250);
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
          await page.waitForTimeout(400);

          // FIX-04: Fail-closed active chat header verification.
          // Missing, empty, or mismatched header MUST abort before typing/sending.
          let verifiedHeaderText = '';
          const headerDeadline = Date.now() + 2_500;
          while (Date.now() < headerDeadline) {
            const headerEl = await findFirstVisible(page, HEADER_TITLE_SELECTORS);
            if (headerEl) {
              const rawHeaderText = (await headerEl.innerText({ timeout: 1_500 }).catch(() => '')).split('\n')[0] ?? '';
              const normalizedHeader = normalizeGroupName(rawHeaderText);
              if (normalizedHeader) {
                verifiedHeaderText = normalizedHeader;
                if (normalizedHeader === targetGroup) {
                  break;
                }
              }
            }
            await page.waitForTimeout(200);
          }

          if (!verifiedHeaderText || verifiedHeaderText !== targetGroup) {
            const screenshotPath = await saveErrorScreenshot(page, options.screenshotsDir, 'real-header-mismatch');
            return {
              ok: false,
              mode: 'real',
              dry_run: false,
              error_code: 'GROUP_NOT_FOUND',
              error_message: verifiedHeaderText
                ? `Tiêu đề hội thoại "${verifiedHeaderText}" không khớp chính xác "${targetGroup}". Đã chặn gửi.`
                : `Không thể xác minh tiêu đề hội thoại đang mở cho nhóm "${targetGroup}". Đã chặn gửi để đảm bảo an toàn.`,
              screenshot_path: screenshotPath,
            };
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

          const insertRes = await insertMultilineText(page, composer, messageText);
          if (!insertRes.ok) {
            const screenshotPath = await saveErrorScreenshot(page, options.screenshotsDir, 'real-multiline-mismatch');
            await clearComposer(page, composer).catch(() => {});
            options.logger.error('RealZaloSender blocked truncated send', {
              mode: 'real',
              group: targetGroup,
              expectedLength: messageText.length,
              actualLength: insertRes.actualText.length,
            });
            return {
              ok: false,
              mode: 'real',
              dry_run: false,
              error_code: 'SEND_FAILED',
              error_message:
                'Không thể nhập đủ toàn bộ nội dung nhiều dòng vào ô chat Zalo Web. Đã chặn gửi để tránh gửi thiếu nội dung.',
              screenshot_path: screenshotPath,
            };
          }

          const beforeBubbleCount = await countMessageBubbles(page);
          await page.waitForTimeout(250);

          const sendBtn = await findFirstVisible(page, SEND_BUTTON_SELECTORS);
          if (sendBtn) {
            await sendBtn.click();
          } else {
            await page.keyboard.press('Enter');
          }

          // FIX-04: Verify post-send delivery (composer cleared OR new message bubble appeared).
          let deliveryConfirmed = false;
          let stillMatchesComposer = true;
          const sendDeadline = Date.now() + 5_000;
          while (Date.now() < sendDeadline) {
            await page.waitForTimeout(250);
            const currentComposerText = await readComposerText(composer);
            stillMatchesComposer = composerMatchesMessage(currentComposerText, messageText);
            if (!currentComposerText.trim() || !stillMatchesComposer) {
              deliveryConfirmed = true;
              break;
            }
            const currentBubbleCount = await countMessageBubbles(page);
            if (currentBubbleCount > beforeBubbleCount) {
              deliveryConfirmed = true;
              break;
            }
          }

          if (!deliveryConfirmed || stillMatchesComposer) {
            const screenshotPath = await saveErrorScreenshot(page, options.screenshotsDir, 'real-send-unconfirmed');
            options.logger.error('RealZaloSender post-send verification failed', {
              mode: 'real',
              group: targetGroup,
              lessonId: input.lessonId ?? null,
            });
            return {
              ok: false,
              mode: 'real',
              dry_run: false,
              error_code: 'SEND_FAILED',
              error_message:
                'Đã bấm gửi nhưng không xác nhận được tin nhắn đã rời ô nhập sau 5 giây. Vui lòng kiểm tra nhóm Zalo trước khi gửi lại.',
              screenshot_path: screenshotPath,
            };
          }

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
      // Never hijack or navigate interactiveContext.pages()[0] during background status checks.
      if (interactiveContext) {
        try {
          const existingZaloPage = interactiveContext
            .pages()
            .find((p) => isOnZaloOrigin(p.url(), zaloUrl));
          if (!existingZaloPage) {
            return {
              mode: 'real',
              state: 'qr_required',
              message: 'Cửa sổ đăng nhập Zalo Web đang mở. Vui lòng hoàn tất quét mã QR.',
              account_name: null,
              updated_at: options.now().toISOString(),
            };
          }
          const connected = await findFirstVisible(existingZaloPage, CONNECTED_SELECTORS);
          if (connected) {
            return {
              mode: 'real',
              state: 'connected',
              message: 'Đã kết nối Zalo Web trên cửa sổ đăng nhập.',
              account_name: null,
              updated_at: options.now().toISOString(),
            };
          }
          return {
            mode: 'real',
            state: 'qr_required',
            message: 'Cửa sổ đăng nhập Zalo Web đang mở. Vui lòng quét mã QR trên cửa sổ đó.',
            account_name: null,
            updated_at: options.now().toISOString(),
          };
        } catch {
          return {
            mode: 'real',
            state: 'qr_required',
            message: 'Cửa sổ đăng nhập Zalo Web đang bận. Vui lòng hoàn tất đăng nhập rồi làm mới.',
            account_name: null,
            updated_at: options.now().toISOString(),
          };
        }
      }

      try {
        return await withBackgroundPage(async (page) => {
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
      // Never hijack interactiveContext.pages()[0] to capture QR.
      if (interactiveContext) {
        return {
          state: 'qr_required',
          qr_data_url: null,
          message: 'Cửa sổ Zalo Web đang mở. Vui lòng quét mã QR trực tiếp trên cửa sổ đó.',
          updated_at: options.now().toISOString(),
        };
      }

      try {
        return await withBackgroundPage(async (page) => {
          // Auto-refresh expired QR code if present
          const expiredBtn = await findFirstVisible(page, QR_EXPIRED_SELECTORS);
          if (expiredBtn) {
            await expiredBtn.click().catch(() => {});
            await page.waitForTimeout(1_200);
          }

          const { state, qrLocator } = await waitForConnectionState(page, 25_000);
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
              message: 'Không tìm thấy mã QR trên trang Zalo Web. Vui lòng thử lại hoặc bấm "Mở cửa sổ Zalo Web".',
              updated_at: options.now().toISOString(),
            };
          }

          // Prefer capturing the outer .qr-container for clean white border if available
          const containerLoc = page.locator('.qr-container').first();
          const targetLoc = (await containerLoc.isVisible({ timeout: 250 }).catch(() => false))
            ? containerLoc
            : qrLocator;

          const qrDataUrl = await captureLocatorPngDataUrl(targetLoc);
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

    async openLoginWindow(): Promise<{ ok: boolean; message: string }> {
      return mutex.runExclusive(async () => {
        if (closed) {
          return { ok: false, message: 'Trình gửi Zalo đã đóng.' };
        }
        if (interactiveContext) {
          const pages = interactiveContext.pages();
          const page = pages[0] ?? (await interactiveContext.newPage());
          await page.bringToFront().catch(() => {});
          if (!isOnZaloOrigin(page.url(), zaloUrl)) {
            await page.goto(zaloUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => {});
          }
          return { ok: true, message: 'Đã đưa cửa sổ Zalo Web lên trước.' };
        }

        await closeHeadlessContext();
        fs.mkdirSync(options.profileDir, { recursive: true });
        const resolved = resolveBrowserLaunchOptions();
        const ctx = await chromium.launchPersistentContext(options.profileDir, {
          headless: false,
          viewport: { width: 1200, height: 800 },
          ...(userAgent ? { userAgent } : {}),
          args: getChromiumArgs(),
          ...(resolved.executablePath ? { executablePath: resolved.executablePath } : {}),
        });
        ctx.on('close', () => {
          if (interactiveContext === ctx) {
            interactiveContext = null;
          }
        });
        try {
          await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], {
            origin: new URL(zaloUrl).origin,
          });
        } catch {
          // Non-fatal; fallback strategies remain active
        }
        interactiveContext = ctx;
        const page = ctx.pages()[0] ?? (await ctx.newPage());
        await page.goto(zaloUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => {});
        return {
          ok: true,
          message: 'Đã mở cửa sổ Zalo Web. Hãy quét mã QR trên cửa sổ đó; sau khi đăng nhập xong quay lại đây bấm "Làm mới trạng thái".',
        };
      });
    },

    async close(): Promise<void> {
      closed = true;
      await mutex.runExclusive(async () => {
        await closeHeadlessContext();
        if (interactiveContext) {
          const ctx = interactiveContext;
          interactiveContext = null;
          await ctx.close().catch(() => {});
        }
      });
    },
  };
}
