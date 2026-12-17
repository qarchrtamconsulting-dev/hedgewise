"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getDb, today } from "@/lib/db";
import { TEMPLATES, fillText } from "@/lib/command";
import {
  LINKS_KEY, MAX_LABEL, MAX_LINKS, cleanUrl, hostLabel, hostOf, matches, monogram, newId, parseSaved, signupLinks, textGroups,
} from "@/lib/links";
import type { SavedLink } from "@/lib/links";

// The toolbox: every link and every text one tap away.
//   1. Your links    saved by Quinn (the Google Sheet, PromoCo, Grok...), kept in app_settings so they follow him to every device.
//   2. Signup links  pulled out of his own signup texts, so there is nothing to keep in step.
//   3. Your texts    every text as it would go out today, with any wording he has changed on Home.

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const bare = (url: string) => url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
const COPY_HELP = "Couldn't copy that here. Press and hold the text or the Open button, then choose Copy.";

async function copyText(value: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(value); return true; } catch {}
  // Older browsers, or a page that isn't allowed to use the clipboard: fall back to a hidden box.
  try {
    const ta = document.createElement("textarea");
    ta.value = value;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed"; ta.style.top = "0"; ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch { return false; }
}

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

// ── A button that copies, says so for a moment, and speaks up when it can't ──
function CopyBtn({ label, what, tone = "todo", run, onFail }: {
  label: string; what: string; tone?: "todo" | "due"; run: () => Promise<boolean>; onFail: () => void;
}) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<any>(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const go = async () => {
    const ok = await run();
    setState(ok ? "copied" : "failed");
    if (!ok) onFail();
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 1600);
  };
  return (
    <button type="button" className={`hq-chip ${tone} lk-btn`} onClick={go}>
      <span aria-live="polite">{state === "copied" ? "Copied" : state === "failed" ? "Couldn't copy" : label}</span>
      <span className="lk-sr"> {what}</span>
    </button>
  );
}

const Chevron = () => (
  <svg className="lk-chev" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M9 6l6 6-6 6" />
  </svg>
);

export default function LinksPage() {
  const t = today();
  const [ready, setReady] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [links, setLinks] = useState<SavedLink[]>([]);
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [q, setQ] = useState("");
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const [formErr, setFormErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [openText, setOpenText] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Same table and pattern Home uses for saved wording: app_settings is key → text.
  const load = useCallback(async () => {
    try {
      const db = await getDb();
      const { data, error } = await db.from("app_settings").select("key,value").like("key", "hq_%");
      if (error) throw error;
      const ov: Record<string, string> = {};
      let saved: SavedLink[] = [];
      (data || []).forEach((r: { key: string; value: string }) => {
        if (r.key === LINKS_KEY) saved = parseSaved(r.value);
        else if (r.key.startsWith("hq_tpl_")) ov[r.key.slice("hq_tpl_".length)] = r.value;
      });
      setLinks(saved); setOverrides(ov); setErr(null);
    } catch (e: any) { setErr(e?.message || String(e)); }
    setReady(true);
  }, []);
  useEffect(() => { load(); }, [load]);
  // Coming back from another tab or the phone's home screen: pick up links saved on another device.
  useEffect(() => {
    const onShow = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", onShow);
    return () => document.removeEventListener("visibilitychange", onShow);
  }, [load]);

  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(id);
  }, [notice]);

  /** Shows the new list at once, saves it, and puts the old list back if the save fails. */
  const persist = useCallback(async (next: SavedLink[], prev: SavedLink[]) => {
    setLinks(next);
    try {
      const db = await getDb();
      const { error } = next.length
        ? await db.from("app_settings").upsert({ key: LINKS_KEY, value: JSON.stringify(next) }, { onConflict: "key" })
        : await db.from("app_settings").delete().eq("key", LINKS_KEY);
      if (error) throw error;
      setErr(null);
      return true;
    } catch (e: any) {
      setLinks(prev);
      setErr(`Couldn't save your links: ${e?.message || String(e)}`);
      return false;
    }
  }, []);

  const add = async (e: { preventDefault: () => void }) => {
    e.preventDefault();
    if (saving) return;
    const check = cleanUrl(url);
    const href = check.url;
    if (!href) { setFormErr(check.error || "That doesn't look like a web link."); return; }
    const dupe = links.find(l => l.url === href);
    if (dupe) { setFormErr(`That link is already saved as “${dupe.label}”.`); return; }
    if (links.length >= MAX_LINKS) { setFormErr(`${MAX_LINKS} links is the limit. Remove one first.`); return; }
    const name = label.trim().slice(0, MAX_LABEL) || hostLabel(hostOf(href)) || "Link";
    setSaving(true); setFormErr(null);
    const ok = await persist([...links, { id: newId(), label: name, url: href }], links);
    setSaving(false);
    if (ok) { setLabel(""); setUrl(""); }
  };
  const remove = async (id: string) => {
    setRemoving(null);
    await persist(links.filter(l => l.id !== id), links);
  };

  const wording = useCallback((id: string) => fillText(overrides[id] ?? TEMPLATES[id].text, t, t), [overrides, t]);
  const signup = useMemo(() => signupLinks(wording), [wording]);
  const groups = useMemo(() => textGroups(overrides, t), [overrides, t]);
  const textCount = groups.reduce((s, g) => s + g.items.length, 0);

  const searching = q.trim().length > 0;
  const shownLinks = links.filter(l => matches(q, l.label, l.url));
  const shownSignup = signup.filter(s => matches(q, s.book, s.offer, s.url, hostLabel(s.host), "signup"));
  const shownGroups = groups.map(g => ({ ...g, items: g.items.filter(i => matches(q, i.title, i.body, g.title)) })).filter(g => g.items.length);
  const shownTexts = shownGroups.reduce((s, g) => s + g.items.length, 0);
  const nothing = searching && !shownLinks.length && !shownSignup.length && !shownTexts;
  const fail = () => setNotice(COPY_HELP);
  const jump = (id: string) => { const el = document.getElementById(id); if (el) el.scrollIntoView({ behavior: "smooth", block: "start" }); };

  if (!ready) return <div className="hq"><p className="hq-sub">Loading…</p></div>;

  return (
    <div className="hq">
      <header>
        <div className="hq-eyebrow">Links</div>
        <h1 className="hq-title">Every link and text, one tap away</h1>
        <p className="hq-sub">
          {plural(links.length, "saved link")} · {plural(signup.filter(s => s.url).length, "signup link")} · {plural(textCount, "text")}
        </p>
      </header>

      {err && <div className="banner" style={{ color: "var(--neg)" }}>{err}</div>}

      <div className="lk-tools">
        <div className="lk-search">
          <svg className="lk-search-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <circle cx="11" cy="11" r="7" /><path d="M20 20l-3.2-3.2" />
          </svg>
          <input type="search" className="input lk-search-input" value={q} onChange={e => setQ(e.target.value)}
            placeholder="Find a link or a text" aria-label="Find a link or a text" autoComplete="off" autoCorrect="off" spellCheck={false} enterKeyHint="search" />
          {searching && <button type="button" className="hq-linkbtn lk-clear" onClick={() => setQ("")}>Clear</button>}
        </div>
        {!searching && (
          <nav className="hq-seg lk-jump" aria-label="Jump to a section">
            <button type="button" onClick={() => jump("lk-yours")}>Your links</button>
            <button type="button" onClick={() => jump("lk-signup")}>Signup links</button>
            <button type="button" onClick={() => jump("lk-texts")}>Your texts</button>
          </nav>
        )}
      </div>

      {nothing && <p className="lk-empty">Nothing matches “{q.trim()}”. Try a sportsbook name, or a word from the text.</p>}

      {/* ── 1. Your links ── */}
      {(!searching || shownLinks.length > 0) && (
        <section id="lk-yours" className="lk-section">
          <div className="hq-h">
            <h2>Your links</h2>
            <span className="hq-h-note">{searching ? `${shownLinks.length} of ${links.length}` : "Saved here, on every device"}</span>
          </div>
          {!searching && (
            <form className="lk-add" onSubmit={add} noValidate>
              <input className="input" value={label} onChange={e => setLabel(e.target.value)} maxLength={MAX_LABEL}
                placeholder="Name it, e.g. Google Sheet" aria-label="Name for the link" autoComplete="off" />
              <input className="input" value={url} onChange={e => { setUrl(e.target.value); if (formErr) setFormErr(null); }}
                placeholder="Paste the link" aria-label="The link" aria-invalid={formErr ? true : undefined}
                inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="off" />
              <button type="submit" className="hq-chip due timed lk-btn" disabled={saving}>{saving ? "Saving…" : "Save link"}</button>
            </form>
          )}
          {!searching && formErr && <p className="hq-warn lk-formerr" role="alert">{formErr}</p>}
          {shownLinks.length ? (
            <ul className="hq-list">
              {shownLinks.map(l => (
                <li key={l.id} className="hq-row lk-row">
                  <span className="lk-mono" aria-hidden="true">{monogram(l.label)}</span>
                  <div className="lk-main">
                    <div className="hq-name lk-clip">{l.label}</div>
                    <div className="hq-meta lk-clip">{bare(l.url)}</div>
                  </div>
                  <div className="lk-act">
                    {removing === l.id ? (
                      <span className="lk-confirm" role="group" aria-label={`Remove ${l.label}?`}>
                        <span className="hq-meta">Remove?</span>
                        <button type="button" className="hq-linkbtn lk-yes" onClick={() => remove(l.id)}>Yes</button>
                        <button type="button" className="hq-linkbtn" onClick={() => setRemoving(null)}>No</button>
                      </span>
                    ) : (
                      <>
                        <a className="hq-chip due lk-btn" href={l.url} target="_blank" rel="noopener noreferrer">Open<span className="lk-sr"> {l.label}</span></a>
                        <CopyBtn label="Copy" what={`the link for ${l.label}`} run={() => copyText(l.url)} onFail={fail} />
                        <button type="button" className="hq-linkbtn lk-remove" onClick={() => setRemoving(l.id)}>Remove<span className="lk-sr"> {l.label}</span></button>
                      </>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="lk-empty">
              Nothing saved yet. Put the pages you open every day here: the Google Sheet, the PromoCo client list, Grok, a sportsbook's promotions page.
              Name it, paste the link, and it is one tap away on your phone and your computer.
            </p>
          )}
        </section>
      )}

      {/* ── 2. Signup links, straight from his texts ── */}
      {shownSignup.length > 0 && (
        <section id="lk-signup" className="lk-section">
          <div className="hq-h">
            <h2>Signup links</h2>
            <span className="hq-h-note">{searching ? `${shownSignup.length} of ${signup.length}` : "Pulled from your signup texts"}</span>
          </div>
          <ul className="hq-list">
            {shownSignup.map(s => (
              <li key={s.id} className="hq-row lk-row">
                <span className="lk-mono" aria-hidden="true">{monogram(s.book)}</span>
                <div className="lk-main">
                  <div className="hq-name lk-clip">{s.book}</div>
                  {s.offer && <div className="hq-next lk-clip lk-offer">{s.offer}</div>}
                  {s.url
                    ? <div className="hq-meta lk-clip">{hostLabel(s.host)} · {bare(s.url)}</div>
                    : <div className="hq-warn lk-nolink">No link saved</div>}
                </div>
                <div className="lk-act">
                  {s.url && <a className="hq-chip due lk-btn" href={s.url} target="_blank" rel="noopener noreferrer">Open<span className="lk-sr"> {s.book}</span></a>}
                  {s.url && <CopyBtn label="Copy link" what={`for ${s.book}`} run={() => copyText(s.url || "")} onFail={fail} />}
                  <CopyBtn label="Copy text" what={`for ${s.book}`} run={() => copyText(s.text)} onFail={fail} />
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* ── 3. Every text, as it would go out today ── */}
      {shownTexts > 0 && (
        <section id="lk-texts" className="lk-section">
          <div className="hq-h">
            <h2>Your texts</h2>
            <span className="hq-h-note">{searching ? `${shownTexts} of ${textCount}` : "Tap one to read it all"}</span>
          </div>
          <div className="lk-groups">
            {shownGroups.map(g => (
              <div key={g.id}>
                <h3 className="lk-group-h"><span>{g.title}</span>{g.note && <span>{g.note}</span>}</h3>
                <ul className="hq-list">
                  {g.items.map(i => {
                    const open = openText === i.id;
                    const img = i.image;
                    return (
                      <li key={i.id} className={`hq-row lk-row lk-text${open ? " open" : ""}`}>
                        <button type="button" className="lk-toggle" aria-expanded={open} aria-controls={`lk-full-${i.id}`} onClick={() => setOpenText(open ? null : i.id)}>
                          <span className="lk-toggle-head">
                            <Chevron />
                            <span className="hq-name">{i.title}</span>
                            {img && <span className="hq-tag">Picture</span>}
                            {i.edited && <span className="hq-tag">Your wording</span>}
                            {i.draft && !i.edited && <span className="hq-tag">Draft</span>}
                            {i.perClient && <span className="hq-tag">Adds their apps on Home</span>}
                          </span>
                          {!open && <span className="lk-preview">{i.body.replace(/\s*\n+\s*/g, " ")}</span>}
                        </button>
                        <div className="lk-act">
                          {img && <img className="lk-thumb" src={img} alt="" loading="lazy" />}
                          {img && <CopyBtn label="Copy picture" what={`for ${i.title}`} run={() => copyPicture(img)} onFail={() => setNotice("Couldn't copy the picture. Open the text, press and hold the picture, then choose Copy.")} />}
                          <CopyBtn label="Copy text" tone="due" what={`for ${i.title}`} run={() => copyText(i.body)} onFail={fail} />
                        </div>
                        {open && (
                          <div className="lk-full" id={`lk-full-${i.id}`}>
                            {img && (
                              <div className="hq-pic">
                                <img src={img} alt={`The picture that goes with the ${i.title} text`} />
                                <div className="hq-pic-side">
                                  <p className="hq-why">This text goes with a picture. Messages can't open with one attached, so copy the picture, then paste it into the text.</p>
                                </div>
                              </div>
                            )}
                            <div className="hq-bubble">{i.body}</div>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        </section>
      )}

      {notice && <div className="lk-toast" role="status">{notice}</div>}
    </div>
  );
}
