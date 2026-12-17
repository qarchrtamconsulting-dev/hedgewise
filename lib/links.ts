// Links chapter: Quinn's own saved links, the signup links that sit inside his texts, and every text in one place.
// Plain functions; the only import is the saved wording in lib/command.
import { TEMPLATES, fillText } from "@/lib/command";
import type { Template } from "@/lib/command";

export interface SavedLink { id: string; label: string; url: string }
export interface SignupLink { id: string; book: string; offer: string | null; url: string | null; host: string | null; text: string }
export interface TextItem {
  id: string; title: string; body: string; image: string | null;
  edited: boolean;      // Quinn changed the wording on Home
  draft: boolean;       // not his own words yet
  perClient: boolean;   // has a part that is filled in for each client (their apps), left out here
}
export interface TextGroup { id: string; title: string; note: string; items: TextItem[] }
export interface UrlCheck { url: string | null; error: string | null }

/** Where the saved links live: one row in app_settings, the value is a JSON array of SavedLink. */
export const LINKS_KEY = "hq_links";
export const MAX_LINKS = 100;
export const MAX_LABEL = 60;

/** The address if it is a real web link (http or https), otherwise null. Nothing else is ever opened. */
export function safeHref(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return (u.protocol === "https:" || u.protocol === "http:") && u.hostname ? u.href : null;
  } catch { return null; }
}

const URL_RE = /https?:\/\/[^\s<>"'`]+/i;
/** The first web link in a text, as written (a full stop or bracket after it is not part of the link). */
export function firstUrl(text: string | null | undefined): string | null {
  const m = (text || "").match(URL_RE);
  if (!m) return null;
  const raw = m[0].replace(/[),.;:!?\]]+$/, "");
  return safeHref(raw) ? raw : null;
}

export function hostOf(url: string | null | undefined): string | null {
  try { return new URL(url || "").hostname.replace(/^www\./i, "") || null; } catch { return null; }
}
const HOST_NAMES: Record<string, string> = {
  "apps.apple.com": "App Store", "play.google.com": "Google Play",
  "docs.google.com": "Google Docs", "drive.google.com": "Google Drive",
};
export const hostLabel = (host: string | null | undefined) => (host && HOST_NAMES[host]) || host || "";

/**
 * Checks a link Quinn typed or pasted. Only http and https pass; javascript:, data:, mailto: and the rest are
 * turned away, not repaired. A bare address ("docs.google.com/...") gets https:// put in front.
 */
export function cleanUrl(input: string | null | undefined): UrlCheck {
  const raw = (input || "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!raw) return { url: null, error: "Paste the link first." };
  if (/\s/.test(raw)) return { url: null, error: "A link can't have spaces in it." };
  const hasScheme = /^https?:\/\//i.test(raw);
  const notWeb = "Only web links work here. They start with https://";
  // "something:" that isn't a port number names another kind of link.
  if (!hasScheme && (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(raw) || raw.includes("://"))) return { url: null, error: notWeb };
  let u: URL;
  try { u = new URL(hasScheme ? raw : `https://${raw}`); } catch { return { url: null, error: "That doesn't look like a web link." }; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return { url: null, error: notWeb };
  if (!u.hostname.includes(".") || u.username || u.password) return { url: null, error: "That doesn't look like a web link." };
  return { url: u.href, error: null };
}

export const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

/** Reads the stored list. Anything that isn't a clean web link is dropped rather than shown. */
export function parseSaved(value: string | null | undefined): SavedLink[] {
  if (!value) return [];
  try {
    const arr = JSON.parse(value);
    if (!Array.isArray(arr)) return [];
    const out: SavedLink[] = [];
    const seen = new Set<string>();
    for (const x of arr) {
      if (!x || typeof x.url !== "string") continue;
      const href = safeHref(x.url);
      if (!href) continue;
      let id = typeof x.id === "string" && x.id ? x.id : newId();
      while (seen.has(id)) id = newId();
      seen.add(id);
      const label = (typeof x.label === "string" ? x.label : "").trim().slice(0, MAX_LABEL) || hostLabel(hostOf(href)) || "Link";
      out.push({ id, label, url: href });
      if (out.length >= MAX_LINKS) break;
    }
    return out;
  } catch { return []; }
}

/** The promotion named on the first line of a signup text ('Hardrock Sportsbook: "Up to $1,000"' → Up to $1,000). */
function offerOf(text: string): string | null {
  const first = (text || "").split("\n").map(s => s.trim()).find(Boolean) || "";
  if (!first || /^https?:\/\//i.test(first)) return null;
  const i = first.indexOf(":");
  if (i < 0) return null;
  const rest = first.slice(i + 1).replace(/^\s*promotion:?\s*/i, "").trim().replace(/^["“”']+|["“”']+$/g, "").trim();
  return rest || null;
}

/** One entry per sportsbook, pulled from Quinn's signup texts (ids starting pack_). */
export function signupLinks(textOf: (id: string) => string = id => TEMPLATES[id].text): SignupLink[] {
  return Object.values(TEMPLATES).filter(t => t.id.startsWith("pack_")).map(t => {
    const text = textOf(t.id);
    const url = firstUrl(text);
    return { id: t.id, book: t.title.replace(/\s+signup$/i, ""), offer: offerOf(text), url, host: url ? hostOf(url) : null, text };
  });
}

const FD_WEEK = ["fd_zero_refund", "proof_tts", "wd_fd_all", "dm_fd", "proof_ask"];
const HIDDEN = new Set(["heads_up"]);   // an unused draft, not one of his texts

/** Every text, grouped the way he uses them. Saved wording wins; {DAY} becomes today's weekday when a date is given. */
export function textGroups(overrides: Record<string, string> = {}, today = ""): TextGroup[] {
  const item = (t: Template): TextItem => {
    const raw = overrides[t.id] ?? t.text;
    const filled = today ? fillText(raw, today, today) : raw;
    // Anything still in {BRACES} is filled in per client elsewhere (the list of their apps). This page isn't about
    // one client, so that part is left out rather than shown as a code.
    const perClient = !!today && /\{[A-Z_]+\}/.test(filled);
    return {
      id: t.id, title: t.title, body: perClient ? filled.replace(/\n?\{[A-Z_]+\}/g, "").trim() : filled,
      image: t.image || null, edited: overrides[t.id] != null && overrides[t.id] !== t.text,
      draft: t.status === "draft", perClient,
    };
  };
  const all = Object.values(TEMPLATES).filter(t => !HIDDEN.has(t.id));
  const fd = FD_WEEK.map(id => TEMPLATES[id]).filter(Boolean);
  const inFd = new Set(fd.map(t => t.id));
  const rest = all.filter(t => !inFd.has(t.id));
  const groups: TextGroup[] = [
    { id: "fd", title: "FanDuel week", note: "In the order they go out", items: fd.map(item) },
    { id: "signups", title: "Signups", note: "One per sportsbook", items: rest.filter(t => t.id.startsWith("pack_")).map(item) },
    { id: "withdrawals", title: "Withdrawals", note: "One per sportsbook", items: rest.filter(t => t.id.startsWith("wd_")).map(item) },
    { id: "other", title: "Other", note: "", items: rest.filter(t => !t.id.startsWith("pack_") && !t.id.startsWith("wd_")).map(item) },
  ];
  return groups.filter(g => g.items.length);
}

/** True when every word typed appears somewhere in the fields. An empty search matches everything. */
export function matches(q: string, ...fields: (string | null | undefined)[]): boolean {
  const terms = (q || "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  const hay = fields.filter(Boolean).join("\n").toLowerCase();
  return terms.every(t => hay.includes(t));
}

/** Two letters for the little tile next to a name: DraftKings → DK, Hard Rock → HR, Caesars → CA. */
export function monogram(name: string): string {
  const caps = (name || "").match(/[A-Z0-9]/g) || [];
  if (caps.length >= 2) return caps.slice(0, 2).join("");
  const plain = (name || "").replace(/[^a-z0-9]/gi, "");
  return (plain.slice(0, 2) || "··").toUpperCase();
}
