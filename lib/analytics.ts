// Analytics: every number on the Analytics page is worked out here.
// Plain functions with no imports, so the maths can be run and checked on its own.
//
// Value created = the profit on settled plays, from the play_calc view (the same column Home's
// "Value created · 30 days" tile adds up). Your share = that profit minus the client's share.
// A play belongs to the day it was placed. Plays the sheet gave no date for count in All time only.

// ── Rows, as they come from the database ──
export interface APlay {
  id: string; client_id: string; promo: string | null; book: string | null; placed_on: string | null;
  profit: number | string | null; client_share: number | string | null; status: string;
}
export interface AClient { id: string; name: string; status?: string | null }
export interface AMove { client_id: string; date: string | null; type: string; amount: number | string | null }
export interface ASettle { client_id: string; date: string | null; amount: number | string | null; notes?: string | null }
export interface AStart { client_id: string; started_on: string | null }
export interface ALegRow { id: string; legs?: { book: string | null; side: string; seq: number | null }[] | null }

export interface AnalyticsInput {
  clients: AClient[];
  plays: APlay[];
  /** play id → the book of its promo leg, for plays saved without a book */
  legBook: Record<string, string>;
  moves: AMove[];
  settlements: ASettle[];
  starts: AStart[];
}

export type RangeKey = "30" | "90" | "all";
export const RANGES: { key: RangeKey; label: string; days: number | null }[] = [
  { key: "30", label: "30 days", days: 30 },
  { key: "90", label: "90 days", days: 90 },
  { key: "all", label: "All time", days: null },
];

// ── What the page gets back ──
export interface Totals { value: number; yours: number; share: number; plays: number; clients: number; perPlay: number }
export interface Week { start: string; end: string; value: number; yours: number; client: number; plays: number }
export interface BookRow { book: string; value: number; plays: number }
export interface PromoRow { promo: string; value: number; plays: number; avg: number }
export interface MonthRow { month: string; out: number; back: number }
export interface ClientRow { id: string; name: string; plays: number; value: number; yours: number }
export interface Analytics {
  range: RangeKey;
  days: number | null;
  from: string | null;
  cur: Totals;
  prev: Totals | null;
  /** settled plays with no date: in All time, in no dated range */
  undated: { plays: number; value: number };
  firstDate: string | null;
  weeks: Week[];
  books: BookRow[];
  promos: PromoRow[];
  promoCount: number;
  /** the promotion that cost the most, if any lost money in the range */
  cost: PromoRow | null;
  topClients: ClientRow[];
  /** every month on record, whatever the range */
  months: MonthRow[];
  newClients: { month: string; n: number }[];
  noStart: number;
}

// ── Small helpers ──
const num = (x: unknown) => Number(x) || 0;
const pad = (n: number) => String(n).padStart(2, "0");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const parts = (iso: string) => iso.slice(0, 10).split("-").map(Number);
const toIso = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

export const addDays = (iso: string, n: number) => { const [y, m, d] = parts(iso); return toIso(new Date(Date.UTC(y, m - 1, d + n))); };
/** The Monday of the week a day falls in. */
export const weekStart = (iso: string) => { const [y, m, d] = parts(iso); const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); return addDays(iso, -((dow + 6) % 7)); };
/** "2026-11-16" → "Nov 16" */
export const shortDay = (iso: string) => { const [, m, d] = parts(iso); return `${MONTHS[m - 1]} ${d}`; };
/** "2026-11" → "Nov 2026" */
export const monthLabel = (ym: string) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
/** "2026-11" → "Nov" */
export const monthShort = (ym: string) => MONTHS[Number(ym.slice(5, 7)) - 1];
const monthOf = (iso: string) => iso.slice(0, 7);
const nextMonth = (ym: string) => { const y = Number(ym.slice(0, 4)), m = Number(ym.slice(5, 7)); return m === 12 ? `${y + 1}-01` : `${y}-${pad(m + 1)}`; };
const monthSpan = (from: string, to: string) => { const out: string[] = []; for (let m = from; m <= to && out.length < 240; m = nextMonth(m)) out.push(m); return out; };

/** Internal buckets that are not real clients. One-timers double-counts plays tracked under real names. */
export const INTERNAL_NAMES = ["one-timers", "qa personal"];
const norm = (s: string | null | undefined) => (s || "").trim().toLowerCase().replace(/\s+/g, " ");
export const internalIds = (clients: AClient[]) => new Set(clients.filter(c => INTERNAL_NAMES.includes(norm(c.name))).map(c => c.id));

/** Balance-clearing entries are bookkeeping, not money that came in. */
export const isClearing = (s: ASettle) => /^balance cleared/i.test((s.notes || "").trim());

const OUT_TYPES = ["sent_to_client", "self_hedge_stake", "opening_balance"];
const BACK_TYPES = ["received_from_client", "self_hedge_return"];

const BOOK_LABEL: Record<string, string> = { "thescore bet": "theScore", "thescore": "theScore", "bet 365": "bet365", "bet365": "bet365" };
export const NO_BOOK = "Not tagged";
export const bookLabel = (raw: string | null | undefined) => { const s = (raw || "").trim(); return s ? BOOK_LABEL[s.toLowerCase()] || s : NO_BOOK; };

/** For plays saved without a book: take the book of the promo leg (first by order), else any leg that has one. */
export function legBooks(rows: ALegRow[]): Record<string, string> {
  const out: Record<string, string> = {};
  rows.forEach(r => {
    const legs = (r.legs || []).filter(l => (l.book || "").trim()).sort((a, b) => num(a.seq) - num(b.seq));
    const pick = legs.find(l => l.side === "promo") || legs[0];
    if (pick && pick.book) out[r.id] = pick.book.trim();
  });
  return out;
}

export function totals(plays: APlay[]): Totals {
  let value = 0, share = 0;
  const who = new Set<string>();
  plays.forEach(p => { value += num(p.profit); share += num(p.client_share); who.add(p.client_id); });
  return { value, share, yours: value - share, plays: plays.length, clients: who.size, perPlay: plays.length ? value / plays.length : 0 };
}

/** Change against the period before. pct is null when there is nothing to compare with. */
export function change(cur: number, prev: number | null | undefined): { pct: number | null; dir: "up" | "down" | "flat" } {
  if (prev == null || Math.abs(prev) < 0.005) return { pct: null, dir: "flat" };
  const pct = Math.round(((cur - prev) / Math.abs(prev)) * 100);
  return { pct, dir: pct > 0 ? "up" : pct < 0 ? "down" : "flat" };
}

export function buildAnalytics(input: AnalyticsInput, range: RangeKey, today: string): Analytics {
  const skip = internalIds(input.clients);
  const nameOf = new Map(input.clients.map(c => [c.id, c.name]));
  const days = RANGES.find(r => r.key === range)?.days ?? null;
  const from = days == null ? null : addDays(today, -(days - 1));

  const settled = input.plays.filter(p => p.status === "settled" && !skip.has(p.client_id));
  const dated = settled.filter(p => !!p.placed_on);
  const undatedPlays = settled.filter(p => !p.placed_on);
  // Same rule as Home's 30-day tile: placed on or after the first day of the range.
  const cur = from == null ? settled : dated.filter(p => p.placed_on! >= from);
  const prevFrom = from && days ? addDays(from, -days) : null;
  const prev = from && prevFrom ? dated.filter(p => p.placed_on! >= prevFrom && p.placed_on! < from) : null;
  const firstDate = dated.reduce<string | null>((m, p) => (!m || p.placed_on! < m ? p.placed_on! : m), null);

  // ── Weeks (Monday to Sunday) ──
  const curDated = cur.filter(p => !!p.placed_on);
  const weeks: Week[] = [];
  const startAt = from || curDated.reduce<string | null>((m, p) => (!m || p.placed_on! < m ? p.placed_on! : m), null);
  if (startAt) {
    const lastDay = curDated.reduce<string>((m, p) => (p.placed_on! > m ? p.placed_on! : m), today);
    const byWeek = new Map<string, Week>();
    for (let w = weekStart(startAt); w <= weekStart(lastDay) && weeks.length < 520; w = addDays(w, 7)) {
      const row: Week = { start: w, end: addDays(w, 6), value: 0, yours: 0, client: 0, plays: 0 };
      weeks.push(row); byWeek.set(w, row);
    }
    curDated.forEach(p => {
      const row = byWeek.get(weekStart(p.placed_on!));
      if (!row) return;
      row.value += num(p.profit); row.client += num(p.client_share); row.plays += 1;
    });
    weeks.forEach(w => { w.yours = w.value - w.client; });
  }

  // ── By sportsbook ──
  const bookMap = new Map<string, BookRow>();
  cur.forEach(p => {
    const book = bookLabel((p.book || "").trim() || input.legBook[p.id]);
    const row = bookMap.get(book) || { book, value: 0, plays: 0 };
    row.value += num(p.profit); row.plays += 1;
    bookMap.set(book, row);
  });
  const books = Array.from(bookMap.values()).sort((a, b) => b.value - a.value || a.book.localeCompare(b.book));

  // ── By promotion ──
  const promoMap = new Map<string, PromoRow>();
  cur.forEach(p => {
    const promo = norm(p.promo) || "(no promotion name)";
    const row = promoMap.get(promo) || { promo, value: 0, plays: 0, avg: 0 };
    row.value += num(p.profit); row.plays += 1;
    promoMap.set(promo, row);
  });
  const allPromos = Array.from(promoMap.values()).map(r => ({ ...r, avg: r.plays ? r.value / r.plays : 0 }))
    .sort((a, b) => b.value - a.value || a.promo.localeCompare(b.promo));
  const worst = allPromos.length ? allPromos[allPromos.length - 1] : null;

  // ── Top clients ──
  const clientMap = new Map<string, ClientRow>();
  cur.forEach(p => {
    const row = clientMap.get(p.client_id) || { id: p.client_id, name: nameOf.get(p.client_id) || "Unknown client", plays: 0, value: 0, yours: 0 };
    row.plays += 1; row.value += num(p.profit); row.yours += num(p.profit) - num(p.client_share);
    clientMap.set(p.client_id, row);
  });
  const topClients = Array.from(clientMap.values()).sort((a, b) => b.value - a.value || a.name.localeCompare(b.name)).slice(0, 10);

  // ── Money out and back, every month on record ──
  const thisMonth = monthOf(today);
  const moneyMap = new Map<string, MonthRow>();
  const bump = (date: string | null, key: "out" | "back", amt: number) => {
    if (!date) return;
    const m = monthOf(date);
    const row = moneyMap.get(m) || { month: m, out: 0, back: 0 };
    row[key] += amt;
    moneyMap.set(m, row);
  };
  input.moves.forEach(mv => {
    if (skip.has(mv.client_id)) return;
    if (OUT_TYPES.includes(mv.type)) bump(mv.date, "out", num(mv.amount));
    else if (BACK_TYPES.includes(mv.type)) bump(mv.date, "back", num(mv.amount));
  });
  input.settlements.forEach(s => {
    if (skip.has(s.client_id) || isClearing(s)) return;
    bump(s.date, "back", num(s.amount));
  });
  const moneyKeys = Array.from(moneyMap.keys()).sort();
  const months = moneyKeys.length
    ? monthSpan(moneyKeys[0], moneyKeys[moneyKeys.length - 1] > thisMonth ? moneyKeys[moneyKeys.length - 1] : thisMonth)
        .map(m => moneyMap.get(m) || { month: m, out: 0, back: 0 })
    : [];

  // ── New clients by the month of their first FanDuel bet ──
  const startMap = new Map<string, number>();
  let noStart = 0;
  const startOf = new Map(input.starts.map(s => [s.client_id, s.started_on]));
  input.clients.forEach(c => {
    if (skip.has(c.id)) return;
    const on = startOf.get(c.id);
    if (!on) { noStart += 1; return; }
    startMap.set(monthOf(on), (startMap.get(monthOf(on)) || 0) + 1);
  });
  const startKeys = Array.from(startMap.keys()).sort();
  const newClients = startKeys.length
    ? monthSpan(startKeys[0], startKeys[startKeys.length - 1] > thisMonth ? startKeys[startKeys.length - 1] : thisMonth)
        .map(m => ({ month: m, n: startMap.get(m) || 0 }))
    : [];

  return {
    range, days, from,
    cur: totals(cur), prev: prev ? totals(prev) : null,
    undated: { plays: undatedPlays.length, value: undatedPlays.reduce((s, p) => s + num(p.profit), 0) },
    firstDate, weeks, books,
    promos: allPromos.slice(0, 8), promoCount: allPromos.length,
    cost: worst && worst.value < -0.005 ? worst : null,
    topClients, months, newClients, noStart,
  };
}
