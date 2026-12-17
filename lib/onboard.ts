// Onboarding pipeline rules. Plain functions with no imports, so they can be checked on their own.
//
// A referral moves through six stages:
//   Added → Welcome sent → Replied → FanDuel signed up → DraftKings signed up → First bet
// The first FanDuel bet makes them live, and they leave Onboarding by themselves.
//
// Progress is stored as rows in task_marks with kinds that start "ob_". The older lead_steps
// table only accepts five step names (call, form, venmo, links, funded), so it cannot hold these.

export const OB_STAGES = ["Added", "Welcome sent", "Replied", "FanDuel signed up", "DraftKings signed up", "First bet"];
export const OB_SHORT = ["Added", "Welcome", "Replied", "FanDuel", "DraftKings", "First bet"];

export const OB_KIND = {
  welcome: "ob_welcome",     // the welcome text went out
  replied: "ob_replied",     // they answered
  fdSent: "ob_fd_sent",      // the FanDuel signup text went out
  fd: "ob_fd",               // FanDuel signed up
  dkSent: "ob_dk_sent",      // the DraftKings signup text went out
  dk: "ob_dk",               // DraftKings signed up
  venmo: "ob_venmo_sent",    // the Venmo check went out (a note on the person, not a stage)
};
/** Ticks in the order they happen. Undo removes the last one that exists. */
export const OB_ORDER: string[] = [OB_KIND.welcome, OB_KIND.replied, OB_KIND.fdSent, OB_KIND.fd, OB_KIND.dkSent, OB_KIND.dk];
export const OB_ALL_KINDS: string[] = [...OB_ORDER, OB_KIND.venmo];
export const OB_KIND_LABEL: Record<string, string> = {
  [OB_KIND.welcome]: "Welcome sent",
  [OB_KIND.replied]: "Replied",
  [OB_KIND.fdSent]: "FanDuel signup sent",
  [OB_KIND.fd]: "FanDuel signed up",
  [OB_KIND.dkSent]: "DraftKings signup sent",
  [OB_KIND.dk]: "DraftKings signed up",
  [OB_KIND.venmo]: "Venmo check sent",
};
/** task_marks only allows texted / done / skipped: texted for a text that went out, done for a tick. */
export const statusFor = (kind: string): "texted" | "done" => (kind === OB_KIND.welcome || kind.endsWith("_sent") ? "texted" : "done");

/** Waiting on someone this many days or more shows as a warning. */
export const WAIT_WARN_DAYS = 3;

export interface ObMark { client_id: string; kind: string; due_on: string; status?: string | null; created_at?: string | null }
export type ObAction = "send_welcome" | "mark_replied" | "send_fanduel" | "fanduel_done" | "send_draftkings" | "draftkings_done" | "first_bet";
export interface ObState {
  stage: number;                 // index into OB_STAGES, 0 to 4 (5 never shows: they are live)
  stageLabel: string;
  done: boolean[];               // one per OB_STAGES entry
  action: ObAction;              // what the one main button does
  button: string;                // what it says
  alt: { action: ObAction; button: string } | null;   // the smaller button beside it
  whose: "you" | "them";         // your move, or waiting on them
  since: string | null;          // the day the current wait started
  days: number;                  // whole days since then
  overdue: boolean;              // waiting on them WAIT_WARN_DAYS or more
  line: string;                  // "Welcome sent 3 days ago · no reply yet"
  lastKind: string | null;       // the tick an undo would remove
}

// ── Dates (YYYY-MM-DD, no time zones involved) ──
const utc = (iso: string) => { const [y, m, d] = iso.slice(0, 10).split("-").map(Number); return Date.UTC(y, m - 1, d); };
export const daysFrom = (from: string, to: string) => Math.max(0, Math.round((utc(to) - utc(from)) / 86400000));
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const shortDay = (iso: string) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}`;
export const ago = (days: number) => (days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`);

/** Where one person stands, from their ticks. A later tick implies the earlier ones. */
export function obState(marks: ObMark[], addedOn: string | null, today: string): ObState {
  const latest = (kind: string) => marks.reduce<string | null>((m, x) => (x.kind === kind && (!m || x.due_on > m) ? x.due_on : m), null);
  const w = latest(OB_KIND.welcome), r = latest(OB_KIND.replied), fs = latest(OB_KIND.fdSent);
  const f = latest(OB_KIND.fd), ds = latest(OB_KIND.dkSent), d = latest(OB_KIND.dk);

  const dkDone = !!d;
  const fdDone = !!f || !!ds || dkDone;
  const replied = !!r || !!fs || fdDone;
  const welcomed = !!w || replied;
  const stage = dkDone ? 4 : fdDone ? 3 : replied ? 2 : welcomed ? 1 : 0;
  const done = [true, welcomed, replied, fdDone, dkDone, false];
  const lastKind = [...OB_ORDER].reverse().find(k => !!latest(k)) || null;
  // When a step was implied, not ticked, fall back to the newest tick we do have.
  const newest = OB_ORDER.map(latest).reduce<string | null>((m, x) => (x && (!m || x > m) ? x : m), null);

  const make = (action: ObAction, button: string, whose: "you" | "them", sinceRaw: string | null, what: string, tail: string,
    alt: { action: ObAction; button: string } | null): ObState => {
    const since = sinceRaw || newest || addedOn;
    const days = since ? daysFrom(since, today) : 0;
    const line = `${what}${since ? ` ${ago(days)}` : ""}${tail ? ` · ${tail}` : ""}`;
    return { stage, stageLabel: OB_STAGES[stage], done, action, button, alt, whose, since, days, overdue: whose === "them" && days >= WAIT_WARN_DAYS, line, lastKind };
  };

  if (stage === 0) return make("send_welcome", "Send welcome", "you", addedOn, "Added", "", null);
  if (stage === 1) return make("mark_replied", "Mark replied", "them", w, "Welcome sent", "no reply yet", null);
  if (stage === 2) {
    return fs
      ? make("fanduel_done", "FanDuel done", "them", fs, "FanDuel signup sent", "not signed up yet", { action: "send_fanduel", button: "Resend" })
      : make("send_fanduel", "Send FanDuel signup", "you", r, "Replied", "", { action: "fanduel_done", button: "FanDuel done" });
  }
  if (stage === 3) {
    return ds
      ? make("draftkings_done", "DraftKings done", "them", ds, "DraftKings signup sent", "not signed up yet", { action: "send_draftkings", button: "Resend" })
      : make("send_draftkings", "Send DraftKings signup", "you", f, "FanDuel signed up", "", { action: "draftkings_done", button: "DraftKings done" });
  }
  return make("first_bet", "Open client", "you", d, "DraftKings signed up", "ready for the first FanDuel bet", null);
}

// ── Referrers ──
export interface RefPerson { id: string; name: string; referred_by: string | null; inOnboarding: boolean; live: boolean }
export interface RefGroup { name: string; sent: number; onboarding: number; live: number; people: RefPerson[] }
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/** Everyone grouped by who referred them. Spelling and capitals are ignored; the most common spelling is shown. */
export function groupReferrers(people: RefPerson[]): RefGroup[] {
  const by = new Map<string, { spellings: Map<string, number>; people: RefPerson[] }>();
  people.forEach(p => {
    const raw = (p.referred_by || "").trim().replace(/\s+/g, " ");
    if (!raw) return;
    const g = by.get(norm(raw)) || { spellings: new Map<string, number>(), people: [] };
    g.spellings.set(raw, (g.spellings.get(raw) || 0) + 1);
    g.people.push(p);
    by.set(norm(raw), g);
  });
  return Array.from(by.values()).map(g => ({
    name: Array.from(g.spellings.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0],
    sent: g.people.length,
    onboarding: g.people.filter(p => p.inOnboarding).length,
    live: g.people.filter(p => p.live).length,
    people: g.people.slice().sort((a, b) => a.name.localeCompare(b.name)),
  })).sort((a, b) => b.onboarding - a.onboarding || b.sent - a.sent || b.live - a.live || a.name.localeCompare(b.name));
}

// ── Adding a referral ──
export interface ReferralInput { name: string; phone: string; state: string; referred_by: string }
export interface ReferralRow { name: string; phone: string | null; state: string | null; referred_by: string | null; status: "active" }
/** Exactly one of the two is set: the row to save, or what to fix. */
export interface ReferralCheck { row: ReferralRow | null; error: string | null }

/** Checks the Add a referral form. `existing` is every client already in Hedgewise, closed ones included. */
export function checkReferral(input: ReferralInput, existing: { name: string; status: string | null }[]): ReferralCheck {
  const name = input.name.trim().replace(/\s+/g, " ");
  const no = (error: string): ReferralCheck => ({ row: null, error });
  if (name.length < 2) return no("Add their name.");
  const twin = existing.find(c => norm(c.name) === norm(name));
  if (twin) return no(`${twin.name} is already in Hedgewise${twin.status === "active" ? "" : " (archived)"}. If this is someone else, add a middle initial.`);
  const digits = input.phone.replace(/\D/g, "");
  if (input.phone.trim() && !(digits.length === 10 || (digits.length === 11 && digits[0] === "1"))) return no("That phone number needs 10 digits. Leave it blank if you don't have it yet.");
  const state = input.state.trim().toUpperCase();
  if (state && !/^[A-Z]{2}$/.test(state)) return no("State is two letters, like VA.");
  const ten = digits.length === 11 ? digits.slice(1) : digits;
  return {
    error: null,
    row: {
      name,
      phone: ten ? `+1${ten}` : null,   // the same shape every other client's number is saved in
      state: state || null,
      referred_by: input.referred_by.trim().replace(/\s+/g, " ") || null,
      status: "active",
    },
  };
}

/** {first} in a saved text becomes their first name. Texts without it are sent as written. */
export const fillFirst = (text: string, name: string) => text.split("{first}").join(name.trim().split(/\s+/)[0] || "");
