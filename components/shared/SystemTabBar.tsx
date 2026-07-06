import Link from "next/link";

interface SystemTabBarProps {
  /** All system symbols that have entries (sorted before passing). */
  systems: string[];
  /** The currently selected system, or null/"all" to show all. */
  activeSystem: string | null | undefined;
  /** Base URL to append `?system=X1-AB12` to (e.g. "/markets"). */
  basePath: string;
}

/**
 * Server Component tab bar for filtering a list by system symbol.
 *
 * Tab state lives in the URL search param `?system=<symbol>`.
 * Renders an "All" tab plus one tab per system. Active tab is highlighted.
 * No JavaScript required — uses plain Next.js `<Link>` hrefs.
 *
 * Usage:
 *   <SystemTabBar systems={["X1-AB12", "X1-CD34"]} activeSystem={system} basePath="/markets" />
 */
export default function SystemTabBar({
  systems,
  activeSystem,
  basePath,
}: SystemTabBarProps) {
  if (systems.length <= 1) {
    // Only one system — tab bar adds no value, render nothing
    return null;
  }

  const isAll = !activeSystem || activeSystem === "all";

  return (
    <div
      className="flex flex-wrap gap-1.5"
      role="tablist"
      aria-label="Filter by system"
    >
      {/* "All" tab */}
      <Link
        href={basePath}
        role="tab"
        aria-selected={isAll}
        className={[
          "font-mono text-xs tracking-wider px-3 py-1.5 rounded border transition-colors",
          isAll
            ? "bg-zinc-700 text-zinc-100 border-zinc-500"
            : "bg-zinc-800 text-zinc-400 border-zinc-700 hover:bg-zinc-700 hover:text-zinc-200",
        ].join(" ")}
      >
        All
        <span className="ml-1.5 text-zinc-500 text-[10px]">
          ({systems.length})
        </span>
      </Link>

      {/* Per-system tabs */}
      {systems.map((system) => {
        const isActive = activeSystem === system;
        return (
          <Link
            key={system}
            href={`${basePath}?system=${encodeURIComponent(system)}`}
            role="tab"
            aria-selected={isActive}
            className={[
              "font-mono text-xs tracking-wider px-3 py-1.5 rounded border transition-colors",
              isActive
                ? "bg-zinc-700 text-zinc-100 border-zinc-500"
                : "bg-zinc-800 text-zinc-400 border-zinc-700 hover:bg-zinc-700 hover:text-zinc-200",
            ].join(" ")}
          >
            {system}
          </Link>
        );
      })}
    </div>
  );
}
