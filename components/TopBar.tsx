"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import AccountMenu from "@/components/AccountMenu";
import CommandBar from "@/components/CommandBar";

// The chapters, in the order Quinn works them: down the left on a wide screen, along the bottom on a phone.
// No dropdown and no bare numbers next to the names. The older pages (Board, Today checklist, Promos,
// Find a game, Playbook) are out of the menu; they still open from their address and from "Find a client".
const I = (d: React.ReactNode) => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
);
const CHAPTERS = [
  { href: "/", label: "Home", sub: "What to do today", icon: I(<path d="M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />) },
  { href: "/clients", label: "Clients", sub: "Everyone active", icon: I(<><circle cx="9.5" cy="7.5" r="3.5" /><path d="M3 20v-1a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v1M16 4.3a3.5 3.5 0 0 1 0 6.4M21 20v-1a5 5 0 0 0-3-4.6" /></>) },
  { href: "/money", label: "Money", sub: "Where your money is", icon: I(<path d="M12 2v20M17 6H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" />) },
  { href: "/onboarding", label: "Onboarding", sub: "New referrals", icon: I(<><circle cx="9" cy="7.5" r="3.5" /><path d="M2.5 20v-1a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v1M19 8v6M16 11h6" /></>) },
  { href: "/analytics", label: "Analytics", sub: "How it's going", icon: I(<path d="M5 20V11M12 20V4M19 20v-6" />) },
  { href: "/links", label: "Links", sub: "Saved links and texts", icon: I(<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />) },
];

function ThemeToggle() {
  const [theme, setTheme] = useState<"dark" | "light">("dark");

  useEffect(() => {
    const cur = document.documentElement.getAttribute("data-theme");
    if (cur === "light" || cur === "dark") setTheme(cur);
  }, []);

  const flip = () => {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    document.documentElement.setAttribute("data-theme", next);
    try { localStorage.setItem("hw-theme", next); } catch {}
  };

  return (
    <button className="icon-btn" onClick={flip} aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`} title="Toggle theme">
      {theme === "dark" ? (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
        </svg>
      ) : (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
        </svg>
      )}
    </button>
  );
}

export default function TopBar() {
  const path = usePathname() || "/";
  return (
    <header className="side">
      <Link href="/" className="brand">
        <span className="brand-mark" />
        <span className="brand-name">Hedgewise</span>
      </Link>
      <div className="side-search"><CommandBar /></div>
      <nav className="side-nav" aria-label="Chapters">
        {CHAPTERS.map((l, i) => {
          const on = l.href === "/" ? path === "/" : path.startsWith(l.href);
          return (
            <Link key={l.href} href={l.href} className={`side-link${on ? " active" : ""}`} aria-current={on ? "page" : undefined}>
              <span className="side-num" aria-hidden="true">{i + 1}</span>
              <span className="side-ico">{l.icon}</span>
              <span className="side-text">
                <span className="side-label">{l.label}</span>
                <span className="side-sub">{l.sub}</span>
              </span>
            </Link>
          );
        })}
      </nav>
      <div className="side-foot">
        <AccountMenu />
        <ThemeToggle />
      </div>
    </header>
  );
}
