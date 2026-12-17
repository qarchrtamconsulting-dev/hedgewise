"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import AccountMenu from "@/components/AccountMenu";
import CommandBar from "@/components/CommandBar";

// The chapters, in the order Quinn works them: down the left on a wide screen, along the bottom on a phone.
// Everything older sits under More. No bare numbers next to the names: nobody could tell what they counted.
const CHAPTERS = [
  { href: "/", label: "Home", sub: "What to do today" },
  { href: "/clients", label: "Clients", sub: "Everyone active" },
  { href: "/money", label: "Money", sub: "Who to collect from" },
];
const MORE = [
  { href: "/onboarding", label: "Onboarding" },
  { href: "/board", label: "Board" },
  { href: "/today", label: "Today checklist" },
  { href: "/promos", label: "Promos" },
  { href: "/tools", label: "Find a game" },
  { href: "/playbook", label: "Playbook" },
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

function More({ path }: { path: string }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => { setOpen(false); }, [path]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent | TouchEvent) => { if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("touchstart", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("touchstart", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);
  const here = MORE.find(l => path.startsWith(l.href));
  return (
    <div ref={wrap} className="side-more">
      <button type="button" className={`side-link${here ? " active" : ""}`} onClick={() => setOpen(o => !o)} aria-expanded={open} aria-haspopup="true">
        <span className="side-num" aria-hidden="true">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg>
        </span>
        <span className="side-text">
          <span className="side-label">More</span>
          <span className="side-sub">{here ? here.label : "Older pages"}</span>
        </span>
      </button>
      {open && (
        <div className="side-more-menu">
          {MORE.map(l => <Link key={l.href} href={l.href} className={path.startsWith(l.href) ? "active" : ""}>{l.label}</Link>)}
        </div>
      )}
    </div>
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
              <span className="side-text">
                <span className="side-label">{l.label}</span>
                <span className="side-sub">{l.sub}</span>
              </span>
            </Link>
          );
        })}
        <More path={path} />
      </nav>
      <div className="side-foot">
        <AccountMenu />
        <ThemeToggle />
      </div>
    </header>
  );
}
