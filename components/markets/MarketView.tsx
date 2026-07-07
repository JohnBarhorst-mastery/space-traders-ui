import { Suspense } from "react";
import Link from "next/link";
import { getMarket, getAllMyShips } from "@/lib/dal";
import { getServerResetDate } from "@/lib/api/queries/server-status";
import { getLatestMarketPricingSnapshot } from "@/lib/db/market";
import { getProbeAssignmentForWaypoint } from "@/lib/db/probe-assignments";
import { deriveProbeStatus } from "@/lib/probe-status";
import TradePanel from "./TradePanel";
import ShipRoutingSection from "@/components/shared/ShipRoutingSection";
import type { components } from "@/lib/api/types";

type Market = components["schemas"]["Market"];
type MarketTradeGood = components["schemas"]["MarketTradeGood"];
type MarketTransaction = components["schemas"]["MarketTransaction"];
type TradeGood = components["schemas"]["TradeGood"];
type Ship = components["schemas"]["Ship"];
type SupplyLevel = components["schemas"]["SupplyLevel"];
type ActivityLevel = components["schemas"]["ActivityLevel"];

// ─── Shared helpers ───────────────────────────────────────────────────────────

function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <span className="font-mono text-xs tracking-widest uppercase text-green-400">
      {children}
    </span>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <span className="font-mono text-xs text-green-400/60 tracking-wider">
      {children}
    </span>
  );
}

// ─── Supply / Activity badges ─────────────────────────────────────────────────

const SUPPLY_STYLES: Record<SupplyLevel, string> = {
  SCARCE:    "text-red-400 bg-red-400/10 border-red-400/20",
  LIMITED:   "text-yellow-400 bg-yellow-400/10 border-yellow-400/20",
  MODERATE:  "text-zinc-400 bg-zinc-800 border-zinc-700/60",
  HIGH:      "text-green-400 bg-green-400/10 border-green-400/20",
  ABUNDANT:  "text-green-300 bg-green-300/10 border-green-300/20",
};

const ACTIVITY_STYLES: Record<ActivityLevel, string> = {
  RESTRICTED: "text-red-400/70",
  WEAK:       "text-zinc-500",
  GROWING:    "text-blue-400",
  STRONG:     "text-green-400",
};

function SupplyBadge({ supply }: { supply: SupplyLevel }) {
  return (
    <span
      className={`font-mono text-xs px-1.5 py-0.5 rounded border whitespace-nowrap ${SUPPLY_STYLES[supply]}`}
    >
      {supply}
    </span>
  );
}

function ActivityBadge({ activity }: { activity?: ActivityLevel }) {
  if (!activity) return <span className="font-mono text-xs text-zinc-600">—</span>;
  return (
    <span className={`font-mono text-xs ${ACTIVITY_STYLES[activity]}`}>
      {activity}
    </span>
  );
}

// ─── Trade good type badge ────────────────────────────────────────────────────

const TYPE_STYLES: Record<MarketTradeGood["type"], string> = {
  EXPORT:   "text-green-400 bg-green-400/10 border-green-400/20",
  IMPORT:   "text-blue-400 bg-blue-400/10 border-blue-400/20",
  EXCHANGE: "text-purple-400 bg-purple-400/10 border-purple-400/20",
};

function TypeBadge({ type }: { type: MarketTradeGood["type"] }) {
  return (
    <span
      className={`font-mono text-xs px-1.5 py-0.5 rounded border whitespace-nowrap ${TYPE_STYLES[type]}`}
    >
      {type}
    </span>
  );
}

// ─── Price table (ship present) ───────────────────────────────────────────────

export type DockedShip = {
  symbol: string;
  shortName: string;
  cargoUnits: number;
  cargoCapacity: number;
  cargoInventory: Ship["cargo"]["inventory"];
};

function PriceTable({
  market,
  dockedShips,
  enableTrading,
}: {
  market: Market;
  dockedShips: DockedShip[];
  enableTrading: boolean;
}) {
  const goods = market.tradeGoods ?? [];

  if (goods.length === 0) {
    return (
      <p className="font-mono text-xs text-green-400/40">No trade goods listed.</p>
    );
  }

  return (
    <div className="flex flex-col gap-0">
      {/* Header row */}
      <div className="grid grid-cols-[1fr_80px_100px_80px_90px_90px_70px] gap-x-3 pb-2 border-b border-zinc-800">
        <SectionLabel>Good</SectionLabel>
        <SectionLabel>Type</SectionLabel>
        <SectionLabel>Supply</SectionLabel>
        <SectionLabel>Activity</SectionLabel>
        <SectionLabel>Buy</SectionLabel>
        <SectionLabel>Sell</SectionLabel>
        <SectionLabel>Vol</SectionLabel>
      </div>

      {goods.map((good) => (
        <PriceRow
          key={`${good.symbol}-${good.type}`}
          good={good}
          dockedShips={dockedShips}
          waypointSymbol={market.symbol}
          enableTrading={enableTrading}
        />
      ))}
    </div>
  );
}

function PriceRow({
  good,
  dockedShips,
  waypointSymbol,
  enableTrading,
}: {
  good: MarketTradeGood;
  dockedShips: DockedShip[];
  waypointSymbol: string;
  enableTrading: boolean;
}) {
  return (
    <div className="border-b border-zinc-800 last:border-0 py-3">
      {/* Info row */}
      <div className="grid grid-cols-[1fr_80px_100px_80px_90px_90px_70px] gap-x-3 items-center">
        <span className="font-mono text-xs text-zinc-100 tracking-wide truncate">
          {good.symbol}
        </span>
        <TypeBadge type={good.type} />
        <SupplyBadge supply={good.supply} />
        <ActivityBadge activity={good.activity} />
        <span className="font-mono text-xs text-green-400">
          {good.purchasePrice.toLocaleString()}
        </span>
        <span className="font-mono text-xs text-blue-400">
          {good.sellPrice.toLocaleString()}
        </span>
        <span className="font-mono text-xs text-zinc-500">
          {good.tradeVolume}
        </span>
      </div>

      {/* Buy/sell controls (only if ships are docked) */}
      {enableTrading && dockedShips.length > 0 && (
        <TradePanel
          good={good}
          dockedShips={dockedShips}
          waypointSymbol={waypointSymbol}
        />
      )}
    </div>
  );
}

// ─── Goods list (no ship present) ────────────────────────────────────────────

function GoodsList({
  goods,
  label,
}: {
  goods: TradeGood[];
  label: string;
}) {
  if (goods.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <SectionLabel>{label}</SectionLabel>
      <div className="flex flex-wrap gap-1.5">
        {goods.map((g) => (
          <span
            key={g.symbol}
            className="font-mono text-xs px-2 py-1 rounded bg-zinc-800 border border-zinc-700/60 text-zinc-300"
            title={g.description}
          >
            {g.symbol}
          </span>
        ))}
      </div>
    </div>
  );
}

// ─── Transactions table ───────────────────────────────────────────────────────

function TransactionsTable({
  transactions,
}: {
  transactions: MarketTransaction[];
}) {
  const recent = transactions.slice(0, 20);
  return (
    <div className="flex flex-col gap-3">
      <SectionHeading>Recent Transactions</SectionHeading>
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-zinc-800">
              {["Ship", "Good", "Type", "Units", "Per Unit", "Total", "Time"].map(
                (h) => (
                  <th
                    key={h}
                    className="font-mono text-xs text-green-400/60 pb-2 pr-4 whitespace-nowrap font-normal tracking-wider"
                  >
                    {h}
                  </th>
                )
              )}
            </tr>
          </thead>
          <tbody>
            {recent.map((tx, i) => {
              const shortShip = tx.shipSymbol.split("-").slice(1).join("-");
              const isPurchase = tx.type === "PURCHASE";
              return (
                <tr key={i} className="border-b border-zinc-800/60 last:border-0">
                  <td className="font-mono text-xs text-zinc-400 py-2 pr-4 whitespace-nowrap">
                    {shortShip}
                  </td>
                  <td className="font-mono text-xs text-zinc-200 py-2 pr-4 whitespace-nowrap">
                    {tx.tradeSymbol}
                  </td>
                  <td className="py-2 pr-4">
                    <span
                      className={`font-mono text-xs ${isPurchase ? "text-green-400" : "text-blue-400"}`}
                    >
                      {tx.type}
                    </span>
                  </td>
                  <td className="font-mono text-xs text-zinc-300 py-2 pr-4 text-right">
                    {tx.units.toLocaleString()}
                  </td>
                  <td className="font-mono text-xs text-zinc-400 py-2 pr-4 text-right">
                    {tx.pricePerUnit.toLocaleString()}
                  </td>
                  <td
                    className={`font-mono text-xs py-2 pr-4 text-right ${isPurchase ? "text-red-400/80" : "text-green-400/80"}`}
                  >
                    {isPurchase ? "−" : "+"}
                    {tx.totalPrice.toLocaleString()}
                  </td>
                  <td className="font-mono text-xs text-zinc-600 py-2 whitespace-nowrap">
                    {new Date(tx.timestamp).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ─── Send ship panel skeleton ─────────────────────────────────────────────────

function SendShipPanelSkeleton() {
  return (
    <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-3 animate-pulse">
      <div className="h-3 w-32 bg-zinc-800 rounded" />
      {[0, 1].map((i) => (
        <div key={i} className="flex flex-col gap-2 py-3 border-b border-zinc-800 last:border-0">
          <div className="flex items-center gap-2">
            <div className="h-4 w-20 bg-zinc-800 rounded" />
            <div className="h-4 w-16 bg-zinc-800 rounded" />
          </div>
          <div className="h-3 w-48 bg-zinc-800 rounded" />
          <div className="h-7 w-28 bg-zinc-800 rounded" />
        </div>
      ))}
    </div>
  );
}

// ─── Main ─────────────────────────────────────────────────────────────────────

export default async function MarketView({
  waypointSymbol,
}: {
  waypointSymbol: string;
}) {
  const systemSymbol = waypointSymbol.split("-").slice(0, 2).join("-");

  const [market, ships, { resetDate }] = await Promise.all([
    getMarket(waypointSymbol),
    getAllMyShips(),
    getServerResetDate(),
  ]);

  const latestPricingSnapshot = getLatestMarketPricingSnapshot(
    waypointSymbol,
    resetDate
  );

  // Probe assigned to this waypoint (if any) and its current nav status
  const probeAssignment = getProbeAssignmentForWaypoint(waypointSymbol);
  const probeStatus = probeAssignment
    ? deriveProbeStatus(probeAssignment.probeSymbol, ships)
    : null;

  // Ships that are DOCKED at this exact waypoint — can buy/sell
  const dockedShips: DockedShip[] = ships
    .filter(
      (s) =>
        s.nav.waypointSymbol === waypointSymbol && s.nav.status === "DOCKED"
    )
    .map((s) => ({
      symbol: s.symbol,
      shortName: s.symbol.split("-").slice(1).join("-"),
      cargoUnits: s.cargo.units,
      cargoCapacity: s.cargo.capacity,
      cargoInventory: s.cargo.inventory,
    }));

  // Ships NOT currently at this waypoint — candidates for routing
  const remoteShips = ships.filter(
    (s) =>
      !(s.nav.waypointSymbol === waypointSymbol && s.nav.status === "DOCKED")
  );

  const hasLivePrices = (market.tradeGoods?.length ?? 0) > 0;
  const fallbackPricingMarket = hasLivePrices
    ? null
    : latestPricingSnapshot?.market ?? null;
  const pricingMarket = hasLivePrices ? market : fallbackPricingMarket;
  const hasKnownPrices = (pricingMarket?.tradeGoods?.length ?? 0) > 0;
  const pricingSnapshotAt = latestPricingSnapshot?.snapshotAt ?? null;
  const hasTransactions = (market.transactions?.length ?? 0) > 0;

  return (
    <div className="flex flex-col gap-6">
      {/* ── Header ─────────────────────────────────────────────────── */}
      <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-3">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="flex flex-col gap-1">
            <span className="font-mono text-xs tracking-widest uppercase text-green-400/60">
              Market
            </span>
            <h1 className="font-mono text-2xl font-semibold text-zinc-100 tracking-wide">
              {waypointSymbol}
            </h1>
            <Link
              href={`/systems/${systemSymbol}`}
              className="font-mono text-xs text-green-400/60 hover:text-green-400 transition-colors"
            >
              ← {systemSymbol}
            </Link>
          </div>
          <div className="flex flex-col items-end gap-1.5">
            {probeStatus && (
              probeStatus.navStatus === "IN_TRANSIT" ? (
                <span className="font-mono text-xs text-amber-400 bg-amber-400/10 border border-amber-400/20 px-2 py-0.5 rounded">
                  Probe in transit
                </span>
              ) : (
                <span className="font-mono text-xs text-cyan-400 bg-cyan-400/10 border border-cyan-400/20 px-2 py-0.5 rounded">
                  Probe on station
                </span>
              )
            )}
            {hasKnownPrices && pricingSnapshotAt !== null && (
              <span className="font-mono text-xs text-zinc-500 text-right max-w-xs">
                Last refreshed at {new Date(pricingSnapshotAt).toLocaleString()}
              </span>
            )}
            {dockedShips.length > 0 && (
              <span className="font-mono text-xs text-green-400 bg-green-400/10 border border-green-400/20 px-2 py-0.5 rounded">
                {dockedShips.length === 1
                  ? `${dockedShips[0].shortName} docked`
                  : `${dockedShips.length} ships docked`}
              </span>
            )}
            {!hasLivePrices && hasKnownPrices && (
              <span className="font-mono text-xs text-zinc-500 text-right max-w-xs">
                Showing last known pricing data
              </span>
            )}
            {!hasLivePrices && !hasKnownPrices && (
              <span className="font-mono text-xs text-zinc-500 text-right max-w-xs">
                Dock a ship here to capture pricing
              </span>
            )}
          </div>
        </div>
      </div>

      {/* ── Price table (ship present) ──────────────────────────────── */}
      {hasKnownPrices && pricingMarket && (
        <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-4">
          <SectionHeading>
            {hasLivePrices ? "Trade Goods" : "Last Known Trade Goods"}
          </SectionHeading>
          <PriceTable
            market={pricingMarket}
            dockedShips={dockedShips}
            enableTrading={hasLivePrices}
          />
        </div>
      )}

      {/* ── Goods lists (no ship / fallback) ────────────────────────── */}
      {!hasKnownPrices && (
        <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-5">
          <SectionHeading>Known Goods</SectionHeading>
          <GoodsList goods={market.exports} label="Exports" />
          <GoodsList goods={market.imports} label="Imports" />
          <GoodsList goods={market.exchange} label="Exchange" />
        </div>
      )}

      {/* ── Recent transactions ─────────────────────────────────────── */}
      {hasTransactions && (
        <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5">
          <TransactionsTable transactions={market.transactions!} />
        </div>
      )}

      {/* ── Send a ship here (streams in via Suspense) ───────────────── */}
      {remoteShips.length > 0 && (
        <Suspense fallback={<SendShipPanelSkeleton />}>
          <ShipRoutingSection
            ships={remoteShips}
            waypointSymbol={waypointSymbol}
          />
        </Suspense>
      )}
    </div>
  );
}
