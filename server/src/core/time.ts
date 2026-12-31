import { TIMEZONE } from '../../../shared/src/contracts.js';

export interface LocalDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  dateStr: string;
  timeStr: string;
}

const partsFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

export function getLocalDateTimeParts(date: Date): LocalDateTimeParts {
  const raw = partsFormatter.formatToParts(date);
  const map: Record<string, string> = {};
  for (const part of raw) {
    if (part.type !== 'literal') map[part.type] = part.value;
  }
  const year = Number(map.year);
  const month = Number(map.month);
  const day = Number(map.day);
  const hour = Number(map.hour === '24' ? '00' : map.hour);
  const minute = Number(map.minute);
  const second = Number(map.second);
  const dateStr = `${map.year}-${map.month}-${map.day}`;
  const timeStr = `${String(hour).padStart(2, '0')}:${map.minute}`;
  return { year, month, day, hour, minute, second, dateStr, timeStr };
}

const ISO_DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isValidCalendarYmd(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

export function isValidIsoDate(dateStr: string): boolean {
  const match = ISO_DATE_ONLY_REGEX.exec(dateStr);
  if (!match) return false;
  return isValidCalendarYmd(Number(match[1]), Number(match[2]), Number(match[3]));
}

/**
 * Convert a local Asia/Ho_Chi_Minh (UTC+07:00) date (YYYY-MM-DD) and time (HH:mm)
 * into a UTC Date instance.
 */
export function vietnamLocalToDate(lessonDate: string, timeHHmm: string): Date {
  if (!isValidIsoDate(lessonDate)) {
    return new Date(Number.NaN);
  }
  return new Date(`${lessonDate}T${timeHHmm}:00+07:00`);
}

export function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60_000);
}

export function toIsoString(date: Date): string {
  return date.toISOString();
}
