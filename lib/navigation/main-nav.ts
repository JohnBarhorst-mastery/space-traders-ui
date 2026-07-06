export const DASHBOARD_TABS = [
  "agent",
  "contracts",
  "fleet",
  "revenue",
  "systems",
  "settings",
] as const;

export type DashboardTab = (typeof DASHBOARD_TABS)[number];

export type MainNavId = DashboardTab | "markets" | "shipyards";

export type MainNavItem = {
  id: MainNavId;
  label: string;
  href: string;
};

export const MAIN_NAV_ITEMS: MainNavItem[] = [
  { id: "agent", label: "Agents", href: "/?tab=agent" },
  { id: "contracts", label: "Contracts", href: "/?tab=contracts" },
  { id: "fleet", label: "Fleet", href: "/?tab=fleet" },
  { id: "revenue", label: "Revenue", href: "/?tab=revenue" },
  { id: "systems", label: "Systems", href: "/?tab=systems" },
  { id: "markets", label: "Markets", href: "/markets" },
  { id: "shipyards", label: "Shipyards", href: "/shipyards" },
  { id: "settings", label: "Settings", href: "/?tab=settings" },
];

export function resolveDashboardTab(
  raw: string | string[] | undefined
): DashboardTab {
  if (typeof raw === "string" && DASHBOARD_TABS.includes(raw as DashboardTab)) {
    return raw as DashboardTab;
  }
  return "agent";
}

export function resolveActiveMainNav(
  pathname: string,
  tabParam: string | null
): MainNavId {
  if (pathname.startsWith("/markets")) return "markets";
  if (pathname.startsWith("/shipyards")) return "shipyards";
  if (pathname.startsWith("/ships")) return "fleet";
  if (pathname.startsWith("/systems")) return "systems";
  if (pathname === "/") return resolveDashboardTab(tabParam ?? undefined);
  return "agent";
}
