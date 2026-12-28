import ExcelJS from 'exceljs';
import type { ClassConfig } from '../../../../shared/src/contracts.js';
import { getLocalDateTimeParts } from '../../core/time.js';

export const TEMPLATE_FILENAME = 'mau-thong-bao-lop-hoc.xlsx';

function addDaysYmd(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export async function buildTemplateWorkbookBuffer(
  classes: ClassConfig[],
  now: Date,
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'NotiAfterClass';
  workbook.created = now;

  const activeClass = classes.find((c) => c.active) ?? classes[0] ?? null;
  const sampleClassName = activeClass?.name ?? '9A';
  const sampleEndTime = activeClass?.default_end_time ?? '19:30';
  const today = getLocalDateTimeParts(now).dateStr;
  const tomorrow = addDaysYmd(today, 1);

  const sheet = workbook.addWorksheet('Buổi học', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  sheet.columns = [
    { header: 'Lớp', key: 'class_name', width: 14 },
    { header: 'Ngày học', key: 'lesson_date', width: 16 },
    { header: 'Ca', key: 'slot_index', width: 8 },
    { header: 'Nội dung', key: 'topic', width: 38 },
    { header: 'Bài tập', key: 'homework', width: 28 },
    { header: 'Lời dặn', key: 'notes', width: 32 },
    { header: 'Giờ kết thúc', key: 'end_time', width: 15 },
  ];

  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
  headerRow.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF0B63CE' },
  };
  headerRow.alignment = { vertical: 'middle', horizontal: 'center' };
  headerRow.height = 24;

  const row1 = sheet.addRow({
    class_name: sampleClassName,
    lesson_date: today,
    slot_index: 1,
    topic: 'Định lý Viète và ứng dụng',
    homework: 'Bài 6–10 trang 45 SGK',
    notes: 'Các em nhớ mang thước kẻ buổi sau nhé!',
    end_time: sampleEndTime,
  });

  const row2 = sheet.addRow({
    class_name: sampleClassName,
    lesson_date: tomorrow,
    slot_index: 1,
    topic: 'Luyện tập phương trình bậc hai',
    homework: '',
    notes: '',
    end_time: sampleEndTime,
  });

  for (const row of [row1, row2]) {
    row.getCell(2).numFmt = '@';
    row.getCell(7).numFmt = '@';
    row.alignment = { vertical: 'middle', wrapText: true };
    row.height = 22;
  }

  // Force thin subtle borders on header and example rows
  const borderStyle: Partial<ExcelJS.Borders> = {
    top: { style: 'thin', color: { argb: 'FFDCE3EE' } },
    left: { style: 'thin', color: { argb: 'FFDCE3EE' } },
    bottom: { style: 'thin', color: { argb: 'FFDCE3EE' } },
    right: { style: 'thin', color: { argb: 'FFDCE3EE' } },
  };
  for (let r = 1; r <= 3; r++) {
    const row = sheet.getRow(r);
    for (let c = 1; c <= 7; c++) {
      row.getCell(c).border = borderStyle;
    }
  }

  // Guide sheet (automatically ignored when uploading in both single_sheet and multi_sheet modes)
  const guide = workbook.addWorksheet('Hướng dẫn');
  guide.columns = [
    { header: 'Mục', key: 'section', width: 24 },
    { header: 'Hướng dẫn sử dụng', key: 'detail', width: 78 },
  ];
  const guideHeader = guide.getRow(1);
  guideHeader.font = { bold: true, color: { argb: 'FF0F172A' }, size: 11 };
  guideHeader.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFE8F1FC' },
  };
  guideHeader.height = 22;

  const instructions: Array<[string, string]> = [
    ['Chế độ 1 sheet chung', 'Giữ nguyên sheet "Buổi học", điền tên lớp đúng với mục Quản lý lớp học trong cột "Lớp".'],
    ['Chế độ nhiều sheet', 'Mỗi lớp tách riêng 1 sheet và đặt tên sheet trùng tên lớp (ví dụ: 9A, 10B). Không cần cột "Lớp".'],
    ['Ngày học', 'Nhập định dạng YYYY-MM-DD (ví dụ 2026-12-28) hoặc DD/MM/YYYY (ví dụ 28/12/2026).'],
    ['Ca học', 'Số nguyên dương (mặc định là 1 nếu để trống). Dùng khi cùng 1 lớp học 2 ca trong ngày.'],
    ['Nội dung (bắt buộc)', 'Không được để trống. Đây là nội dung chính buổi học sẽ gửi vào nhóm Zalo.'],
    ['Bài tập / Lời dặn', 'Không bắt buộc. Khi để trống, dòng tương ứng sẽ tự ẩn trong tin nhắn Zalo.'],
    ['Giờ kết thúc', 'Định dạng HH:mm (ví dụ 19:30). Nếu để trống sẽ dùng giờ kết thúc mặc định của lớp.'],
    ['Chống gửi trùng', 'Buổi đã gửi (sent) hoặc đang gửi (sending) sẽ được bỏ qua khi upload lại, không bao giờ gửi trùng.'],
  ];

  for (const [section, detail] of instructions) {
    const r = guide.addRow({ section, detail });
    r.getCell(1).font = { bold: true };
    r.alignment = { vertical: 'middle', wrapText: true };
    r.height = 24;
  }

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}
