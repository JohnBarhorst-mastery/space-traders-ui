import Link from "next/link";

interface SystemTabBarProps {
  /** All system symbols that have entries (sorted before passing). */
  systems: string[];
  /** The currently selected system, or null/"all" to show all. */
  activeSystem: string | null | undefined;
  /**
   * Base URL to append `?system=X1-AB12` to.
   *
   * May include existing query params (e.g. "/markets?tab=comparisons").
   * The `system` param is merged in safely — existing params are preserved.
   *
   * Examples:
   *   "/markets"                    → "/markets?system=X1-AB12"
   *   "/markets?tab=comparisons"    → "/markets?tab=comparisons&system=X1-AB12"
   */
  basePath: string;
}

/** Build an href that merges `system` into the basePath's existing params. */
function buildSystemHref(basePath: string, system?: string): string {
  // Use a dummy origin so URL can parse relative paths
  const url = new URL(basePath, "http://x");
  if (system) {
    url.searchParams.set("system", system);
  } else {
    url.searchParams.delete("system");
  }
  return url.pathname + (url.search || "");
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
 *   <SystemTabBar systems={["X1-AB12"]} activeSystem={system} basePath="/markets?tab=comparisons" />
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
        href={buildSystemHref(basePath)}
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
            href={buildSystemHref(basePath, system)}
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
