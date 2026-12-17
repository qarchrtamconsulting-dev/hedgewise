"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { fetchAll, getDb, money0, today } from "@/lib/db";
import {
  AClient, ALegRow, AMove, APlay, ASettle, AStart, AnalyticsInput, MonthRow, RANGES, RangeKey, Week,
  buildAnalytics, change, legBooks, monthLabel, monthShort, shortDay,
} from "@/lib/analytics";

// Every number on this page is worked out in lib/analytics.ts. This file only loads the rows and draws them.

const WEEK_H = 180;   // height of the weekly chart, in px
const MONTH_H = 132;  // height of the two monthly charts, in px
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

export default function AnalyticsPage() {
  const t = today();
  const [data, setData] = useState<AnalyticsInput | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [range, setRange] = useState<RangeKey>("30");
  const [selWeek, setSelWeek] = useState<string | null>(null);
  const [selMonth, setSelMonth] = useState<string | null>(null);
  const loadedAt = useRef(0);

  const load = useCallback(async () => {
    try {
      const db = await getDb();
      const [clients, plays, legRows, moves, settlements, starts] = await Promise.all([
        fetchAll<AClient>((a, b) => db.from("clients").select("id,name,status").order("name").range(a, b)),
        fetchAll<APlay>((a, b) => db.from("play_calc").select("id,client_id,promo,book,placed_on,profit,client_share,status").neq("status", "void").order("id").range(a, b)),
        // Plays saved without a book: their promo leg says which book it was.
        fetchAll<ALegRow>((a, b) => db.from("plays").select("id,legs(book,side,seq)").is("book", null).order("id").range(a, b)),
        fetchAll<AMove>((a, b) => db.from("capital_movements").select("client_id,date,type,amount").order("id").range(a, b)),
        fetchAll<ASettle>((a, b) => db.from("settlements").select("client_id,date,amount,notes").order("id").range(a, b)),
        fetchAll<AStart>((a, b) => db.from("client_summary").select("client_id,started_on").order("client_id").range(a, b)),
      ]);
      setData({ clients, plays, legBook: legBooks(legRows), moves, settlements, starts });
      setErr(null);
      loadedAt.current = Date.now();
    } catch (e: any) {
      setErr(e?.message || String(e));
    }
  }, []);

  useEffect(() => { load(); }, [load]);
  // Coming back to the page: reload if the numbers are more than a minute old.
  useEffect(() => {
    const onShow = () => { if (document.visibilityState === "visible" && Date.now() - loadedAt.current > 60_000) load(); };
    document.addEventListener("visibilitychange", onShow);
    return () => document.removeEventListener("visibilitychange", onShow);
  }, [load]);

  const a = useMemo(() => (data ? buildAnalytics(data, range, t) : null), [data, range, t]);

  if (!a) {
    return (
      <div className="hq">
        {err ? <div className="banner" style={{ color: "var(--neg)" }}>{err}</div> : <p className="hq-sub">Loading…</p>}
      </div>
    );
  }

  const { cur, prev } = a;
  const before = a.days ? `${a.days} days before` : "";
  const when = a.days ? `in the last ${a.days} days` : a.firstDate ? `since ${shortDay(a.firstDate)}` : "so far";
  const sharePct = Math.abs(cur.value) > 0.005 ? Math.round((cur.yours / cur.value) * 100) : null;
  const week = selWeek ? a.weeks.find(w => w.start === selWeek) || null : null;
  const month = selMonth ? a.months.find(m => m.month === selMonth) || null : null;
  const outAll = a.months.reduce((s, m) => s + m.out, 0);
  const backAll = a.months.reduce((s, m) => s + m.back, 0);

  return (
    <div className="hq">
      <header>
        <div className="hq-eyebrow">Analytics</div>
        <h1 className="hq-title">{cur.plays ? `${money0(cur.value)} created ${when}` : `Nothing settled ${when}`}</h1>
        <p className="hq-sub">
          {plural(cur.plays, "play")} across {plural(cur.clients, "client")}
          {prev ? <> · <Delta cur={cur.value} prev={prev.value} tail={`on the ${before}`} /></> : null}
        </p>
        <p className="an-note">Counts every client, active and archived. The two internal buckets, One-timers and QA personal, are left out.</p>
      </header>

      {err && <div className="banner" style={{ color: "var(--neg)" }}>{err}</div>}

      <div className="an-bar">
        <div className="hq-seg an-seg" role="group" aria-label="Time range">
          {RANGES.map(r => (
            <button key={r.key} type="button" className={range === r.key ? "on" : ""} aria-pressed={range === r.key}
              onClick={() => { setRange(r.key); setSelWeek(null); }}>{r.label}</button>
          ))}
        </div>
        <span className="an-note">Value created is the profit on settled plays, by the day the bet was placed.</span>
      </div>

      <section className="hq-tiles" aria-label="Totals for this range">
        <div className="hq-tile">
          <div className="hq-tile-label">Value created</div>
          <div className="hq-tile-value">{money0(cur.value)}</div>
          <div className="hq-tile-sub">{prev ? <Delta cur={cur.value} prev={prev.value} tail={`vs the ${before}`} /> : a.firstDate ? `Since ${shortDay(a.firstDate)}` : "All time"}</div>
        </div>
        <div className="hq-tile">
          <div className="hq-tile-label">Your share</div>
          <div className="hq-tile-value">{money0(cur.yours)}</div>
          <div className="hq-tile-sub">{sharePct != null ? `${sharePct}% of value created` : "No value in this range"}</div>
        </div>
        <div className="hq-tile">
          <div className="hq-tile-label">Plays settled</div>
          <div className="hq-tile-value">{cur.plays.toLocaleString("en-US")}</div>
          <div className="hq-tile-sub">{prev ? <Delta cur={cur.plays} prev={prev.plays} tail={`vs the ${before}`} /> : `Across ${plural(cur.clients, "client")}`}</div>
        </div>
        <div className="hq-tile">
          <div className="hq-tile-label">Value per play</div>
          <div className="hq-tile-value">{money0(cur.perPlay)}</div>
          <div className="hq-tile-sub">{prev ? <Delta cur={cur.perPlay} prev={prev.plays ? prev.perPlay : null} tail={`vs the ${before}`} /> : "Every settled play"}</div>
        </div>
      </section>

      <section className="hq-card an-card">
        <div className="an-card-head">
          <h3>Value created by week</h3>
          <span className="an-card-note">Weeks run Monday to Sunday</span>
        </div>
        {a.weeks.some(w => w.plays) ? (
          <>
            <div className="hq-readout" aria-live="polite">
              {week
                ? `${shortDay(week.start)} to ${shortDay(week.end)} · ${money0(week.value)} created · your share ${money0(week.yours)} · ${plural(week.plays, "play")}`
                : "Tap a week for its numbers"}
            </div>
            <WeekChart weeks={a.weeks} sel={selWeek} onSel={setSelWeek} />
            <div className="an-axis">
              <span>{shortDay(a.weeks[0].start)}</span>
              {a.weeks.length >= 9 && <span>{shortDay(a.weeks[Math.floor((a.weeks.length - 1) / 2)].start)}</span>}
              <span>{a.weeks.length > 1 ? "This week" : shortDay(a.weeks[0].end)}</span>
            </div>
            <div className="an-legend">
              <span><i className="hq-dot" style={{ background: "var(--accent)" }} />Your share</span>
              <span><i className="hq-dot" style={{ background: "var(--hq-lilac)" }} />Client share</span>
            </div>
          </>
        ) : <p className="an-empty">No settled plays with a date in this range.</p>}
        {a.undated.plays > 0 && (
          <p className="an-foot">
            {plural(a.undated.plays, "settled play")} worth {money0(a.undated.value)} {a.undated.plays === 1 ? "has" : "have"} no date in the sheet.
            {a.days ? " They only count in All time." : " They are in the totals above but not on this chart."}
          </p>
        )}
      </section>

      <div className="an-grid">
        <section className="hq-card an-card">
          <div className="an-card-head">
            <h3>By sportsbook</h3>
            <span className="an-card-note">{plural(a.books.length, "book")}</span>
          </div>
          {a.books.length
            ? <HBars rows={a.books.map(b => ({ key: b.book, name: b.book, value: b.value, right: plural(b.plays, "play") }))} />
            : <p className="an-empty">No settled plays in this range.</p>}
        </section>

        <section className="hq-card an-card">
          <div className="an-card-head">
            <h3>By promotion</h3>
            <span className="an-card-note">{a.promoCount > 8 ? `Top 8 of ${a.promoCount}` : plural(a.promoCount, "promotion")}</span>
          </div>
          {a.promos.length
            ? <HBars rows={a.promos.map(p => ({ key: p.promo, name: p.promo, value: p.value, right: `${plural(p.plays, "play")} · ${money0(p.avg)} each` }))} />
            : <p className="an-empty">No settled plays in this range.</p>}
          {a.cost && (
            <p className="an-foot">Biggest cost: {a.cost.promo}, {money0(a.cost.value)} over {plural(a.cost.plays, "play")}.</p>
          )}
        </section>
      </div>

      <section>
        <div className="hq-h">
          <h2>Top clients · by value created</h2>
          <span className="hq-h-note">{a.days ? `Last ${a.days} days` : "All time"}</span>
        </div>
        {a.topClients.length ? (
          <ol className="hq-list">
            {a.topClients.map((c, i) => (
              <li key={c.id} className="hq-row an-row">
                <span className="an-rank" aria-hidden="true">{i + 1}</span>
                <div className="hq-row-main">
                  <Link href={`/clients/${c.id}`} className="hq-name">{c.name}</Link>
                  <div className="hq-meta">{plural(c.plays, "play")} · your share {money0(c.yours)}</div>
                </div>
                <span className="an-amt">{money0(c.value)}</span>
              </li>
            ))}
          </ol>
        ) : <p className="hq-sub">No settled plays in this range.</p>}
      </section>

      <div className="an-grid">
        <section className="hq-card an-card">
          <div className="an-card-head">
            <h3>Money out and back by month</h3>
            <span className="an-card-note">Every month, whatever the range</span>
          </div>
          {a.months.length ? (
            <>
              <div className="hq-readout" aria-live="polite">
                {month
                  ? `${monthLabel(month.month)} · fronted ${money0(month.out)} · came back ${money0(month.back)}`
                  : `All months · fronted ${money0(outAll)} · came back ${money0(backAll)} · tap a month`}
              </div>
              <MonthChart months={a.months} sel={selMonth} onSel={setSelMonth} />
              <div className="an-legend">
                <span><i className="hq-dot" style={{ background: "var(--muted)" }} />Loans fronted</span>
                <span><i className="hq-dot" style={{ background: "var(--accent)" }} />Payments received</span>
              </div>
              <p className="an-foot">Loans sit in the month each client&apos;s loan is dated, payments in the month they were logged. Balance-clearing entries are not payments and are left out.</p>
            </>
          ) : <p className="an-empty">No loans or payments on record.</p>}
        </section>

        <section className="hq-card an-card">
          <div className="an-card-head">
            <h3>New clients by month</h3>
            <span className="an-card-note">By first FanDuel bet</span>
          </div>
          {a.newClients.length ? (
            <>
              <NewClientChart rows={a.newClients} />
              {a.noStart > 0 && <p className="an-foot">{plural(a.noStart, "client")} {a.noStart === 1 ? "has" : "have"} no dated FanDuel bet, so {a.noStart === 1 ? "is" : "are"} not on this chart.</p>}
            </>
          ) : <p className="an-empty">No client has a dated FanDuel bet yet.</p>}
        </section>
      </div>
    </div>
  );
}

// ── Change against the period before ──
function Delta({ cur, prev, tail }: { cur: number; prev: number | null | undefined; tail: string }) {
  const c = change(cur, prev);
  if (c.pct == null) return <span>Nothing to compare {tail.replace(/^(vs|on) /, "with ")}</span>;
  if (c.dir === "flat") return <span>Level {tail.replace(/^(vs|on) /, "with ")}</span>;
  return <span><span className={`an-delta ${c.dir}`}>{c.dir === "up" ? "Up" : "Down"} {Math.abs(c.pct).toLocaleString("en-US")}%</span> {tail}</span>;
}

// ── One stacked bar per week: your share at the bottom, the client's share on top ──
function WeekChart({ weeks, sel, onSel }: { weeks: Week[]; sel: string | null; onSel: (start: string) => void }) {
  const maxPos = Math.max(0, ...weeks.map(w => w.value));
  const maxNeg = Math.max(0, ...weeks.map(w => -w.value));
  const span = maxPos + maxNeg || 1;
  const posH = Math.round((WEEK_H * maxPos) / span);
  const negH = WEEK_H - posH;
  return (
    <div className="an-weeks" role="group" aria-label="Value created by week">
      {weeks.map(w => {
        const up = w.value > 0.005;
        const yours = up ? Math.min(Math.max(w.yours, 0), w.value) : 0;
        const client = up ? w.value - yours : 0;
        const barH = up ? Math.max(3, Math.round((w.value / maxPos) * posH)) : 0;
        const downH = w.value < -0.005 && maxNeg > 0 ? Math.max(3, Math.round((-w.value / maxNeg) * negH)) : 0;
        return (
          <button key={w.start} type="button" className={`an-week${sel === w.start ? " on" : ""}`} aria-pressed={sel === w.start}
            aria-label={`Week of ${shortDay(w.start)}: ${money0(w.value)} created, your share ${money0(w.yours)}, ${plural(w.plays, "play")}`}
            onClick={() => onSel(w.start)} onFocus={() => onSel(w.start)}>
            <span className="an-week-pos" style={{ height: posH }}>
              {up ? (
                <span className="an-stack" style={{ height: barH }}>
                  {client > 0.005 && <span className="an-seg-client" style={{ flex: `${client} 1 0` }} />}
                  {yours > 0.005 && <span className="an-seg-yours" style={{ flex: `${yours} 1 0` }} />}
                </span>
              ) : <span className="an-stack zero" style={{ height: 2 }} />}
            </span>
            {maxNeg > 0 && (
              <span className="an-week-neg" style={{ height: negH }}>
                {downH > 0 && <span className="an-seg-neg" style={{ height: downH }} />}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

// ── Name, numbers, and one bar underneath ──
function HBars({ rows }: { rows: { key: string; name: string; value: number; right: string }[] }) {
  const max = Math.max(1, ...rows.map(r => Math.abs(r.value)));
  return (
    <ul className="an-hbars">
      {rows.map(r => (
        <li key={r.key}>
          <div className="an-hbar-top">
            <span className="an-hbar-name">{r.name}</span>
            <span className="an-hbar-val"><b>{money0(r.value)}</b> · {r.right}</span>
          </div>
          <span className="an-track" role="img" aria-label={`${r.name}: ${money0(r.value)}, ${r.right}`}>
            <span className={`an-fill${r.value < 0 ? " neg" : ""}`} style={{ width: `${Math.abs(r.value) > 0.005 ? Math.max(1.5, (Math.abs(r.value) / max) * 100) : 0}%` }} />
          </span>
        </li>
      ))}
    </ul>
  );
}

// ── Two bars per month: loans fronted, payments received ──
function MonthChart({ months, sel, onSel }: { months: MonthRow[]; sel: string | null; onSel: (month: string) => void }) {
  const max = Math.max(1, ...months.map(m => Math.max(m.out, m.back)));
  const px = (v: number) => (v > 0.005 ? Math.max(3, Math.round((v / max) * MONTH_H)) : 0);
  return (
    <div className="an-months" role="group" aria-label="Money out and back by month">
      {months.map(m => (
        <button key={m.month} type="button" className={`an-month${sel === m.month ? " on" : ""}`} aria-pressed={sel === m.month}
          aria-label={`${monthLabel(m.month)}: fronted ${money0(m.out)}, came back ${money0(m.back)}`}
          onClick={() => onSel(m.month)} onFocus={() => onSel(m.month)}>
          <span className="an-month-bars" style={{ height: MONTH_H }}>
            <span className="an-bar-out" style={{ height: px(m.out) }} />
            <span className="an-bar-back" style={{ height: px(m.back) }} />
          </span>
          <span className="an-month-label">{monthShort(m.month)}</span>
        </button>
      ))}
    </div>
  );
}

// ── Clients by the month of their first FanDuel bet ──
function NewClientChart({ rows }: { rows: { month: string; n: number }[] }) {
  const max = Math.max(1, ...rows.map(r => r.n));
  return (
    <div className="an-cols" role="img" aria-label={`New clients by month: ${rows.map(r => `${monthLabel(r.month)} ${r.n}`).join(", ")}`}>
      {rows.map(r => (
        <div key={r.month} className="an-col">
          <span className="an-col-n">{r.n}</span>
          <span className="an-col-bar" style={{ height: r.n ? Math.max(3, Math.round((r.n / max) * (MONTH_H - 22))) : 0 }} />
          <span className="an-col-label">{monthShort(r.month)}</span>
        </div>
      ))}
    </div>
  );
}
