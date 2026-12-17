// Quinn's promo map as rules: what each active client needs next, and the texts that go with each step.
// Source: the Dec 16, 2026 rules export from the CRM build (claude/grok-rules-export.md in the project).
// Plain functions with no imports, so the rules can be run and checked on their own.
//
//  Day 1        FanDuel min loss vs DraftKings
//  Day 2+       theScore Bet $1K risk-free bet (signup pack)
//  RFB + 3 days theScore $250 deposit match
//  Days 8–30    FanDuel pays a deposit match on Tue/Thu/Sun. Two beats per window:
//                 the day before (Mon/Wed/Sat): FanDuel refund to $0 with a screenshot, so the
//                 same money can go back in for the match;
//                 the day itself: promo check (FanDuel rewards screen recording + DraftKings screenshot),
//                 then the withdraw-all text for the clients Quinn knows got a promotion
//  Day 16+      Hard Rock $1,500 risk-free bet
//  Day 23+      Fanatics bet match
//  Day 26+      Caesars $250 boost
//  Day 30+      wrap-up: FanDuel refund / withdraw-to-zero, other books, closeout
//
// A step stays on a client until the matching play is logged.

// ── Dates are YYYY-MM-DD strings: local calendar days, no time zones ──
const utc = (iso: string) => { const [y, m, d] = iso.slice(0, 10).split("-").map(Number); return Date.UTC(y, m - 1, d); };
export const addDays = (iso: string, n: number) => new Date(utc(iso) + n * 86400000).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((utc(to) - utc(from)) / 86400000);
export const weekday = (iso: string) => new Date(utc(iso)).getUTCDay();            // 0 Sun … 6 Sat
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const weekdayName = (iso: string) => DAY_NAMES[weekday(iso)];
/** "2026-12-17" -> "Thu Dec 17" */
export const shortDay = (iso: string) => {
  const d = new Date(utc(iso));
  return `${DAY_NAMES[d.getUTCDay()].slice(0, 3)} ${d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}`;
};
/** The next Tuesday, Thursday or Sunday, counting today. */
export const nextWindow = (iso: string) => {
  for (let i = 0; i < 7; i++) { const d = addDays(iso, i); if ([0, 2, 4].includes(weekday(d))) return d; }
  return iso;
};

export const WINDOW_FIRST_DAY = 8;
export const WINDOW_LAST_DAY = 30;
export const HARD_ROCK_DAY = 16;
export const FANATICS_DAY = 23;
export const CAESARS_DAY = 26;
export const WRAP_DAY = 30;
export const THESCORE_MATCH_DELAY = 3;
/** A theScore match that is this many days overdue stops being listed (it was likely never offered or never logged). */
const MATCH_GIVE_UP_DAYS = 7;

// ── Plays ──
export interface RawPlay {
  status: string; promo: string | null; book: string | null; placed_on: string | null;
  legs?: { book: string | null; side: string; event_time: string | null }[] | null;
}

/** Book names as they appear in promo text ("fd 500 fb", "tsb 1k rfb", "hr 1.5k rfb"), in the app's spelling. */
const BOOK_WORDS: [RegExp, string][] = [
  [/\b(fd|fanduel)\b/i, "FanDuel"],
  [/\b(dk|draftkings|draft kings)\b/i, "DraftKings"],
  [/\b(tsb|thescore|the score|espn)\b/i, "theScore Bet"],
  [/\b(mgm|betmgm)\b/i, "BetMGM"],
  [/\b(czr|caesars?)\b/i, "Caesars"],
  [/\b(br|betrivers)\b/i, "BetRivers"],
  [/\b(bet ?365|365)\b/i, "Bet365"],
  [/\bfanatics\b/i, "Fanatics"],
  [/\b(hr|hard ?rock)\b/i, "Hard Rock"],
];
const isCasino = (promo: string) => /casino|borgata|holl?y?wood|lossback/i.test(promo);

/** Which book's offer a play used: named in the promo text, else the play's own book, else its promo-side bet. */
export function offerBook(p: RawPlay): string | null {
  const promo = p.promo || "";
  let best: { name: string; at: number } | null = null;
  for (const [re, name] of BOOK_WORDS) {
    const m = re.exec(promo);
    if (m && (!best || m.index < best.at)) best = { name, at: m.index };
  }
  if (best) return best.name;
  if (p.book) return p.book === "ESPN Bet" ? "theScore Bet" : p.book;
  const leg = (p.legs || []).find(l => l.side === "promo" && l.book);
  return leg ? leg.book : null;
}
const dateOf = (p: RawPlay) => {
  if (p.placed_on) return p.placed_on.slice(0, 10);
  const first = (p.legs || []).map(l => l.event_time).filter(Boolean).map(t => (t as string).slice(0, 10)).sort()[0];
  return first || null;
};

// ── Steps ──
export type StepId = "day1" | "tsb_rfb" | "tsb_match" | "fd_zero" | "fd_window" | "fd_promo" | "hard_rock" | "fanatics" | "caesars" | "wrap";

export interface Step {
  id: StepId;
  /** Short name for a button. */
  label: string;
  /** One line on why it is due. */
  why: string;
  /** The text that goes with it; null when there is no saved wording (Day 1). */
  templateId: string | null;
  /** Changes today's or tomorrow's action. */
  urgent?: boolean;
  /** Tied to today: it loses value if it waits (the window beats, the theScore match). The rest are open until done. */
  timed?: boolean;
  /** Not due today yet: it belongs to a coming day (see `on`). */
  upcoming?: boolean;
  /** The day this step is for, when it is tied to one (the Tue/Thu/Sun window beats). */
  on?: string;
}

export const PLAYED_BOOKS = ["FanDuel", "theScore Bet", "Hard Rock", "Fanatics", "Caesars"] as const;

export interface ClientState {
  /** First FanDuel bet; when there is none, the first dated play (startIsGuess). */
  start: string | null;
  startIsGuess: boolean;
  /** Promo day today: the start date is day 1. */
  day: number | null;
  lastPlay: string | null;
  /** Which sportsbooks the client already has a bet on (promo or hedge side). */
  played: Record<string, boolean>;
  /** Books the client has any bet on (for withdrawal texts). */
  books: string[];
  steps: Step[];
  /** "FanDuel window closes within 24h", "FanDuel window opens tomorrow". */
  alerts: string[];
  /** The Tue/Thu/Sun this client's promo check is for, when they are inside days 8–30 on it. */
  windowOn: string | null;
}

export function clientState(raw: RawPlay[], today: string): ClientState {
  const plays = raw.filter(p => p.status !== "void" && p.status !== "sent").map(p => ({
    promo: p.promo || "",
    date: dateOf(p),
    offer: offerBook(p),
    casino: isCasino(p.promo || ""),
    anyFanDuel: p.book === "FanDuel" || (p.legs || []).some(l => l.book === "FanDuel"),
    legBooks: (p.legs || []).map(l => l.book).filter(Boolean) as string[],
  }));
  const sports = plays.filter(p => !p.casino);
  const minDate = (xs: { date: string | null }[]) => xs.reduce<string | null>((m, p) => (p.date && (!m || p.date < m) ? p.date : m), null);
  const maxDate = (xs: { date: string | null }[]) => xs.reduce<string | null>((m, p) => (p.date && (!m || p.date > m) ? p.date : m), null);

  const fanDuelStart = minDate(plays.filter(p => p.anyFanDuel));
  const firstPlay = minDate(plays);
  const start = fanDuelStart || firstPlay;
  const day = start ? daysBetween(start, today) + 1 : null;

  const played: Record<string, boolean> = {};
  // "Has the book" = any bet on it, promo or hedge: a client who has hedged on Fanatics already has the app.
  // FanDuel and theScore count from their sportsbook plays (Day 1 and the risk-free bet are sportsbook offers);
  // the later books also count casino plays, since Fanatics Casino or Hard Rock casino means the account exists.
  PLAYED_BOOKS.forEach(b => {
    const pool = b === "FanDuel" || b === "theScore Bet" ? sports : plays;
    played[b] = pool.some(p => p.offer === b || p.legBooks.includes(b));
  });
  const books = Array.from(new Set(plays.flatMap(p => [p.offer, ...p.legBooks]).filter(Boolean) as string[]));

  const theScore = sports.filter(p => p.offer === "theScore Bet");
  const theScoreFirst = minDate(theScore);
  const matchDone = theScore.length >= 2 || theScore.some(p => /250|match|credit/i.test(p.promo));
  const matchDue = theScoreFirst ? addDays(theScoreFirst, THESCORE_MATCH_DELAY) : null;

  const win = nextWindow(today);
  const winDay = start ? daysBetween(start, win) + 1 : null;
  const inWindow = played.FanDuel && winDay != null && winDay >= WINDOW_FIRST_DAY && winDay <= WINDOW_LAST_DAY;
  const windowLogged = sports.some(p => (p.offer === "FanDuel" || p.offer === "DraftKings") && p.date === win);

  const steps: Step[] = [];
  const alerts: string[] = [];

  if (!played.FanDuel) {
    // Nothing else is due until the Day 1 bet exists (casino-only clients land here too).
    steps.push({ id: "day1", label: "Day 1 bet", why: start ? "FanDuel min loss vs DraftKings · no FanDuel bet logged yet" : "FanDuel min loss vs DraftKings · confirm the start date", templateId: null });
    return { start, startIsGuess: !fanDuelStart, day, lastPlay: maxDate(plays), played, books, steps, alerts, windowOn: null };
  }

  if (day != null && day >= 2 && !played["theScore Bet"]) {
    steps.push({ id: "tsb_rfb", label: "theScore signup", why: `$1K risk-free bet · day ${day}`, templateId: "pack_tsb" });
  }
  if (played["theScore Bet"] && !matchDone && matchDue && matchDue <= today && daysBetween(matchDue, today) <= MATCH_GIVE_UP_DAYS) {
    const late = daysBetween(matchDue, today);
    steps.push({ id: "tsb_match", label: "theScore $250 match", why: late === 0 ? "Due today · 3 days after the risk-free bet" : `Due ${shortDay(matchDue)} · not logged yet`, templateId: "dm_tsb", urgent: late <= 2, timed: true });
  }
  // The Tue/Thu/Sun window has two beats: withdraw to $0 the day before, then the promo check on the day.
  const untilWin = daysBetween(today, win);
  const zeroOn = addDays(win, -1);
  if (inWindow && !windowLogged && untilWin === 0) {
    steps.push({ id: "fd_window", label: "FanDuel promo check", why: `Deposit match day · day ${winDay}`, templateId: "proof_tts", on: win, timed: true });
    // Only for the clients who turn out to have a promotion today; Quinn picks them.
    steps.push({ id: "fd_promo", label: "FanDuel promotion", why: `If they have one today · day ${winDay}`, templateId: "wd_fd_all", on: win });
  }
  if (inWindow && !windowLogged && untilWin === 1) {
    steps.push({ id: "fd_zero", label: "FanDuel withdrawal", why: `To $0 before ${weekdayName(win)}'s deposit match`, templateId: "fd_zero_refund", on: win, timed: true });
  }
  if (day != null && day >= HARD_ROCK_DAY && !played["Hard Rock"]) {
    steps.push({ id: "hard_rock", label: "Hard Rock signup", why: `$1,500 risk-free bet · day ${day}`, templateId: "pack_hr" });
  }
  if (day != null && day >= FANATICS_DAY && !played.Fanatics) {
    steps.push({ id: "fanatics", label: "Fanatics signup", why: `Bet match · day ${day}`, templateId: "pack_fanatics" });
  }
  if (day != null && day >= CAESARS_DAY && !played.Caesars) {
    steps.push({ id: "caesars", label: "Caesars signup", why: `$250 boost · day ${day}`, templateId: "pack_czr" });
  }
  if (day != null && day >= WRAP_DAY) {
    steps.push({ id: "wrap", label: "Wrap-up withdrawal", why: `Day ${day} · start wrapping up`, templateId: "wd_fd_refund" });
  }
  if (inWindow && !windowLogged && untilWin === 1) {
    steps.push({ id: "fd_window", label: "FanDuel promo check", why: `${weekdayName(win)} · day ${winDay}`, templateId: "proof_tts", upcoming: true, on: win });
  }
  if (inWindow && !windowLogged && untilWin >= 2) {
    steps.push({ id: "fd_zero", label: "FanDuel withdrawal", why: `${weekdayName(zeroOn)}, before ${weekdayName(win)}'s deposit match`, templateId: "fd_zero_refund", upcoming: true, on: win });
  }

  if (day === WINDOW_LAST_DAY - 1 || day === WINDOW_LAST_DAY) alerts.push("FanDuel window closes within 24h");
  if (day === WINDOW_FIRST_DAY - 1) alerts.push("FanDuel window opens tomorrow");

  return { start, startIsGuess: !fanDuelStart, day, lastPlay: maxDate(plays), played, books, steps, alerts, windowOn: inWindow ? win : null };
}

// ── Texts ──
// verbatim = Quinn's exact wording; secondhand = his text as quoted by another bot; draft = written for him, not signed off.
export interface Template {
  id: string; title: string; status: "verbatim" | "secondhand" | "draft"; text: string;
  /** A picture that goes out with the text (path under /public). Messages can't be opened with one attached, so it is copied and pasted in. */
  image?: string;
}

const T = (id: string, title: string, status: Template["status"], text: string, image?: string): Template => ({ id, title, status, text, ...(image ? { image } : {}) });

export const TEMPLATES: Record<string, Template> = Object.fromEntries([
  T("proof_tts", "Tue/Thu/Sun promo check", "secondhand",
    "Happy {DAY}! can you please login to fanduel, click rewards at the bottom, scroll down and screen record the promotions you see\n\nWe also want a screenshot of your draft kings homescreen please!"),
  T("proof_ask", "Screenshot once it's in", "verbatim", "send me a screenshot once it's in."),
  T("heads_up", "Nothing today", "draft", "Nothing today, next play around {NEXT_DAY}!"),
  T("dm_fd", "FanDuel deposit match", "secondhand",
    "In FanDuel:\n-Click \"opt in\" to the deposit match\n-Click Green deposit now button\n-Deposit $500 into FanDuel"),
  T("dm_tsb", "theScore deposit match", "verbatim",
    "Hi there! can you please login to score bet and look for this deposit match", "/guides/thescore-deposit-match.jpg"),
  T("pack_tsb", "theScore Bet signup", "verbatim",
    "The Score Bet: Promotion: $1K Risk Free Bet\n1.) Please press the link below to Download and signup for The Score Bet\n- Please Deposit $1,000 from Venmo / debit card\n\nhttps://apps.apple.com/us/app/thescore-bet-sportsbook-casino/id6463805689"),
  T("pack_czr", "Caesars signup", "verbatim",
    "Caesars Sportsbook: Promotion $1, Double Your Winnings\n1.) Please Download and signup for Caesars Sportsbook\n2.) When it asks you to select a promotion, select the \u201cbet $1, double your winnings 10x\u201d promotion: \n3.) Go ahead and deposit $251 via Venmo / debit card\n\nhttps://apps.apple.com/us/app/caesars-sportsbook/id1413099571?ppid=c144c06d-284d-473a-940e-201852daf718"),
  T("pack_dk", "DraftKings signup", "verbatim",
    "Draft Kings Sportsbook: Promotion Bet $5 Get $150 Bonus Bets\n1.) Please download and signup for DraftKings Sportsbook, selecting the \u201cJoin now\u201d and creating an account is easiest.\n2.) Skip the deposit unless instructed otherwise.\nhttps://apps.apple.com/us/app/draftkings-sports-casino/id1375031369"),
  T("pack_hr", "Hard Rock signup", "draft",
    "Hard Rock Sportsbook: Promotion: $1,500 Risk Free Bet\n1.) Please download and signup for Hard Rock Bet, selecting \u201cJoin now\u201d and creating an account is easiest.\n2.) After signup please deposit $1,500 from Venmo / debit card\n\n[APP STORE LINK]"),
  T("pack_fanatics", "Fanatics signup", "draft",
    "Fanatics Sportsbook: Promotion [AMOUNT]\n1.) Please download and signup for Fanatics Sportsbook, selecting \u201cJoin now\u201d and creating an account is easiest.\n2.) Skip the deposit unless instructed otherwise.\n\n[APP STORE LINK]"),
  // Quinn's two FanDuel window texts, as he pasted them on Dec 16.
  T("fd_zero_refund", "FanDuel refund to zero (Mon/Wed/Sat)", "verbatim",
    "Hi there! Can you please login to Fanduel\n-Click the person icon in the top right\n-click withdraw\n-click refund\n-click refund\n-confirm refund\n\nAnd grab screenshot please! We want the balance to be zero!"),
  T("wd_fd_all", "FanDuel withdraw all (has a promotion)", "verbatim",
    "Hi there! Can you please login to FanDuel and withdraw all money\n\n- Select the person icon in the top right\n- withdrawal\n- blue withdraw button\n- select 100%\n- confirm withdraw"),
  T("wd_fd_refund", "FanDuel withdraw and refund (wrap-up)", "verbatim",
    "Hi there! Can you please login to FanDuel and withdraw all money\n\n- Select the person icon in the top right\n- withdrawal\n- blue withdraw button\n- select 100%\n- confirm withdraw\n\n**select withdrawal again\n-click refund \n-we want account balance to be zero!"),
  T("wd_dk", "DraftKings withdrawal", "verbatim",
    "Hi there! Can you please login to DraftKings and withdraw all money\n\n- Click the person icon in the top right\n- Select withdraw\n- Select withdraw\n- Type in the amount \n- Confirm withdrawal"),
  T("wd_tsb", "theScore withdrawal", "verbatim",
    "Hi there! Can you please login to The Score Bet and withdraw all money\n\n- Click your initials in the top right\n- Click Withdraw\n- Withdraw the balance"),
  T("wd_czr", "Caesars withdrawal", "verbatim",
    "Hi there! Can you please login to Caesars and withdraw all money\n\n- Click your initials in the top right\n- Click Withdraw\n- Withdraw the balance"),
  T("wd_fanatics", "Fanatics withdrawal", "verbatim",
    "Hi there! Can you please login to Fanatics and withdraw all money\n\n- Select the person icon in the top right\n- withdrawal\n- select custom\n-type in full withdrawable amount \n- confirm withdraw"),
  T("wd_hr", "Hard Rock withdrawal", "verbatim",
    "Hi there! Can you please login to Hardrock and withdraw all money\n\n- Select the account icon in the bottom right\n- withdraw\n- type in full balance\n- withdraw all money"),
  T("wd_mgm", "BetMGM withdrawal", "verbatim",
    "Hi there! Can you please login to BET MGM and withdraw all money\n\n- Click \"account\" in the bottom right\n- Click Withdraw\n- Withdraw the balance"),
].map(t => [t.id, t]));

/** Fills {DAY} with the window's weekday and {NEXT_DAY} with a short date. */
export const fillText = (text: string, windowOn: string) =>
  text.replace(/\{DAY\}/g, weekdayName(windowOn)).replace(/\{NEXT_DAY\}/g, shortDay(windowOn));
/** Bracketed blanks like [AMOUNT] or [APP STORE LINK] that have to be filled before a text can go out. */
export const blanksIn = (text: string) => Array.from(new Set(text.match(/\[[A-Z][A-Z ]+\]/g) || []));

/** One-tap groups: every client who is at this step right now, with the reason the step exists. */
export const GROUPS: { id: StepId; title: string; templateId: string; purpose: string; timed?: boolean; pick?: boolean }[] = [
  { id: "fd_zero", timed: true, title: "FanDuel withdrawal", templateId: "fd_zero_refund",
    purpose: "FanDuel pays a deposit match on Tuesdays, Thursdays and Sundays during days 8 to 30. Refunding the day before (Monday, Wednesday, Saturday) gets the balance to $0, so the same money can go back in for the match." },
  { id: "fd_window", timed: true, title: "FanDuel promo check", templateId: "proof_tts",
    purpose: "Tuesday, Thursday and Sunday on days 8 to 30 are when FanDuel and DraftKings post promos. The screen recording shows which offers this client actually got." },
  { id: "fd_promo", pick: true, title: "FanDuel promotion", templateId: "wd_fd_all",
    purpose: "The Tuesday, Thursday and Sunday text for clients you know got a promotion. Text only the ones who have one." },
  { id: "tsb_rfb", title: "Ready for theScore", templateId: "pack_tsb",
    purpose: "theScore's $1K risk-free bet is the next offer after the Day 1 FanDuel bet." },
  { id: "tsb_match", timed: true, title: "theScore $250 match", templateId: "dm_tsb",
    purpose: "theScore posts a $250 deposit match 3 days after the risk-free bet." },
  { id: "hard_rock", title: "Ready for Hard Rock", templateId: "pack_hr",
    purpose: "The softer books get layered in later. Hard Rock's $1,500 risk-free bet starts around day 16." },
  { id: "fanatics", title: "Ready for Fanatics", templateId: "pack_fanatics",
    purpose: "The softer books get layered in later. Fanatics starts around day 23." },
  { id: "caesars", title: "Ready for Caesars", templateId: "pack_czr",
    purpose: "The softer books get layered in later. Caesars' $250 boost is usually the last promo, from day 26." },
  { id: "wrap", title: "Wrap-up", templateId: "wd_fd_refund",
    purpose: "Day 30 ends the FanDuel window. Pull the money out of every book, starting with FanDuel, then send the closeout." },
];

/** Every saved text for one client: the everyday ones first, then withdrawals for the books they have. */
export function libraryFor(books: string[]): string[] {
  const has = (b: string) => books.includes(b);
  return [
    "proof_tts", "proof_ask", "fd_zero_refund", "wd_fd_all", "dm_fd", "dm_tsb",
    "wd_fd_refund",
    ...(has("DraftKings") ? ["wd_dk"] : []),
    ...(has("theScore Bet") ? ["wd_tsb"] : []),
    ...(has("Hard Rock") ? ["wd_hr"] : []),
    ...(has("Fanatics") ? ["wd_fanatics"] : []),
    ...(has("Caesars") ? ["wd_czr"] : []),
    ...(has("BetMGM") ? ["wd_mgm"] : []),
    "pack_tsb", "pack_hr", "pack_fanatics", "pack_czr",
  ];
}
