"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Client, ClientSummary, fetchAll, getDb, money0, shortDate, today } from "@/lib/db";
import { cadenceFor, toCadencePlay } from "@/lib/cadence";
import { TEMPLATES, clientState, wrapText } from "@/lib/command";
import type { ClientCadence, PlayLike } from "@/lib/cadence";

type CPlay = PlayLike & { client_id: string; legs?: { book: string | null; side: string; event_time: string | null }[] | null };
interface Row { c: Client; s?: ClientSummary; cad: ClientCadence; books: string[]; owes: number; loan: number; yours: number; received: number; open: number; asked: string | null }

const METHODS = ["Zelle", "Venmo", "PayPal", "Cash App", "Cash", "Bank transfer", "Other"];
const smsHref = (phone: string | null | undefined, body: string) => {
  let digits = (phone || "").replace(/[^\d+]/g, "");
  if (/^\d{10}$/.test(digits)) digits = `+1${digits}`;
  return `sms:${digits}?&body=${encodeURIComponent(body)}`;
};
const n = (x: any) => Number(x) || 0;
const plural = (k: number, word: string) => `${k} ${word}${k === 1 ? "" : "s"}`;

export default function MoneyPage() {
  const [clients, setClients] = useState<Client[]>([]);
  const [sums, setSums] = useState<ClientSummary[]>([]);
  const [plays, setPlays] = useState<CPlay[]>([]);
  const [asked, setAsked] = useState<Map<string, string>>(new Map());
  const [err, setErr] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [sort, setSort] = useState<"amount" | "day">("amount");
  const [texts, setTexts] = useState<Record<string, string>>({});
  const t = today();

  const load = useCallback(async () => {
    try {
      const db = await getDb();
      const [cs, su, ps] = await Promise.all([
        fetchAll<Client>((a, b) => db.from("clients").select("id,name,phone,email,state,split,status,referred_by,notes,approved_books").range(a, b)),
        fetchAll<ClientSummary>((a, b) => db.from("client_summary").select("*").range(a, b)),
        fetchAll<CPlay>((a, b) => db.from("plays").select("client_id,status,promo,book,placed_on,legs(book,side,event_time)").neq("status", "void").range(a, b)),
      ]);
      setClients(cs); setSums(su); setPlays(ps);
      // Wording Quinn has edited on Home wins over the built-in text.
      try {
        const { data } = await db.from("app_settings").select("key,value").like("key", "hq_tpl_%");
        const ov: Record<string, string> = {};
        (data || []).forEach((r: { key: string; value: string }) => { ov[r.key.replace(/^hq_tpl_/, "")] = r.value; });
        setTexts(ov);
      } catch { setTexts({}); }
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
    const rawBy = new Map<string, CPlay[]>();
    plays.forEach(p => {
      const a = byClient.get(p.client_id) || []; a.push(toCadencePlay(p)); byClient.set(p.client_id, a);
      const b = rawBy.get(p.client_id) || []; b.push(p); rawBy.set(p.client_id, b);
    });
    return clients.map(c => {
      const s = sumBy.get(c.id);
      const loan = n(s?.loan_outstanding), yours = n(s?.your_share), received = n(s?.received);
      return { c, s, cad: cadenceFor(byClient.get(c.id) || [], t), books: clientState((rawBy.get(c.id) || []) as any, t).books, owes: loan + yours - received, loan, yours, received, open: n(s?.open_plays), asked: asked.get(c.id) || null };
    });
  }, [clients, sums, plays, asked, t]);

  // Money counts active clients; a closed client with a balance shows at the top of Clients → Archive.
  // Nothing here says when to collect. Day 30 is not a cue to ask (Quinn, Dec 16): he decides.
  const owing = rows.filter(r => r.owes > 0.5 && r.c.status === "active");
  const list = owing.slice().sort((a, b) => sort === "amount" ? b.owes - a.owes : (b.cad.day ?? -1) - (a.cad.day ?? -1) || b.owes - a.owes);

  if (err) return <div className="banner" style={{ color: "var(--neg)" }}>{err}</div>;
  if (!loaded) return <div className="hq"><p className="hq-sub">Loading…</p></div>;

  const total = (f: (r: Row) => number) => owing.reduce((s, r) => s + f(r), 0);
  const wrapTpl = texts.wrap_all ?? TEMPLATES.wrap_all.text;
  const venmoTpl = texts.venmo_ask ?? TEMPLATES.venmo_ask.text;

  return (
    <div className="hq">
      <header>
        <div className="hq-eyebrow">Money</div>
        <h1 className="hq-title">{owing.length ? `Your money is out with ${plural(owing.length, "client")}` : "Nothing is out with clients"}</h1>
        <p className="hq-sub">Out with a client = the loan you fronted + your share of the profit − what they've sent back.</p>
      </header>

      <section className="hq-tiles" aria-label="Money at a glance">
        <div className="hq-tile">
          <div className="hq-tile-label">Out with clients</div>
          <div className="hq-tile-value">{money0(total(r => r.owes))}</div>
          <div className="hq-tile-sub">{plural(owing.length, "active client")}</div>
        </div>
        <div className="hq-tile">
          <div className="hq-tile-label">Loans fronted</div>
          <div className="hq-tile-value">{money0(total(r => r.loan))}</div>
          <div className="hq-tile-sub">Still outstanding</div>
        </div>
        <div className="hq-tile">
          <div className="hq-tile-label">Your share so far</div>
          <div className="hq-tile-value">{money0(total(r => r.yours))}</div>
          <div className="hq-tile-sub">Of the profit on settled plays</div>
        </div>
        <div className="hq-tile">
          <div className="hq-tile-label">Sent back</div>
          <div className="hq-tile-value">{money0(total(r => r.received))}</div>
          <div className="hq-tile-sub">Payments logged from these clients</div>
        </div>
      </section>

      <section>
        <div className="hq-h">
          <h2>By client</h2>
          <div className="hq-seg" role="group" aria-label="Sort clients">
            <button type="button" className={sort === "amount" ? "on" : ""} aria-pressed={sort === "amount"} onClick={() => setSort("amount")}>Biggest first</button>
            <button type="button" className={sort === "day" ? "on" : ""} aria-pressed={sort === "day"} onClick={() => setSort("day")}>Furthest along</button>
          </div>
        </div>
        {list.length
          ? <ul className="hq-list">{list.map(r => <CollectRow key={r.c.id} r={r} t={t} wrapTpl={wrapTpl} venmoTpl={venmoTpl} onChanged={load} />)}</ul>
          : <p className="hq-sub">No active client has a balance.</p>}
      </section>
    </div>
  );
}

function CollectRow({ r, t, wrapTpl, venmoTpl, onChanged }: { r: Row; t: string; wrapTpl: string; venmoTpl: string; onChanged: () => void }) {
  const [logging, setLogging] = useState(false);
  const [amount, setAmount] = useState(r.owes.toFixed(2));
  const [method, setMethod] = useState("Zelle");
  const [err, setErr] = useState<string | null>(null);
  const [askedOn, setAskedOn] = useState(r.asked);
  // Quinn's wrap-up, his way: withdraw from the apps they've done (listed), then the Venmo screenshot. No sums in the text.
  const withdrawMsg = wrapText(wrapTpl, r.books);
  const meta = [
    r.cad.day != null ? `Day ${r.cad.day}` : "Not started",
    r.cad.lane === "quiet" && r.cad.quietDays != null ? `quiet ${r.cad.quietDays} days` : null,
    r.open > 0 ? `${r.open} bet${r.open === 1 ? "" : "s"} still open` : null,
    askedOn ? `withdraw text sent ${askedOn === t ? "today" : shortDate(askedOn)}` : null,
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
          {r.c.phone ? (
            <>
              <a className="hq-chip todo" href={smsHref(r.c.phone, withdrawMsg)} onClick={markAsked}>Withdraw text</a>
              <a className="hq-chip todo" href={smsHref(r.c.phone, venmoTpl)}>Venmo screenshot</a>
            </>
          ) : <Link className="hq-chip todo" href={`/clients/${r.c.id}`}>Add number</Link>}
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
