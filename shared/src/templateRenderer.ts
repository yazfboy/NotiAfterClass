export const DEFAULT_TEMPLATE_NAME = 'Mẫu mặc định';

export const DEFAULT_TEMPLATE_BODY = [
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

export const TEMPLATE_VARIABLES = [
  { key: 'class_name', label: 'Tên lớp', token: '{{class_name}}' },
  { key: 'lesson_date', label: 'Ngày học', token: '{{lesson_date}}' },
  { key: 'end_time', label: 'Giờ kết thúc', token: '{{end_time}}' },
  { key: 'topic', label: 'Nội dung buổi học', token: '{{topic}}' },
  { key: 'homework', label: 'Bài tập về nhà', token: '{{homework}}' },
  { key: 'notes', label: 'Lời dặn', token: '{{notes}}' },
] as const;

export interface RenderLessonInput {
  className: string;
  lessonDate: string;
  topic: string;
  homework?: string | null;
  notes?: string | null;
  endTime?: string | null;
}

function cleanString(value: string | null | undefined): string {
  if (typeof value !== 'string') return '';
  return value.trim();
}

/**
 * Pure renderer shared between server and web client.
 * - Supports nested {{#if var}}...{{/if}} blocks (evaluates innermost first).
 * - Replaces known {{var}} and {var} placeholders in a single pass.
 * - Leaves unknown {word} / {{word}} tokens untouched.
 */
export function renderLessonMessage(
  input: RenderLessonInput,
  templateBody?: string | null,
): string {
  const tpl = templateBody && templateBody.trim() ? templateBody : DEFAULT_TEMPLATE_BODY;

  const vars: Record<string, string> = {
    class_name: cleanString(input.className),
    lesson_date: cleanString(input.lessonDate),
    topic: cleanString(input.topic),
    homework: cleanString(input.homework),
    notes: cleanString(input.notes),
    end_time: cleanString(input.endTime),
  };

  // Match innermost {{#if var}}...{{/if}} blocks first so nested blocks resolve cleanly.
  let withConditionals = tpl;
  const innermostIfRegex = /\{\{#if\s+([a-z_]+)\s*\}\}\r?\n?((?:(?!\{\{#if\b)[\s\S])*?)\{\{\/if\}\}\r?\n?/gi;
  let prev = '';
  let guard = 0;
  while (withConditionals !== prev && guard < 20) {
    prev = withConditionals;
    guard += 1;
    withConditionals = withConditionals.replace(
      innermostIfRegex,
      (_match, key: string, content: string) => {
        const val = vars[key.toLowerCase()] ?? '';
        return val.length > 0 ? content : '';
      },
    );
  }

  // Single-pass substitution for {{var}} and {var}; unknown tokens stay untouched.
  const rendered = withConditionals.replace(
    /\{\{\s*([a-z_]+)\s*\}\}|\{\s*([a-z_]+)\s*\}/gi,
    (match, doubleKey: string | undefined, singleKey: string | undefined) => {
      const normalized = (doubleKey ?? singleKey ?? '').toLowerCase();
      return Object.prototype.hasOwnProperty.call(vars, normalized) ? vars[normalized] : match;
    },
  );

  return rendered
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
