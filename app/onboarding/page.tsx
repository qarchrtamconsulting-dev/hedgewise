"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Client, fetchAll, getDb, today } from "@/lib/db";
import { cadenceFor, toCadencePlay } from "@/lib/cadence";
import type { PlayLike } from "@/lib/cadence";
import { TEMPLATES } from "@/lib/command";
import {
  OB_ALL_KINDS, OB_KIND, OB_KIND_LABEL, OB_SHORT, OB_STAGES, WAIT_WARN_DAYS,
  checkReferral, daysFrom, fillFirst, groupReferrers, obState, shortDay, statusFor,
} from "@/lib/onboard";
import type { ObAction, ObMark, ObState, RefGroup } from "@/lib/onboard";

// Onboarding: every referral who has not placed a first bet yet, with one button for their next step.
// Progress lives in task_marks (kinds "ob_*"); the wording of each text lives in app_settings.

type Person = Client & { created_at?: string | null };
type CPlay = PlayLike & { client_id: string };
interface Row { c: Person; st: ObState; venmoOn: string | null }

type TextKey = "ob_welcome" | "ob_fanduel" | "pack_dk" | "venmo";
const TEXTS: { key: TextKey; setting: string; title: string; add: string; when: string }[] = [
  { key: "ob_welcome", setting: "hq_tpl_ob_welcome", title: "Welcome text", add: "Add your welcome text", when: "The first text a new referral gets." },
  { key: "ob_fanduel", setting: "hq_tpl_ob_fanduel", title: "FanDuel signup text", add: "Add your FanDuel text", when: "Goes out once they reply." },
  { key: "pack_dk", setting: "hq_tpl_pack_dk", title: "DraftKings signup text", add: "Add your DraftKings text", when: "Goes out once FanDuel is done." },
  { key: "venmo", setting: "blueprint_venmo", title: "Venmo check", add: "Add your Venmo check", when: "Optional. Send it any time before money moves." },
];
const TEXT_BY = Object.fromEntries(TEXTS.map(x => [x.key, x])) as Record<TextKey, (typeof TEXTS)[number]>;
type Texts = Record<TextKey, string>;

const smsHref = (phone: string | null | undefined, body: string) => {
  let digits = (phone || "").replace(/[^\d+]/g, "");
  if (/^\d{10}$/.test(digits)) digits = `+1${digits}`;
  return `sms:${digits}?&body=${encodeURIComponent(body)}`;
};
const plural = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
const localDay = (iso: string) => { const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };

const Close = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
);

export default function OnboardingPage() {
  const [clients, setClients] = useState<Person[]>([]);
  const [plays, setPlays] = useState<CPlay[]>([]);
  const [marks, setMarks] = useState<ObMark[]>([]);
  const [saved, setSaved] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<TextKey | null>(null);
  const [allRefs, setAllRefs] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const t = today();

  const load = useCallback(async () => {
    try {
      const db = await getDb();
      const [cs, ps, ms, st] = await Promise.all([
        fetchAll<Person>((a, b) => db.from("clients").select("id,name,phone,email,state,split,status,referred_by,notes,approved_books,created_at").order("id").range(a, b)),
        fetchAll<CPlay>((a, b) => db.from("plays").select("client_id,status,promo,book,placed_on,legs(book,side,event_time)").neq("status", "void").order("id").range(a, b)),
        fetchAll<ObMark>((a, b) => db.from("task_marks").select("client_id,kind,due_on,status,created_at").in("kind", OB_ALL_KINDS).order("due_on").range(a, b)),
        db.from("app_settings").select("key,value").in("key", TEXTS.map(x => x.setting)),
      ]);
      if ((st as any).error) throw (st as any).error;
      const kv: Record<string, string> = {};
      (((st as any).data || []) as { key: string; value: string }[]).forEach(r => { kv[r.key] = r.value; });
      setClients(cs); setPlays(ps); setMarks(ms); setSaved(kv);
      setErr(null); setLoaded(true);
    } catch (e: any) { setErr(e?.message || String(e)); }
  }, []);
  useEffect(() => { load(); }, [load]);

  // The wording for each text: what he saved, else his DraftKings text from the Home library, else nothing.
  const texts = useMemo<Texts>(() => ({
    ob_welcome: saved[TEXT_BY.ob_welcome.setting] || "",
    ob_fanduel: saved[TEXT_BY.ob_fanduel.setting] || "",
    pack_dk: saved[TEXT_BY.pack_dk.setting] || TEMPLATES.pack_dk?.text || "",
    venmo: saved[TEXT_BY.venmo.setting] || "",
  }), [saved]);

  const model = useMemo(() => {
    const playsBy = new Map<string, CPlay[]>();
    plays.forEach(p => { const a = playsBy.get(p.client_id) || []; a.push(p); playsBy.set(p.client_id, a); });
    const marksBy = new Map<string, ObMark[]>();
    marks.forEach(m => { const a = marksBy.get(m.client_id) || []; a.push(m); marksBy.set(m.client_id, a); });

    // Live = a first FanDuel bet, or any logged play at all (a casino-only client is past onboarding too).
    const firstBet = new Map<string, string>();
    const live = new Set<string>();
    clients.forEach(c => {
      const ps = playsBy.get(c.id) || [];
      const cad = cadenceFor(ps.map(toCadencePlay), t);
      const logged = ps.filter(p => p.status !== "sent");
      if (cad.startedOn || logged.length) {
        live.add(c.id);
        const first = cad.startedOn || logged.map(p => p.placed_on).filter(Boolean).sort()[0] || null;
        if (first) firstBet.set(c.id, first);
      }
    });

    const rows: Row[] = clients
      .filter(c => (c.status === "active" || c.status === "onboarding") && !live.has(c.id))
      .map(c => {
        const ms = marksBy.get(c.id) || [];
        const venmoOn = ms.reduce<string | null>((m, x) => (x.kind === OB_KIND.venmo && (!m || x.due_on > m) ? x.due_on : m), null);
        return { c, st: obState(ms, c.created_at ? localDay(c.created_at) : null, t), venmoOn };
      });
    const byWait = (a: Row, b: Row) => b.st.days - a.st.days || b.st.stage - a.st.stage || a.c.name.localeCompare(b.c.name);
    const you = rows.filter(r => r.st.whose === "you").sort(byWait);
    const them = rows.filter(r => r.st.whose === "them").sort(byWait);

    const inRows = new Set(rows.map(r => r.c.id));
    const refs = groupReferrers(clients.map(c => ({ id: c.id, name: c.name, referred_by: c.referred_by, inOnboarding: inRows.has(c.id), live: live.has(c.id) })));
    const wentLive = clients.filter(c => { const f = firstBet.get(c.id); return !!f && f <= t && daysFrom(f, t) <= 29; }).length;
    const suggestions = Array.from(new Set([...refs.map(r => r.name), ...clients.map(c => c.name)])).sort((a, b) => a.localeCompare(b));
    return { rows, you, them, refs, wentLive, suggestions };
  }, [clients, plays, marks, t]);

  const fail = (e: any) => { setNote(`Couldn't save that: ${e?.message || "database error"}`); load(); };

  const tick = (clientId: string, kind: string) => {
    setNote(null);
    const row: ObMark = { client_id: clientId, kind, due_on: t, status: statusFor(kind), created_at: new Date().toISOString() };
    setMarks(ms => [...ms.filter(m => !(m.client_id === clientId && m.kind === kind && m.due_on === t)), row]);
    (async () => {
      const db = await getDb();
      const { error } = await db.from("task_marks").upsert(row, { onConflict: "client_id,kind,due_on" });
      if (error) throw error;
    })().catch(fail);
  };

  const undo = (clientId: string, kind: string) => {
    setNote(null);
    setMarks(ms => ms.filter(m => !(m.client_id === clientId && m.kind === kind)));
    (async () => {
      const db = await getDb();
      const { error } = await db.from("task_marks").delete().eq("client_id", clientId).eq("kind", kind);
      if (error) throw error;
    })().catch(fail);
  };

  const drop = (clientId: string) => {
    setNote(null);
    setClients(cs => cs.map(c => (c.id === clientId ? { ...c, status: "inactive" } : c)));
    (async () => {
      const db = await getDb();
      const { error } = await db.from("clients").update({ status: "inactive" }).eq("id", clientId);
      if (error) throw error;
    })().catch(fail);
  };

  const saveText = async (key: TextKey, value: string) => {
    const setting = TEXT_BY[key].setting;
    const v = value.trim();
    const db = await getDb();
    const { error } = v
      ? await db.from("app_settings").upsert({ key: setting, value: v }, { onConflict: "key" })
      : await db.from("app_settings").delete().eq("key", setting);
    if (error) throw error;
    setSaved(prev => { const n = { ...prev }; if (v) n[setting] = v; else delete n[setting]; return n; });
  };

  if (err && !loaded) return <div className="hq"><div className="banner" style={{ color: "var(--neg)" }}>{err}</div></div>;
  if (!loaded) return <div className="hq"><p className="hq-sub">Loading…</p></div>;

  const { rows, you, them, refs, wentLive, suggestions } = model;
  const longest = them.reduce((m, r) => Math.max(m, r.st.days), 0);
  const late = them.filter(r => r.st.overdue).length;
  const shownRefs = allRefs ? refs : refs.slice(0, 8);
  const rowProps = { t, texts, onTick: tick, onUndo: undo, onDrop: drop, onEdit: setEditing };

  return (
    <div className="hq">
      <header>
        <div className="hq-eyebrow">Onboarding</div>
        <h1 className="hq-title">{rows.length ? `${plural(rows.length, "person", "people")} in onboarding` : "Nobody in onboarding right now"}</h1>
        <p className="hq-sub">
          {rows.length
            ? <>{you.length ? `${plural(you.length, "is", "are")} waiting on you` : "Nothing is waiting on you"}{them.length ? ` · ${them.length} waiting on them` : ""}{late ? <span className="hq-alert"> · {late} quiet for {WAIT_WARN_DAYS}+ days</span> : null}</>
            : "Add a referral and they land here with their next step. A first FanDuel bet moves them to Home."}
        </p>
      </header>

      {err && <div className="banner" style={{ color: "var(--neg)" }}>{err}</div>}
      {note && <div className="banner" style={{ color: "var(--neg)" }}>{note}</div>}

      <AddReferral clients={clients} suggestions={suggestions} onAdded={load} />

      <section className="hq-tiles" aria-label="Onboarding at a glance">
        <div className="hq-tile">
          <div className="hq-tile-label">In onboarding</div>
          <div className="hq-tile-value">{rows.length}</div>
          <div className="hq-tile-sub">Added, no first bet yet</div>
        </div>
        <div className="hq-tile">
          <div className="hq-tile-label">Your move</div>
          <div className="hq-tile-value">{you.length}</div>
          <div className="hq-tile-sub">{you.length ? "A text or a bet to place" : "Nothing to send"}</div>
        </div>
        <div className="hq-tile">
          <div className="hq-tile-label">Waiting on them</div>
          <div className="hq-tile-value">{them.length}</div>
          <div className="hq-tile-sub">{them.length ? (longest ? `Longest: ${plural(longest, "day", "days")}` : "All texted today") : "Nobody owes you a reply"}</div>
        </div>
        <div className="hq-tile">
          <div className="hq-tile-label">Went live · 30 days</div>
          <div className="hq-tile-value">{wentLive}</div>
          <div className="hq-tile-sub">First bet logged</div>
        </div>
      </section>

      {rows.length === 0 ? (
        <section className="ob2-empty" aria-label="How onboarding runs">
          <div>
            <div className="ob2-empty-t">The pipeline is clear</div>
            <p className="hq-sub">Every new referral moves through these six steps. Each person shows one button: the next thing to do.</p>
          </div>
          <Track done={[false, false, false, false, false, false]} stage={-2} />
        </section>
      ) : (
        <>
          <section>
            <div className="hq-h">
              <h2>Your move · {you.length}</h2>
              <span className="hq-h-note">Longest wait first</span>
            </div>
            {you.length
              ? <ul className="hq-list">{you.map(r => <PersonRow key={r.c.id} row={r} {...rowProps} />)}</ul>
              : <p className="hq-sub">Nothing to send. Everyone has heard from you.</p>}
          </section>
          <section>
            <div className="hq-h">
              <h2>Waiting on them · {them.length}</h2>
              <span className="hq-h-note">{WAIT_WARN_DAYS}+ days shows in amber</span>
            </div>
            {them.length
              ? <ul className="hq-list">{them.map(r => <PersonRow key={r.c.id} row={r} {...rowProps} />)}</ul>
              : <p className="hq-sub">Nobody owes you a reply.</p>}
          </section>
        </>
      )}

      <div className="ob2-cols">
        <section className="hq-card">
          <h3>Your onboarding texts</h3>
          <p className="hq-readout">Saved once, used on every button above. Only your own wording is ever sent.</p>
          <div className="ob2-texts">
            {TEXTS.map(x => {
              const body = texts[x.key];
              return (
                <div key={x.key} className="ob2-text">
                  <div className="ob2-text-main">
                    <div className="ob2-text-t">{x.title}</div>
                    <div className={`ob2-text-p${body ? "" : " none"}`}>{body || `Not added yet. ${x.when}`}</div>
                  </div>
                  <button type="button" className="hq-chip todo" onClick={() => setEditing(x.key)}>{body ? "Edit" : "Add"}</button>
                </div>
              );
            })}
          </div>
        </section>

        <section className="hq-card">
          <h3>Referrals</h3>
          <p className="hq-readout">{refs.length ? `${plural(refs.length, "person has", "people have")} sent you someone` : "Nobody has a referrer saved yet"}</p>
          {refs.length > 0 && (
            <div className="ob2-refs">
              <div className="ob2-ref-head"><span>Referred by</span><span>Sent</span><span>Here</span><span>Live</span></div>
              {shownRefs.map(g => <RefRow key={g.name} g={g} />)}
              {refs.length > 8 && (
                <button type="button" className="hq-linkbtn ob2-more" onClick={() => setAllRefs(a => !a)}>{allRefs ? "Show fewer" : `Show all ${refs.length}`}</button>
              )}
            </div>
          )}
        </section>
      </div>

      {editing && (
        <TextEditor
          meta={TEXT_BY[editing]} value={texts[editing]}
          isDefault={editing === "pack_dk" && !saved[TEXT_BY.pack_dk.setting]}
          onSave={v => saveText(editing, v)} onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

// ── The six steps as a strip: filled = done, outlined = next ──
function Track({ done, stage }: { done: boolean[]; stage: number }) {
  return (
    <div className="ob2-trackwrap">
      <ol className="ob2-track" aria-label={stage >= 0 ? `Step ${stage + 1} of ${OB_STAGES.length}: ${OB_STAGES[stage]}` : "The six onboarding steps"}>
        {OB_SHORT.map((s, i) => (
          <li key={s} className={`ob2-seg${done[i] ? " done" : ""}${i === stage + 1 ? " next" : ""}`}>
            <span className="ob2-bar" />
            <span className="ob2-seg-label">{s}</span>
          </li>
        ))}
      </ol>
      {stage >= 0 && <div className="ob2-cap">Step {stage + 1} of {OB_STAGES.length} · next: {OB_STAGES[stage + 1]}</div>}
    </div>
  );
}

// ── One person: where they are, and the one button that moves them on ──
function PersonRow({ row, t, texts, onTick, onUndo, onDrop, onEdit }: {
  row: Row; t: string; texts: Texts;
  onTick: (clientId: string, kind: string) => void; onUndo: (clientId: string, kind: string) => void;
  onDrop: (clientId: string) => void; onEdit: (key: TextKey) => void;
}) {
  const { c, st, venmoOn } = row;
  const [sure, setSure] = useState(false);
  const first = c.name.trim().split(/\s+/)[0];

  // A text button: opens Messages with his saved wording and ticks the step. No wording saved yet = a button to add it.
  const send = (key: TextKey, kind: string, label: string, cls: string) => (
    texts[key].trim()
      ? <a className={cls} href={smsHref(c.phone, fillFirst(texts[key], c.name))} onClick={() => onTick(c.id, kind)}>{label}</a>
      : <button type="button" className={cls} onClick={() => onEdit(key)}>{TEXT_BY[key].add}</button>
  );
  const tickBtn = (kind: string, label: string, cls: string) => <button type="button" className={cls} onClick={() => onTick(c.id, kind)}>{label}</button>;
  const button = (action: ObAction, label: string, cls: string) => {
    switch (action) {
      case "send_welcome": return send("ob_welcome", OB_KIND.welcome, label, cls);
      case "mark_replied": return tickBtn(OB_KIND.replied, label, cls);
      case "send_fanduel": return send("ob_fanduel", OB_KIND.fdSent, label, cls);
      case "fanduel_done": return tickBtn(OB_KIND.fd, label, cls);
      case "send_draftkings": return send("pack_dk", OB_KIND.dkSent, label, cls);
      case "draftkings_done": return tickBtn(OB_KIND.dk, label, cls);
      default: return <Link className={cls} href={`/clients/${c.id}`}>{label}</Link>;
    }
  };
  // Solid when it is his move, soft when he is waiting on them.
  const mainCls = st.whose === "you" ? "hq-chip due timed" : "hq-chip due";
  const meta = [
    c.referred_by ? `Referred by ${c.referred_by}` : null,
    c.state,
    venmoOn ? `Venmo check sent ${venmoOn === t ? "today" : shortDay(venmoOn)}` : null,
  ].filter(Boolean).join(" · ");

  return (
    <li className="hq-row ob2-person">
      <div className="hq-row-main">
        <Link href={`/clients/${c.id}`} className="hq-name">{c.name}</Link>
        <div className="hq-meta">{meta || "New referral"}{!c.phone && <span className="hq-alert"> · no number saved</span>}</div>
        <div className={st.overdue ? "hq-warn" : "hq-next"}>{st.line}</div>
      </div>

      <Track done={st.done} stage={st.stage} />

      <div className="ob2-acts">
        <div className="ob2-btns">
          {button(st.action, st.button, mainCls)}
          {st.alt && button(st.alt.action, st.alt.button, "hq-chip todo")}
        </div>
        <div className="ob2-links">
          {sure ? (
            <>
              <span className="hq-meta">Not going ahead with {first}?</span>
              <button type="button" className="hq-linkbtn ob2-yes" onClick={() => onDrop(c.id)}>Yes, archive</button>
              <button type="button" className="hq-linkbtn" onClick={() => setSure(false)}>No</button>
            </>
          ) : (
            <>
              {c.phone
                ? <a className="hq-linkbtn" href={smsHref(c.phone, "")}>Text</a>
                : <Link className="hq-linkbtn" href={`/clients/${c.id}`}>Add number</Link>}
              {texts.venmo.trim() && <a className="hq-linkbtn" href={smsHref(c.phone, fillFirst(texts.venmo, c.name))} onClick={() => onTick(c.id, OB_KIND.venmo)}>Venmo check</a>}
              {st.lastKind && <button type="button" className="hq-linkbtn" title={`Undo: ${OB_KIND_LABEL[st.lastKind]}`} onClick={() => onUndo(c.id, st.lastKind!)}>Undo</button>}
              <button type="button" className="hq-linkbtn" onClick={() => setSure(true)}>Not going ahead</button>
            </>
          )}
        </div>
      </div>
    </li>
  );
}

// ── Add a referral: one line, always there ──
function AddReferral({ clients, suggestions, onAdded }: { clients: Person[]; suggestions: string[]; onAdded: () => void }) {
  const blank = { name: "", phone: "", state: "", referred_by: "" };
  const [f, setF] = useState(blank);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const set = (k: keyof typeof blank) => (e: { target: { value: string } }) => { setF(p => ({ ...p, [k]: e.target.value })); setMsg(null); };

  const save = async (e: { preventDefault: () => void }) => {
    e.preventDefault();
    if (busy) return;
    const check = checkReferral(f, clients.map(c => ({ name: c.name, status: c.status })));
    const row = check.row;
    if (!row) { setMsg({ ok: false, text: check.error || "Check the details and try again." }); return; }
    setBusy(true);
    try {
      const db = await getDb();
      const { error } = await db.from("clients").insert(row);
      if (error) throw error;
      setF(blank);
      setMsg({ ok: true, text: `${row.name} added. Their first step is below.` });
      onAdded();
    } catch (e2: any) { setMsg({ ok: false, text: e2?.message || "Could not save." }); }
    setBusy(false);
  };

  return (
    <section className="hq-card" aria-label="Add a referral">
      <h3>Add a referral</h3>
      <form className="ob2-add" onSubmit={save}>
        <label className="ob2-field ob2-wide"><span>Name</span><input className="input" value={f.name} onChange={set("name")} placeholder="First and last" autoComplete="off" /></label>
        <label className="ob2-field"><span>Phone</span><input className="input" value={f.phone} onChange={set("phone")} inputMode="tel" placeholder="Optional" autoComplete="off" /></label>
        <label className="ob2-field"><span>State</span><input className="input" value={f.state} onChange={set("state")} maxLength={2} placeholder="VA" autoComplete="off" /></label>
        <label className="ob2-field ob2-wide"><span>Referred by</span><input className="input" value={f.referred_by} onChange={set("referred_by")} list="ob2-ref-list" placeholder="Who sent them" autoComplete="off" /></label>
        <button type="submit" className="hq-chip due timed ob2-go" disabled={busy}>{busy ? "Adding…" : "Add"}</button>
        <datalist id="ob2-ref-list">{suggestions.map(s => <option key={s} value={s} />)}</datalist>
        {msg && <div className={`ob2-msg ${msg.ok ? "ok" : "bad"}`} role="status">{msg.text}</div>}
      </form>
    </section>
  );
}

function RefRow({ g }: { g: RefGroup }) {
  const cell = (k: number) => <b className={k ? "" : "zero"}>{k}</b>;
  return (
    <div className="ob2-ref" title={g.people.map(p => p.name).join(", ")}>
      <span className="ob2-ref-name">{g.name}</span>
      {cell(g.sent)}{cell(g.onboarding)}{cell(g.live)}
    </div>
  );
}

// ── Paste or change the wording of one text ──
function TextEditor({ meta, value, isDefault, onSave, onClose }: {
  meta: (typeof TEXTS)[number]; value: string; isDefault: boolean; onSave: (v: string) => Promise<void>; onClose: () => void;
}) {
  const [draft, setDraft] = useState(value);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", onKey); document.body.style.overflow = prev; };
  }, [onClose]);
  const save = async () => {
    setBusy(true); setErr(null);
    try { await onSave(draft); onClose(); }
    catch (e: any) { setErr(e?.message || "Could not save."); setBusy(false); }
  };
  return (
    <div className="hq-scrim" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="hq-sheet" role="dialog" aria-modal="true" aria-label={meta.title}>
        <div className="hq-sheet-head">
          <h2 className="hq-sheet-title">{meta.title}</h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}><Close /></button>
        </div>
        <p className="hq-why">
          {meta.when} Paste it exactly the way you send it.
          {isDefault ? " This is your DraftKings signup text from the Home library; changing it here changes it there too." : ""}
        </p>
        <div>
          <label className="hq-tile-label" htmlFor="ob2-edit">Wording · {"{first}"} fills in their first name if you use it</label>
          <textarea id="ob2-edit" className="hq-textarea" value={draft} onChange={e => setDraft(e.target.value)} placeholder="Paste your text here" autoFocus />
        </div>
        {err && <div className="hq-warn">{err}</div>}
        <button type="button" className="hq-cta ob2-save" onClick={save} disabled={busy}>{busy ? "Saving…" : draft.trim() ? "Save text" : "Save as empty"}</button>
      </div>
    </div>
  );
}
