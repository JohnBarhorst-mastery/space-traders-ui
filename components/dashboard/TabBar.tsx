import Link from "next/link";

type Tab = "agent" | "contracts" | "fleet" | "revenue" | "systems";

const TABS: { id: Tab; label: string }[] = [
  { id: "agent", label: "Agent" },
  { id: "contracts", label: "Contracts" },
  { id: "fleet", label: "Fleet" },
  { id: "revenue", label: "Revenue" },
  { id: "systems", label: "Systems" },
];

export default function TabBar({ activeTab }: { activeTab: Tab }) {
  return (
    <nav
      className="flex gap-1 border-b border-zinc-800"
      aria-label="Dashboard tabs"
    >
      {TABS.map(({ id, label }) => {
        const isActive = activeTab === id;
        return (
          <Link
            key={id}
            href={`/?tab=${id}`}
            scroll={false}
            className={[
              "relative px-5 py-3 font-mono text-sm tracking-wider uppercase transition-colors",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-400 focus-visible:ring-offset-2 focus-visible:ring-offset-zinc-950 rounded-t",
              isActive
                ? "text-green-400 after:absolute after:bottom-0 after:left-0 after:right-0 after:h-0.5 after:bg-green-400 after:rounded-t"
                : "text-zinc-500 hover:text-zinc-300",
            ].join(" ")}
            aria-current={isActive ? "page" : undefined}
          >
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
