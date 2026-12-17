/**
 * @OnlyCurrentDoc
 * Hedgewise sheet sync: turns the "AS6 - 2025" grid into the payload Hedgewise stores.
 * Pure: no network, no sheet calls. The same file runs in Google Apps Script and under node.
 * The rules are the ones used for the Dec 16 import (parse.py, build.py, rebuild.py), unchanged.
 *
 * grid: array of rows; grid[0] is sheet row 1. Cells are strings or numbers
 *       (dates "YYYY-MM-DD", times "HH:MM"; "2026-08-13 00:00:00" and "22:10:00" are accepted too).
 */
function buildPayload(grid, today) {
  // ── cell helpers ──
  function s(v) { return v === null || v === undefined ? "" : String(v).trim(); }
  function num(v) {
    if (typeof v === "number") return isFinite(v) ? v : null;
    var t = s(v).replace(/,/g, "").replace(/\$/g, "");
    if (t === "" || t.charAt(0) === "#") return null;
    return /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t) ? parseFloat(t) : null;
  }
  function day(v) { var m = /^(\d{4}-\d{2}-\d{2})/.exec(s(v)); return m ? m[1] : null; }
  function tm(v) { var m = /^(\d{1,2}):(\d{2})/.exec(s(v)); return m ? ("0" + parseInt(m[1], 10)).slice(-2) + ":" + m[2] : null; }
  function norm(n) { return s(n).replace(/\s+/g, " ").toLowerCase(); }
  function nz(v) { return v !== null && v !== 0; }    // Python: v not in (None, 0)

  /** Python's round(): correctly rounded on the exact value, exact ties go to the even digit. */
  function round(x, n) {
    if (x === null) return null;
    var a = Math.abs(x), exact = a.toFixed(30), dot = exact.indexOf(".");
    var q = Number(a.toFixed(n));
    if (/^50*$/.test(exact.slice(dot + 1 + n))) {
      var keep = exact.slice(0, dot + 1 + n), last = Number(keep.replace(".", "").slice(-1));
      if (last % 2 === 0) q = Number(keep);
    }
    return x < 0 ? -q : q;
  }
  function median(xs) {
    var a = xs.slice().sort(function (p, q) { return p - q; }), h = a.length >> 1;
    return a.length % 2 ? a[h] : (a[h - 1] + a[h]) / 2;
  }

  // ── names ──
  var BOOK = { "fd": "FanDuel", "fanduel": "FanDuel", "dk": "DraftKings", "draftkings": "DraftKings", "tsb": "theScore Bet",
    "czr": "Caesars", "hr": "Hard Rock", "mgm": "BetMGM", "br": "BetRivers", "fanatics": "Fanatics",
    "365": "Bet365", "bet 365": "Bet365" };
  // Casino and bonus rows leave the book cell empty and name the book in the promo ("dk casino", "borgata").
  // Hedgewise filled those in after the Dec 16 import; these are the same rules, so the sync agrees with it.
  var PROMO_BOOK = [[/^dk\s/, "DraftKings"], [/^fd\s/, "FanDuel"], [/^tsb/, "theScore Bet"], [/^fanatics/, "Fanatics"],
    [/^br\s/, "BetRivers"], [/^borgata/, "Borgata"], [/^hol+y?wood/, "Hollywood Casino"]];
  /** The book named in a book cell. With a promo: when the cell is empty, the book the promo names (promo-side legs only). */
  function book(txt, promo) {
    var t = s(txt).toLowerCase();
    if (!t) {
      if (promo === undefined) return null;
      var p = s(promo).toLowerCase(), k;
      for (k = 0; k < PROMO_BOOK.length; k++) if (PROMO_BOOK[k][0].test(p)) return PROMO_BOOK[k][1];
      return null;
    }
    var first = t.split(/\s*\/\s*|\s+/)[0];
    return BOOK.hasOwnProperty(first) ? BOOK[first] : s(txt);
  }
  function isSelf(txt) { return s(txt).toLowerCase().indexOf("self") !== -1; }
  function ptype(promo) {
    var p = promo.toLowerCase();
    if (p.indexOf("rfb") !== -1 || p.indexOf("risk") !== -1) return "Risk Free";
    if (p.indexOf("boost") !== -1) return "Profit Boost";
    if (p.indexOf("min loss") !== -1) return "Low Hold";
    if (/\bfb\b/.test(p)) return "Free Bet";
    if (p.indexOf("match") !== -1) return "Deposit Match";
    return null;
  }

  // ── where to start: everything above Kayti Kull is older history (row 4132 on Dec 16). Her first row is
  //    looked up by name, so a row added or removed higher up cannot shift the start. ──
  function cell(row, c) { return c < row.length ? row[c] : ""; }
  var START = 0, a;
  for (a = 0; a < grid.length; a++) if (norm(cell(grid[a] || [], 1)) === "kayti kull") { START = a + 1; break; }
  if (!START) throw new Error("Hedgewise sync: could not find the first client (Kayti Kull) in column B. Nothing was sent.");

  // ── blocks: one per run of rows with the same client name ──
  var blocks = [], cur = null, pendingState = null, i, r, rown, name;
  for (i = START - 1; i < grid.length; i++) {
    r = grid[i] || []; rown = i + 1; name = s(cell(r, 1));
    if (/^[A-Z]{2}$/.test(name)) { pendingState = name; cur = null; continue; }
    if (name.toLowerCase().indexOf("one - timers") === 0) { pendingState = null; cur = null; continue; }
    if (name) {
      var key = norm(name);
      if (cur === null || cur.key !== key) {
        cur = { key: key, name: name, state: pendingState, rows: [], finalLoan: 0, hasLoan: false };
        blocks.push(cur); pendingState = null;
      }
      cur.rows.push(rown);
      if (num(cell(r, 3)) !== null) { cur.finalLoan = num(cell(r, 3)); cur.hasLoan = true; }
    } else if (cur !== null && num(cell(r, 3)) !== null) {
      cur.finalLoan = num(cell(r, 3)); cur.hasLoan = true;   // the trailing Total Loan line
    }
  }

  function playFromRow(rn) {
    var x = grid[rn - 1] || [];
    function c(k) { return cell(x, k); }
    return {
      row: rn, promo: s(c(2)), loan: num(c(3)),
      p_cash: num(c(4)), p_cred: num(c(5)), p_pay: num(c(7)),
      h_cash: num(c(8)), h_cred: num(c(9)), h_pay: num(c(11)),
      win: s(c(12)).toLowerCase(), date: day(c(14)), time: tm(c(15)),
      p_book: s(c(16)), p_sel: s(c(17)), h_book: s(c(18)), h_sel: s(c(19)),
      p2_cash: num(c(20)), p2_pay: num(c(21)), h2_cash: num(c(22)), h2_cred: num(c(23)), h2_pay: num(c(24)),
      win2: s(c(25)).toLowerCase(), date2: day(c(27)), time2: tm(c(28)),
      p2_book: s(c(29)), p2_sel: s(c(30)), h2_book: s(c(31)), h2_sel: s(c(32)),
      value: num(c(33)), client: num(c(34)), owes: num(c(36)),
      sent: num(c(37)), sent_date: day(c(38)), notes: s(c(44))
    };
  }
  function realPlay(p) {
    if (!p.promo) return false;
    return nz(p.p_cash) || nz(p.p_cred) || nz(p.h_cash) || nz(p.h_cred) || nz(p.p_pay) || nz(p.h_pay) || nz(p.value);
  }
  function leg(seq, side, bkTxt, sel, cash, cred, pay, res, d, t, promo) {
    var b = book(bkTxt);
    if (b === null && !(nz(cash) || nz(cred) || nz(pay))) return null;
    if (b === null && side === "promo") b = book("", promo);
    var selection = sel || "";
    if (bkTxt && (bkTxt.indexOf("/") !== -1 || isSelf(bkTxt))) selection = (selection + " [" + s(bkTxt) + "]").trim();
    return { seq: seq, side: side, book: b || "Other", self_hedge: isSelf(bkTxt), selection: selection || null,
      cash_stake: cash || 0, credit_stake: cred || 0, payout: pay || 0, result: res,
      event_time: d ? d + "T" + (t || "00:00") + ":00" : null };
  }
  var WIN = { y: ["won", "lost"], n: ["lost", "won"] };
  function makePlay(p) {
    var settled = p.value !== null;
    var w1 = WIN[p.win] || ["pending", "pending"], w2 = WIN[p.win2] || ["pending", "pending"];
    if (settled && w1[0] === "pending") w1 = ["void", "void"];
    var has2 = nz(p.p2_cash) || nz(p.p2_pay) || nz(p.h2_cash) || nz(p.h2_cred) || nz(p.h2_pay) || p.win2 === "y" || p.win2 === "n";
    if (settled && has2 && w2[0] === "pending") w2 = ["void", "void"];
    var legs = [
      leg(1, "promo", p.p_book, p.p_sel, p.p_cash, p.p_cred, p.p_pay, w1[0], p.date, p.time, p.promo),
      leg(1, "hedge", p.h_book, p.h_sel, p.h_cash, p.h_cred, p.h_pay, w1[1], p.date, p.time)
    ];
    if (has2) {
      var d2 = p.date2 || p.date;
      legs.push(leg(2, "promo", p.p2_book || p.p_book, p.p2_sel, p.p2_cash, null, p.p2_pay, w2[0], d2, p.time2, p.promo));
      legs.push(leg(2, "hedge", p.h2_book, p.h2_sel, p.h2_cash, p.h2_cred, p.h2_pay, w2[1], d2, p.time2));
    }
    return {
      row: p.row, promo: p.promo, promo_type: ptype(p.promo), book: book(p.p_book),
      status: settled ? "settled" : "open", placed_on: p.date,
      settled_on: settled ? (p.date2 || p.date || today) : null,
      client_share_override: settled ? (p.owes !== null ? round(p.value - p.owes, 4) : p.client) : null,
      profit_override: settled ? p.value : null,
      loan_amount: p.loan,
      note: p.notes && !/^[\d.\-]+$/.test(p.notes) ? p.notes : null,
      legs: legs.filter(function (l) { return l !== null; })
    };
  }

  // ── one client per name, across all of that client's blocks, in sheet order ──
  var byKey = {}, order = [];
  blocks.forEach(function (b) { if (!byKey[b.key]) { byKey[b.key] = []; order.push(b.key); } byKey[b.key].push(b); });

  var out = { v: 1, rows: grid.length, clients: [], plays: [], payments: [] };
  order.forEach(function (key) {
    var bl = byKey[key], all = [], loan = 0, state = null, n = 0, m = 0;
    bl.forEach(function (b) {
      b.rows.forEach(function (rn) { all.push(playFromRow(rn)); });
      loan += b.hasLoan ? b.finalLoan : 0;
      if (state === null && b.state) state = b.state;
    });
    var ratios = [], dates = [];
    all.forEach(function (p) {
      if (p.value && p.client !== null && Math.abs(p.value) > 1) ratios.push(p.client / p.value);
      if (p.date) dates.push(p.date);
    });
    dates.sort();
    out.clients.push({ key: key, name: bl[0].name, state: state, loan: round(loan, 2),
      split: ratios.length ? round(median(ratios), 2) : 0.35, first_date: dates.length ? dates[0] : null });
    all.forEach(function (p) {
      if (realPlay(p)) {
        var play = makePlay(p);
        play.key = key + "#" + (++n); play.client = key;
        out.plays.push(play);
      }
    });
    all.forEach(function (p) {
      if (nz(p.sent)) {
        out.payments.push({ key: key + "$" + (++m), client: key, row: p.row,
          date: p.sent_date || p.date || today, amount: round(p.sent, 2) });
      }
    });
  });
  return out;
}

if (typeof module !== "undefined") module.exports = { buildPayload };
