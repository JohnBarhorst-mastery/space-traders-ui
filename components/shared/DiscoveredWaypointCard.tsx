"use client";

import Link from "next/link";
import { useState } from "react";
import RelativeTime from "@/components/shared/RelativeTime";
import {
  SendShipExpandedPanel,
  SendShipToggle,
  useSendShip,
} from "@/components/systems/WaypointSendShip";
import type { ProbeStatus } from "@/lib/probe-status";

type CardStat = {
  label: string;
  value: string;
};

type MarketTradeGood = {
  symbol: string;
  type: "EXPORT" | "IMPORT" | "EXCHANGE";
  purchasePrice: number;
  sellPrice: number;
  supply: string;
  activity?: string;
};

export type KnownData =
  | {
      kind: "market";
      imports: string[];
      exports: string[];
      exchange: string[];
      tradeGoods: MarketTradeGood[];
    }
  | {
      kind: "shipyard";
      shipTypes: string[];
      listings: Array<{
        type: string;
        purchasePrice: number;
        supply?: string;
        activity?: string;
      }>;
      modificationsFee?: number;
    };

function DataToggle({
  open,
  onToggle,
}: {
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      onClick={onToggle}
      className="font-mono text-xs px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-700/60 text-zinc-400 hover:text-zinc-200 hover:border-zinc-600 transition-colors whitespace-nowrap"
    >
      {open ? "▾ Known data" : "▸ Known data"}
    </button>
  );
}

function MarketKnownDataPanel({
  imports,
  exports,
  exchange,
  tradeGoods,
}: {
  imports: string[];
  exports: string[];
  exchange: string[];
  tradeGoods: MarketTradeGood[];
}) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        <span className="font-mono text-[11px] text-zinc-400">Imports: {imports.length}</span>
        <span className="font-mono text-[11px] text-zinc-400">Exports: {exports.length}</span>
        <span className="font-mono text-[11px] text-zinc-400">Exchange: {exchange.length}</span>
      </div>

      {tradeGoods.length === 0 ? (
        <p className="font-mono text-xs text-zinc-500">
          No live pricing captured yet. Dock a ship at this market to collect
          trade goods pricing.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-zinc-800">
                <th className="font-mono text-[10px] tracking-wider uppercase text-zinc-500 pb-1 pr-3 font-normal">Good</th>
                <th className="font-mono text-[10px] tracking-wider uppercase text-zinc-500 pb-1 pr-3 font-normal">Type</th>
                <th className="font-mono text-[10px] tracking-wider uppercase text-zinc-500 pb-1 pr-3 font-normal text-right">Buy</th>
                <th className="font-mono text-[10px] tracking-wider uppercase text-zinc-500 pb-1 pr-3 font-normal text-right">Sell</th>
                <th className="font-mono text-[10px] tracking-wider uppercase text-zinc-500 pb-1 font-normal">Supply</th>
              </tr>
            </thead>
            <tbody>
              {tradeGoods.map((good) => (
                <tr key={`${good.symbol}-${good.type}`} className="border-b border-zinc-800/60 last:border-0">
                  <td className="font-mono text-xs text-zinc-200 py-1 pr-3 whitespace-nowrap">{good.symbol}</td>
                  <td className="font-mono text-xs text-zinc-400 py-1 pr-3 whitespace-nowrap">{good.type}</td>
                  <td className="font-mono text-xs text-zinc-300 py-1 pr-3 text-right whitespace-nowrap">{good.purchasePrice.toLocaleString()}</td>
                  <td className="font-mono text-xs text-zinc-300 py-1 pr-3 text-right whitespace-nowrap">{good.sellPrice.toLocaleString()}</td>
                  <td className="font-mono text-xs text-zinc-500 py-1 whitespace-nowrap">{good.supply}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function ShipyardKnownDataPanel({
  shipTypes,
  listings,
  modificationsFee,
}: {
  shipTypes: string[];
  listings: Array<{
    type: string;
    purchasePrice: number;
    supply?: string;
    activity?: string;
  }>;
  modificationsFee?: number;
}) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        <span className="font-mono text-[11px] text-zinc-400">Types: {shipTypes.length}</span>
        <span className="font-mono text-[11px] text-zinc-400">Listings with prices: {listings.length}</span>
        {modificationsFee !== undefined && (
          <span className="font-mono text-[11px] text-zinc-400">
            Mod fee: {modificationsFee.toLocaleString()} cr
          </span>
        )}
      </div>

      {shipTypes.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {shipTypes.map((type) => (
            <span
              key={type}
              className="font-mono text-xs px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-700/60 text-zinc-300"
            >
              {type}
            </span>
          ))}
        </div>
      )}

      {listings.length === 0 ? (
        <p className="font-mono text-xs text-zinc-500">
          Prices unavailable for this snapshot. Visit this shipyard with a ship
          present to capture listing prices.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-zinc-800">
                <th className="font-mono text-[10px] tracking-wider uppercase text-zinc-500 pb-1 pr-3 font-normal">Type</th>
                <th className="font-mono text-[10px] tracking-wider uppercase text-zinc-500 pb-1 font-normal text-right">Price</th>
              </tr>
            </thead>
            <tbody>
              {listings.map((listing) => (
                <tr key={`${listing.type}-${listing.purchasePrice}`} className="border-b border-zinc-800/60 last:border-0">
                  <td className="font-mono text-xs text-zinc-200 py-1 pr-3 whitespace-nowrap">{listing.type}</td>
                  <td className="font-mono text-xs text-zinc-300 py-1 text-right whitespace-nowrap">{listing.purchasePrice.toLocaleString()} cr</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function KnownDataPanel({
  knownData,
  snapshotAt,
}: {
  knownData: KnownData | null;
  snapshotAt: number | null;
}) {
  if (snapshotAt === null || knownData === null) {
    return (
      <p className="font-mono text-xs text-zinc-500">
        No snapshot captured yet for this waypoint.
      </p>
    );
  }

  if (knownData.kind === "market") {
    return (
      <MarketKnownDataPanel
        imports={knownData.imports}
        exports={knownData.exports}
        exchange={knownData.exchange}
        tradeGoods={knownData.tradeGoods}
      />
    );
  }

  return (
    <ShipyardKnownDataPanel
      shipTypes={knownData.shipTypes}
      listings={knownData.listings}
      modificationsFee={knownData.modificationsFee}
    />
  );
}

function ProbeStatusBadge({ status }: { status: ProbeStatus }) {
  if (status.navStatus === "IN_TRANSIT") {
    return (
      <span className="font-mono text-xs text-amber-400 bg-amber-400/10 border border-amber-400/20 px-2 py-0.5 rounded whitespace-nowrap">
        Probe in transit
      </span>
    );
  }
  return (
    <span className="font-mono text-xs text-cyan-400 bg-cyan-400/10 border border-cyan-400/20 px-2 py-0.5 rounded whitespace-nowrap">
      Probe on station
    </span>
  );
}

export default function DiscoveredWaypointCard({
  waypointSymbol,
  systemSymbol,
  href,
  typeLabel,
  snapshotAt,
  stats,
  knownData,
  probeStatus,
}: {
  waypointSymbol: string;
  systemSymbol: string;
  href: string;
  typeLabel: string;
  snapshotAt: number | null;
  stats: CardStat[];
  knownData: KnownData | null;
  probeStatus?: ProbeStatus | null;
}) {
  const { state, toggle } = useSendShip(waypointSymbol);
  const [dataOpen, setDataOpen] = useState(false);

  return (
    <article className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-4 flex flex-col gap-3">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="flex flex-col gap-1 min-w-0">
          <span className="font-mono text-sm font-semibold text-zinc-100 tracking-wide truncate">
            {waypointSymbol}
          </span>
          <span className="font-mono text-xs text-zinc-500">
            {systemSymbol} · {typeLabel}
          </span>
        </div>
        <div className="flex flex-col items-end gap-0.5">
          {probeStatus && <ProbeStatusBadge status={probeStatus} />}
          <span className="font-mono text-[10px] tracking-wider uppercase text-zinc-600">
            Last refreshed at
          </span>
          {snapshotAt === null ? (
            <span className="font-mono text-xs text-zinc-500">No pricing yet</span>
          ) : (
            <>
              <span className="font-mono text-xs text-zinc-400">
                {new Date(snapshotAt).toLocaleString()}
              </span>
              <RelativeTime timestamp={snapshotAt} />
            </>
          )}
        </div>
      </div>

      {stats.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {stats.map((stat) => (
            <span
              key={`${stat.label}-${stat.value}`}
              className="font-mono text-xs px-2 py-1 rounded bg-zinc-800 border border-zinc-700/60 text-zinc-300"
            >
              {stat.label}: {stat.value}
            </span>
          ))}
        </div>
      )}

      <div className="flex items-center gap-2 pt-1">
        <Link
          href={href}
          className="font-mono text-xs tracking-wider uppercase px-3 py-2 rounded bg-zinc-800 text-zinc-200 border border-zinc-700 hover:bg-zinc-700 transition-colors"
        >
          Open
        </Link>
        <DataToggle open={dataOpen} onToggle={() => setDataOpen((v) => !v)} />
        <SendShipToggle open={state.open} onToggle={toggle} />
      </div>

      {dataOpen && (
        <div className="mt-1 pl-3 border-l-2 border-zinc-800 pb-1">
          <KnownDataPanel knownData={knownData} snapshotAt={snapshotAt} />
        </div>
      )}

      <SendShipExpandedPanel state={state} waypointSymbol={waypointSymbol} />
    </article>
  );
}
