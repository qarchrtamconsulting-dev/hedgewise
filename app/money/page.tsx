"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Client, ClientSummary, fetchAll, getDb, money, money0, shortDate, today } from "@/lib/db";
import { PROMO_LAST_DAY, cadenceFor, toCadencePlay } from "@/lib/cadence";
import type { ClientCadence, PlayLike } from "@/lib/cadence";
import type { Leg, Play } from "@/lib/db";
import { needingResult } from "@/lib/grade-run";
import { lastGames } from "@/lib/autograde";

type CPlay = PlayLike & { client_id: string; legs?: { book: string | null; side: string; event_time: string | null }[] | null };
interface Row { c: Client; s?: ClientSummary; cad: ClientCadence; owes: number; loan: number; yours: number; received: number; open: number; asked: string | null }

const METHODS = ["Zelle", "Venmo", "PayPal", "Cash App", "Cash", "Bank transfer", "Other"];
const smsHref = (phone: string | null | undefined, body: string) => {
  let digits = (phone || "").replace(/[^\d+]/g, "");
  if (/^\d{10}$/.test(digits)) digits = `+1${digits}`;
  return `sms:${digits}?&body=${encodeURIComponent(body)}`;
};
const n = (x: any) => Number(x) || 0;
const first = (name: string) => name.split(" ")[0];
const plural = (k: number, word: string) => `${k} ${word}${k === 1 ? "" : "s"}`;

export default function MoneyPage() {
  const [clients, setClients] = useState<Client[]>([]);
  const [sums, setSums] = useState<ClientSummary[]>([]);
  const [plays, setPlays] = useState<CPlay[]>([]);
  const [openRows, setOpenRows] = useState<(Play & { legs: Leg[] })[]>([]);
  const [asked, setAsked] = useState<Map<string, string>>(new Map());
  const [err, setErr] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const t = today();

  const load = useCallback(async () => {
    try {
      const db = await getDb();
      const [cs, su, ps, op] = await Promise.all([
        fetchAll<Client>((a, b) => db.from("clients").select("id,name,phone,email,state,split,status,referred_by,notes,approved_books").range(a, b)),
        fetchAll<ClientSummary>((a, b) => db.from("client_summary").select("*").range(a, b)),
        fetchAll<CPlay>((a, b) => db.from("plays").select("client_id,status,promo,book,placed_on,legs(book,side,event_time)").neq("status", "void").range(a, b)),
        fetchAll<Play & { legs: Leg[] }>((a, b) => db.from("plays").select("*, legs(*)").eq("status", "open").range(a, b)),
      ]);
      setClients(cs); setSums(su); setPlays(ps); setOpenRows(op);
      try {
        const ms = await fetchAll<{ client_id: string; due_on: string }>((a, b) => db.from("task_marks").select("client_id,due_on").eq("kind", "collect_request").range(a, b));
        const m = new Map<string, string>();
        ms.forEach(x => { if (!m.has(x.client_id) || x.due_on > m.get(x.client_id)!) m.set(x.client_id, x.due_on); });
        setAsked(m);
      } catch { setAsked(new Map()); }
      setLoaded(true);
    } catch (e: any) { setErr(e?.message || String(e)); }
  }, []);
  useEffect(() => { load(); }, [load]);
  // No Refresh button: the page reloads itself whenever you come back to it (from Messages, another tab).
  useEffect(() => {
    const onShow = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", onShow);
    return () => document.removeEventListener("visibilitychange", onShow);
  }, [load]);

  const rows = useMemo<Row[]>(() => {
    const sumBy = new Map(sums.map(s => [s.client_id, s]));
    const byClient = new Map<string, ReturnType<typeof toCadencePlay>[]>();
    plays.forEach(p => { const a = byClient.get(p.client_id) || []; a.push(toCadencePlay(p)); byClient.set(p.client_id, a); });
    return clients.map(c => {
      const s = sumBy.get(c.id);
      const loan = n(s?.loan_outstanding), yours = n(s?.your_share), received = n(s?.received);
      return { c, s, cad: cadenceFor(byClient.get(c.id) || [], t), owes: loan + yours - received, loan, yours, received, open: n(s?.open_plays), asked: asked.get(c.id) || null };
    });
  }, [clients, sums, plays, asked, t]);

  // Open plays whose game is over: they need a result before anything can be collected (same rule as Today).
  const needsResult = useMemo(() => needingResult(openRows, lastGames()?.status, s => new Date(s).getTime()).length, [openRows]);

  // Money counts active clients; a closed client with a balance shows at the top of Clients → Archive.
  const owing = rows.filter(r => r.owes > 0.5 && r.c.status === "active");
  const isReady = (r: Row) => r.cad.lane === "wrap" || r.cad.lane === "quiet" || (r.cad.day != null && r.cad.day >= PROMO_LAST_DAY);
  const collect = owing.filter(isReady).sort((a, b) => b.owes - a.owes);
  // Still being worked: closest to day 30 first.
  const working = owing.filter(r => !isReady(r)).sort((a, b) => (b.cad.day ?? -1) - (a.cad.day ?? -1));
  const openPlays = plays.filter(p => p.status === "open").length;

  if (err) return <div className="banner" style={{ color: "var(--neg)" }}>{err}</div>;
  if (!loaded) return <div className="hq"><p className="hq-sub">Loading…</p></div>;

  const sum = (rs: Row[]) => rs.reduce((s, r) => s + r.owes, 0);

  return (
    <div className="hq">
      <header>
        <div className="hq-eyebrow">Money</div>
        <h1 className="hq-title">{collect.length ? `${plural(collect.length, "client")} to collect from` : "Nobody to collect from yet"}</h1>
        <p className="hq-sub">
          What a client owes = the loan you fronted + your share of the profit − what they've already sent.
          Ready means day {PROMO_LAST_DAY} or later, or no play in 10+ days.
        </p>
      </header>

      <section className="hq-tiles" aria-label="Money at a glance">
        <div className="hq-tile">
          <div className="hq-tile-label">Out with clients</div>
          <div className="hq-tile-value">{money0(sum(owing))}</div>
          <div className="hq-tile-sub">{plural(owing.length, "active client")}</div>
        </div>
        <div className="hq-tile">
          <div className="hq-tile-label">Ready to collect</div>
          <div className="hq-tile-value">{money0(sum(collect))}</div>
          <div className="hq-tile-sub">{plural(collect.length, "client")}</div>
        </div>
        <div className="hq-tile">
          <div className="hq-tile-label">Still in play</div>
          <div className="hq-tile-value">{money0(sum(working))}</div>
          <div className="hq-tile-sub">{plural(working.length, "client")} before day {PROMO_LAST_DAY}</div>
        </div>
        <div className="hq-tile">
          <div className="hq-tile-label">Open bets</div>
          <div className="hq-tile-value">{openPlays}</div>
          <div className="hq-tile-sub">{needsResult ? `${needsResult} need${needsResult === 1 ? "s" : ""} a result` : "None waiting on a result"}</div>
        </div>
      </section>

      <section>
        <div className="hq-h">
          <h2>Ready to collect · biggest first</h2>
          <span className="hq-h-note">Request opens a text with their numbers</span>
        </div>
        {collect.length
          ? <ul className="hq-list">{collect.map(r => <CollectRow key={r.c.id} r={r} t={t} ready onChanged={load} />)}</ul>
          : <p className="hq-sub">No one is at day {PROMO_LAST_DAY} or quiet yet.</p>}
      </section>

      <section>
        <div className="hq-h">
          <h2>Still in play · closest to day {PROMO_LAST_DAY} first</h2>
          <span className="hq-h-note">Not time to ask yet</span>
        </div>
        {working.length
          ? <ul className="hq-list">{working.map(r => <CollectRow key={r.c.id} r={r} t={t} onChanged={load} />)}</ul>
          : <p className="hq-sub">Everyone who owes is ready to collect.</p>}
      </section>
    </div>
  );
}

function CollectRow({ r, t, ready, onChanged }: { r: Row; t: string; ready?: boolean; onChanged: () => void }) {
  const [logging, setLogging] = useState(false);
  const [amount, setAmount] = useState(r.owes.toFixed(2));
  const [method, setMethod] = useState("Zelle");
  const [err, setErr] = useState<string | null>(null);
  const [askedOn, setAskedOn] = useState(r.asked);
  const name = first(r.c.name);
  const msg = [
    `Hey ${name}, here's where we're at:`,
    `${money(r.loan)} loan + ${money(r.yours)} profit share${r.received > 0.005 ? ` − ${money(r.received)} already sent` : ""} = ${money(r.owes)}.`,
    "Send it over whenever you're ready. Thanks!",
  ].join("\n");
  const meta = [
    r.cad.day != null ? `Day ${r.cad.day}` : "Not started",
    r.cad.lane === "quiet" && r.cad.quietDays != null ? `quiet ${r.cad.quietDays} days` : null,
    r.open > 0 ? `${r.open} bet${r.open === 1 ? "" : "s"} still open` : null,
    askedOn ? `asked ${askedOn === t ? "today" : shortDate(askedOn)}` : null,
  ].filter(Boolean).join(" · ");

  const markAsked = () => {
    setAskedOn(t);
    (async () => {
      const db = await getDb();
      await db.from("task_marks").upsert({ client_id: r.c.id, kind: "collect_request", due_on: t, status: "texted", created_at: new Date().toISOString() }, { onConflict: "client_id,kind,due_on" });
    })().catch(() => {});
  };
  const save = async () => {
    const amt = Math.round((parseFloat(amount) || 0) * 100) / 100;
    if (!amt) return;
    try {
      const db = await getDb();
      const { error } = await db.from("settlements").insert({ client_id: r.c.id, amount: amt, date: t, method, notes: "Logged from Money" });
      if (error) throw error;
      setLogging(false); onChanged();
    } catch (e: any) { setErr(e?.message || "Could not save."); }
  };

  return (
    <li className="hq-row mn-row">
      <div className="hq-row-main">
        <Link href={`/clients/${r.c.id}`} className="hq-name">{r.c.name}</Link>
        <div className="hq-meta">{meta}</div>
        <div className="hq-next">Loan {money0(r.loan)} + your share {money0(r.yours)}{r.received > 0.5 ? ` − sent ${money0(r.received)}` : ""}</div>
      </div>
      <span className="mn-amt">{money0(r.owes)}</span>
      {!logging && (
        <div className="mn-act">
          {r.c.phone
            ? <a className={`hq-chip ${ready ? "due" : "todo"}`} href={smsHref(r.c.phone, msg)} onClick={markAsked}>{askedOn ? "Ask again" : "Request"}</a>
            : <Link className="hq-chip todo" href={`/clients/${r.c.id}`}>Add number</Link>}
          <button type="button" className="hq-chip todo" onClick={() => setLogging(true)}>Log payment</button>
        </div>
      )}
      {logging && (
        <div className="mn-log">
          <input className="input num" value={amount} onChange={e => setAmount(e.target.value)} inputMode="decimal" style={{ width: 120 }} aria-label="Amount received" />
          <select className="input" value={method} onChange={e => setMethod(e.target.value)} style={{ width: 140 }} aria-label="Method">
            {METHODS.map(m => <option key={m}>{m}</option>)}
          </select>
          <button type="button" className="hq-chip due timed" onClick={save}>Save</button>
          <button type="button" className="hq-chip todo" onClick={() => setLogging(false)}>Cancel</button>
          <span className="hq-meta">Logged as a payment received today.</span>
          {err && <span style={{ color: "var(--neg)", fontSize: 12 }}>{err}</span>}
        </div>
      )}
    </li>
  );
}
