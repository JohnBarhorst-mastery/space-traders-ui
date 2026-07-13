import Link from "next/link";

export type MarketsTab = "overview" | "comparisons";

interface MarketsTabBarProps {
  activeTab: MarketsTab;
  /** Current system filter — preserved when switching tabs. */
  systemFilter?: string;
}

const TABS: Array<{ key: MarketsTab; label: string }> = [
  { key: "overview", label: "Overview" },
  { key: "comparisons", label: "Comparisons" },
];

/** Build a tab href that preserves the active system filter. */
function buildTabHref(tab: MarketsTab, systemFilter?: string): string {
  const params = new URLSearchParams();
  // "overview" is the default — omit the param to keep URLs clean
  if (tab !== "overview") params.set("tab", tab);
  if (systemFilter) params.set("system", systemFilter);
  const qs = params.toString();
  return qs ? `/markets?${qs}` : "/markets";
}

/**
 * Top-level tab bar for the Markets page.
 *
 * Switches between the Overview (card grid) and Comparisons (trade route
 * table) views. Tab state lives in `?tab=` URL search param; the current
 * `?system=` filter is carried over when switching tabs.
 *
 * No JavaScript required — pure Next.js `<Link>` navigation.
 */
export default function MarketsTabBar({
  activeTab,
  systemFilter,
}: MarketsTabBarProps) {
  return (
    <div
      className="flex gap-1.5"
      role="tablist"
      aria-label="Markets view"
    >
      {TABS.map(({ key, label }) => {
        const isActive = activeTab === key;
        return (
          <Link
            key={key}
            href={buildTabHref(key, systemFilter)}
            role="tab"
            aria-selected={isActive}
            className={[
              "font-mono text-xs tracking-wider px-3 py-1.5 rounded border transition-colors",
              isActive
                ? "bg-zinc-700 text-zinc-100 border-zinc-500"
                : "bg-zinc-800 text-zinc-400 border-zinc-700 hover:bg-zinc-700 hover:text-zinc-200",
            ].join(" ")}
          >
            {label}
          </Link>
        );
      })}
    </div>
  );
}
