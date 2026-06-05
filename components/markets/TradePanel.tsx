"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { purchaseCargo, sellCargo } from "@/lib/actions/market";
import { formatApiError } from "@/lib/api/error";
import type { components } from "@/lib/api/types";
import type { DockedShip } from "./MarketView";

type MarketTradeGood = components["schemas"]["MarketTradeGood"];
type TradeSymbol = components["schemas"]["TradeSymbol"];

// ─── Sub-components ───────────────────────────────────────────────────────────

function ErrorLine({ message }: { message: string }) {
  return (
    <p className="font-mono text-xs text-red-400 mt-1" role="alert">
      {message}
    </p>
  );
}

// ─── Trade row ────────────────────────────────────────────────────────────────

function TradeRow({
  good,
  ship,
}: {
  good: MarketTradeGood;
  ship: DockedShip;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [buyUnits, setBuyUnits] = useState(1);
  const [sellUnits, setSellUnits] = useState(1);
  const [error, setError] = useState<string | undefined>();

  // Cargo slot availability
  const freeSlots = ship.cargoCapacity - ship.cargoUnits;
  const heldUnits =
    ship.cargoInventory.find((item) => item.symbol === good.symbol)?.units ?? 0;

  const maxBuy = Math.min(good.tradeVolume, freeSlots);
  const maxSell = Math.min(good.tradeVolume, heldUnits);

  const canBuy = good.type !== "IMPORT" && maxBuy > 0;
  const canSell = good.type !== "EXPORT" && maxSell > 0;

  function handleSuccess() {
    startTransition(() => {
      router.refresh();
    });
  }

  async function handleBuy() {
    if (!canBuy || isPending) return;
    setError(undefined);
    const result = await purchaseCargo(
      ship.symbol,
      good.symbol as TradeSymbol,
      buyUnits
    );
    if (result.error) {
      setError(result.error);
    } else {
      handleSuccess();
    }
  }

  async function handleSell() {
    if (!canSell || isPending) return;
    setError(undefined);
    const result = await sellCargo(
      ship.symbol,
      good.symbol as TradeSymbol,
      sellUnits
    );
    if (result.error) {
      setError(result.error);
    } else {
      handleSuccess();
    }
  }

  const inputClass =
    "font-mono text-xs bg-zinc-800 border border-zinc-700 text-zinc-200 rounded px-2 py-1 w-16 focus:outline-none focus:border-zinc-500 disabled:opacity-50 text-right";
  const buyBtnClass =
    "font-mono text-xs tracking-wider uppercase px-3 py-1 rounded transition-all disabled:opacity-40 disabled:cursor-not-allowed bg-green-400/10 text-green-400 border border-green-400/30 hover:bg-green-400/20";
  const sellBtnClass =
    "font-mono text-xs tracking-wider uppercase px-3 py-1 rounded transition-all disabled:opacity-40 disabled:cursor-not-allowed bg-blue-400/10 text-blue-400 border border-blue-400/30 hover:bg-blue-400/20";

  return (
    <div className="mt-2 flex flex-col gap-1">
      <div className="flex flex-wrap gap-3 items-center">
        {/* Buy */}
        <div className="flex items-center gap-1.5">
          <input
            type="number"
            min={1}
            max={maxBuy}
            value={buyUnits}
            disabled={!canBuy || isPending}
            onChange={(e) =>
              setBuyUnits(Math.max(1, Math.min(maxBuy, Number(e.target.value))))
            }
            className={inputClass}
          />
          <button
            onClick={handleBuy}
            disabled={!canBuy || isPending}
            className={buyBtnClass}
          >
            {isPending ? "…" : "Buy"}
          </button>
          {canBuy && (
            <span className="font-mono text-xs text-zinc-600">
              ={(good.purchasePrice * buyUnits).toLocaleString()}cr
            </span>
          )}
          {!canBuy && maxBuy === 0 && freeSlots === 0 && (
            <span className="font-mono text-xs text-zinc-600">hold full</span>
          )}
        </div>

        {/* Sell */}
        <div className="flex items-center gap-1.5">
          <input
            type="number"
            min={1}
            max={maxSell}
            value={sellUnits}
            disabled={!canSell || isPending}
            onChange={(e) =>
              setSellUnits(
                Math.max(1, Math.min(maxSell, Number(e.target.value)))
              )
            }
            className={inputClass}
          />
          <button
            onClick={handleSell}
            disabled={!canSell || isPending}
            className={sellBtnClass}
          >
            {isPending ? "…" : "Sell"}
          </button>
          {canSell && (
            <span className="font-mono text-xs text-zinc-600">
              ={( good.sellPrice * sellUnits).toLocaleString()}cr
            </span>
          )}
          {!canSell && heldUnits === 0 && (
            <span className="font-mono text-xs text-zinc-600">
              none in hold
            </span>
          )}
        </div>

        {/* Held units indicator */}
        {heldUnits > 0 && (
          <span className="font-mono text-xs text-zinc-500">
            {heldUnits} in hold
          </span>
        )}
      </div>

      {error && <ErrorLine message={error} />}
    </div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

export default function TradePanel({
  good,
  dockedShips,
  waypointSymbol: _waypointSymbol,
}: {
  good: MarketTradeGood;
  dockedShips: DockedShip[];
  waypointSymbol: string;
}) {
  const [selectedShipSymbol, setSelectedShipSymbol] = useState(
    dockedShips[0]?.symbol ?? ""
  );

  const activeShip =
    dockedShips.find((s) => s.symbol === selectedShipSymbol) ?? dockedShips[0];

  if (!activeShip) return null;

  return (
    <div className="mt-1.5 pl-1 border-l-2 border-zinc-800 flex flex-col gap-1.5">
      {/* Ship selector — only shown when multiple ships are docked */}
      {dockedShips.length > 1 && (
        <select
          value={selectedShipSymbol}
          onChange={(e) => setSelectedShipSymbol(e.target.value)}
          className="font-mono text-xs bg-zinc-800 border border-zinc-700 text-zinc-300 rounded px-2 py-1 w-fit focus:outline-none focus:border-zinc-500"
        >
          {dockedShips.map((s) => (
            <option key={s.symbol} value={s.symbol}>
              {s.shortName}
            </option>
          ))}
        </select>
      )}

      <TradeRow good={good} ship={activeShip} />
    </div>
  );
}
