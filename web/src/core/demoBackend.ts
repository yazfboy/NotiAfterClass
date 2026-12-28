/**
 * Browser-only interactive demo backend for GitHub Pages (VITE_STATIC_DEMO=true).
 * Never active in local/Docker full-stack builds.
 */
import type {
  ClassConfig,
  ExcelColumnMapping,
  ExcelMappingPreset,
  ExcelMode,
  Lesson,
  LessonStatus,
  MessageTemplate,
  SendLog,
  ZaloConnectionState,
} from '../../../shared/src/contracts.js';

const STORAGE_KEY = 'nac_static_demo_v1';
const TZ = 'Asia/Ho_Chi_Minh';
const OVERDUE_THRESHOLD_MINUTES = 120;

const DEFAULT_TEMPLATE_BODY = [
  'Lớp {{class_name}} – Nội dung buổi học ngày {{lesson_date}}',
  '',
  'Hôm nay lớp mình đã học: {{topic}}.',
  '{{#if homework}}',
  'Bài tập về nhà: {{homework}}',
  '{{/if}}',
  '{{#if notes}}',
  'Lời dặn: {{notes}}',
  '{{/if}}',
].join('\n');

const CLASS_9A_TEMPLATE_BODY = [
  '📚 Lớp {{class_name}} – Tổng kết buổi học ({{lesson_date}})',
  '',
  'Hôm nay lớp đã học: {{topic}}.',
  '{{#if homework}}',
  '📝 BTVN: {{homework}}',
  '{{/if}}',
  '{{#if notes}}',
  '💡 Lưu ý: {{notes}}',
  '{{/if}}',
  '',
  'Chúc các em học tốt!',
].join('\n');

interface DemoPreset extends ExcelMappingPreset {
  // matches shared ExcelMappingPreset
}

interface DemoTemplate extends MessageTemplate {
  class_name: string | null;
}

interface DemoState {
  loggedIn: boolean;
  username: string;
  classes: ClassConfig[];
  templates: DemoTemplate[];
  lessons: Lesson[];
  presets: DemoPreset[];
  logs: SendLog[];
  zaloState: ZaloConnectionState;
  zaloGroups: string[];
  defaultTestGroupName: string;
  lastTickAt: string | null;
  seq: {
    classId: number;
    templateId: number;
    lessonId: number;
    presetId: number;
    logId: number;
  };
}

export function isStaticDemoMode(): boolean {
  return import.meta.env.VITE_STATIC_DEMO === 'true';
}

function nowIso(): string {
  return new Date().toISOString();
}

function vnTodayDate(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function vnLocalToIso(dateStr: string, hhmm: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  if (!y || !m || !d || Number.isNaN(hh) || Number.isNaN(mm)) {
    return nowIso();
  }
  // Vietnam is fixed UTC+7 (no DST)
  const utcMs = Date.UTC(y, m - 1, d, hh - 7, mm, 0, 0);
  return new Date(utcMs).toISOString();
}

function addMinutesIso(iso: string, minutes: number): string {
  return new Date(new Date(iso).getTime() + minutes * 60_000).toISOString();
}

function renderMessage(
  input: {
    class_name: string;
    lesson_date: string;
    end_time: string;
    topic: string;
    homework: string;
    notes: string;
  },
  body?: string | null,
): string {
  const tpl = (body && body.trim()) || DEFAULT_TEMPLATE_BODY;
  const vars: Record<string, string> = {
    class_name: input.class_name.trim(),
    lesson_date: input.lesson_date.trim(),
    end_time: input.end_time.trim(),
    topic: input.topic.trim(),
    homework: input.homework.trim(),
    notes: input.notes.trim(),
  };

  let out = tpl;
  const condRegex = /\{\{#if\s+([a-z_]+)\s*\}\}\r?\n?([\s\S]*?)\{\{\/if\}\}\r?\n?/gi;
  for (let i = 0; i < 6; i += 1) {
    const next = out.replace(condRegex, (_m, k: string, content: string) =>
      (vars[k.toLowerCase()] ?? '').length > 0 ? content : '',
    );
    if (next === out) break;
    out = next;
  }

  out = out.replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (_m, k: string) => vars[k.toLowerCase()] ?? '');
  out = out.replace(/\{\s*([a-z_]+)\s*\}/gi, (_m, k: string) => vars[k.toLowerCase()] ?? '');
  return out
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function createQrDataUrl(): string {
  const cells: string[] = [];
  const size = 21;
  // Deterministic crisp QR-like SVG pattern clearly labeled DEMO
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      const inTL = r < 7 && c < 7;
      const inTR = r < 7 && c >= size - 7;
      const inBL = r >= size - 7 && c < 7;
      let dark = false;
      if (inTL || inTR || inBL) {
        const lr = inBL ? r - (size - 7) : r;
        const lc = inTR ? c - (size - 7) : c;
        const border = lr === 0 || lr === 6 || lc === 0 || lc === 6;
        const center = lr >= 2 && lr <= 4 && lc >= 2 && lc <= 4;
        dark = border || center;
      } else if (r === 6 || c === 6) {
        dark = (r + c) % 2 === 0;
      } else {
        dark = ((r * 17 + c * 31 + r * c) % 5) < 2;
      }
      if (dark) {
        cells.push(`<rect x="${(c + 2) * 8}" y="${(r + 2) * 8}" width="8" height="8" fill="#111827"/>`);
      }
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="220" height="240" viewBox="0 0 200 220"><rect width="200" height="220" rx="12" fill="#ffffff" stroke="#e2e8f0" stroke-width="2"/>${cells.join('')}<text x="100" y="206" font-family="sans-serif" font-size="11" font-weight="700" text-anchor="middle" fill="#475569">MÃ QR MÔ PHỎNG (DEMO)</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function getEffectiveTemplateBody(state: DemoState, classId: number): string {
  const clsTpl = state.templates.find((t) => t.class_id === classId && t.is_active);
  if (clsTpl) return clsTpl.body;
  const globalTpl = state.templates.find((t) => t.class_id === null && t.is_active);
  if (globalTpl) return globalTpl.body;
  return DEFAULT_TEMPLATE_BODY;
}

function buildInitialState(): DemoState {
  const today = vnTodayDate();
  const ts = nowIso();
  const futureScheduled = new Date(Date.now() + 45 * 60_000).toISOString();
  const overdueScheduled = new Date(Date.now() - 180 * 60_000).toISOString();
  const sentAt = new Date(Date.now() - 24 * 3600_000).toISOString();

  const classes: ClassConfig[] = [
    {
      id: 1,
      name: '9A',
      zalo_group_name: 'Lớp 9A',
      default_end_time: '19:30',
      grace_minutes: 15,
      require_approval: false,
      active: true,
      created_at: ts,
      updated_at: ts,
    },
    {
      id: 2,
      name: '9B',
      zalo_group_name: 'Lớp 9B',
      default_end_time: '20:00',
      grace_minutes: 15,
      require_approval: true,
      active: true,
      created_at: ts,
      updated_at: ts,
    },
  ];

  const templates: DemoTemplate[] = [
    {
      id: 1,
      class_id: null,
      class_name: null,
      name: 'Mẫu mặc định',
      body: DEFAULT_TEMPLATE_BODY,
      is_active: true,
      created_at: ts,
      updated_at: ts,
    },
    {
      id: 2,
      class_id: 1,
      class_name: '9A',
      name: 'Mẫu riêng lớp 9A',
      body: CLASS_9A_TEMPLATE_BODY,
      is_active: true,
      created_at: ts,
      updated_at: ts,
    },
  ];

  const lesson1Rendered = renderMessage(
    {
      class_name: '9A',
      lesson_date: today,
      end_time: '19:30',
      topic: 'Định lý Viète và ứng dụng',
      homework: 'Bài 6–10 trang 45 SGK',
      notes: 'Các em mang thước kẻ buổi học sau nhé!',
    },
    CLASS_9A_TEMPLATE_BODY,
  );

  const lesson2Rendered = renderMessage(
    {
      class_name: '9B',
      lesson_date: today,
      end_time: '20:00',
      topic: 'Ôn tập hệ phương trình bậc nhất hai ẩn',
      homework: 'Làm phiếu bài tập số 4',
      notes: '',
    },
    DEFAULT_TEMPLATE_BODY,
  );

  const lesson3Rendered = renderMessage(
    {
      class_name: '9A',
      lesson_date: '2026-12-27',
      end_time: '19:30',
      topic: 'Phương trình bậc hai một ẩn',
      homework: 'Bài 1–5 trang 42',
      notes: '',
    },
    CLASS_9A_TEMPLATE_BODY,
  );

  const lesson4Rendered = renderMessage(
    {
      class_name: '9B',
      lesson_date: '2026-12-26',
      end_time: '20:00',
      topic: 'Giải bài toán bằng cách lập hệ phương trình',
      homework: 'Bài 12–14 trang 29',
      notes: 'Buổi học quá ngưỡng 120 phút nên chuyển trạng thái Quá hạn để tránh gửi nhầm lúc nửa đêm.',
    },
    DEFAULT_TEMPLATE_BODY,
  );

  const lessons: Lesson[] = [
    {
      id: 1,
      class_id: 1,
      class_name: '9A',
      zalo_group_name: 'Lớp 9A',
      lesson_date: today,
      slot_index: 1,
      topic: 'Định lý Viète và ứng dụng',
      homework: 'Bài 6–10 trang 45 SGK',
      notes: 'Các em mang thước kẻ buổi học sau nhé!',
      end_time: '19:30',
      scheduled_send_at: futureScheduled,
      custom_message: null,
      rendered_message: lesson1Rendered,
      status: 'scheduled',
      attempts: 0,
      last_error: null,
      sent_at: null,
      source_sheet: 'Buổi học',
      source_row: 2,
      created_at: ts,
      updated_at: ts,
    },
    {
      id: 2,
      class_id: 2,
      class_name: '9B',
      zalo_group_name: 'Lớp 9B',
      lesson_date: today,
      slot_index: 1,
      topic: 'Ôn tập hệ phương trình bậc nhất hai ẩn',
      homework: 'Làm phiếu bài tập số 4',
      notes: '',
      end_time: '20:00',
      scheduled_send_at: futureScheduled,
      custom_message: null,
      rendered_message: lesson2Rendered,
      status: 'pending_approval',
      attempts: 0,
      last_error: null,
      sent_at: null,
      source_sheet: 'Buổi học',
      source_row: 3,
      created_at: ts,
      updated_at: ts,
    },
    {
      id: 3,
      class_id: 1,
      class_name: '9A',
      zalo_group_name: 'Lớp 9A',
      lesson_date: '2026-12-27',
      slot_index: 1,
      topic: 'Phương trình bậc hai một ẩn',
      homework: 'Bài 1–5 trang 42',
      notes: '',
      end_time: '19:30',
      scheduled_send_at: sentAt,
      custom_message: null,
      rendered_message: lesson3Rendered,
      status: 'sent',
      attempts: 1,
      last_error: null,
      sent_at: sentAt,
      source_sheet: 'Buổi học',
      source_row: 2,
      created_at: sentAt,
      updated_at: sentAt,
    },
    {
      id: 4,
      class_id: 2,
      class_name: '9B',
      zalo_group_name: 'Lớp 9B',
      lesson_date: '2026-12-26',
      slot_index: 1,
      topic: 'Giải bài toán bằng cách lập hệ phương trình',
      homework: 'Bài 12–14 trang 29',
      notes: 'Buổi học quá ngưỡng 120 phút nên chuyển trạng thái Quá hạn để tránh gửi nhầm lúc nửa đêm.',
      end_time: '20:00',
      scheduled_send_at: overdueScheduled,
      custom_message: null,
      rendered_message: lesson4Rendered,
      status: 'overdue',
      attempts: 0,
      last_error: null,
      sent_at: null,
      source_sheet: 'Buổi học',
      source_row: 3,
      created_at: overdueScheduled,
      updated_at: ts,
    },
  ];

  const presets: DemoPreset[] = [
    {
      id: 1,
      name: 'Mẫu chuẩn tiếng Việt',
      mode: 'single_sheet',
      sheet_name: 'Buổi học',
      header_row: 1,
      column_mapping: {
        class_name: 'Lớp',
        lesson_date: 'Ngày học',
        slot_index: 'Ca',
        topic: 'Nội dung',
        homework: 'Bài tập',
        notes: 'Lời dặn',
        end_time: 'Giờ kết thúc',
      },
      is_default: true,
      created_at: ts,
      updated_at: ts,
    },
  ];

  const logs: SendLog[] = [
    {
      id: 1,
      lesson_id: 3,
      class_id: 1,
      zalo_group_name: 'Lớp 9A',
      message: lesson3Rendered,
      mode: 'fake',
      dry_run: false,
      is_test: false,
      status: 'sent',
      error_code: null,
      error_message: null,
      screenshot_path: null,
      created_at: sentAt,
    },
    {
      id: 2,
      lesson_id: null,
      class_id: null,
      zalo_group_name: 'Nhóm Test',
      message: 'Tin nhắn gửi thử từ NotiAfterClass (bản Demo tĩnh GitHub Pages).',
      mode: 'dry-run',
      dry_run: true,
      is_test: true,
      status: 'sent',
      error_code: null,
      error_message: null,
      screenshot_path: null,
      created_at: ts,
    },
  ];

  return {
    loggedIn: false,
    username: 'admin',
    classes,
    templates,
    lessons,
    presets,
    logs,
    zaloState: 'connected',
    zaloGroups: ['Lớp 9A', 'Lớp 9B', 'Lớp 9A Nâng Cao', 'Nhóm Test'],
    defaultTestGroupName: 'Nhóm Test',
    lastTickAt: ts,
    seq: {
      classId: 3,
      templateId: 3,
      lessonId: 5,
      presetId: 2,
      logId: 3,
    },
  };
}

function loadState(): DemoState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as DemoState;
      if (parsed && Array.isArray(parsed.classes) && parsed.seq) {
        return parsed;
      }
    }
  } catch {
    // ignore storage errors
  }
  const initial = buildInitialState();
  saveState(initial);
  return initial;
}

function saveState(state: DemoState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage quota errors
  }
}

export function resetDemoData(): void {
  const initial = buildInitialState();
  initial.loggedIn = true;
  saveState(initial);
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function rerenderUnsent(state: DemoState, classId: number | null): number {
  let count = 0;
  for (const lesson of state.lessons) {
    if (classId !== null && lesson.class_id !== classId) continue;
    if (lesson.status === 'sent' || lesson.status === 'sending' || lesson.custom_message) continue;
    const cls = state.classes.find((c) => c.id === lesson.class_id);
    if (!cls) continue;
    const body = getEffectiveTemplateBody(state, cls.id);
    const next = renderMessage(
      {
        class_name: cls.name,
        lesson_date: lesson.lesson_date,
        end_time: lesson.end_time,
        topic: lesson.topic,
        homework: lesson.homework,
        notes: lesson.notes,
      },
      body,
    );
    if (next !== lesson.rendered_message) {
      lesson.rendered_message = next;
      lesson.updated_at = nowIso();
      count += 1;
    }
  }
  return count;
}

// ---------------------------------------------------------------------------
// Minimal pure-browser XLSX reader (supports .xlsx ZIP via DecompressionStream)
// ---------------------------------------------------------------------------
interface ParsedSheet {
  name: string;
  rows: string[][];
}

function readUint16LE(view: DataView, offset: number): number {
  return view.getUint16(offset, true);
}

function readUint32LE(view: DataView, offset: number): number {
  return view.getUint32(offset, true);
}

async function inflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const ab = await new Response(stream).arrayBuffer();
  return new Uint8Array(ab);
}

async function unzipXlsx(file: File): Promise<Map<string, string>> {
  const buffer = await file.arrayBuffer();
  const view = new DataView(buffer);
  const decoder = new TextDecoder('utf-8');
  const entries = new Map<string, string>();

  // Locate End of Central Directory (EOCD)
  let eocdOffset = -1;
  for (let i = buffer.byteLength - 22; i >= Math.max(0, buffer.byteLength - 65557); i -= 1) {
    if (readUint32LE(view, i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('File không đúng định dạng .xlsx hợp lệ.');
  }

  const cdOffset = readUint32LE(view, eocdOffset + 16);
  const cdCount = readUint16LE(view, eocdOffset + 10);
  let pos = cdOffset;

  for (let i = 0; i < cdCount; i += 1) {
    if (readUint32LE(view, pos) !== 0x02014b50) break;
    const method = readUint16LE(view, pos + 10);
    const compSize = readUint32LE(view, pos + 20);
    const nameLen = readUint16LE(view, pos + 28);
    const extraLen = readUint16LE(view, pos + 30);
    const commentLen = readUint16LE(view, pos + 32);
    const localHeaderOffset = readUint32LE(view, pos + 42);
    const name = decoder.decode(new Uint8Array(buffer, pos + 46, nameLen));

    const localNameLen = readUint16LE(view, localHeaderOffset + 26);
    const localExtraLen = readUint16LE(view, localHeaderOffset + 28);
    const dataOffset = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const rawData = new Uint8Array(buffer, dataOffset, compSize);

    if (name.endsWith('.xml') || name.endsWith('.rels')) {
      try {
        const outBytes = method === 8 ? await inflateRaw(rawData) : method === 0 ? rawData : null;
        if (outBytes) {
          entries.set(name.replace(/^\/+/, ''), decoder.decode(outBytes));
        }
      } catch {
        // skip unreadable xml entry
      }
    }
    pos += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

function colRefToIndex(ref: string): number {
  const letters = ref.replace(/[^A-Z]/gi, '').toUpperCase();
  let idx = 0;
  for (let i = 0; i < letters.length; i += 1) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}

function excelSerialToDate(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 1 || serial > 100000) return null;
  const utc = Date.UTC(1899, 11, 30) + Math.round(serial) * 86_400_000;
  const d = new Date(utc);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

async function parseXlsxFile(file: File): Promise<ParsedSheet[]> {
  if (!file.name.toLowerCase().endsWith('.xlsx')) {
    throw new Error('Chỉ hỗ trợ file .xlsx.');
  }
  const files = await unzipXlsx(file);
  const parser = new DOMParser();

  // Shared strings
  const sharedStrings: string[] = [];
  const ssXml = files.get('xl/sharedStrings.xml');
  if (ssXml) {
    const doc = parser.parseFromString(ssXml, 'application/xml');
    const siNodes = Array.from(doc.getElementsByTagName('si'));
    for (const si of siNodes) {
      const tNodes = Array.from(si.getElementsByTagName('t'));
      sharedStrings.push(tNodes.map((n) => n.textContent ?? '').join(''));
    }
  }

  // Workbook sheets & rels
  const wbXml = files.get('xl/workbook.xml');
  const relsXml = files.get('xl/_rels/workbook.xml.rels');
  if (!wbXml) {
    throw new Error('Không tìm thấy xl/workbook.xml trong file.');
  }

  const relMap = new Map<string, string>();
  if (relsXml) {
    const relDoc = parser.parseFromString(relsXml, 'application/xml');
    for (const rel of Array.from(relDoc.getElementsByTagName('Relationship'))) {
      const id = rel.getAttribute('Id') || '';
      const target = (rel.getAttribute('Target') || '').replace(/^\/+/, '');
      if (id && target) {
        relMap.set(id, target.startsWith('xl/') ? target : `xl/${target}`);
      }
    }
  }

  const wbDoc = parser.parseFromString(wbXml, 'application/xml');
  const sheetNodes = Array.from(wbDoc.getElementsByTagName('sheet'));
  const sheets: ParsedSheet[] = [];

  for (let i = 0; i < sheetNodes.length; i += 1) {
    const sNode = sheetNodes[i];
    const name = sNode.getAttribute('name') || `Sheet${i + 1}`;
    const rid = sNode.getAttribute('r:id') || sNode.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') || '';
    const targetPath = relMap.get(rid) || `xl/worksheets/sheet${i + 1}.xml`;
    const sheetXml = files.get(targetPath);
    if (!sheetXml) continue;

    const sDoc = parser.parseFromString(sheetXml, 'application/xml');
    const rows: string[][] = [];
    for (const rowNode of Array.from(sDoc.getElementsByTagName('row'))) {
      const rowNum = Number(rowNode.getAttribute('r') || rows.length + 1);
      while (rows.length < rowNum - 1) rows.push([]);
      const cells: string[] = [];
      for (const cNode of Array.from(rowNode.getElementsByTagName('c'))) {
        const ref = cNode.getAttribute('r') || '';
        const colIdx = ref ? colRefToIndex(ref) : cells.length;
        const t = cNode.getAttribute('t') || '';
        let val = '';
        if (t === 's') {
          const v = cNode.getElementsByTagName('v')[0]?.textContent ?? '';
          val = sharedStrings[Number(v)] ?? '';
        } else if (t === 'inlineStr') {
          val = Array.from(cNode.getElementsByTagName('t')).map((n) => n.textContent ?? '').join('');
        } else {
          val = cNode.getElementsByTagName('v')[0]?.textContent ?? '';
        }
        while (cells.length < colIdx) cells.push('');
        cells[colIdx] = val.trim();
      }
      rows[rowNum - 1] = cells;
    }
    sheets.push({ name, rows });
  }

  return sheets;
}

function normHeader(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function suggestMapping(headers: string[]): Partial<ExcelColumnMapping> {
  const mapping: Partial<ExcelColumnMapping> = {};
  const matchers: Array<[keyof ExcelColumnMapping, string[]]> = [
    ['class_name', ['lop', 'ten lop', 'class', 'class name']],
    ['lesson_date', ['ngay hoc', 'ngay', 'date', 'lesson date']],
    ['slot_index', ['ca', 'ca hoc', 'buoi', 'slot', 'slot index']],
    ['topic', ['noi dung', 'bai hoc', 'chu de', 'topic']],
    ['homework', ['bai tap', 'btvn', 'bai tap ve nha', 'homework']],
    ['notes', ['loi dan', 'luu y', 'ghi chu', 'note', 'notes']],
    ['end_time', ['gio ket thuc', 'gio kt', 'tan hoc', 'end time']],
  ];
  for (const h of headers) {
    const nh = normHeader(h);
    if (!nh) continue;
    for (const [key, aliases] of matchers) {
      if (!mapping[key] && aliases.some((a) => nh === a || nh.includes(a))) {
        mapping[key] = h;
      }
    }
  }
  return mapping;
}

function parseDateValue(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const dm = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (dm) {
    const day = Number(dm[1]);
    const month = Number(dm[2]);
    const year = Number(dm[3]);
    const dt = new Date(Date.UTC(year, month - 1, day));
    if (dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day) {
      return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
    return null;
  }
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    return excelSerialToDate(Number(s));
  }
  return null;
}

function normalizeMapping(raw: unknown): ExcelColumnMapping {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const get = (...keys: string[]) => {
    for (const k of keys) {
      const v = obj[k];
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return '';
  };
  return {
    class_name: get('class_name', 'className'),
    lesson_date: get('lesson_date', 'lessonDate'),
    slot_index: get('slot_index', 'slotIndex'),
    topic: get('topic'),
    homework: get('homework'),
    notes: get('notes'),
    end_time: get('end_time', 'endTime'),
  };
}

function processWorkbook(
  state: DemoState,
  sheets: ParsedSheet[],
  options: {
    mode?: ExcelMode;
    sheetName?: string;
    headerRow?: number;
    mapping?: ExcelColumnMapping;
  },
) {
  const mode: ExcelMode = options.mode === 'multi_sheet' ? 'multi_sheet' : 'single_sheet';
  const headerRow = Math.max(1, options.headerRow ?? 1);
  const processedSheets: string[] = [];
  const skippedSheets: string[] = [];
  const errors: Array<{ sheet: string; row: number; message: string }> = [];
  const items: Array<{
    action: 'new' | 'update' | 'skippedSent';
    sheet: string;
    row: number;
    class_id: number;
    class_name: string;
    lesson_date: string;
    slot_index: number;
    end_time: string;
    topic: string;
    homework: string;
    notes: string;
    existing_status: LessonStatus | null;
    next_status: LessonStatus;
    rendered_message: string;
  }> = [];

  const targetSheets =
    mode === 'single_sheet'
      ? sheets.filter((s) => (options.sheetName ? s.name === options.sheetName : normHeader(s.name) !== 'huong dan' && normHeader(s.name) !== 'guide')).slice(0, 1)
      : sheets;

  let firstHeaders: string[] = [];
  let appliedMapping: ExcelColumnMapping = {
    class_name: '',
    lesson_date: '',
    slot_index: '',
    topic: '',
    homework: '',
    notes: '',
    end_time: '',
  };
  const seenKeys = new Set<string>();

  for (const sheet of targetSheets) {
    const isGuide = normHeader(sheet.name) === 'huong dan' || normHeader(sheet.name) === 'guide';
    if (isGuide && mode === 'multi_sheet') {
      skippedSheets.push(sheet.name);
      continue;
    }
    processedSheets.push(sheet.name);
    const headers = (sheet.rows[headerRow - 1] ?? []).map((h) => h.trim());
    if (firstHeaders.length === 0) firstHeaders = headers;

    const auto = suggestMapping(headers);
    const m = options.mapping && (options.mapping.topic || options.mapping.lesson_date)
      ? options.mapping
      : {
          class_name: auto.class_name ?? '',
          lesson_date: auto.lesson_date ?? '',
          slot_index: auto.slot_index ?? '',
          topic: auto.topic ?? '',
          homework: auto.homework ?? '',
          notes: auto.notes ?? '',
          end_time: auto.end_time ?? '',
        };
    appliedMapping = m;

    const colIdx = (colName: string) => headers.findIndex((h) => normHeader(h) === normHeader(colName));
    const idxClass = m.class_name ? colIdx(m.class_name) : -1;
    const idxDate = m.lesson_date ? colIdx(m.lesson_date) : -1;
    const idxSlot = m.slot_index ? colIdx(m.slot_index) : -1;
    const idxTopic = m.topic ? colIdx(m.topic) : -1;
    const idxHw = m.homework ? colIdx(m.homework) : -1;
    const idxNotes = m.notes ? colIdx(m.notes) : -1;
    const idxEnd = m.end_time ? colIdx(m.end_time) : -1;

    for (let r = headerRow; r < sheet.rows.length; r += 1) {
      const row = sheet.rows[r] ?? [];
      if (row.every((cell) => !cell || !cell.trim())) continue;
      const rowNum = r + 1;

      const rawClass = mode === 'multi_sheet' ? sheet.name.trim() : idxClass >= 0 ? (row[idxClass] ?? '').trim() : '';
      const cls = state.classes.find((c) => c.name.toLowerCase() === rawClass.toLowerCase());
      if (!cls) {
        errors.push({ sheet: sheet.name, row: rowNum, message: `Không tìm thấy lớp "${rawClass}" trong danh sách lớp học.` });
        continue;
      }

      const rawDate = idxDate >= 0 ? (row[idxDate] ?? '').trim() : '';
      const lessonDate = parseDateValue(rawDate);
      if (!lessonDate) {
        errors.push({ sheet: sheet.name, row: rowNum, message: `Ngày học không hợp lệ: "${rawDate}".` });
        continue;
      }

      const rawSlot = idxSlot >= 0 ? (row[idxSlot] ?? '').trim() : '';
      const slotIndex = rawSlot ? Number(rawSlot) : 1;
      if (!Number.isInteger(slotIndex) || slotIndex < 1) {
        errors.push({ sheet: sheet.name, row: rowNum, message: `Ca học không hợp lệ: "${rawSlot}".` });
        continue;
      }

      const topic = idxTopic >= 0 ? (row[idxTopic] ?? '').trim() : '';
      if (!topic) {
        errors.push({ sheet: sheet.name, row: rowNum, message: 'Thiếu nội dung buổi học.' });
        continue;
      }

      const homework = idxHw >= 0 ? (row[idxHw] ?? '').trim() : '';
      const notes = idxNotes >= 0 ? (row[idxNotes] ?? '').trim() : '';
      const endTimeRaw = idxEnd >= 0 ? (row[idxEnd] ?? '').trim() : '';
      const endTime = /^\d{2}:\d{2}$/.test(endTimeRaw) ? endTimeRaw : cls.default_end_time;

      const key = `${cls.id}:${lessonDate}:${slotIndex}`;
      if (seenKeys.has(key)) {
        errors.push({ sheet: sheet.name, row: rowNum, message: `Trùng buổi học ${cls.name} (${lessonDate}, ca ${slotIndex}) trong cùng file.` });
        continue;
      }
      seenKeys.add(key);

      const existing = state.lessons.find(
        (l) => l.class_id === cls.id && l.lesson_date === lessonDate && l.slot_index === slotIndex,
      );
      const rendered = renderMessage(
        { class_name: cls.name, lesson_date: lessonDate, end_time: endTime, topic, homework, notes },
        getEffectiveTemplateBody(state, cls.id),
      );

      if (existing) {
        if (existing.status === 'sent' || existing.status === 'sending') {
          items.push({
            action: 'skippedSent',
            sheet: sheet.name,
            row: rowNum,
            class_id: cls.id,
            class_name: cls.name,
            lesson_date: lessonDate,
            slot_index: slotIndex,
            end_time: existing.end_time,
            topic: existing.topic,
            homework: existing.homework,
            notes: existing.notes,
            existing_status: existing.status,
            next_status: existing.status,
            rendered_message: existing.rendered_message,
          });
        } else {
          items.push({
            action: 'update',
            sheet: sheet.name,
            row: rowNum,
            class_id: cls.id,
            class_name: cls.name,
            lesson_date: lessonDate,
            slot_index: slotIndex,
            end_time: endTime,
            topic,
            homework,
            notes,
            existing_status: existing.status,
            next_status: existing.status,
            rendered_message: rendered,
          });
        }
      } else {
        const nextStatus: LessonStatus = cls.require_approval ? 'pending_approval' : 'scheduled';
        items.push({
          action: 'new',
          sheet: sheet.name,
          row: rowNum,
          class_id: cls.id,
          class_name: cls.name,
          lesson_date: lessonDate,
          slot_index: slotIndex,
          end_time: endTime,
          topic,
          homework,
          notes,
          existing_status: null,
          next_status: nextStatus,
          rendered_message: rendered,
        });
      }
    }
  }

  const newCount = items.filter((i) => i.action === 'new').length;
  const updateCount = items.filter((i) => i.action === 'update').length;
  const skippedSentCount = items.filter((i) => i.action === 'skippedSent').length;

  return {
    mode,
    header_row: headerRow,
    sheet_names: sheets.map((s) => s.name),
    processed_sheets: processedSheets,
    skipped_sheets: skippedSheets,
    headers: firstHeaders,
    applied_mapping: appliedMapping,
    summary: {
      total: items.length + errors.length,
      newCount,
      updateCount,
      skippedSentCount,
      errorCount: errors.length,
    },
    items,
    errors,
  };
}

function sendDemoLesson(state: DemoState, lesson: Lesson, isRetryOrApprove = false): { status: number; body: unknown } {
  if (lesson.status === 'sent') {
    return { status: 409, body: { error: 'Buổi học này đã được gửi trước đó.', code: 'ALREADY_SENT' } };
  }
  if (lesson.status === 'cancelled') {
    return { status: 409, body: { error: 'Buổi học đã bị hủy.', code: 'LESSON_CANCELLED' } };
  }
  if (lesson.status === 'overdue' && !isRetryOrApprove) {
    return {
      status: 409,
      body: { error: 'Buổi học đã quá hạn. Vui lòng xác nhận gửi lại.', code: 'OVERDUE_CONFIRM_REQUIRED' },
    };
  }
  if (state.zaloState === 'qr_required') {
    return {
      status: 502,
      body: { error: 'Zalo đang chờ quét QR đăng nhập.', code: 'NOT_LOGGED_IN', errorCode: 'NOT_LOGGED_IN' },
    };
  }

  const cls = state.classes.find((c) => c.id === lesson.class_id);
  const groupName = (cls?.zalo_group_name || lesson.zalo_group_name || '').trim();
  const message =
    lesson.custom_message && lesson.custom_message.trim()
      ? lesson.custom_message.trim()
      : renderMessage(
          {
            class_name: cls?.name || lesson.class_name || '',
            lesson_date: lesson.lesson_date,
            end_time: lesson.end_time,
            topic: lesson.topic,
            homework: lesson.homework,
            notes: lesson.notes,
          },
          getEffectiveTemplateBody(state, lesson.class_id),
        );

  const exactMatches = state.zaloGroups.filter((g) => g.trim() === groupName);
  const ts = nowIso();
  if (exactMatches.length === 0) {
    lesson.status = 'failed';
    lesson.attempts += 1;
    lesson.last_error = `GROUP_NOT_FOUND: Không tìm thấy nhóm "${groupName}".`;
    lesson.updated_at = ts;
    state.logs.unshift({
      id: state.seq.logId++,
      lesson_id: lesson.id,
      class_id: lesson.class_id,
      zalo_group_name: groupName,
      message,
      mode: 'fake',
      dry_run: false,
      is_test: false,
      status: 'failed',
      error_code: 'GROUP_NOT_FOUND',
      error_message: lesson.last_error,
      screenshot_path: null,
      created_at: ts,
    });
    saveState(state);
    return { status: 422, body: { error: lesson.last_error, code: 'GROUP_NOT_FOUND', lesson } };
  }
  if (exactMatches.length > 1) {
    lesson.status = 'failed';
    lesson.attempts += 1;
    lesson.last_error = `AMBIGUOUS_GROUP: Tìm thấy ${exactMatches.length} nhóm trùng tên "${groupName}".`;
    lesson.updated_at = ts;
    saveState(state);
    return { status: 422, body: { error: lesson.last_error, code: 'AMBIGUOUS_GROUP', lesson } };
  }

  lesson.rendered_message = message;
  lesson.status = 'sent';
  lesson.attempts += 1;
  lesson.last_error = null;
  lesson.sent_at = ts;
  lesson.updated_at = ts;
  state.logs.unshift({
    id: state.seq.logId++,
    lesson_id: lesson.id,
    class_id: lesson.class_id,
    zalo_group_name: groupName,
    message,
    mode: 'fake',
    dry_run: false,
    is_test: false,
    status: 'sent',
    error_code: null,
    error_message: null,
    screenshot_path: null,
    created_at: ts,
  });
  saveState(state);
  return { status: 200, body: { lesson } };
}

function getSchedulerStatus(state: DemoState) {
  const now = new Date();
  return {
    running: false,
    tick_in_progress: false,
    intervalMs: 30000,
    lastTickAt: state.lastTickAt,
    overdueThresholdMinutes: OVERDUE_THRESHOLD_MINUTES,
    timezone: TZ,
    currentTime: now.toISOString(),
    currentTimeLocal: new Intl.DateTimeFormat('vi-VN', {
      timeZone: TZ,
      dateStyle: 'short',
      timeStyle: 'medium',
      hour12: false,
    }).format(now),
  };
}

export async function handleDemoFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const url = new URL(input, window.location.origin);
  const path = url.pathname;
  const method = (init.method || 'GET').toUpperCase();
  const state = loadState();

  const readJson = async (): Promise<Record<string, unknown>> => {
    if (!init.body || typeof init.body !== 'string') return {};
    try {
      return JSON.parse(init.body) as Record<string, unknown>;
    } catch {
      return {};
    }
  };

  // Public routes
  if (path === '/api/health' && method === 'GET') {
    return jsonResponse({
      ok: true,
      timezone: TZ,
      zalo_mode: 'fake',
      timestamp: nowIso(),
    });
  }

  if (path === '/api/auth/login' && method === 'POST') {
    const body = await readJson();
    const u = String(body.username || '').trim();
    const p = String(body.password || '');
    if (u === 'admin' && p === 'admin123') {
      state.loggedIn = true;
      state.username = 'admin';
      saveState(state);
      return jsonResponse({ user: { username: 'admin' } });
    }
    return jsonResponse({ error: 'Tên đăng nhập hoặc mật khẩu không đúng (Demo: admin / admin123).', code: 'INVALID_CREDENTIALS' }, 401);
  }

  if (path === '/api/auth/me' && method === 'GET') {
    if (!state.loggedIn) {
      return jsonResponse({ error: 'Chưa đăng nhập.', code: 'UNAUTHORIZED' }, 401);
    }
    return jsonResponse({ user: { username: state.username } });
  }

  if (path === '/api/auth/logout' && method === 'POST') {
    state.loggedIn = false;
    saveState(state);
    return jsonResponse({ ok: true });
  }

  // Protected API guard
  if (!state.loggedIn) {
    return jsonResponse({ error: 'Phiên đăng nhập đã hết hạn.', code: 'UNAUTHORIZED' }, 401);
  }

  // Classes CRUD
  if (path === '/api/classes' && method === 'GET') {
    return jsonResponse({ classes: state.classes });
  }
  if (path === '/api/classes' && method === 'POST') {
    const body = await readJson();
    const name = String(body.name || '').trim();
    const zaloGroup = String(body.zalo_group_name || '').trim();
    if (!name || !zaloGroup) {
      return jsonResponse({ error: 'Tên lớp và tên nhóm Zalo không được để trống.', code: 'VALIDATION_ERROR' }, 400);
    }
    if (state.classes.some((c) => c.name.toLowerCase() === name.toLowerCase())) {
      return jsonResponse({ error: 'Tên lớp đã tồn tại.', code: 'CLASS_NAME_EXISTS' }, 409);
    }
    const ts = nowIso();
    const newClass: ClassConfig = {
      id: state.seq.classId++,
      name,
      zalo_group_name: zaloGroup,
      default_end_time: String(body.default_end_time || '19:30'),
      grace_minutes: Number(body.grace_minutes ?? 15),
      require_approval: Boolean(body.require_approval),
      active: body.active !== undefined ? Boolean(body.active) : true,
      created_at: ts,
      updated_at: ts,
    };
    state.classes.push(newClass);
    if (!state.zaloGroups.includes(zaloGroup)) {
      state.zaloGroups.push(zaloGroup);
    }
    saveState(state);
    return jsonResponse({ class: newClass }, 201);
  }
  const classMatch = path.match(/^\/api\/classes\/(\d+)$/);
  if (classMatch) {
    const id = Number(classMatch[1]);
    const idx = state.classes.findIndex((c) => c.id === id);
    if (idx === -1) return jsonResponse({ error: 'Không tìm thấy lớp học.', code: 'NOT_FOUND' }, 404);
    if (method === 'DELETE') {
      if (state.lessons.some((l) => l.class_id === id)) {
        return jsonResponse({ error: 'Không thể xóa lớp đang có buổi học.', code: 'CLASS_HAS_LESSONS' }, 409);
      }
      state.classes.splice(idx, 1);
      saveState(state);
      return jsonResponse({ ok: true, id });
    }
    if (method === 'PUT' || method === 'PATCH') {
      const body = await readJson();
      const cls = state.classes[idx];
      if (body.name !== undefined) cls.name = String(body.name).trim();
      if (body.zalo_group_name !== undefined) {
        cls.zalo_group_name = String(body.zalo_group_name).trim();
        if (cls.zalo_group_name && !state.zaloGroups.includes(cls.zalo_group_name)) {
          state.zaloGroups.push(cls.zalo_group_name);
        }
      }
      if (body.default_end_time !== undefined) cls.default_end_time = String(body.default_end_time);
      if (body.grace_minutes !== undefined) cls.grace_minutes = Number(body.grace_minutes);
      if (body.require_approval !== undefined) cls.require_approval = Boolean(body.require_approval);
      if (body.active !== undefined) cls.active = Boolean(body.active);
      cls.updated_at = nowIso();
      for (const l of state.lessons) {
        if (l.class_id === id) {
          l.class_name = cls.name;
          l.zalo_group_name = cls.zalo_group_name;
        }
      }
      saveState(state);
      return jsonResponse({ class: cls });
    }
  }

  // Excel template & presets & inspect/preview/upload
  if (path === '/api/excel/template' && method === 'GET') {
    const base = import.meta.env.BASE_URL || '/';
    return fetch(`${base}mau-thong-bao-lop-hoc.xlsx`);
  }
  if (path === '/api/excel/presets' && method === 'GET') {
    return jsonResponse({ presets: state.presets });
  }
  if (path === '/api/excel/presets' && method === 'POST') {
    const body = await readJson();
    const name = String(body.name || '').trim();
    if (!name) return jsonResponse({ error: 'Tên preset không được trống.', code: 'VALIDATION_ERROR' }, 400);
    if (state.presets.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
      return jsonResponse({ error: 'Tên preset đã tồn tại.', code: 'PRESET_NAME_EXISTS' }, 409);
    }
    const ts = nowIso();
    const preset: DemoPreset = {
      id: state.seq.presetId++,
      name,
      mode: body.mode === 'multi_sheet' ? 'multi_sheet' : 'single_sheet',
      sheet_name: body.sheet_name ? String(body.sheet_name) : null,
      header_row: Number(body.header_row ?? 1),
      column_mapping: normalizeMapping(body.column_mapping),
      is_default: Boolean(body.is_default),
      created_at: ts,
      updated_at: ts,
    };
    state.presets.push(preset);
    saveState(state);
    return jsonResponse({ preset }, 201);
  }
  const presetMatch = path.match(/^\/api\/excel\/presets\/(\d+)$/);
  if (presetMatch) {
    const id = Number(presetMatch[1]);
    const idx = state.presets.findIndex((p) => p.id === id);
    if (idx === -1) return jsonResponse({ error: 'Không tìm thấy preset.', code: 'NOT_FOUND' }, 404);
    if (method === 'DELETE') {
      state.presets.splice(idx, 1);
      saveState(state);
      return jsonResponse({ ok: true, id });
    }
    if (method === 'PUT' || method === 'PATCH') {
      const body = await readJson();
      const p = state.presets[idx];
      if (body.name !== undefined) p.name = String(body.name).trim();
      if (body.mode !== undefined) p.mode = body.mode === 'multi_sheet' ? 'multi_sheet' : 'single_sheet';
      if (body.sheet_name !== undefined) p.sheet_name = body.sheet_name ? String(body.sheet_name) : null;
      if (body.header_row !== undefined) p.header_row = Number(body.header_row);
      if (body.column_mapping !== undefined) p.column_mapping = normalizeMapping(body.column_mapping);
      if (body.is_default !== undefined) p.is_default = Boolean(body.is_default);
      p.updated_at = nowIso();
      saveState(state);
      return jsonResponse({ preset: p });
    }
  }

  if ((path === '/api/excel/inspect' || path === '/api/excel/preview' || path === '/api/excel/upload') && method === 'POST') {
    const formData = init.body instanceof FormData ? init.body : null;
    const file = formData?.get('file');
    if (!(file instanceof File)) {
      return jsonResponse({ error: 'Vui lòng chọn file .xlsx.', code: 'MISSING_FILE' }, 400);
    }
    let sheets: ParsedSheet[];
    try {
      sheets = await parseXlsxFile(file);
    } catch (err) {
      return jsonResponse({ error: err instanceof Error ? err.message : 'Không đọc được file .xlsx.', code: 'INVALID_XLSX' }, 400);
    }

    const reqSheet = formData?.get('sheetName')?.toString() || undefined;
    const reqHeaderRow = Number(formData?.get('headerRow') || 1) || 1;

    if (path === '/api/excel/inspect') {
      const inspected = sheets.map((s) => {
        const headers = (s.rows[reqHeaderRow - 1] ?? []).map((h) => h.trim());
        const matched = state.classes.find((c) => c.name.toLowerCase() === s.name.trim().toLowerCase());
        const sampleRows = s.rows.slice(reqHeaderRow, reqHeaderRow + 3).map((r) => {
          const rec: Record<string, string> = {};
          headers.forEach((h, i) => {
            if (h) rec[h] = r[i] ?? '';
          });
          return rec;
        });
        return {
          name: s.name,
          row_count: s.rows.length,
          is_guide: normHeader(s.name) === 'huong dan' || normHeader(s.name) === 'guide',
          matched_class_id: matched?.id ?? null,
          matched_class_name: matched?.name ?? null,
          suggested_header_row: reqHeaderRow,
          headers,
          sample_rows: sampleRows,
          suggested_mapping: suggestMapping(headers),
        };
      });
      const active = inspected.find((s) => s.name === reqSheet) ?? inspected.find((s) => !s.is_guide) ?? inspected[0];
      return jsonResponse({
        file_name: file.name,
        suggested_mode: inspected.filter((s) => !s.is_guide && s.matched_class_id).length >= 2 ? 'multi_sheet' : 'single_sheet',
        sheets: inspected,
        active_sheet: active?.name ?? '',
        header_row: reqHeaderRow,
        headers: active?.headers ?? [],
        sample_rows: active?.sample_rows ?? [],
        suggested_mapping: active?.suggested_mapping ?? {},
      });
    }

    const presetIdRaw = formData?.get('presetId')?.toString();
    const preset = presetIdRaw ? state.presets.find((p) => p.id === Number(presetIdRaw)) : undefined;
    const rawMode = formData?.get('mode')?.toString() || preset?.mode || 'single_sheet';
    const rawMapping = formData?.get('mapping')?.toString();
    const mapping = rawMapping
      ? normalizeMapping(JSON.parse(rawMapping))
      : preset?.column_mapping;

    const result = processWorkbook(state, sheets, {
      mode: rawMode === 'multi_sheet' ? 'multi_sheet' : 'single_sheet',
      sheetName: reqSheet || preset?.sheet_name || undefined,
      headerRow: Number(formData?.get('headerRow') || preset?.header_row || 1) || 1,
      mapping,
    });

    if (path === '/api/excel/preview') {
      return jsonResponse(result);
    }

    let inserted = 0;
    let updated = 0;
    let skippedSent = 0;
    const ts = nowIso();
    const touched: Lesson[] = [];
    for (const item of result.items) {
      if (item.action === 'skippedSent') {
        skippedSent += 1;
        continue;
      }
      const cls = state.classes.find((c) => c.id === item.class_id);
      if (!cls) continue;
      if (item.action === 'update') {
        const existing = state.lessons.find(
          (l) => l.class_id === item.class_id && l.lesson_date === item.lesson_date && l.slot_index === item.slot_index,
        );
        if (existing) {
          existing.topic = item.topic;
          existing.homework = item.homework;
          existing.notes = item.notes;
          existing.end_time = item.end_time;
          existing.scheduled_send_at = addMinutesIso(vnLocalToIso(item.lesson_date, item.end_time), cls.grace_minutes);
          if (!existing.custom_message) existing.rendered_message = item.rendered_message;
          existing.source_sheet = item.sheet;
          existing.source_row = item.row;
          existing.updated_at = ts;
          updated += 1;
          touched.push(existing);
        }
      } else {
        const newLesson: Lesson = {
          id: state.seq.lessonId++,
          class_id: cls.id,
          class_name: cls.name,
          zalo_group_name: cls.zalo_group_name,
          lesson_date: item.lesson_date,
          slot_index: item.slot_index,
          topic: item.topic,
          homework: item.homework,
          notes: item.notes,
          end_time: item.end_time,
          scheduled_send_at: addMinutesIso(vnLocalToIso(item.lesson_date, item.end_time), cls.grace_minutes),
          custom_message: null,
          rendered_message: item.rendered_message,
          status: cls.require_approval ? 'pending_approval' : 'scheduled',
          attempts: 0,
          last_error: null,
          sent_at: null,
          source_sheet: item.sheet,
          source_row: item.row,
          created_at: ts,
          updated_at: ts,
        };
        state.lessons.unshift(newLesson);
        inserted += 1;
        touched.push(newLesson);
      }
    }
    saveState(state);
    return jsonResponse({
      inserted,
      updated,
      skippedSent,
      errors: result.errors,
      lessons: touched,
      mode: result.mode,
      processed_sheets: result.processed_sheets,
      skipped_sheets: result.skipped_sheets,
      summary: result.summary,
    });
  }

  // Templates
  if (path === '/api/templates' && method === 'GET') {
    const defaultTpl =
      state.templates.find((t) => t.class_id === null && t.is_active) ?? {
        id: 0,
        class_id: null,
        class_name: null,
        name: 'Mẫu mặc định hệ thống',
        body: DEFAULT_TEMPLATE_BODY,
        is_active: true,
        created_at: nowIso(),
        updated_at: nowIso(),
      };
    return jsonResponse({ default_template: defaultTpl, templates: state.templates });
  }
  if (path === '/api/templates/preview' && method === 'POST') {
    const body = await readJson();
    const sample = (body.sample && typeof body.sample === 'object' ? body.sample : {}) as Record<string, string>;
    const rendered = renderMessage(
      {
        class_name: String(sample.class_name || body.class_name || '9A'),
        lesson_date: String(sample.lesson_date || body.lesson_date || vnTodayDate()),
        end_time: String(sample.end_time || body.end_time || '19:30'),
        topic: String(sample.topic || body.topic || 'Định lý Viète'),
        homework: String(sample.homework ?? body.homework ?? ''),
        notes: String(sample.notes ?? body.notes ?? ''),
      },
      String(body.body || DEFAULT_TEMPLATE_BODY),
    );
    return jsonResponse({ rendered });
  }
  if (path === '/api/templates' && method === 'POST') {
    const body = await readJson();
    const name = String(body.name || '').trim();
    const tplBody = String(body.body || '').trim();
    if (!name || !tplBody) {
      return jsonResponse({ error: 'Tên mẫu và nội dung không được để trống.', code: 'VALIDATION_ERROR' }, 400);
    }
    const classId = body.class_id !== null && body.class_id !== undefined && body.class_id !== '' ? Number(body.class_id) : null;
    const isActive = body.is_active !== false;
    if (isActive) {
      for (const t of state.templates) {
        if (t.class_id === classId) t.is_active = false;
      }
    }
    const ts = nowIso();
    const cls = classId !== null ? state.classes.find((c) => c.id === classId) : null;
    const tpl: DemoTemplate = {
      id: state.seq.templateId++,
      class_id: classId,
      class_name: cls?.name ?? null,
      name,
      body: tplBody,
      is_active: isActive,
      created_at: ts,
      updated_at: ts,
    };
    state.templates.push(tpl);
    const rerendered = rerenderUnsent(state, classId);
    saveState(state);
    return jsonResponse({ template: tpl, rerendered_count: rerendered }, 201);
  }
  const tplMatch = path.match(/^\/api\/templates\/(\d+)$/);
  if (tplMatch) {
    const id = Number(tplMatch[1]);
    const idx = state.templates.findIndex((t) => t.id === id);
    if (idx === -1) return jsonResponse({ error: 'Không tìm thấy template.', code: 'NOT_FOUND' }, 404);
    const tpl = state.templates[idx];
    if (method === 'DELETE') {
      const classId = tpl.class_id;
      state.templates.splice(idx, 1);
      rerenderUnsent(state, classId);
      saveState(state);
      return jsonResponse({ ok: true });
    }
    if (method === 'PUT' || method === 'PATCH') {
      const body = await readJson();
      if (body.name !== undefined) tpl.name = String(body.name).trim();
      if (body.body !== undefined) tpl.body = String(body.body).trim();
      if (body.class_id !== undefined) {
        tpl.class_id = body.class_id === null || body.class_id === '' ? null : Number(body.class_id);
        tpl.class_name = tpl.class_id !== null ? state.classes.find((c) => c.id === tpl.class_id)?.name ?? null : null;
      }
      if (body.is_active !== undefined) {
        tpl.is_active = Boolean(body.is_active);
        if (tpl.is_active) {
          for (const t of state.templates) {
            if (t.id !== tpl.id && t.class_id === tpl.class_id) t.is_active = false;
          }
        }
      }
      tpl.updated_at = nowIso();
      const rerendered = rerenderUnsent(state, tpl.class_id);
      saveState(state);
      return jsonResponse({ template: tpl, rerendered_count: rerendered });
    }
  }

  // Lessons & Scheduler
  if (path === '/api/lessons' && method === 'GET') {
    return jsonResponse({ lessons: state.lessons });
  }
  const lessonActionMatch = path.match(/^\/api\/lessons\/(\d+)\/(send|postpone|resume|cancel|approve|retry)$/);
  if (lessonActionMatch && method === 'POST') {
    const id = Number(lessonActionMatch[1]);
    const action = lessonActionMatch[2];
    const lesson = state.lessons.find((l) => l.id === id);
    if (!lesson) return jsonResponse({ error: 'Không tìm thấy buổi học.', code: 'NOT_FOUND' }, 404);
    const body = await readJson();
    const ts = nowIso();

    if (action === 'send' || action === 'approve' || action === 'retry') {
      const allowOverdue = action === 'retry' || Boolean(body.confirmOverdue);
      const res = sendDemoLesson(state, lesson, allowOverdue);
      return jsonResponse(res.body, res.status);
    }
    if (lesson.status === 'sent') {
      return jsonResponse({ error: 'Buổi học đã gửi, không thể thay đổi.', code: 'ALREADY_SENT' }, 409);
    }
    if (action === 'postpone') {
      lesson.status = 'postponed';
      lesson.updated_at = ts;
    } else if (action === 'resume') {
      lesson.status = 'scheduled';
      lesson.last_error = null;
      lesson.updated_at = ts;
    } else if (action === 'cancel') {
      lesson.status = 'cancelled';
      lesson.updated_at = ts;
    }
    saveState(state);
    return jsonResponse({ lesson });
  }
  const lessonEditMatch = path.match(/^\/api\/lessons\/(\d+)$/);
  if (lessonEditMatch && (method === 'PATCH' || method === 'PUT')) {
    const id = Number(lessonEditMatch[1]);
    const lesson = state.lessons.find((l) => l.id === id);
    if (!lesson) return jsonResponse({ error: 'Không tìm thấy buổi học.', code: 'NOT_FOUND' }, 404);
    if (lesson.status === 'sent') {
      return jsonResponse({ error: 'Không thể sửa buổi học đã gửi.', code: 'ALREADY_SENT' }, 409);
    }
    const body = await readJson();
    if (body.topic !== undefined) lesson.topic = String(body.topic).trim();
    if (body.homework !== undefined) lesson.homework = String(body.homework).trim();
    if (body.notes !== undefined) lesson.notes = String(body.notes).trim();
    if (body.scheduled_send_at !== undefined) {
      const raw = String(body.scheduled_send_at).trim();
      if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw)) {
        const [d, t] = raw.split('T');
        lesson.scheduled_send_at = vnLocalToIso(d, t);
      } else if (raw) {
        lesson.scheduled_send_at = raw;
      }
    }
    if (body.custom_message !== undefined) {
      const cm = body.custom_message === null ? '' : String(body.custom_message).trim();
      lesson.custom_message = cm || null;
    }
    const cls = state.classes.find((c) => c.id === lesson.class_id);
    lesson.rendered_message = lesson.custom_message
      ? lesson.custom_message
      : renderMessage(
          {
            class_name: cls?.name || lesson.class_name || '',
            lesson_date: lesson.lesson_date,
            end_time: lesson.end_time,
            topic: lesson.topic,
            homework: lesson.homework,
            notes: lesson.notes,
          },
          getEffectiveTemplateBody(state, lesson.class_id),
        );
    lesson.updated_at = nowIso();
    saveState(state);
    return jsonResponse({ lesson });
  }

  if (path === '/api/scheduler/status' && method === 'GET') {
    return jsonResponse(getSchedulerStatus(state));
  }
  if (path === '/api/scheduler/tick' && method === 'POST') {
    const nowMs = Date.now();
    let checked = 0;
    let sent = 0;
    let pending_approval = 0;
    let overdue = 0;
    let failed = 0;
    for (const lesson of state.lessons) {
      if (lesson.status !== 'scheduled') continue;
      const dueMs = new Date(lesson.scheduled_send_at).getTime();
      if (Number.isNaN(dueMs) || dueMs > nowMs) continue;
      const cls = state.classes.find((c) => c.id === lesson.class_id);
      if (!cls || !cls.active) continue;
      checked += 1;
      const diffMin = (nowMs - dueMs) / 60_000;
      if (diffMin > OVERDUE_THRESHOLD_MINUTES) {
        lesson.status = 'overdue';
        lesson.updated_at = nowIso();
        overdue += 1;
      } else if (cls.require_approval) {
        lesson.status = 'pending_approval';
        lesson.updated_at = nowIso();
        pending_approval += 1;
      } else {
        const res = sendDemoLesson(state, lesson, false);
        if (res.status === 200) sent += 1;
        else failed += 1;
      }
    }
    state.lastTickAt = nowIso();
    saveState(state);
    return jsonResponse({
      checked,
      sent,
      pending_approval,
      overdue,
      failed,
      skipped: false,
      scheduler: getSchedulerStatus(state),
    });
  }

  // Zalo status, QR, settings, test-send, logs
  if (path === '/api/zalo/status' && method === 'GET') {
    return jsonResponse({
      status: {
        mode: 'fake',
        state: state.zaloState,
        message:
          state.zaloState === 'connected'
            ? 'Đã kết nối Fake Zalo Web (Chế độ Demo tĩnh GitHub Pages).'
            : 'Vui lòng bấm "Mô phỏng quét QR" để đăng nhập lại.',
        hasProfile: true,
        profileLabel: 'browser-demo',
        checkedAt: nowIso(),
      },
    });
  }
  if (path === '/api/zalo/qr' && method === 'GET') {
    const qrUrl = state.zaloState === 'qr_required' ? createQrDataUrl() : null;
    return jsonResponse({
      state: state.zaloState,
      qr_data_url: qrUrl,
      qrImageDataUrl: qrUrl,
      message:
        state.zaloState === 'qr_required'
          ? 'Đây là mã QR mô phỏng trên GitHub Pages. Nhấn "Mô phỏng quét QR" để tiếp tục.'
          : 'Đang kết nối sẵn.',
      updated_at: nowIso(),
      checkedAt: nowIso(),
    });
  }
  if (path === '/api/zalo/fake/qr-mode' && method === 'POST') {
    const body = await readJson();
    const action = String(body.action || '');
    if (action === 'require-qr' || action === 'logout' || body.requireQr === true) {
      state.zaloState = 'qr_required';
    } else if (action === 'scan' || body.requireQr === false) {
      state.zaloState = 'connected';
    }
    saveState(state);
    return jsonResponse({ ok: true, state: state.zaloState });
  }
  if (path === '/api/zalo/fake/info' && method === 'GET') {
    return jsonResponse({ url: '(Chế độ Demo tĩnh trên GitHub Pages)', groups: state.zaloGroups });
  }
  if (path === '/api/zalo/settings' && method === 'GET') {
    return jsonResponse({ default_test_group_name: state.defaultTestGroupName });
  }
  if (path === '/api/zalo/settings' && method === 'PUT') {
    const body = await readJson();
    state.defaultTestGroupName = String(body.default_test_group_name ?? body.defaultTestGroupName ?? '').trim();
    if (state.defaultTestGroupName && !state.zaloGroups.includes(state.defaultTestGroupName)) {
      state.zaloGroups.push(state.defaultTestGroupName);
    }
    saveState(state);
    return jsonResponse({ default_test_group_name: state.defaultTestGroupName });
  }
  if (path === '/api/zalo/test-send' && method === 'POST') {
    const body = await readJson();
    const groupName = String(body.groupName || '').trim();
    const message = String(body.message || '').trim();
    const ts = nowIso();
    if (!groupName || !message) {
      return jsonResponse({ ok: false, error: 'Tên nhóm và nội dung không được để trống.', code: 'VALIDATION_ERROR' }, 400);
    }
    if (state.zaloState === 'qr_required') {
      return jsonResponse({ ok: false, errorCode: 'NOT_LOGGED_IN', errorMessage: 'Đang chờ quét QR đăng nhập.' }, 502);
    }
    const exact = state.zaloGroups.filter((g) => g.trim() === groupName);
    if (exact.length === 0) {
      const log: SendLog = {
        id: state.seq.logId++,
        lesson_id: null,
        class_id: null,
        zalo_group_name: groupName,
        message,
        mode: 'fake',
        dry_run: false,
        is_test: true,
        status: 'failed',
        error_code: 'GROUP_NOT_FOUND',
        error_message: `Không tìm thấy nhóm "${groupName}" khớp chính xác (các nhóm có sẵn: ${state.zaloGroups.join(', ')}).`,
        screenshot_path: null,
        created_at: ts,
      };
      state.logs.unshift(log);
      saveState(state);
      return jsonResponse({ ok: false, errorCode: 'GROUP_NOT_FOUND', errorMessage: log.error_message, log }, 422);
    }
    const log: SendLog = {
      id: state.seq.logId++,
      lesson_id: null,
      class_id: null,
      zalo_group_name: groupName,
      message,
      mode: 'fake',
      dry_run: false,
      is_test: true,
      status: 'sent',
      error_code: null,
      error_message: null,
      screenshot_path: null,
      created_at: ts,
    };
    state.logs.unshift(log);
    saveState(state);
    return jsonResponse({ ok: true, log });
  }
  if (path === '/api/zalo/logs' && method === 'GET') {
    const classId = url.searchParams.get('classId');
    const status = url.searchParams.get('status');
    const isTest = url.searchParams.get('isTest');
    const mode = url.searchParams.get('mode');
    const filtered = state.logs
      .filter((l) => {
        if (classId && String(l.class_id ?? '') !== classId) return false;
        if (status && l.status !== status) return false;
        if (isTest === 'true' && !l.is_test) return false;
        if (isTest === 'false' && l.is_test) return false;
        if (mode && l.mode !== mode) return false;
        return true;
      })
      .map((l) => ({
        ...l,
        class_name: l.class_id !== null ? state.classes.find((c) => c.id === l.class_id)?.name ?? null : null,
      }));
    return jsonResponse({ logs: filtered });
  }

  return jsonResponse({ error: `Không tìm thấy API demo: ${method} ${path}`, code: 'NOT_FOUND' }, 404);
}
