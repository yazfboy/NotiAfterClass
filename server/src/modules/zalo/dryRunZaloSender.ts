import type {
  ZaloQrResult,
  ZaloSendInput,
  ZaloSendResult,
  ZaloSender,
  ZaloSessionStatus,
  ZaloTestSendInput,
} from '../../../../shared/src/contracts.js';
import type { Logger } from '../../core/logger.js';

export interface DryRunZaloSenderOptions {
  now: () => Date;
  logger: Logger;
}

/**
 * Dry-run Zalo sender: never launches a browser or touches external networks.
 * Simulates successful sends and marks every result with dry_run = true.
 */
export function createDryRunZaloSender(options: DryRunZaloSenderOptions): ZaloSender {
  async function simulateSend(input: ZaloSendInput): Promise<ZaloSendResult> {
    const targetGroup = input.groupName.trim();
    if (!targetGroup) {
      return {
        ok: false,
        mode: 'dry-run',
        dry_run: true,
        error_code: 'GROUP_NOT_FOUND',
        error_message: 'Tên nhóm Zalo không được để trống.',
      };
    }
    if (!input.message.trim()) {
      return {
        ok: false,
        mode: 'dry-run',
        dry_run: true,
        error_code: 'SEND_FAILED',
        error_message: 'Nội dung tin nhắn không được để trống.',
      };
    }

    const sentAt = options.now().toISOString();
    options.logger.info('DryRunZaloSender simulated send (no browser launched)', {
      mode: 'dry-run',
      dry_run: true,
      group: targetGroup,
      lessonId: input.lessonId ?? null,
      classId: input.classId ?? null,
      messageLength: input.message.length,
    });

    return {
      ok: true,
      mode: 'dry-run',
      dry_run: true,
      matched_group: targetGroup,
      sent_at: sentAt,
    };
  }

  return {
    sendMessage: (input: ZaloSendInput) => simulateSend(input),
    testSend: (input: ZaloTestSendInput) => simulateSend(input),
    async getSessionStatus(): Promise<ZaloSessionStatus> {
      return {
        mode: 'dry-run',
        state: 'connected',
        message: 'Chế độ dry-run đang bật — không mở trình duyệt thật, mọi thao tác gửi đều được mô phỏng an toàn.',
        account_name: 'Dry-Run Simulator',
        updated_at: options.now().toISOString(),
      };
    },
    async getQrCode(): Promise<ZaloQrResult> {
      return {
        state: 'connected',
        qr_data_url: null,
        message: 'Chế độ dry-run không mở trình duyệt và không cần quét mã QR.',
        updated_at: options.now().toISOString(),
      };
    },
    async close() {
      // No browser resources opened in dry-run mode.
    },
  };
}
