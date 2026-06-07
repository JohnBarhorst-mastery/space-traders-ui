"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import {
  MAIN_NAV_ITEMS,
  resolveActiveMainNav,
  type MainNavId,
} from "@/lib/navigation/main-nav";

function linkClass(isActive: boolean): string {
  return [
    "relative px-5 py-3 font-mono text-sm tracking-wider uppercase transition-colors whitespace-nowrap",
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-400 focus-visible:ring-offset-2 focus-visible:ring-offset-zinc-950 rounded-t",
    isActive
      ? "text-green-400 after:absolute after:bottom-0 after:left-0 after:right-0 after:h-0.5 after:bg-green-400 after:rounded-t"
      : "text-zinc-500 hover:text-zinc-300",
  ].join(" ");
}

function NavMarkup({ activeNav }: { activeNav: MainNavId | null }) {
  return (
    <nav
      className="flex gap-1 border-b border-zinc-800 overflow-x-auto"
      aria-label="Primary navigation"
    >
      {MAIN_NAV_ITEMS.map(({ id, label, href }) => {
        const isActive = activeNav === id;
        return (
          <Link
            key={id}
            href={href}
            scroll={false}
            className={linkClass(isActive)}
            aria-current={isActive ? "page" : undefined}
          >
            {label}
          </Link>
        );
      })}
    </nav>
  );
}

export default function MainNav() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const activeNav = resolveActiveMainNav(pathname, searchParams.get("tab"));

  return <NavMarkup activeNav={activeNav} />;
}

export function MainNavFallback() {
  return <NavMarkup activeNav={null} />;
}
