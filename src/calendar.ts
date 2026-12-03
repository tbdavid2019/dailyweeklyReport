import { invalidateNamespace } from './cache';
import { AppError, sha256 } from './db';
import type { Env } from './env';

const dayMilliseconds = 86_400_000;
const clocks = new Map<string, Intl.DateTimeFormat>();

function localParts(timeZone: string, instant: Date) {
  let clock = clocks.get(timeZone);
  if (!clock) {
    clock = new Intl.DateTimeFormat('en-CA', {
      timeZone, calendar: 'iso8601', numberingSystem: 'latn', hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    clocks.set(timeZone, clock);
  }
  const fields: Record<string, string> = {};
  for (const { type, value } of clock.formatToParts(instant)) fields[type] = value;
  return {
    date: `${fields.year.padStart(4, '0')}-${fields.month}-${fields.day}`,
    time: `${fields.hour}:${fields.minute}:${fields.second}`,
  };
}

export function businessDate(timeZone: string, now = new Date()): string {
  return localParts(timeZone, now).date;
}

export function isDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function addDays(date: string, days: number): string {
  const instant = new Date(`${date}T00:00:00Z`);
  instant.setUTCDate(instant.getUTCDate() + days);
  return instant.toISOString().slice(0, 10);
}

export function weekStart(date: string): string {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return addDays(date, -((weekday + 6) % 7));
}

export function localInstant(date: string, time: string, timeZone: string): Date {
  const parsed = Date.parse(`${date}T${time.length === 5 ? `${time}:00` : time}Z`);
  const target = Math.floor(parsed / 1000) * 1000;
  const milliseconds = parsed - target;
  const offsets = new Set<number>();
  for (const probe of [target - dayMilliseconds, target, target + dayMilliseconds]) {
    const parts = localParts(timeZone, new Date(probe));
    offsets.add(Date.parse(`${parts.date}T${parts.time}Z`) - probe);
  }
  const candidates = [...offsets].map(offset => target - offset).sort((a, b) => a - b);
  for (const candidate of candidates) {
    const parts = localParts(timeZone, new Date(candidate));
    if (Date.parse(`${parts.date}T${parts.time}Z`) === target) return new Date(candidate + milliseconds);
  }
  // A clock jump skips this time. Advance by the gap as with a local Date constructor.
  return new Date(candidates[candidates.length - 1] + milliseconds);
}

const calendarFields = ['西元日期', '星期', '是否放假', '備註'];

interface Distribution {
  resourceDescription?: string;
  resourceFormat?: string;
  resourceCharacterEncoding?: string;
  resourceDownloadUrl?: string;
  resourceField?: { name: string }[];
}

async function download(url: string): Promise<Response> {
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response;
}

function revision(description: string): number {
  const date = description.match(/([0-9]{7,8})\s*(?:更新|修正|修訂)/)?.[1];
  if (!date) return Number(/更新|修正|修訂|修正版/.test(description));
  const year = Number(date.slice(0, -4)) + (date.length === 7 ? 1911 : 0);
  return Number(`${year}${date.slice(-4)}`);
}

async function discoverCalendar(datasetId: string, year: number): Promise<{ url: string; encoding?: string }> {
  if (!/^\d+$/.test(datasetId)) throw new Error('Invalid dataset ID');
  const response = await download(`https://data.gov.tw/api/v2/rest/dataset/${datasetId}`);
  const data = await response.json<{ success?: boolean; result?: { distribution?: Distribution[] } }>();
  if (!data.success || !Array.isArray(data.result?.distribution)) throw new Error('Missing dataset distribution');
  const yearLabel = new RegExp(`(?:^|\\D)(?:${year}|${year - 1911})\\s*年`);
  const candidates = data.result.distribution.filter(entry =>
    entry.resourceFormat?.toUpperCase() === 'CSV' &&
    entry.resourceDownloadUrl?.startsWith('https://') &&
    yearLabel.test(entry.resourceDescription ?? '') &&
    !/google/i.test(entry.resourceDescription ?? '') &&
    (!entry.resourceField?.length || calendarFields.every(field => entry.resourceField?.some(item => item.name === field))),
  );
  candidates.sort((a, b) => revision(b.resourceDescription ?? '') - revision(a.resourceDescription ?? ''));
  const [entry] = candidates;
  if (!entry?.resourceDownloadUrl) throw new AppError(404, `官方日曆尚未提供 ${year} 年 CSV`, 'calendar_unavailable');
  return { url: entry.resourceDownloadUrl, encoding: entry.resourceCharacterEncoding };
}

function csvRows(csv: string): string[][] {
  const rows: string[][] = [];
  const field = /"((?:[^"]|"")*)"|([^",\r\n]*)/y;
  let row: string[] = [];
  let index = 0;
  while (index <= csv.length) {
    field.lastIndex = index;
    const match = field.exec(csv)!;
    row.push(match[1]?.replaceAll('""', '"') ?? match[2]);
    index = field.lastIndex;
    const delimiter = csv[index++];
    if (delimiter === ',') continue;
    if (delimiter === '\r' && csv[index] === '\n') index++;
    if (delimiter && delimiter !== '\r' && delimiter !== '\n') throw new Error('Malformed CSV field');
    if (row.length > 1 || row[0].trim()) rows.push(row);
    row = [];
  }
  return rows;
}

function parseCalendar(csv: string, year: number) {
  const [header, ...rows] = csvRows(csv.replace(/^\uFEFF/, ''));
  const indices = calendarFields.map(name => header?.findIndex(field => field.trim() === name) ?? -1);
  if (indices.includes(-1) || new Set(header!.map(field => field.trim())).size !== header!.length) {
    throw new Error('Unexpected calendar CSV columns');
  }
  const [dateIndex, weekdayIndex, holidayIndex, noteIndex] = indices;
  const days = new Map<string, [string, number, string]>();
  for (const row of rows) {
    if (row.length !== header!.length) throw new Error('Unexpected calendar CSV row length');
    const date = row[dateIndex].trim().replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
    const holiday = row[holidayIndex].trim();
    if (!isDate(date) || !date.startsWith(`${year}-`) || days.has(date) ||
      row[weekdayIndex].trim() !== '日一二三四五六'[new Date(`${date}T00:00:00Z`).getUTCDay()] ||
      (holiday !== '0' && holiday !== '2')) {
      throw new Error('Invalid or duplicate calendar date');
    }
    days.set(date, [date, holiday === '0' ? 1 : 0, row[noteIndex].trim()]);
  }
  const calendar = [];
  for (let date = `${year}-01-01`; date.startsWith(`${year}-`); date = addDays(date, 1)) {
    const day = days.get(date);
    if (!day) throw new Error(`Missing calendar date ${date}`);
    calendar.push(day);
  }
  return calendar;
}

export async function importCalendar(env: Env, year: number): Promise<void> {
  if (!Number.isInteger(year) || year < 1912 || year > 9998) throw new AppError(400, '無效的日曆年份');
  const startedAt = new Date().toISOString();
  let source: string;
  let json: string;
  try {
    const resource = env.CALENDAR_CSV_URL
      ? { url: env.CALENDAR_CSV_URL.replaceAll('{year}', String(year)).replaceAll('{rocYear}', String(year - 1911)), encoding: undefined }
      : await discoverCalendar(env.CALENDAR_DATASET_ID || '14718', year);
    source = resource.url;
    const response = await download(source);
    const charset = response.headers.get('content-type')?.match(/charset\s*=\s*"?([^;"\s]+)/i)?.[1];
    const body = await response.arrayBuffer();
    if (body.byteLength > 250_000) throw new Error('Calendar CSV too large');
    const csv = new TextDecoder(resource.encoding || charset || 'utf-8', { fatal: true, ignoreBOM: false }).decode(body);
    json = JSON.stringify(parseCalendar(csv, year));
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(502, '無法取得或驗證官方日曆 CSV', 'calendar_invalid');
  }
  const checksum = await sha256(json);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO calendar_imports (year, source, checksum, imported_at)
      SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM calendar_imports WHERE year = ? AND imported_at > ?)
      ON CONFLICT (year, checksum) DO UPDATE SET source = excluded.source, imported_at = excluded.imported_at
      WHERE calendar_imports.imported_at < excluded.imported_at`)
      .bind(year, source, checksum, startedAt, year, startedAt),
    env.DB.prepare(`INSERT INTO calendar_days (date, is_workday, note, import_id)
      SELECT json_extract(d.value, '$[0]'), json_extract(d.value, '$[1]'), json_extract(d.value, '$[2]'), i.id
      FROM json_each(?) AS d JOIN calendar_imports AS i ON i.id = (
        SELECT id FROM calendar_imports WHERE year = ? ORDER BY imported_at DESC, id DESC LIMIT 1
      )
      WHERE i.checksum = ?
      ON CONFLICT (date) DO UPDATE SET is_workday = excluded.is_workday, note = excluded.note, import_id = excluded.import_id
      WHERE calendar_days.import_id <> excluded.import_id`).bind(json, year, checksum),
  ]);
  invalidateNamespace(env, 'matrix', 'calendar', 'reminders');
}
