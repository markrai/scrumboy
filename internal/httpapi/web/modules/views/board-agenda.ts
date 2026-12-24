import type { AgendaDeadline, AgendaEvent, Board } from '../types.js';
import { escapeHTML, sanitizeHexColor } from '../utils.js';
import { t } from '../i18n/index.js';
import { getBoard, getMobileTab } from '../state/selectors.js';
import {
  AGENDA_START_OF_DAY_MAX_MINUTE,
  agendaStartOfDayMinutes,
} from '../core/agenda-start-of-day-preferences.js';
import { isAgendaNowLineProminent } from '../core/agenda-now-line-preferences.js';

export const AGENDA_COLUMN_KEY = 'agenda';
export const AGENDA_HOUR_HEIGHT_PX = 48;
export const AGENDA_HOUR_HEIGHT_MOBILE_PX = 96;
export const AGENDA_HOUR_HEIGHT_MOBILE_MQ = '(max-width: 767px)';
export const AGENDA_MIN_VISIBLE_MINUTES = 15;
/** Visual span floor for timed cards; packing still uses AGENDA_MIN_VISIBLE_MINUTES. */
export const AGENDA_MIN_DISPLAY_MINUTES = 60;
export const AGENDA_DAY_MINUTES = 1440;
/** Place "now" this far down the initial viewport (presentation constant, not a preference). */
export const AGENDA_SMART_NOW_OFFSET_FRACTION = 1 / 3;
export const AGENDA_DEFAULT_LANE_COLOR = '#6366F1';
export const GOOGLE_CALENDAR_URL = 'https://calendar.google.com';
export const APPLE_CALENDAR_URL = 'https://www.icloud.com/calendar';

export const AGENDA_CALENDAR_DAYS_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-calendar-days" aria-hidden="true"><path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/><path d="M8 14h.01"/><path d="M12 14h.01"/><path d="M16 14h.01"/><path d="M8 18h.01"/><path d="M12 18h.01"/><path d="M16 18h.01"/></svg>`;

type AgendaSourceChip = {
  sourceId: number;
  calendarName: string;
  hostKind: string;
  count: number;
};

function agendaHostKind(raw: string | undefined): 'google' | 'apple' | 'other' {
  if (raw === 'google' || raw === 'apple') return raw;
  return 'other';
}

export function agendaSourceChips(events: AgendaEvent[]): AgendaSourceChip[] {
  const chips: AgendaSourceChip[] = [];
  const indexBySource = new Map<number, number>();
  for (const event of events) {
    const existing = indexBySource.get(event.sourceId);
    if (existing == null) {
      indexBySource.set(event.sourceId, chips.length);
      chips.push({
        sourceId: event.sourceId,
        calendarName: event.calendarName,
        hostKind: agendaHostKind(event.hostKind),
        count: 1,
      });
    } else {
      chips[existing].count += 1;
    }
  }
  return chips;
}

function measureLaidOutAgendaHourHeightPx(): number | null {
  if (typeof document === 'undefined') return null;
  const hour = document.querySelector('.agenda-hour');
  if (hour instanceof HTMLElement) {
    const painted = hour.getBoundingClientRect().height;
    if (Number.isFinite(painted) && painted > 0) return painted;
  }
  const day = document.querySelector('.agenda-day');
  if (day instanceof HTMLElement) {
    const painted = day.offsetHeight / 24;
    if (Number.isFinite(painted) && painted > 0) return painted;
  }
  return null;
}

function fallbackAgendaHourHeightPx(): number {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return AGENDA_HOUR_HEIGHT_PX;
  }
  try {
    return window.matchMedia(AGENDA_HOUR_HEIGHT_MOBILE_MQ).matches
      ? AGENDA_HOUR_HEIGHT_MOBILE_PX
      : AGENDA_HOUR_HEIGHT_PX;
  } catch {
    return AGENDA_HOUR_HEIGHT_PX;
  }
}

export function agendaHourHeightPx(): number {
  return measureLaidOutAgendaHourHeightPx() ?? fallbackAgendaHourHeightPx();
}

export type AgendaDayWindow = {
  startMinute: number;
  endMinute: number;
};

export type AgendaTimedLayout = {
  event: AgendaEvent;
  startMinute: number;
  endMinute: number;
  column: number;
  columnCount: number;
};

export type AgendaDeadlineLayout = {
  deadline: AgendaDeadline;
  startMinute: number;
  endMinute: number;
  column: number;
  columnCount: number;
};

export type AgendaTimelineLayout = AgendaTimedLayout | AgendaDeadlineLayout;

type CivilParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

export function isAgendaEnabled(board: Board): boolean {
  return !!board.agenda?.enabled;
}

export function agendaEvents(board: Board): AgendaEvent[] {
  return board.agenda?.events ?? [];
}

export function agendaDeadlines(board: Board): AgendaDeadline[] {
  return board.agenda?.deadlines ?? [];
}

const agendaClockAnchors = new WeakMap<NonNullable<Board['agenda']>, { server: number; wall: number; monotonic: number; elapsed: number }>();

function agendaClock(board: Board | null | undefined, wall: Date): Date {
  const agenda = board?.agenda;
  const server = Date.parse(agenda?.asOf ?? '');
  if (!agenda || !Number.isFinite(server)) return wall;
  let anchor = agendaClockAnchors.get(agenda);
  if (!anchor) {
    anchor = { server, wall: wall.getTime(), monotonic: performance.now(), elapsed: 0 };
    agendaClockAnchors.set(agenda, anchor);
  }
  anchor.elapsed = Math.max(anchor.elapsed, wall.getTime() - anchor.wall, performance.now() - anchor.monotonic);
  return new Date(anchor.server + anchor.elapsed);
}

function agendaSnapshotIsCurrent(board: Board, now: Date): boolean {
  return !board.agenda?.day || board.agenda.day === agendaCivilTodayKey(board.agenda.timezone || 'UTC', now);
}

export function agendaItemCount(board: Board, now: Date = new Date()): number {
  return agendaSnapshotIsCurrent(board, agendaClock(board, now)) ? agendaEvents(board).length + agendaDeadlines(board).length : 0;
}

export function agendaMobileTabCount(board: Board, now: Date = new Date()): number | string {
  return agendaSnapshotIsCurrent(board, agendaClock(board, now)) ? agendaItemCount(board, now) : '?';
}

export function agendaLaneTitle(board: Board): string {
  const custom = typeof board.agenda?.title === 'string' ? board.agenda.title.trim() : '';
  return custom || t('board.agenda.title');
}

/** Accessible mobile-tab name; the visible label is an icon plus the day's event total. */
export function agendaMobileTabAriaLabel(board: Board): string {
  const count = agendaMobileTabCount(board);
  return `${agendaLaneTitle(board)} ${count === '?' ? t('errors.SERVICE_UNAVAILABLE') : count}`;
}

/** Icon and a single count of today's events across every calendar, matching other lane tabs. */
export function agendaMobileTabInnerHtml(eventCount: number | string): string {
  return `${AGENDA_CALENDAR_DAYS_SVG} <span class="mobile-tab__count">${escapeHTML(String(eventCount))}</span>`;
}

export function agendaLaneColor(board: Board): string {
  return sanitizeHexColor(board.agenda?.color, AGENDA_DEFAULT_LANE_COLOR) || AGENDA_DEFAULT_LANE_COLOR;
}

export function renderAgendaEventCard(
  event: AgendaEvent,
  timezone: string,
  options?: { extraClass?: string; style?: string },
): string {
  const timeLabel = formatAgendaEventTime(event, timezone);
  const location = event.location ? `<div class="muted">${escapeHTML(event.location)}</div>` : '';
  const extraClass = options?.extraClass ? ` ${options.extraClass}` : '';
  const styleAttr = options?.style ? ` style="${escapeHTML(options.style)}"` : '';
  return `
    <article class="card card--agenda${extraClass}"${styleAttr} data-agenda-event-id="${escapeHTML(event.id)}">
      <div class="card__agenda-copy">
        <div class="card__title">${escapeHTML(event.title || '')}</div>
        ${timeLabel ? `<div class="muted card__agenda-meta" title="${escapeHTML(timeLabel)}">${escapeHTML(timeLabel)}</div>` : ''}
      </div>
      ${location}
    </article>
  `;
}

function agendaHostLabel(chip: AgendaSourceChip): string {
  const named = typeof chip.calendarName === 'string' ? chip.calendarName.trim() : '';
  if (named) return named;
  const kind = agendaHostKind(chip.hostKind);
  if (kind === 'google') return t('board.agenda.badge.google');
  if (kind === 'apple') return t('board.agenda.badge.apple');
  return t('board.agenda.badge.other');
}

function renderAgendaHeaderHost(chip: AgendaSourceChip): string {
  const kind = agendaHostKind(chip.hostKind);
  const label = escapeHTML(agendaHostLabel(chip));
  const icon =
    kind === 'google'
      ? `<img src="/assets/calendar/google.webp" alt="">`
      : kind === 'apple'
        ? `<img src="/assets/calendar/apple.webp" alt="">`
        : AGENDA_CALENDAR_DAYS_SVG;
  const inner = `${icon}<span class="col__agenda-host-count">${chip.count}</span>`;
  if (kind === 'google') {
    return `<a class="col__agenda-host col__agenda-host--google" href="${GOOGLE_CALENDAR_URL}" target="_blank" rel="noopener noreferrer" aria-label="${label}">${inner}</a>`;
  }
  if (kind === 'apple') {
    return `<a class="col__agenda-host col__agenda-host--apple" href="${APPLE_CALENDAR_URL}" target="_blank" rel="noopener noreferrer" aria-label="${label}">${inner}</a>`;
  }
  return `<span class="col__agenda-host col__agenda-host--other" aria-label="${label}">${inner}</span>`;
}

export function renderAgendaHeaderHosts(events: AgendaEvent[], deadlineCount = 0): string {
  const chips = agendaSourceChips(events)
    .map((chip) => renderAgendaHeaderHost(chip))
    .join('');
  const deadlineChip = deadlineCount > 0
    ? `<span class="col__agenda-host col__agenda-host--deadline" aria-label="${escapeHTML(t('todo.fields.dueDate'))}: ${deadlineCount}"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 8v4l3 3"/></svg><span class="col__agenda-host-count">${deadlineCount}</span></span>`
    : '';
  return `<span class="col__agenda-hosts">${chips}${deadlineChip}</span>`;
}

function civilPartsFromDate(date: Date, timezone: string): CivilParts | null {
  if (Number.isNaN(date.getTime())) return null;
  const options: Intl.DateTimeFormatOptions = {
    timeZone: timezone || 'UTC',
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  };
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', options).formatToParts(date);
  } catch {
    try {
      parts = new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' }).formatToParts(date);
    } catch {
      return null;
    }
  }
  const read = (type: Intl.DateTimeFormatPartTypes): number => {
    const raw = parts.find((part) => part.type === type)?.value;
    const n = raw ? Number.parseInt(raw, 10) : NaN;
    return Number.isFinite(n) ? n : NaN;
  };
  const year = read('year');
  const month = read('month');
  const day = read('day');
  let hour = read('hour');
  const minute = read('minute');
  const second = read('second');
  if (![year, month, day, hour, minute, second].every((n) => Number.isFinite(n))) return null;
  if (hour === 24) hour = 0;
  hour = Math.min(23, Math.max(0, hour));
  return { year, month, day, hour, minute, second };
}

function civilDateKey(parts: CivilParts): string {
  const y = String(parts.year).padStart(4, '0');
  const m = String(parts.month).padStart(2, '0');
  const d = String(parts.day).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function wallClockMinuteOfDay(parts: CivilParts): number {
  return parts.hour * 60 + parts.minute + parts.second / 60;
}

function compareCivilKeys(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function agendaMinuteOnDay(iso: string, timezone: string, todayKey: string): number | null {
  const date = new Date(iso);
  const parts = civilPartsFromDate(date, timezone);
  if (!parts) return null;
  const key = civilDateKey(parts);
  const cmp = compareCivilKeys(key, todayKey);
  if (cmp < 0) return 0;
  if (cmp > 0) return AGENDA_DAY_MINUTES;
  const minute = wallClockMinuteOfDay(parts);
  if (minute <= 0) return 0;
  if (minute >= AGENDA_DAY_MINUTES) return AGENDA_DAY_MINUTES;
  return minute;
}

export function agendaCivilTodayKey(timezone: string, now: Date = new Date()): string {
  const parts = civilPartsFromDate(now, timezone);
  if (!parts) return civilDateKey({ year: now.getUTCFullYear(), month: now.getUTCMonth() + 1, day: now.getUTCDate(), hour: 0, minute: 0, second: 0 });
  return civilDateKey(parts);
}

export function agendaNowMinute(timezone: string, now: Date = new Date()): number | null {
  const parts = civilPartsFromDate(now, timezone);
  if (!parts) return null;
  const minute = wallClockMinuteOfDay(parts);
  if (minute < 0) return 0;
  if (minute > AGENDA_DAY_MINUTES) return AGENDA_DAY_MINUTES;
  return minute;
}

function timedRangeOnDay(
  event: AgendaEvent,
  timezone: string,
  todayKey: string,
): { startMinute: number; endMinute: number } | null {
  if (event.allDay) return null;
  const startMinute = agendaMinuteOnDay(event.startsAt, timezone, todayKey);
  const endMinute = agendaMinuteOnDay(event.endsAt, timezone, todayKey);
  if (startMinute == null || endMinute == null) return null;
  return { startMinute, endMinute };
}

function clampRangeToWindow(
  startMinute: number,
  endMinute: number,
  window: AgendaDayWindow,
): { startMinute: number; endMinute: number } | null {
  let start = Math.max(window.startMinute, Math.min(window.endMinute, startMinute));
  let end = Math.max(window.startMinute, Math.min(window.endMinute, endMinute));
  if (end - start < AGENDA_MIN_VISIBLE_MINUTES) {
    end = Math.min(window.endMinute, start + AGENDA_MIN_VISIBLE_MINUTES);
  }
  if (end <= start) return null;
  return { startMinute: start, endMinute: end };
}

export function agendaDayWindow(): AgendaDayWindow {
  return { startMinute: 0, endMinute: AGENDA_DAY_MINUTES };
}

export function agendaInitialFocusMinute(
  events: AgendaEvent[],
  timezone: string,
  preferredStartMinutes: number,
  now: Date = new Date(),
  dayKey?: string,
  deadlines: AgendaDeadline[] = [],
): number {
  const preferred = Math.min(
    AGENDA_START_OF_DAY_MAX_MINUTE,
    Math.max(0, preferredStartMinutes),
  );
  const todayKey = dayKey || agendaCivilTodayKey(timezone, now);
  let earliest = Number.POSITIVE_INFINITY;
  for (const event of events) {
    const range = timedRangeOnDay(event, timezone, todayKey);
    if (!range) continue;
    if (range.startMinute < earliest) earliest = range.startMinute;
  }
  for (const deadline of deadlines) {
    const parts = civilPartsFromDate(new Date(deadline.dueAt), timezone);
    if (!parts || civilDateKey(parts) !== todayKey) continue;
    earliest = Math.min(earliest, wallClockMinuteOfDay(parts));
  }
  if (!Number.isFinite(earliest)) return preferred;
  return Math.min(preferred, Math.min(AGENDA_START_OF_DAY_MAX_MINUTE, Math.max(0, earliest)));
}

export function agendaNowContextTopMinute(nowMinute: number, viewportMinutes: number): number {
  return nowMinute - viewportMinutes * AGENDA_SMART_NOW_OFFSET_FRACTION;
}

export type AgendaSmartFocusInput = {
  baselineMinute: number;
  nowMinute: number | null;
  viewportMinutes: number;
  isToday: boolean;
};

export function agendaSmartFocusMinute(input: AgendaSmartFocusInput): number {
  const viewportMinutes = Number.isFinite(input.viewportMinutes) ? Math.max(0, input.viewportMinutes) : 0;
  const maxTopMinute = Math.max(0, AGENDA_DAY_MINUTES - viewportMinutes);
  const baseline = Math.min(maxTopMinute, Math.max(0, input.baselineMinute));
  const nowMinute = input.nowMinute;
  const canUseNow =
    input.isToday && nowMinute != null && Number.isFinite(nowMinute) && viewportMinutes > 0;
  if (!canUseNow) return baseline;
  const smartTop = Math.max(baseline, agendaNowContextTopMinute(nowMinute, viewportMinutes));
  return Math.min(maxTopMinute, Math.max(0, smartTop));
}

export function layoutAgendaTimedEvents(
  events: AgendaEvent[],
  timezone: string,
  window: AgendaDayWindow,
  now: Date = new Date(),
): AgendaTimedLayout[] {
  const todayKey = agendaCivilTodayKey(timezone, now);
  const prepared: AgendaTimedLayout[] = [];
  for (const event of events) {
    const range = timedRangeOnDay(event, timezone, todayKey);
    if (!range) continue;
    const clamped = clampRangeToWindow(range.startMinute, range.endMinute, window);
    if (!clamped) continue;
    prepared.push({
      event,
      startMinute: clamped.startMinute,
      endMinute: clamped.endMinute,
      column: 0,
      columnCount: 1,
    });
  }
  return packAgendaLayouts(prepared, (item) => item.endMinute, (item) => item.event.id);
}

function packAgendaLayouts<T extends AgendaTimelineLayout>(
  prepared: T[],
  packingEnd: (item: T) => number,
  key: (item: T) => string,
): T[] {
  prepared.sort((a, b) => {
    if (a.startMinute !== b.startMinute) return a.startMinute - b.startMinute;
    if (a.endMinute !== b.endMinute) return a.endMinute - b.endMinute;
    return key(a).localeCompare(key(b));
  });

  const groups: T[][] = [];
  let current: T[] = [];
  let groupMaxEnd = Number.NEGATIVE_INFINITY;
  for (const item of prepared) {
    if (current.length === 0 || item.startMinute < groupMaxEnd) {
      current.push(item);
      if (packingEnd(item) > groupMaxEnd) groupMaxEnd = packingEnd(item);
    } else {
      groups.push(current);
      current = [item];
      groupMaxEnd = packingEnd(item);
    }
  }
  if (current.length > 0) groups.push(current);

  for (const group of groups) {
    const columnEnds: number[] = [];
    for (const item of group) {
      let assigned = -1;
      for (let i = 0; i < columnEnds.length; i++) {
        if (columnEnds[i] <= item.startMinute) {
          assigned = i;
          break;
        }
      }
      if (assigned < 0) {
        assigned = columnEnds.length;
        columnEnds.push(packingEnd(item));
      } else {
        columnEnds[assigned] = packingEnd(item);
      }
      item.column = assigned;
    }
    const columnCount = Math.max(1, columnEnds.length);
    for (const item of group) {
      item.columnCount = columnCount;
    }
  }
  return prepared;
}

export function layoutAgendaTimeline(
  events: AgendaEvent[],
  deadlines: AgendaDeadline[],
  timezone: string,
  window: AgendaDayWindow,
  now: Date = new Date(),
): AgendaTimelineLayout[] {
  const layouts: AgendaTimelineLayout[] = layoutAgendaTimedEvents(events, timezone, window, now);
  const todayKey = agendaCivilTodayKey(timezone, now);
  for (const deadline of deadlines) {
    const parts = civilPartsFromDate(new Date(deadline.dueAt), timezone);
    if (!parts || civilDateKey(parts) !== todayKey) continue;
    const minute = wallClockMinuteOfDay(parts);
    if (minute < window.startMinute || minute >= window.endMinute) continue;
    layouts.push({
      deadline,
      startMinute: minute,
      endMinute: minute + AGENDA_MIN_DISPLAY_MINUTES,
      column: 0,
      columnCount: 1,
    });
  }
  if (!layouts.some((item) => 'deadline' in item)) return layouts;
  return packAgendaLayouts(
    layouts,
    (item) => Math.max(item.endMinute, item.startMinute + AGENDA_MIN_DISPLAY_MINUTES),
    (item) => 'deadline' in item ? `deadline:${item.deadline.localId}` : `event:${item.event.id}`,
  );
}

function formatHourLabel(hour: number): string {
  const date = new Date(Date.UTC(2026, 5, 15, hour, 0, 0));
  try {
    return date.toLocaleTimeString(undefined, { hour: 'numeric', timeZone: 'UTC' });
  } catch {
    return String(hour);
  }
}

function renderTimedCard(layout: AgendaTimedLayout, timezone: string, window: AgendaDayWindow): string {
  const startMin = layout.startMinute - window.startMinute;
  const packedSpan = Math.max(layout.endMinute - layout.startMinute, 0);
  const remaining = window.endMinute - layout.startMinute;
  const spanMin = Math.max(packedSpan, Math.min(AGENDA_MIN_DISPLAY_MINUTES, remaining));
  const widthPct = 100 / layout.columnCount;
  const leftPct = widthPct * layout.column;
  const style = `--agenda-start-min:${startMin};--agenda-span-min:${spanMin};left:calc(${leftPct}% + 2px);width:calc(${widthPct}% - 4px)`;
  return renderAgendaEventCard(layout.event, timezone, { extraClass: 'card--agenda-timed', style });
}

function agendaDeadlineLabel(dueAt: string, timezone: string, overdue: boolean): string {
  return t(overdue ? 'todo.due.overdueWarning' : 'todo.due.cardLabel', { date: formatAgendaClockTime(dueAt, timezone, false) });
}

function renderDeadlineCard(layout: AgendaDeadlineLayout, timezone: string, window: AgendaDayWindow, now: Date): string {
  const deadline = layout.deadline;
  const overdue = Date.parse(deadline.dueAt) < now.getTime();
  const offset = agendaAmbiguousOffset(new Date(deadline.dueAt), timezone).trim();
  const widthPct = 100 / layout.columnCount;
  const leftPct = widthPct * layout.column;
  const style = `--agenda-start-min:${layout.startMinute - window.startMinute};--agenda-span-min:${AGENDA_MIN_DISPLAY_MINUTES};left:calc(${leftPct}% + 2px);width:calc(${widthPct}% - 4px)`;
  return `
    <button type="button" class="card card--agenda card--agenda-timed card--agenda-deadline${overdue ? ' card--agenda-deadline-overdue' : ''}" style="${escapeHTML(style)}" data-agenda-deadline-id="${escapeHTML(String(deadline.localId))}" data-agenda-due-at="${escapeHTML(deadline.dueAt)}">
      <span class="card__agenda-copy">
        <span class="card__agenda-heading">
          <span class="card__title" title="${escapeHTML(deadline.title)}">#${escapeHTML(String(deadline.localId))} ${escapeHTML(deadline.title)}</span>
          ${offset ? `<span class="card__agenda-offset">${escapeHTML(offset)}</span>` : ''}
        </span>
        <span class="card__agenda-meta">${escapeHTML(agendaDeadlineLabel(deadline.dueAt, timezone, overdue))}</span>
      </span>
    </button>
  `;
}

function renderDayGrid(
  window: AgendaDayWindow,
  layouts: AgendaTimelineLayout[],
  timezone: string,
  now: Date = new Date(),
): string {
  const hours: string[] = [];
  for (let minute = window.startMinute; minute < window.endMinute; minute += 60) {
    const hour = Math.floor(minute / 60) % 24;
    hours.push(
      `<div class="agenda-hour"><span class="agenda-hour__label muted">${escapeHTML(formatHourLabel(hour))}</span></div>`,
    );
  }
  const cards = layouts.map((layout) => 'deadline' in layout ? renderDeadlineCard(layout, timezone, window, now) : renderTimedCard(layout, timezone, window)).join('');
  const trackCount = layouts.reduce((max, item) => Math.max(max, item.columnCount), 1);
  const dense = layouts.some((item) => 'deadline' in item) && trackCount > 1;
  const deadlineOverflow = layouts.some((layout) => 'deadline' in layout && layout.endMinute > window.endMinute);
  const todayKey = agendaCivilTodayKey(timezone, now);
  return `
    <div class="agenda-day${deadlineOverflow ? ' agenda-day--deadline-overflow' : ''}${dense ? ' agenda-day--dense' : ''}" data-agenda-day="${escapeHTML(todayKey)}"${dense ? ` style="--agenda-track-count:${trackCount}"` : ''}>
      <div class="agenda-day__hours">${hours.join('')}</div>
      <div class="agenda-day__events">${cards}</div>
      <div class="agenda-now-line" hidden aria-hidden="true"></div>
    </div>
  `;
}

function agendaUnavailableHtml(): string {
  return `<div class="muted col__agenda-status col__agenda-status--unavailable" role="status" data-i18n-text="errors.SERVICE_UNAVAILABLE">${escapeHTML(t('errors.SERVICE_UNAVAILABLE'))}</div>`;
}

export function buildAgendaColumnHtml(
  board: Board,
  activeMobileTab: string | null | undefined,
  now: Date = new Date(),
): string {
  if (!isAgendaEnabled(board)) return '';
  now = agendaClock(board, now);
  const current = agendaSnapshotIsCurrent(board, now);
  const events = current ? agendaEvents(board) : [];
  const timezone = board.agenda?.timezone || 'UTC';
  const isMobileActive = activeMobileTab === AGENDA_COLUMN_KEY;
  const stale = board.agenda?.stale || !!board.agenda?.error;
  const status = !current ? agendaUnavailableHtml() : board.agenda?.error
    ? `<div class="muted col__agenda-status">${escapeHTML(board.agenda.error)}</div>`
    : stale
      ? `<div class="muted col__agenda-status" data-i18n-text="board.agenda.stale">${escapeHTML(t('board.agenda.stale'))}</div>`
      : '';
  const window = agendaDayWindow();
  const allDayEvents = events.filter((event) => event.allDay);
  const allDayHtml =
    allDayEvents.length > 0
      ? `<div class="agenda-allday">${allDayEvents.map((event) => renderAgendaEventCard(event, timezone)).join('')}</div>`
      : '';
  const timedLayouts = layoutAgendaTimeline(events, current ? agendaDeadlines(board) : [], timezone, window, now);
  const timedHtml = renderDayGrid(window, timedLayouts, timezone, now);
  const title = escapeHTML(agendaLaneTitle(board));
  const color = escapeHTML(agendaLaneColor(board));
  return `
    <section class="col col--agenda${isMobileActive ? ' col--mobile-active' : ''}" data-column="${AGENDA_COLUMN_KEY}"${current ? '' : ' data-agenda-day-expired=""'} tabindex="-1" style="--agenda-lane-color:${color};">
      <div class="col__head col__head--agenda" style="background:${color};">
        <span class="col__title">${title}</span>
        ${renderAgendaHeaderHosts(events, timedLayouts.filter((item) => 'deadline' in item).length)}
      </div>
      ${status}
      ${allDayHtml}
      <div class="col__list" id="list_${AGENDA_COLUMN_KEY}">
        ${timedHtml}
      </div>
    </section>
  `;
}

let agendaScrollBind: AbortController | null = null;
let agendaNowBind: AbortController | null = null;
let pendingInitialFocus: { board: Board | null; now?: Date } | null = null;
let pendingFocusRaf = 0;

function abortAgendaNowLine(): void {
  agendaNowBind?.abort();
  agendaNowBind = null;
}

function agendaListIsLaidOut(list: HTMLElement): boolean {
  return list.clientHeight > 0;
}

function clearPendingInitialFocus(): void {
  pendingInitialFocus = null;
  if (pendingFocusRaf && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
    window.cancelAnimationFrame(pendingFocusRaf);
  }
  pendingFocusRaf = 0;
}

function applyInitialFocusToList(list: HTMLElement, board: Board, now?: Date): boolean {
  if (!agendaListIsLaidOut(list)) return false;
  const hourHeight = agendaHourHeightPx();
  if (!(hourHeight > 0)) return false;
  const clock = agendaClock(board, now ?? new Date());
  const events = agendaEvents(board);
  const timezone = board.agenda?.timezone || 'UTC';
  const day = list.querySelector('.agenda-day');
  const gridDay = day instanceof HTMLElement ? day.getAttribute('data-agenda-day') : null;
  const todayKey = agendaCivilTodayKey(timezone, clock);
  const baseline = agendaInitialFocusMinute(
    events,
    timezone,
    agendaStartOfDayMinutes(),
    clock,
    gridDay || todayKey,
    agendaDeadlines(board),
  );
  const viewportMinutes = (list.clientHeight / hourHeight) * 60;
  const focus = agendaSmartFocusMinute({
    baselineMinute: baseline,
    nowMinute: agendaNowMinute(timezone, clock),
    viewportMinutes,
    isToday: !!gridDay && gridDay === todayKey,
  });
  list.scrollTop = (focus / 60) * hourHeight;
  return true;
}

function schedulePendingInitialFocus(): void {
  if (pendingFocusRaf || !pendingInitialFocus) return;
  if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
    flushAgendaInitialScroll();
    return;
  }
  pendingFocusRaf = window.requestAnimationFrame(() => {
    pendingFocusRaf = 0;
    flushAgendaInitialScroll();
  });
}

/** Re-apply a deferred first snap once `#list_agenda` is laid out (e.g. mobile tab shown). */
export function flushAgendaInitialScroll(): void {
  if (!pendingInitialFocus) return;
  const list = document.getElementById(`list_${AGENDA_COLUMN_KEY}`);
  if (!(list instanceof HTMLElement)) {
    clearPendingInitialFocus();
    return;
  }
  if (!agendaListIsLaidOut(list)) return;
  const board = pendingInitialFocus.board ?? getBoard();
  if (!board) {
    clearPendingInitialFocus();
    return;
  }
  if (!applyInitialFocusToList(list, board, pendingInitialFocus.now)) return;
  clearPendingInitialFocus();
}

export function captureAgendaListScroll(): number | null {
  const list = document.getElementById(`list_${AGENDA_COLUMN_KEY}`);
  if (!(list instanceof HTMLElement)) return null;
  if (!agendaListIsLaidOut(list)) return null;
  return list.scrollTop;
}

export function bindAgendaLaneScrollInteractions(list?: HTMLElement | null): void {
  agendaScrollBind?.abort();
  const el = list ?? document.getElementById(`list_${AGENDA_COLUMN_KEY}`);
  if (!(el instanceof HTMLElement)) {
    agendaScrollBind = null;
    return;
  }
  agendaScrollBind = new AbortController();
  const { signal } = agendaScrollBind;
  const col = el.closest('.col--agenda');
  let dragging = false;
  let lastY = 0;
  let lastX = 0;

  const endPan = (event: PointerEvent): void => {
    if (!dragging) return;
    dragging = false;
    if (typeof el.hasPointerCapture === 'function' && el.hasPointerCapture(event.pointerId)) {
      el.releasePointerCapture(event.pointerId);
    }
    col?.classList.remove('is-agenda-panning');
  };

  el.addEventListener(
    'pointerdown',
    (event: PointerEvent) => {
      if (event.pointerType !== 'mouse' || event.button !== 0) return;
      if (event.target instanceof Element && event.target.closest('a, button')) return;
      const gutter = 10;
      if (el.clientWidth > gutter && event.offsetX >= el.clientWidth - gutter) return;
      dragging = true;
      lastY = event.clientY;
      lastX = event.clientX;
      if (typeof el.setPointerCapture === 'function') {
        el.setPointerCapture(event.pointerId);
      }
      col?.classList.add('is-agenda-panning');
    },
    { signal },
  );

  el.addEventListener(
    'pointermove',
    (event: PointerEvent) => {
      if (!dragging) return;
      el.scrollTop -= event.clientY - lastY;
      el.scrollLeft -= event.clientX - lastX;
      lastY = event.clientY;
      lastX = event.clientX;
    },
    { signal },
  );

  el.addEventListener('pointerup', endPan, { signal });
  el.addEventListener('pointercancel', endPan, { signal });
}

export function applyAgendaNowLineAppearance(line?: HTMLElement | null): void {
  const el = line ?? document.querySelector('.agenda-now-line');
  if (!(el instanceof HTMLElement)) return;
  el.classList.toggle('agenda-now-line--prominent', isAgendaNowLineProminent());
}

export function syncAgendaNowLine(opts: { board?: Board | null; now?: Date } = {}): void {
  const line = document.querySelector('.agenda-now-line');
  const day = line?.closest('.agenda-day');
  if (!(line instanceof HTMLElement) || !(day instanceof HTMLElement)) return;
  applyAgendaNowLineAppearance(line);
  const board = opts.board ?? getBoard();
  const timezone = board?.agenda?.timezone || 'UTC';
  const now = agendaClock(board, opts.now ?? new Date());
  const todayKey = agendaCivilTodayKey(timezone, now);
  const gridDay = day.getAttribute('data-agenda-day');
  const minute = agendaNowMinute(timezone, now);
  if (!gridDay || gridDay !== todayKey || minute == null) {
    line.hidden = true;
    return;
  }
  line.hidden = false;
  line.style.setProperty('--agenda-now-min', String(minute));
}

let agendaDayRefresh: ((board: Board) => void) | null = null;
let lastAgendaDayRefresh: { projectId: number; day: string; at: number } | null = null;

export function registerAgendaDayRefresh(handler: ((board: Board) => void) | null): void {
  agendaDayRefresh = handler;
  lastAgendaDayRefresh = null;
}

function syncAgendaLifecycle(line: HTMLElement, board: Board, now: Date): void {
  const col = line.closest('.col--agenda');
  if (!col) return;
  const timezone = board.agenda?.timezone || 'UTC';
  now = agendaClock(board, now);
  if (!agendaSnapshotIsCurrent(board, now) || col.hasAttribute('data-agenda-day-expired')) {
    if (!col.hasAttribute('data-agenda-day-expired')) {
      col.setAttribute('data-agenda-day-expired', '');
      col.querySelector('.agenda-day__events')?.replaceChildren();
      col.querySelector('.agenda-allday')?.remove();
      col.querySelector('.col__agenda-hosts')?.replaceChildren();
      col.querySelector('.col__agenda-status')?.remove();
      col.querySelector('.col__head--agenda')?.insertAdjacentHTML('afterend', agendaUnavailableHtml());
      col.querySelector('.agenda-day')?.classList.remove('agenda-day--dense', 'agenda-day--deadline-overflow');
      const tab = document.querySelector('.mobile-tab[data-tab="agenda"]');
      const count = tab?.querySelector('.mobile-tab__count');
      if (count) count.textContent = '?';
      tab?.setAttribute('aria-label', `${agendaLaneTitle(board)} ${t('errors.SERVICE_UNAVAILABLE')}`);
    }
    if (!agendaDayRefresh || document.visibilityState === 'hidden') return;
    const day = agendaCivilTodayKey(timezone, now);
    const at = now.getTime();
    if (lastAgendaDayRefresh?.projectId === board.project.id && lastAgendaDayRefresh.day === day && at >= lastAgendaDayRefresh.at && at - lastAgendaDayRefresh.at < 30_000) return;
    lastAgendaDayRefresh = { projectId: board.project.id, day, at };
    agendaDayRefresh(board);
    return;
  }
  if (lastAgendaDayRefresh?.projectId === board.project.id) lastAgendaDayRefresh = null;
  col.querySelectorAll<HTMLElement>('[data-agenda-due-at]').forEach((card) => {
    const dueAt = card.dataset.agendaDueAt ?? '';
    const timestamp = Date.parse(dueAt);
    if (!Number.isFinite(timestamp)) return;
    const overdue = timestamp < now.getTime();
    if (card.classList.contains('card--agenda-deadline-overdue') === overdue) return;
    card.classList.toggle('card--agenda-deadline-overdue', overdue);
    const meta = card.querySelector('.card__agenda-meta');
    if (meta) meta.textContent = agendaDeadlineLabel(dueAt, timezone, overdue);
  });
}

export function bindAgendaNowLine(opts: { board?: Board | null; now?: Date } = {}): void {
  abortAgendaNowLine();
  const line = document.querySelector('.agenda-now-line');
  if (!(line instanceof HTMLElement)) return;
  agendaNowBind = new AbortController();
  const { signal } = agendaNowBind;
  const tick = (now: Date = new Date()) => {
    if (!line.isConnected) {
      abortAgendaNowLine();
      return;
    }
    const board = opts.board ?? getBoard();
    syncAgendaNowLine({ board, now });
    if (board) syncAgendaLifecycle(line, board, now);
  };
  tick(opts.now);
  const timer = window.setInterval(() => tick(), 1000);
  document.addEventListener('visibilitychange', () => tick(), { signal });
  signal.addEventListener('abort', () => window.clearInterval(timer));
}

export function applyAgendaScrollAfterRender(opts: {
  restoreScrollTop?: number | null;
  forceAutoFocus?: boolean;
  board?: Board | null;
  now?: Date;
} = {}): void {
  const list = document.getElementById(`list_${AGENDA_COLUMN_KEY}`);
  if (!(list instanceof HTMLElement)) {
    clearPendingInitialFocus();
    agendaScrollBind?.abort();
    agendaScrollBind = null;
    abortAgendaNowLine();
    return;
  }
  if (!opts.forceAutoFocus && opts.restoreScrollTop != null) {
    clearPendingInitialFocus();
    list.scrollTop = opts.restoreScrollTop;
  } else {
    const board = opts.board ?? getBoard();
    if (board) {
      if (applyInitialFocusToList(list, board, opts.now)) {
        clearPendingInitialFocus();
      } else {
        pendingInitialFocus = { board, now: opts.now };
        schedulePendingInitialFocus();
      }
    }
  }
  bindAgendaLaneScrollInteractions(list);
  bindAgendaNowLine({ board: opts.board, now: opts.now });
}

export function syncOpenBoardAgendaLayout(opts: { forceAutoFocus?: boolean } = {}): void {
  const board = getBoard();
  const col = document.querySelector('.col--agenda');
  if (!board || !col) return;
  const restoreScrollTop = captureAgendaListScroll();
  const html = buildAgendaColumnHtml(board, getMobileTab());
  if (!html) {
    agendaScrollBind?.abort();
    agendaScrollBind = null;
    abortAgendaNowLine();
    col.remove();
    return;
  }
  col.outerHTML = html;
  applyAgendaScrollAfterRender({
    forceAutoFocus: opts.forceAutoFocus,
    restoreScrollTop: opts.forceAutoFocus ? null : (restoreScrollTop ?? 0),
    board,
  });
}

function agendaEventSameClockTime(event: AgendaEvent, timezone: string): boolean {
  if (event.allDay) return false;
  const startLabel = formatAgendaClockTime(event.startsAt, timezone);
  const endLabel = formatAgendaClockTime(event.endsAt, timezone);
  return !!startLabel && startLabel === endLabel;
}

function formatAgendaEventDuration(event: AgendaEvent): string {
  const start = Date.parse(event.startsAt);
  const end = Date.parse(event.endsAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return '';
  const totalMinutes = Math.round((end - start) / 60_000);
  if (totalMinutes <= 0) return '';
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0 && minutes > 0) {
    return t('board.agenda.duration.hoursAndMinutes', { h: hours, m: minutes });
  }
  if (hours > 0) {
    return t('board.agenda.duration.hours', { n: hours });
  }
  return t('board.agenda.duration.minutes', { n: minutes });
}

function formatAgendaEventTime(event: AgendaEvent, timezone: string): string {
  if (event.allDay) {
    return t('board.agenda.allDay');
  }
  const startLabel = formatAgendaClockTime(event.startsAt, timezone);
  if (!startLabel) {
    return '';
  }
  const endLabel = formatAgendaClockTime(event.endsAt, timezone);
  if (!endLabel || endLabel === startLabel) {
    return startLabel;
  }
  const duration = formatAgendaEventDuration(event);
  return duration ? `${startLabel} - ${endLabel} (${duration})` : `${startLabel} - ${endLabel}`;
}

function agendaOffsetMinutes(date: Date, timezone: string): number | null {
  const parts = civilPartsFromDate(date, timezone);
  if (!parts) return null;
  const wall = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return Math.round((wall - date.getTime()) / 60000);
}

function agendaAmbiguousOffset(date: Date, timezone: string): string {
  const offset = agendaOffsetMinutes(date, timezone);
  if (offset == null) return '';
  const day = 86400000;
  const candidates = [agendaOffsetMinutes(new Date(date.getTime() - day), timezone), agendaOffsetMinutes(new Date(date.getTime() + day), timezone)];
  const ambiguous = candidates.some((other) => other != null && other !== offset
    && agendaOffsetMinutes(new Date(date.getTime() + (offset - other) * 60000), timezone) === other);
  if (!ambiguous) return '';
  const absolute = Math.abs(offset);
  return ` UTC${offset < 0 ? '-' : '+'}${String(Math.floor(absolute / 60)).padStart(2, '0')}:${String(absolute % 60).padStart(2, '0')}`;
}

function formatAgendaClockTime(iso: string, timezone: string, includeOffset = true): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const options: Intl.DateTimeFormatOptions = {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: timezone || 'UTC',
  };
  try {
    return date.toLocaleTimeString(undefined, options) + (includeOffset ? agendaAmbiguousOffset(date, timezone) : '');
  } catch {
    return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }
}
