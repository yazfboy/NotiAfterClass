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

/**
 * Convert a local Asia/Ho_Chi_Minh (UTC+07:00) date (YYYY-MM-DD) and time (HH:mm)
 * into a UTC Date instance.
 */
export function vietnamLocalToDate(lessonDate: string, timeHHmm: string): Date {
  return new Date(`${lessonDate}T${timeHHmm}:00+07:00`);
}

export function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60_000);
}

export function toIsoString(date: Date): string {
  return date.toISOString();
}
