"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Client, ClientSummary, fetchAll, getDb, money0, today } from "@/lib/db";
import {
  ClientState, GROUPS, PLAYED_BOOKS, RawPlay, Step, StepId, TEMPLATES, addDays, blanksIn, clientState,
  fillText, libraryFor, nextWindow, shortDay, weekdayName,
} from "@/lib/command";

// ── Shapes ──
interface Mark { client_id: string; kind: string; due_on: string; status: string; created_at: string }
interface SyncRun { at: string; ok: boolean; applied: boolean; message: string | null; summary: { news?: { client: string; promo: string | null; what: string }[] } | null }
interface PlayRow extends RawPlay { id: string; client_id: string }
interface CalcRow { id: string; client_id: string; promo: string | null; placed_on: string | null; profit: number | null; client_share: number | null; status: string }

/** due = text it now · waiting = texted, nothing logged yet · later = belongs to a coming day · todo = no saved text (Day 1 bet) */
type Phase = "due" | "waiting" | "later" | "todo";
interface StepView extends Step { phase: Phase; texted: Mark | null }
/** steps = everything the client is at (groups use this) · chips = what shows on their row */
interface Row { c: Client; s: ClientState; owes: number; steps: StepView[]; chips: StepView[] }

// A step texted in the last few days counts as waiting on the client; after that it comes back as due.
const WAIT_DAYS = 3;
const kindOf = (id: StepId) => `hq_${id}`;
const num = (x: any) => Number(x) || 0;
const firstName = (name: string) => name.trim().split(/\s+/)[0];
const smsHref = (phone: string | null | undefined, body: string) => {
  let digits = (phone || "").replace(/[^\d+]/g, "");
  if (/^\d{10}$/.test(digits)) digits = `+1${digits}`;
  return `sms:${digits}?&body=${encodeURIComponent(body)}`;
};
const localDay = (iso: string) => { const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const textedLabel = (m: Mark, t: string) => {
  const d = localDay(m.created_at);
  return d === t ? `Texted ${new Date(m.created_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}` : `Texted ${shortDay(d).slice(0, 3)}`;
};
const longDate = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
};
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Messages can't be opened with a picture attached, so the picture is copied here and pasted into the text. */
async function copyPicture(src: string): Promise<boolean> {
  try {
    const png = (async () => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      c.getContext("2d")!.drawImage(img, 0, 0);
      return await new Promise<Blob>((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error("no picture"))), "image/png"));
    })();
    // Safari needs the write to start inside the tap, so the picture is handed over as a promise.
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png } as any)]);
    return true;
  } catch { return false; }
}

const Check = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
);
const Dots = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg>
);
const Close = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
);

export default function Home() {
  const t = today();
  const win = nextWindow(t);
  const [clients, setClients] = useState<Client[]>([]);
  const [names, setNames] = useState<Map<string, string>>(new Map());
  const [sums, setSums] = useState<ClientSummary[]>([]);
  const [plays, setPlays] = useState<PlayRow[]>([]);
  const [marks, setMarks] = useState<Mark[]>([]);
  const [calc, setCalc] = useState<CalcRow[]>([]);
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [ready, setReady] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // The live link from the Google Sheet: the latest pushes it made, newest first (empty until the script is installed).
  const [syncRuns, setSyncRuns] = useState<SyncRun[]>([]);
  const [show, setShow] = useState<"today" | "open" | "all" | null>(null);
  const [openGroup, setOpenGroup] = useState<StepId | null>(null);
  const [openClient, setOpenClient] = useState<string | null>(null);
  const [selDay, setSelDay] = useState<string | null>(null);
  const loadedAt = useRef(0);

  const load = useCallback(async () => {
    try {
      const db = await getDb();
      const all = await fetchAll<Client>((a, b) => db.from("clients").select("id,name,phone,email,state,split,status,referred_by,notes,approved_books").order("name").range(a, b));
      const active = all.filter(c => c.status === "active");
      const ids = active.map(c => c.id);
      const [su, ps, ms, tp, pc] = await Promise.all([
        fetchAll<ClientSummary>((a, b) => db.from("client_summary").select("*").order("client_id").range(a, b)),
        ids.length
          ? fetchAll<PlayRow>((a, b) => db.from("plays").select("id,client_id,status,promo,book,placed_on,legs(book,side,event_time)").in("client_id", ids).neq("status", "void").order("id").range(a, b))
          : Promise.resolve([] as PlayRow[]),
        fetchAll<Mark>((a, b) => db.from("task_marks").select("client_id,kind,due_on,status,created_at").like("kind", "hq_%").gte("due_on", addDays(t, -14)).order("created_at").range(a, b)),
        db.from("app_settings").select("key,value").like("key", "hq_tpl_%"),
        fetchAll<CalcRow>((a, b) => db.from("play_calc").select("id,client_id,promo,placed_on,profit,client_share,status").gte("placed_on", addDays(t, -29)).neq("status", "void").order("placed_on", { ascending: false }).order("id").range(a, b)),
      ]);
      const ov: Record<string, string> = {};
      ((tp as any).data || []).forEach((r: { key: string; value: string }) => { ov[r.key.replace(/^hq_tpl_/, "")] = r.value; });
      setClients(active); setNames(new Map(all.map(c => [c.id, c.name]))); setSums(su); setPlays(ps); setMarks(ms); setCalc(pc); setOverrides(ov);
      setErr(null); setReady(true);
      loadedAt.current = Date.now();
      // Never let the sheet-link status break the page: a missing table just means it is not connected yet.
      try {
        const { data } = await db.from("sheet_sync_runs").select("at,ok,applied,message,summary").order("at", { ascending: false }).limit(12);
        setSyncRuns((data as SyncRun[]) || []);
      } catch { setSyncRuns([]); }
    } catch (e: any) {
      setErr(e?.message || String(e)); setReady(true);
    }
  }, [t]);

  useEffect(() => { load(); }, [load]);
  // Coming back from Messages: refresh if the numbers are more than a minute old.
  useEffect(() => {
    const onShow = () => { if (document.visibilityState === "visible" && Date.now() - loadedAt.current > 60_000) load(); };
    document.addEventListener("visibilitychange", onShow);
    // While the page is open and in front, pull fresh numbers every minute so what the sheet pushed shows up by itself.
    const tick = window.setInterval(() => { if (document.visibilityState === "visible" && Date.now() - loadedAt.current > 55_000) load(); }, 60_000);
    return () => { document.removeEventListener("visibilitychange", onShow); window.clearInterval(tick); };
  }, [load]);

  const textOf = useCallback((templateId: string) => overrides[templateId] ?? TEMPLATES[templateId]?.text ?? "", [overrides]);

  const rows: Row[] = useMemo(() => {
    const byClient = new Map<string, PlayRow[]>();
    plays.forEach(p => { const a = byClient.get(p.client_id) || []; a.push(p); byClient.set(p.client_id, a); });
    const sumBy = new Map(sums.map(s => [s.client_id, s]));
    const floor = addDays(t, -WAIT_DAYS);
    const out = clients.map(c => {
      const s = clientState(byClient.get(c.id) || [], t);
      const sm = sumBy.get(c.id);
      const owes = num(sm?.loan_outstanding) + num(sm?.your_share) - num(sm?.received);
      const steps: StepView[] = s.steps.map(st => {
        const kind = kindOf(st.id);
        const mine = marks.filter(m => m.client_id === c.id && m.kind === kind && (st.on ? m.due_on === st.on : m.due_on >= floor));
        const texted = mine.length ? mine[mine.length - 1] : null;
        const phase: Phase = !st.templateId ? "todo" : texted ? "waiting" : st.upcoming ? "later" : "due";
        return { ...st, phase, texted };
      });
      // Today's time-sensitive steps lead, then what's open, then what's coming, then what's already out.
      const rank = (x: StepView) => (x.phase === "due" ? (x.timed ? 0 : 1) : x.phase === "todo" ? 1 : x.phase === "later" ? 2 : 3);
      steps.sort((a, b) => rank(a) - rank(b));
      // The promotion day runs in order: promo check, then withdraw, then deposit. Each shows on the row once the one before is out.
      const out = (id: StepId) => steps.some(x => x.id === id && x.phase === "waiting");
      const chips = steps.filter(x => (x.id === "fd_promo" ? out("fd_window") : x.id === "fd_deposit" ? out("fd_promo") : true));
      return { c, s, owes, steps, chips };
    });
    // Oldest client first, the way the morning list is written out.
    out.sort((a, b) => (a.s.start || "9999").localeCompare(b.s.start || "9999") || a.c.name.localeCompare(b.c.name));
    return out;
  }, [clients, plays, sums, marks, t]);

  // Today = something that loses value if it waits. Open = anything not done yet (signups, wrap-ups, Day 1 bets).
  const dueToday = rows.filter(r => r.chips.some(s => s.timed && s.phase === "due"));
  const open = rows.filter(r => r.chips.some(s => s.phase === "due" || s.phase === "todo"));
  const view = show ?? (dueToday.length ? "today" : "open");
  const shown = view === "today" ? dueToday : view === "open" ? open : rows;

  const groups = useMemo(() => GROUPS.map(g => {
    const members = rows.filter(r => r.steps.some(s => s.id === g.id)).map(r => ({ r, st: r.steps.find(s => s.id === g.id)! }));
    const order: Record<Phase, number> = { due: 0, later: 1, todo: 2, waiting: 3 };
    members.sort((a, b) => order[a.st.phase] - order[b.st.phase]);
    return { ...g, members, due: members.filter(m => m.st.phase === "due").length, later: members.filter(m => m.st.phase === "later").length, texted: members.filter(m => m.st.phase === "waiting").length };
  }).filter(g => g.members.length).sort((a, b) => Number(!!b.timed && b.due > 0) - Number(!!a.timed && a.due > 0) || Number(!!b.pick) - Number(!!a.pick) || Number(b.due > 0) - Number(a.due > 0)), [rows]);

  const mark = useCallback(async (clientId: string, st: Step) => {
    const m: Mark = { client_id: clientId, kind: kindOf(st.id), due_on: st.on || t, status: "texted", created_at: new Date().toISOString() };
    setMarks(prev => [...prev.filter(x => !(x.client_id === m.client_id && x.kind === m.kind && x.due_on === m.due_on)), m]);
    try {
      const db = await getDb();
      const { error } = await db.from("task_marks").upsert(m, { onConflict: "client_id,kind,due_on" });
      if (error) setErr(`Couldn't save that as texted: ${error.message}`);
    } catch (e: any) { setErr(e?.message || String(e)); }
  }, [t]);

  const unmark = useCallback(async (clientId: string, st: Step) => {
    const kind = kindOf(st.id);
    const floor = addDays(t, -WAIT_DAYS);
    setMarks(prev => prev.filter(m => !(m.client_id === clientId && m.kind === kind && (st.on ? m.due_on === st.on : m.due_on >= floor))));
    try {
      const db = await getDb();
      const q = db.from("task_marks").delete().eq("client_id", clientId).eq("kind", kind);
      const { error } = await (st.on ? q.eq("due_on", st.on) : q.gte("due_on", floor));
      if (error) setErr(`Couldn't undo that: ${error.message}`);
    } catch (e: any) { setErr(e?.message || String(e)); }
  }, [t]);

  const saveText = useCallback(async (templateId: string, value: string | null) => {
    setOverrides(prev => { const n = { ...prev }; if (value == null) delete n[templateId]; else n[templateId] = value; return n; });
    try {
      const db = await getDb();
      const key = `hq_tpl_${templateId}`;
      const { error } = value == null
        ? await db.from("app_settings").delete().eq("key", key)
        : await db.from("app_settings").upsert({ key, value }, { onConflict: "key" });
      if (error) setErr(`Couldn't save the wording: ${error.message}`);
    } catch (e: any) { setErr(e?.message || String(e)); }
  }, []);

  // ── Numbers ──
  const stats = useMemo(() => {
    const settled = calc.filter(p => p.status === "settled");
    const value = settled.reduce((s, p) => s + num(p.profit), 0);
    const yours = settled.reduce((s, p) => s + num(p.profit) - num(p.client_share), 0);
    const owing = rows.filter(r => r.owes > 0.5);
    const days = Array.from({ length: 30 }, (_, i) => addDays(t, i - 29)).map(date => {
      const ps = settled.filter(p => p.placed_on === date);
      return { date, value: ps.reduce((s, p) => s + num(p.profit), 0), plays: ps.length };
    });
    const started = rows.filter(r => r.s.played.FanDuel && r.s.day != null);
    const stages = [
      { label: "No FanDuel bet yet", n: rows.length - started.length, color: "var(--muted)" },
      { label: "Days 1 to 7", n: started.filter(r => r.s.day! <= 7).length, color: "var(--hq-lilac)" },
      { label: "Days 8 to 30", n: started.filter(r => r.s.day! >= 8 && r.s.day! <= 30).length, color: "var(--accent)" },
      { label: "Day 31 and up", n: started.filter(r => r.s.day! > 30).length, color: "var(--warn)" },
    ];
    const coverage = PLAYED_BOOKS.map(b => ({ book: b === "theScore Bet" ? "theScore" : b, n: rows.filter(r => r.s.played[b]).length }));
    const lastPlay = calc.reduce<string | null>((m, p) => (p.placed_on && (!m || p.placed_on > m) ? p.placed_on : m), null);
    return {
      value, yours, playsN: settled.length, owed: owing.reduce((s, r) => s + r.owes, 0), owingN: owing.length,
      days, max: Math.max(1, ...days.map(d => d.value)), stages, coverage, lastPlay,
      inWindow: rows.filter(r => r.s.windowOn).length, closing: rows.filter(r => r.s.alerts.some(a => a.includes("closes"))).length,
      latest: calc.slice(0, 8),
    };
  }, [calc, rows, t]);

  const group = openGroup ? groups.find(g => g.id === openGroup) || null : null;
  const libRow = openClient ? rows.find(r => r.c.id === openClient) || null : null;
  const sel = selDay ? stats.days.find(d => d.date === selDay) || null : null;
  const winWord = win === t ? "today" : win === addDays(t, 1) ? "tomorrow" : weekdayName(win);

  if (!ready) return <div className="hq"><p className="hq-sub">Loading…</p></div>;

  // The hero: how far through today's texts he is, and one button that starts the next batch.
  const dueTexts = rows.reduce((s, r) => s + r.chips.filter(x => x.timed && x.phase === "due").length, 0);
  const sentToday = marks.filter(m => new Date(m.created_at).toLocaleDateString("en-CA") === t).length;
  const ringTotal = sentToday + dueTexts;
  const ringC = 2 * Math.PI * 52;
  const startGroup = groups.find(g => g.due && g.timed && !g.pick) || groups.find(g => g.due && !g.pick) || null;

  // Sheet link: live when it has pushed within the last 75 minutes (it checks every minute and pushes on a change, or hourly).
  const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const lastRun = syncRuns[0] || null;
  const lastNews = syncRuns.find(r => r.ok && r.applied && (r.summary?.news?.length || 0) > 0) || null;
  const syncAge = lastRun ? (Date.now() - new Date(lastRun.at).getTime()) / 60000 : null;
  const sync = !lastRun ? { tone: "off", text: "Sheet not connected yet" }
    : !lastRun.ok ? { tone: "warn", text: `Sheet push refused at ${clock(lastRun.at)}: ${lastRun.message || "see the sync log"}` }
    : !lastRun.applied ? { tone: "warn", text: `Sheet link in test mode · last check ${clock(lastRun.at)}` }
    : syncAge != null && syncAge > 75 ? { tone: "warn", text: `Sheet link quiet since ${clock(lastRun.at)}` }
    : { tone: "live", text: `Sheet live · checked ${clock(lastRun.at)}` };

  return (
    <div className="hq">
      <header className="hq-hero">
        <div className="hq-hero-main">
          <div className="hq-eyebrow">{longDate(t)}<span className={`hq-sync ${sync.tone}`}><i aria-hidden="true" />{sync.text}</span></div>
          <h1 className="hq-title">
            {dueToday.length ? `${plural(dueToday.length, "client")} need${dueToday.length === 1 ? "s" : ""} you today` : open.length ? "Nothing urgent today" : "You're caught up"}
          </h1>
          <p className="hq-sub">
            {rows.length} active{open.length - dueToday.length > 0 ? ` · ${open.length - dueToday.length} more with something open` : ""}{stats.lastPlay ? ` · bets logged through ${shortDay(stats.lastPlay)}` : ""}
            {stats.closing ? <span className="hq-alert"> · {stats.closing} FanDuel {stats.closing === 1 ? "window closes" : "windows close"} within 24h</span> : null}
          </p>
          {lastNews && (
            <p className="hq-justin">
              Just in from the sheet, {clock(lastNews.at)}: {(lastNews.summary?.news || []).slice(0, 4).map(n => `${n.client} ${n.promo || "play"} ${n.what === "new" ? "logged" : "settled"}`).join(" · ")}
              {(lastNews.summary?.news || []).length > 4 ? ` · +${(lastNews.summary?.news || []).length - 4} more` : ""}
            </p>
          )}
          {startGroup && (
            <button type="button" className="hq-start" onClick={() => setOpenGroup(startGroup.id)}>
              <span>{startGroup.timed ? "Start" : "Next"}: {startGroup.title}</span>
              <span className="hq-start-n">{startGroup.due}</span>
            </button>
          )}
        </div>
        <div className="hq-ring" role="img" aria-label={`${sentToday} of ${ringTotal} texts sent today`}>
          <svg viewBox="0 0 120 120" width="120" height="120" aria-hidden="true">
            <circle cx="60" cy="60" r="52" className="hq-ring-track" />
            <circle cx="60" cy="60" r="52" className="hq-ring-fill" strokeDasharray={ringC} strokeDashoffset={ringTotal ? ringC * (1 - sentToday / ringTotal) : ringC} transform="rotate(-90 60 60)" />
          </svg>
          <div className="hq-ring-in"><b>{sentToday}</b><span>of {ringTotal} sent today</span></div>
        </div>
      </header>

      {err && <div className="banner" style={{ color: "var(--neg)" }}>{err}</div>}

      <section className="hq-tiles" aria-label="Today at a glance">
        <div className="hq-tile">
          <div className="hq-tile-label">Texts due today</div>
          <div className="hq-tile-value">{rows.reduce((s, r) => s + r.chips.filter(x => x.timed && x.phase === "due").length, 0)}</div>
          <div className="hq-tile-sub">{rows.reduce((s, r) => s + r.chips.filter(x => !x.timed && x.phase === "due").length, 0)} more open · {rows.reduce((s, r) => s + r.chips.filter(x => x.phase === "waiting").length, 0)} out, waiting</div>
        </div>
        <div className="hq-tile">
          <div className="hq-tile-label">FanDuel window</div>
          <div className="hq-tile-value">{stats.inWindow}</div>
          <div className="hq-tile-sub">{stats.inWindow === 1 ? "client" : "clients"} for {winWord}</div>
        </div>
        <div className="hq-tile">
          <div className="hq-tile-label">Value created · 30 days</div>
          <div className="hq-tile-value">{money0(stats.value)}</div>
          <div className="hq-tile-sub">Your share {money0(stats.yours)} · {plural(stats.playsN, "play")}</div>
        </div>
        <div className="hq-tile">
          <div className="hq-tile-label">Owed to you</div>
          <div className="hq-tile-value">{money0(stats.owed)}</div>
          <div className="hq-tile-sub">Across {plural(stats.owingN, "active client")}</div>
        </div>
      </section>

      <section>
        <div className="hq-h"><h2>Text a group</h2><span className="hq-h-note">Opens Messages with the text filled in</span></div>
        {groups.length ? (
          <div className="hq-groups">
            {groups.map(g => (
              <button key={g.id} type="button" className={`hq-group${g.due && g.timed ? " due" : ""}`} onClick={() => setOpenGroup(g.id)}>
                <span className="hq-group-n">{g.due || g.members.length}</span>
                <span className="hq-group-t">{g.title}</span>
                <span className="hq-group-s">
                  {g.pick ? "Text the ones who have one" : g.due ? (g.timed ? `${g.due} to text today` : `${g.due} open`) : g.later ? `Goes out ${(g.id === "fd_zero" ? weekdayName(addDays(win, -1)) : weekdayName(win))}` : "All texted"}
                  {g.texted && (g.due || g.later) ? ` · ${g.texted} texted` : ""}
                </span>
              </button>
            ))}
          </div>
        ) : <p className="hq-sub">No group texts are due right now.</p>}
      </section>

      <section>
        <div className="hq-h">
          <h2>Next up · oldest client first</h2>
          <div className="hq-seg" role="group" aria-label="Which clients to show">
            <button type="button" className={view === "today" ? "on" : ""} aria-pressed={view === "today"} onClick={() => setShow("today")}>Today · {dueToday.length}</button>
            <button type="button" className={view === "open" ? "on" : ""} aria-pressed={view === "open"} onClick={() => setShow("open")}>Open · {open.length}</button>
            <button type="button" className={view === "all" ? "on" : ""} aria-pressed={view === "all"} onClick={() => setShow("all")}>All · {rows.length}</button>
          </div>
        </div>
        {shown.length ? (
          <ul className="hq-list">
            {shown.map(r => {
              const lead = r.chips[0] || null;
              return (
                <li key={r.c.id} className="hq-row">
                  <div className="hq-row-main">
                    <Link href={`/clients/${r.c.id}`} className="hq-name">{r.c.name}</Link>
                    <div className="hq-meta">
                      {r.s.played.FanDuel && r.s.day != null ? `Day ${r.s.day}` : "No FanDuel bet yet"}
                      {r.c.state ? ` · ${r.c.state}` : ""}
                      {r.owes > 0.5 ? ` · owes ${money0(r.owes)}` : ""}
                      {r.s.alerts.map(a => <span key={a} className="hq-alert"> · {a}</span>)}
                    </div>
                    {lead && <div className="hq-next">{lead.label}: {lead.why}</div>}
                  </div>
                  <div className="hq-chips">
                    {r.chips.map(st => <StepChip key={st.id} r={r} st={st} t={t} win={win} text={st.templateId ? textOf(st.templateId) : ""} onMark={mark} onFix={() => setOpenGroup(st.id)} />)}
                    {!r.chips.length && <span className="hq-quiet">Nothing due</span>}
                    <button type="button" className="hq-more" aria-label={`All texts for ${r.c.name}`} onClick={() => setOpenClient(r.c.id)}><Dots /></button>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : <p className="hq-sub">{view === "today" ? "Nothing is tied to today. Open has the signups and wrap-ups still to do." : "Nobody needs a text or a bet right now."}</p>}
      </section>

      <section>
        <div className="hq-h"><h2>Progress</h2></div>
        <div className="hq-grid">
          <div className="hq-card">
            <h3>Value created by day</h3>
            <div className="hq-readout">
              {sel ? `${shortDay(sel.date)} · ${money0(sel.value)} · ${plural(sel.plays, "play")}` : `Last 30 days · ${money0(stats.value)} · ${plural(stats.playsN, "play")} · tap a bar`}
            </div>
            <div className="hq-bars">
              {stats.days.map(d => (
                <button key={d.date} type="button" className={`hq-bar${d.value <= 0 ? " zero" : ""}${selDay === d.date ? " on" : ""}`}
                  style={{ height: `${d.value > 0 ? Math.max(4, Math.round((d.value / stats.max) * 100)) : 2}%` }}
                  aria-label={`${shortDay(d.date)}: ${money0(d.value)}, ${plural(d.plays, "play")}`}
                  onMouseEnter={() => setSelDay(d.date)} onFocus={() => setSelDay(d.date)} onClick={() => setSelDay(d.date)} />
              ))}
            </div>
            <div className="hq-axis"><span>{shortDay(stats.days[0].date)}</span><span>{shortDay(stats.days[14].date)}</span><span>Today</span></div>
          </div>
          <div className="hq-card">
            <h3>Where clients are</h3>
            <div className="hq-stage" aria-hidden="true">
              {stats.stages.filter(s => s.n).map(s => <span key={s.label} style={{ flex: `${s.n} 1 0`, background: s.color }} />)}
            </div>
            <div className="hq-legend">
              {stats.stages.map(s => (
                <div key={s.label} className="hq-legend-row"><span><span className="hq-dot" style={{ background: s.color }} />{s.label}</span><b>{s.n}</b></div>
              ))}
            </div>
          </div>
          <div className="hq-card">
            <h3>Latest bets logged</h3>
            {stats.latest.length ? (
              <ul className="hq-latest">
                {stats.latest.map(p => (
                  <li key={p.id}>
                    <span className="hq-latest-main"><Link href={`/clients/${p.client_id}`} className="hq-name">{names.get(p.client_id) || "Client"}</Link><span className="hq-meta"> · {p.promo || "play"}</span></span>
                    <span className="hq-meta">{p.placed_on ? shortDay(p.placed_on) : ""}{p.status === "settled" ? ` · ${money0(num(p.profit))}` : " · open"}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="hq-sub">No bets logged in the last 30 days.</p>}
          </div>
          <div className="hq-card">
            <h3>Books played</h3>
            <div className="hq-readout">Active clients who have played each book</div>
            {stats.coverage.map(c => (
              <div key={c.book} className="hq-cov">
                <span>{c.book}</span>
                <span className="hq-cov-track"><span className="hq-cov-fill" style={{ width: `${rows.length ? Math.round((c.n / rows.length) * 100) : 0}%` }} /></span>
                <b>{c.n}/{rows.length}</b>
              </div>
            ))}
          </div>
        </div>
      </section>

      {group && (
        <GroupSheet
          key={group.id} title={group.title} purpose={group.purpose} templateId={group.templateId} pick={!!group.pick}
          members={group.members} t={t} win={win} raw={textOf(group.templateId)} edited={overrides[group.templateId] != null}
          onMark={mark} onUndo={unmark} onSave={saveText} onClose={() => setOpenGroup(null)}
        />
      )}
      {libRow && <ClientSheet r={libRow} win={win} textOf={textOf} onClose={() => setOpenClient(null)} />}
    </div>
  );
}

// ── One step on a client row: tap it and Messages opens with the text ──
function StepChip({ r, st, t, win, text, onMark, onFix }: {
  r: Row; st: StepView; t: string; win: string; text: string; onMark: (clientId: string, st: Step) => void; onFix: () => void;
}) {
  if (st.phase === "todo") return <Link href={`/clients/${r.c.id}`} className="hq-chip todo" title={st.why}>{st.label}</Link>;
  if (!r.c.phone) return <Link href={`/clients/${r.c.id}`} className="hq-chip todo" title="No phone number saved for this client">{st.label} · add number</Link>;
  // {DAY} is the day the text goes out: today, or the step's own day when it is still ahead.
  const body = fillText(text, st.on || win, st.phase === "later" && st.on ? st.on : t);
  const cls = `hq-chip ${st.phase}${st.phase === "due" && st.timed ? " timed" : ""}`;
  if (blanksIn(body).length) return <button type="button" className={cls} title="This text has blanks to fill in first" onClick={onFix}>{st.label} · finish text</button>;
  const tail = st.phase === "waiting" && st.texted ? ` · ${textedLabel(st.texted, t).replace(/^Texted /, "")}` : st.phase === "later" && st.on ? ` · ${shortDay(st.id === "fd_zero" ? addDays(st.on, -1) : st.on).slice(0, 3)}` : "";
  if (st.templateId && TEMPLATES[st.templateId]?.image) {
    return <button type="button" className={cls} title="This text goes with a picture" onClick={onFix}>{st.phase === "waiting" && <Check />}{st.label}{tail}</button>;
  }
  return (
    <a href={smsHref(r.c.phone, body)} className={cls} title={st.why} onClick={() => onMark(r.c.id, st)}>
      {st.phase === "waiting" && <Check />}{st.label}{tail}
    </a>
  );
}

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", onKey); document.body.style.overflow = prev; };
  }, [onClose]);
  return (
    <div className="hq-scrim" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="hq-sheet" role="dialog" aria-modal="true" aria-label={title}>
        <div className="hq-sheet-head">
          <h2 className="hq-sheet-title">{title}</h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}><Close /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

// ── A group: the reason, the text, and everyone in it ──
function GroupSheet({ title, purpose, templateId, pick, members, t, win, raw, edited, onMark, onUndo, onSave, onClose }: {
  title: string; purpose: string; templateId: string; pick: boolean; members: { r: Row; st: StepView }[]; t: string; win: string; raw: string; edited: boolean;
  onMark: (clientId: string, st: Step) => void; onUndo: (clientId: string, st: Step) => void;
  onSave: (templateId: string, value: string | null) => void; onClose: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(raw);
  const [copied, setCopied] = useState(false);
  const tpl = TEMPLATES[templateId];
  const lead = members[0]?.st;
  const body = fillText(raw, lead?.on || win, lead?.phase === "later" && lead.on ? lead.on : today());
  const blanks = blanksIn(body);
  const sendable = members.filter(m => m.r.c.phone);
  const done = sendable.filter(m => m.st.phase === "waiting").length;
  // A pick group has no step-through button: only some of these clients get the text.
  const next = blanks.length || pick ? null : sendable.find(m => m.st.phase !== "waiting") || null;
  const later = members.length > 0 && members.every(m => m.st.phase === "later" || m.st.phase === "waiting") && members.some(m => m.st.phase === "later");
  const status = edited ? "Edited by you" : tpl?.status === "draft" ? "Draft wording" : "Your wording";

  const copy = async () => { try { await navigator.clipboard.writeText(body); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch {} };

  return (
    <Sheet title={`${title} · ${members.length}`} onClose={onClose}>
      <p className="hq-why">{purpose}</p>
      {later && <p className="hq-why">These aren't due yet. You can still send them early.</p>}

      {editing ? (
        <div>
          <label className="hq-tile-label" htmlFor="hq-edit">Wording for this text{raw.includes("{DAY}") ? " · {DAY} fills in the day you send it" : ""}</label>
          <textarea id="hq-edit" className="hq-textarea" value={draft} onChange={e => setDraft(e.target.value)} />
          <div className="hq-actions">
            <button type="button" className="btn-ghost" onClick={() => { onSave(templateId, draft.trim() ? draft : null); setEditing(false); }}>Save wording</button>
            <button type="button" className="btn-ghost" onClick={() => { setDraft(raw); setEditing(false); }}>Cancel</button>
            {edited && <button type="button" className="hq-linkbtn" onClick={() => { onSave(templateId, null); setDraft(tpl?.text || ""); setEditing(false); }}>Use the original</button>}
          </div>
        </div>
      ) : (
        <div>
          <div className="hq-bubble">{body}</div>
          <div className="hq-actions">
            <span className="hq-tag">{status}</span>
            <button type="button" className="hq-linkbtn" onClick={() => { setDraft(raw); setEditing(true); }}>Edit wording</button>
            <button type="button" className="hq-linkbtn" onClick={copy}>{copied ? "Copied" : "Copy text"}</button>
          </div>
        </div>
      )}

      {tpl?.image && <Picture src={tpl.image} />}

      {blanks.length > 0 && <p className="hq-warn">This text still has {blanks.join(" and ")} in it. Edit the wording to fill that in, then it can be sent.</p>}

      {next ? (
        <a className="hq-cta" href={smsHref(next.r.c.phone, body)} onClick={() => onMark(next.r.c.id, next.st)}>
          Text {firstName(next.r.c.name)} · {done + 1} of {sendable.length}
        </a>
      ) : !blanks.length && !pick ? (
        <div className="hq-cta done">{sendable.length ? `All ${sendable.length} texted` : "No phone numbers saved"}</div>
      ) : null}

      <ul className="hq-members">
        {members.map(({ r, st }) => (
          <li key={r.c.id}>
            <span>
              <Link href={`/clients/${r.c.id}`} className="hq-name">{r.c.name}</Link>
              <span className="hq-meta"> · {r.s.day != null ? `day ${r.s.day}` : "no start date"}</span>
            </span>
            {!r.c.phone ? <Link href={`/clients/${r.c.id}`} className="hq-linkbtn">Add number</Link>
              : st.phase === "waiting" && st.texted ? (
                <span className="hq-meta"><Check /> {textedLabel(st.texted, t)} · <button type="button" className="hq-linkbtn" onClick={() => onUndo(r.c.id, st)}>Undo</button></span>
              ) : blanks.length ? <span className="hq-meta">Waiting on wording</span>
                : (
                  <span className="hq-rowact">
                    <button type="button" className="hq-linkbtn" onClick={() => onMark(r.c.id, st)}>Mark done</button>
                    <a className="btn-ghost hq-textbtn" href={smsHref(r.c.phone, body)} onClick={() => onMark(r.c.id, st)}>Text</a>
                  </span>
                )}
          </li>
        ))}
      </ul>
    </Sheet>
  );
}

// ── The picture that goes with a text ──
function Picture({ src }: { src: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  return (
    <div className="hq-pic">
      <img src={src} alt="The picture that goes with this text" />
      <div className="hq-pic-side">
        <p className="hq-why">This text goes with a picture. Messages can't open with one attached, so copy it here once, then paste it into each text.</p>
        <button type="button" className="btn-ghost hq-textbtn" onClick={async () => setState((await copyPicture(src)) ? "copied" : "failed")}>{state === "copied" ? "Picture copied" : "Copy picture"}</button>
        {state === "failed" && <p className="hq-warn">Couldn't copy it. Press and hold the picture, then choose Copy.</p>}
      </div>
    </div>
  );
}
function CopyPic({ src }: { src: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  return <button type="button" className="hq-linkbtn" onClick={async () => setState((await copyPicture(src)) ? "copied" : "failed")}>{state === "copied" ? "Picture copied" : state === "failed" ? "Couldn't copy" : "Copy picture"}</button>;
}

// ── Every saved text, for one client ──
function ClientSheet({ r, win, textOf, onClose }: { r: Row; win: string; textOf: (templateId: string) => string; onClose: () => void }) {
  const ids = libraryFor(r.s.books, r.c.state).filter(id => TEMPLATES[id]);
  return (
    <Sheet title={`Text ${firstName(r.c.name)}`} onClose={onClose}>
      {!r.c.phone && <p className="hq-warn">No phone number saved. <Link href={`/clients/${r.c.id}`} className="hq-linkbtn">Add it on the client page</Link></p>}
      <ul className="hq-members">
        {ids.map(id => {
          const body = fillText(textOf(id), win, today());
          const blanks = blanksIn(body);
          return (
            <li key={id}>
              <span className="hq-lib">
                <span className="hq-name">{TEMPLATES[id].title}</span>
                <span className="hq-meta hq-clip">{body.split("\n")[0]}</span>
              </span>
              <span className="hq-rowact">
                {TEMPLATES[id].image && <CopyPic src={TEMPLATES[id].image!} />}
                {blanks.length ? <span className="hq-meta">Needs wording</span>
                  : r.c.phone ? <a className="btn-ghost hq-textbtn" href={smsHref(r.c.phone, body)}>Text</a>
                    : null}
              </span>
            </li>
          );
        })}
      </ul>
      <Link href={`/clients/${r.c.id}`} className="hq-linkbtn">Open {firstName(r.c.name)}'s page</Link>
    </Sheet>
  );
}
