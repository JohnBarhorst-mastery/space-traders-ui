"use client";

import { useState, useTransition, useCallback } from "react";
import { useRouter } from "next/navigation";
import { jettisonCargo } from "@/lib/actions/ships";
import { deliverCargo } from "@/lib/actions/contracts";
import type { components } from "@/lib/api/types";

type Ship = components["schemas"]["Ship"];

export type DeliverableItem = {
  contractId: string;
  units: number;
};

/** Map of tradeSymbol → list of contract delivery opportunities at this waypoint. */
export type DeliverableMap = Record<string, DeliverableItem[]>;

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

function ResourceBar({
  label,
  current,
  capacity,
  colorClass,
}: {
  label: string;
  current: number;
  capacity: number;
  colorClass: string;
}) {
  const pct = capacity > 0 ? Math.min((current / capacity) * 100, 100) : 0;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <SectionLabel>{label}</SectionLabel>
        <span className="font-mono text-xs text-green-400">
          {current.toLocaleString()} / {capacity.toLocaleString()}
        </span>
      </div>
      <div className="h-1.5 w-full rounded-full bg-zinc-800 overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-500 ${colorClass}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

export default function CargoManifest({
  ship,
  deliverableMap = {},
}: {
  ship: Ship;
  deliverableMap?: DeliverableMap;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  // Symbol of the item currently armed for jettison (first click).
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleJettison = useCallback(
    (symbol: string, units: number) => {
      if (confirming !== symbol) {
        setConfirming(symbol);
        setError(null);
        return;
      }
      startTransition(async () => {
        const result = await jettisonCargo(ship.symbol, symbol, units);
        setConfirming(null);
        if (result.error) {
          setError(result.error);
        } else {
          setError(null);
          router.refresh();
        }
      });
    },
    [confirming, ship.symbol, router]
  );

  const handleDeliver = useCallback(
    (contractId: string, tradeSymbol: string, units: number) => {
      startTransition(async () => {
        setError(null);
        const result = await deliverCargo(contractId, ship.symbol, tradeSymbol, units);
        if (result.error) {
          setError(result.error);
        } else {
          router.refresh();
        }
      });
    },
    [ship.symbol, router]
  );

  const { cargo } = ship;

  return (
    <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <SectionHeading>Cargo</SectionHeading>
        <span className="font-mono text-xs text-zinc-400">
          {cargo.units} / {cargo.capacity} units
        </span>
      </div>

      <ResourceBar
        label="Hold"
        current={cargo.units}
        capacity={cargo.capacity}
        colorClass={
          cargo.capacity > 0 && cargo.units / cargo.capacity > 0.9
            ? "bg-yellow-400"
            : "bg-blue-400"
        }
      />

      {error && (
        <p className="font-mono text-xs text-red-400">{error}</p>
      )}

      {cargo.inventory.length === 0 ? (
        <p className="font-mono text-xs text-green-400/40">Empty</p>
      ) : (
        <div className="divide-y divide-zinc-800">
          {cargo.inventory.map((item) => {
            const isArmed = confirming === item.symbol;
            const isOtherArmed = confirming !== null && !isArmed;
            const deliverable = deliverableMap[item.symbol] ?? [];
            return (
              <div
                key={item.symbol}
                className="flex flex-col gap-1.5 py-2"
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="flex flex-col gap-0.5 min-w-0">
                    <span className="font-mono text-xs text-zinc-300 uppercase tracking-wide truncate">
                      {item.symbol}
                    </span>
                    {item.description && (
                      <span className="font-mono text-xs text-zinc-500 truncate">
                        {item.description}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <span className="font-mono text-xs text-zinc-400">
                      {item.units.toLocaleString()} units
                    </span>

                    {isArmed ? (
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => handleJettison(item.symbol, item.units)}
                          disabled={isPending}
                          className="font-mono text-xs px-2 py-0.5 rounded border border-red-500 text-red-400 hover:bg-red-500/10 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                        >
                          {isPending ? "..." : "Confirm?"}
                        </button>
                        <button
                          onClick={() => setConfirming(null)}
                          disabled={isPending}
                          className="font-mono text-xs px-2 py-0.5 rounded border border-zinc-700 text-zinc-400 hover:bg-zinc-800 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        onClick={() => handleJettison(item.symbol, item.units)}
                        disabled={isPending || isOtherArmed}
                        className="font-mono text-xs px-2 py-0.5 rounded border border-zinc-700 text-zinc-500 hover:border-red-500/50 hover:text-red-400/70 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                      >
                        Jettison
                      </button>
                    )}
                  </div>
                </div>

                {/* Contract delivery buttons — one per eligible contract term */}
                {deliverable.length > 0 && (
                  <div className="flex flex-col gap-1 pl-0">
                    {deliverable.map((d) => (
                      <div
                        key={d.contractId}
                        className="flex items-center justify-between gap-2 rounded bg-green-400/5 border border-green-400/20 px-2.5 py-1"
                      >
                        <span className="font-mono text-xs text-green-400/70 truncate">
                          Contract delivery &mdash; {d.units.toLocaleString()} units
                        </span>
                        <button
                          onClick={() =>
                            handleDeliver(d.contractId, item.symbol, d.units)
                          }
                          disabled={isPending}
                          className="font-mono text-xs px-2 py-0.5 rounded border border-green-500/50 text-green-400 hover:bg-green-500/10 disabled:opacity-50 disabled:cursor-not-allowed transition-colors shrink-0"
                        >
                          {isPending ? "..." : "Deliver"}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
