"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  orbitShip,
  dockShip,
  navigateShip,
  patchShipNav,
  refuelShip,
  extractResources,
  extractResourcesWithSurvey,
  siphonResources,
  createSurvey,
  jettisonCargo,
} from "@/lib/actions/ships";
import type { ActionResult } from "@/lib/actions/ships";
import { deliverCargo } from "@/lib/actions/contracts";
import { sellCargo } from "@/lib/actions/market";
import { MINEABLE_GOODS } from "@/lib/mining-utils";
import type { components } from "@/lib/api/types";
import {
  calcDistance,
  calcFuelCost,
  calcTravelTime,
  formatDuration,
} from "@/lib/nav-estimates";
import {
  canOrbit,
  canDock,
  canExtract,
  canSiphon,
  canSurvey,
  canJump,
  canWarp,
  canScan,
  canRefuel,
  canRefuelFromCargo,
  canBuyOrSell,
  getCooldownRemaining,
} from "@/lib/ship-capabilities";

type Ship = components["schemas"]["Ship"];
type Contract = components["schemas"]["Contract"];
type Cooldown = components["schemas"]["Cooldown"];
type ShipNavFlightMode = components["schemas"]["ShipNavFlightMode"];
type Waypoint = components["schemas"]["Waypoint"];
type TradeSymbol = components["schemas"]["TradeSymbol"];
type MarketTradeGood = components["schemas"]["MarketTradeGood"];

// ─── Constants ───────────────────────────────────────────────────────────────

const FLIGHT_MODES: ShipNavFlightMode[] = ["DRIFT", "STEALTH", "CRUISE", "BURN"];

const FLIGHT_MODE_DESCRIPTIONS: Record<ShipNavFlightMode, string> = {
  DRIFT: "No fuel — slowest",
  STEALTH: "Low detection",
  CRUISE: "Balanced",
  BURN: "Fast, double fuel",
};

// ─── Shared primitives ───────────────────────────────────────────────────────

function ActionButton({
  onClick,
  disabled,
  pending,
  label,
  pendingLabel,
  variant = "default",
  title,
}: {
  onClick?: () => void;
  disabled: boolean;
  pending: boolean;
  label: string;
  pendingLabel: string;
  variant?: "default" | "primary" | "danger" | "dim";
  title?: string;
}) {
  const variants = {
    default:
      "bg-zinc-800 text-zinc-200 border border-zinc-700 hover:bg-zinc-700",
    primary:
      "bg-green-400/10 text-green-400 border border-green-400/30 hover:bg-green-400/20",
    danger:
      "bg-red-400/10 text-red-400 border border-red-400/30 hover:bg-red-400/20",
    dim: "bg-zinc-900 text-zinc-600 border border-zinc-800 cursor-not-allowed",
  };
  return (
    <button
      onClick={onClick}
      disabled={disabled || variant === "dim"}
      title={title}
      className={`font-mono text-xs tracking-wider uppercase px-4 py-2 rounded transition-all disabled:opacity-50 disabled:cursor-not-allowed ${variants[variant]}`}
    >
      {pending ? pendingLabel : label}
    </button>
  );
}

function ErrorLine({ message }: { message: string }) {
  return (
    <p className="font-mono text-xs text-red-400" role="alert">
      {message}
    </p>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <span className="font-mono text-xs tracking-widest uppercase text-green-400/60">
      {children}
    </span>
  );
}

// ─── Result toast ─────────────────────────────────────────────────────────────

function ResultToast({
  result,
  onDismiss,
}: {
  result: ActionResult;
  onDismiss: () => void;
}) {
  let message: React.ReactNode;

  if (result.type === "extract") {
    message = (
      <>
        Extracted{" "}
        <span className="text-green-300">
          {result.units.toLocaleString()}×{result.symbol}
        </span>
      </>
    );
  } else if (result.type === "siphon") {
    message = (
      <>
        Siphoned{" "}
        <span className="text-green-300">
          {result.units.toLocaleString()}×{result.symbol}
        </span>
      </>
    );
  } else {
    const count = result.surveys.length;

    const tallyDeposits = (deposits: { symbol: string }[]) => {
      const tally = new Map<string, number>();
      for (const d of deposits) tally.set(d.symbol, (tally.get(d.symbol) ?? 0) + 1);
      return [...tally.entries()].sort((a, b) => b[1] - a[1]);
    };

    if (count === 1) {
      const s = result.surveys[0];
      const items = tallyDeposits(s.deposits);
      message = (
        <>
          Created{" "}
          <span className="text-green-300">1 survey</span>
          {" — "}
          <span className="text-zinc-400">{s.size}</span>
          {" — "}
          {items.map(([sym, n], i) => (
            <span key={sym}>
              {i > 0 && <span className="text-zinc-600">, </span>}
              <span className="text-green-300">{sym}</span>
              {n > 1 && <span className="text-zinc-400"> ×{n}</span>}
            </span>
          ))}
        </>
      );
    } else {
      message = (
        <>
          Created{" "}
          <span className="text-green-300">
            {count} surveys
          </span>
          <span className="flex flex-col gap-0.5 mt-1">
            {result.surveys.map((s, si) => {
              const items = tallyDeposits(s.deposits);
              return (
                <span key={si} className="flex flex-wrap gap-x-1">
                  <span className="text-zinc-400">{s.size} —</span>
                  {items.map(([sym, n], i) => (
                    <span key={sym}>
                      {i > 0 && <span className="text-zinc-600">, </span>}
                      <span className="text-green-300">{sym}</span>
                      {n > 1 && <span className="text-zinc-400"> ×{n}</span>}
                    </span>
                  ))}
                </span>
              );
            })}
          </span>
        </>
      );
    }
  }

  return (
    <div className="flex items-start justify-between gap-3 rounded bg-green-400/10 border border-green-400/20 px-3 py-2">
      <p className="font-mono text-xs text-green-400">{message}</p>
      <button
        onClick={onDismiss}
        className="font-mono text-xs text-green-400/50 hover:text-green-400 transition-colors shrink-0"
        aria-label="Dismiss"
      >
        ✕
      </button>
    </div>
  );
}

// ─── Cooldown indicator ───────────────────────────────────────────────────────

function CooldownIndicator({ seconds }: { seconds: number }) {
  if (seconds <= 0) return null;
  return (
    <p className="font-mono text-xs text-yellow-400/70">Cooldown: {seconds}s</p>
  );
}

// ─── Flight mode selector ────────────────────────────────────────────────────

function FlightModeSelector({
  current,
  disabled,
  onChange,
}: {
  current: ShipNavFlightMode;
  disabled: boolean;
  onChange: (mode: ShipNavFlightMode) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <SectionLabel>Flight Mode</SectionLabel>
      <select
        value={current}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value as ShipNavFlightMode)}
        className="font-mono text-xs bg-zinc-800 border border-zinc-700 text-zinc-200 rounded px-3 py-2 disabled:opacity-50 focus:outline-none focus:border-zinc-500 w-full"
      >
        {FLIGHT_MODES.map((mode) => (
          <option key={mode} value={mode}>
            {mode} — {FLIGHT_MODE_DESCRIPTIONS[mode]}
          </option>
        ))}
      </select>
    </div>
  );
}

// ─── Navigate picker ─────────────────────────────────────────────────────────

function NavigatePicker({
  currentWaypoint,
  currentX,
  currentY,
  engineSpeed,
  flightMode,
  waypoints,
  disabled,
  pending,
  onNavigate,
}: {
  currentWaypoint: string;
  currentX: number;
  currentY: number;
  engineSpeed: number;
  flightMode: ShipNavFlightMode;
  waypoints: Waypoint[];
  disabled: boolean;
  pending: boolean;
  onNavigate: (waypointSymbol: string) => void;
}) {
  const selectRef = useRef<HTMLSelectElement>(null);
  const destinations = waypoints.filter((w) => w.symbol !== currentWaypoint);

  return (
    <div className="flex flex-col gap-1.5">
      <SectionLabel>Navigate To</SectionLabel>
      <div className="flex items-center gap-2">
        <select
          ref={selectRef}
          disabled={disabled}
          defaultValue=""
          className="font-mono text-xs bg-zinc-800 border border-zinc-700 text-zinc-200 rounded px-3 py-2 disabled:opacity-50 focus:outline-none focus:border-zinc-500 flex-1 min-w-0"
        >
          <option value="" disabled>
            Select waypoint…
          </option>
          {destinations.map((w) => {
            const dist = calcDistance(currentX, currentY, w.x, w.y);
            const time = formatDuration(
              calcTravelTime(dist, flightMode, engineSpeed)
            );
            const fuel = calcFuelCost(dist, flightMode);
            return (
              <option key={w.symbol} value={w.symbol}>
                {w.symbol} — {w.type} | ~{time} | ~{fuel} fuel
              </option>
            );
          })}
        </select>
        <ActionButton
          onClick={() => {
            const val = selectRef.current?.value;
            if (val) onNavigate(val);
          }}
          disabled={disabled}
          pending={pending}
          label="Go"
          pendingLabel="…"
          variant="primary"
        />
      </div>
    </div>
  );
}


// ─── Contract Deliver section ─────────────────────────────────────────────────

type DeliverableTerm = {
  contractId: string;
  tradeSymbol: string;
  unitsFulfilled: number;
  unitsRequired: number;
  remaining: number;
  inCargo: number;
};

function ContractDeliverSection({
  terms,
  pending,
  onDeliver,
}: {
  terms: DeliverableTerm[];
  pending: string | null;
  onDeliver: (contractId: string, tradeSymbol: string, units: number) => void;
}) {
  if (terms.length === 0) return null;

  return (
    <div className="flex flex-col gap-2">
      <SectionLabel>Contract Delivery</SectionLabel>
      <div className="flex flex-col divide-y divide-zinc-800">
        {terms.map((term) => {
          const deliverUnits = Math.min(term.inCargo, term.remaining);
          const key = `deliver-${term.contractId}-${term.tradeSymbol}`;
          const isPending = pending === key;
          const pct = Math.min(
            (term.unitsFulfilled / term.unitsRequired) * 100,
            100
          );
          return (
            <div
              key={key}
              className="flex flex-col gap-2 py-2 first:pt-0 last:pb-0"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex flex-col gap-0.5">
                  <span className="font-mono text-xs text-zinc-200 uppercase tracking-wide">
                    {term.tradeSymbol}
                  </span>
                  <span className="font-mono text-xs text-zinc-500">
                    {term.inCargo.toLocaleString()} in hold ·{" "}
                    {term.remaining.toLocaleString()} still needed
                  </span>
                </div>
                <button
                  onClick={() =>
                    onDeliver(term.contractId, term.tradeSymbol, deliverUnits)
                  }
                  disabled={isPending}
                  className="font-mono text-xs tracking-wider uppercase px-3 py-1.5 rounded
                    bg-blue-400/10 text-blue-400 border border-blue-400/30
                    hover:bg-blue-400/20 hover:border-blue-400/50
                    disabled:opacity-40 disabled:cursor-not-allowed
                    transition-colors shrink-0"
                >
                  {isPending
                    ? "Delivering…"
                    : `Deliver ${deliverUnits.toLocaleString()}×`}
                </button>
              </div>
              {/* Progress bar */}
              <div className="flex flex-col gap-1">
                <div className="flex justify-between">
                  <span className="font-mono text-xs text-zinc-600">
                    Progress
                  </span>
                  <span className="font-mono text-xs text-zinc-400">
                    {term.unitsFulfilled.toLocaleString()} /{" "}
                    {term.unitsRequired.toLocaleString()}
                  </span>
                </div>
                <div className="h-1 w-full rounded-full bg-zinc-800 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-blue-400 transition-all duration-500"
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─── Quick Sell section ───────────────────────────────────────────────────────

type SellableItem = {
  symbol: string;
  units: number;
  /** Units to sell in this transaction — capped at tradeVolume */
  sellUnits: number;
  sellPrice: number;
  tradeVolume: number;
};

function QuickSellSection({
  items,
  pending,
  onSell,
}: {
  items: SellableItem[];
  pending: string | null;
  onSell: (symbol: string, units: number) => void;
}) {
  if (items.length === 0) return null;

  return (
    <div className="flex flex-col gap-2">
      <SectionLabel>Sell Cargo</SectionLabel>
      <div className="flex flex-col divide-y divide-zinc-800">
        {items.map((item) => {
          const key = `sell-${item.symbol}`;
          const isPending = pending === key;
          const totalCr = item.sellUnits * item.sellPrice;
          return (
            <div
              key={item.symbol}
              className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0"
            >
              <div className="flex flex-col gap-0.5">
                <span className="font-mono text-xs text-zinc-200 uppercase tracking-wide">
                  {item.symbol}
                </span>
                <span className="font-mono text-xs text-zinc-500">
                  {item.units.toLocaleString()} in hold
                  {item.units > item.tradeVolume && (
                    <span className="text-yellow-400/70">
                      {" "}
                      · max {item.tradeVolume.toLocaleString()}/tx
                    </span>
                  )}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className="font-mono text-xs text-green-400/60">
                  +{totalCr.toLocaleString()}cr
                </span>
                <button
                  onClick={() => onSell(item.symbol, item.sellUnits)}
                  disabled={isPending}
                  className="font-mono text-xs tracking-wider uppercase px-3 py-1.5 rounded
                    bg-green-400/10 text-green-400 border border-green-400/30
                    hover:bg-green-400/20 hover:border-green-400/50
                    disabled:opacity-40 disabled:cursor-not-allowed
                    transition-colors"
                >
                  {isPending
                    ? "Selling…"
                    : `Sell ${item.sellUnits.toLocaleString()}×`}
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

export default function NavControls({
  ship,
  waypoints,
  currentWaypoint,
  acceptedContracts,
  marketTradeGoods,
}: {
  ship: Ship;
  waypoints: Waypoint[];
  currentWaypoint: Waypoint | undefined;
  acceptedContracts: Contract[];
  marketTradeGoods?: MarketTradeGood[];
}) {
  const router = useRouter();

  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | undefined>();

  const [selectedFlightMode, setSelectedFlightMode] =
    useState<ShipNavFlightMode>(ship.nav.flightMode);

  // Last extraction / survey result — shown as a dismissable toast.
  // Intentionally NOT cleared by the ship-sync useEffect so the toast
  // persists across router.refresh() calls.
  const [lastResult, setLastResult] = useState<ActionResult | null>(null);

  // Cooldown as a future timestamp (ms). Null = no active cooldown.
  const [cooldownExpiry, setCooldownExpiry] = useState<number | null>(() => {
    const rem = getCooldownRemaining(ship);
    return rem > 0 ? Date.now() + rem * 1000 : null;
  });

  const [cooldownRemaining, setCooldownRemaining] = useState<number>(() =>
    getCooldownRemaining(ship)
  );

  // Countdown ticker — updates every second while cooldown is active.
  useEffect(() => {
    if (cooldownExpiry === null) {
      setCooldownRemaining(0);
      return;
    }
    const tick = () => {
      const secs = Math.max(
        0,
        Math.ceil((cooldownExpiry - Date.now()) / 1000)
      );
      setCooldownRemaining(secs);
      if (secs === 0) setCooldownExpiry(null);
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [cooldownExpiry]);

  // Sync fresh server data (after router.refresh).
  // Resets pending / error / flight-mode and re-initialises cooldown from the
  // latest ship data. Does NOT touch lastResult — toast survives a refresh.
  useEffect(() => {
    setPending(null);
    setError(undefined);
    setSelectedFlightMode(ship.nav.flightMode);
    const rem = getCooldownRemaining(ship);
    setCooldownExpiry(rem > 0 ? Date.now() + rem * 1000 : null);
  }, [ship]);

  // ── Derived values ──────────────────────────────────────────────────────────

  const status = ship.nav.status;
  const isTransit = status === "IN_TRANSIT";
  const isAnyPending = pending !== null;
  const isCooldown = cooldownRemaining > 0;

  // Current waypoint coords for navigate estimates (present when IN_ORBIT).
  const currentWpX = currentWaypoint?.x ?? 0;
  const currentWpY = currentWaypoint?.y ?? 0;

  const wp = currentWaypoint as Waypoint; // only accessed when not IN_TRANSIT

  // Capability flags
  const showExtract = !!currentWaypoint && canExtract(ship, wp);
  const showSiphon  = !!currentWaypoint && canSiphon(ship, wp);
  const showSurvey  = !!currentWaypoint && canSurvey(ship, wp);
  const showJump    = !!currentWaypoint && canJump(ship, wp);
  const showWarp    = canWarp(ship);
  const showScan    = canScan(ship);
  const showRefuel  = !!currentWaypoint && canRefuel(ship, wp);

  // DOCKED: market link shown whenever the waypoint has a MARKETPLACE trait
  const showSell = status === "DOCKED" &&
    !!currentWaypoint &&
    currentWaypoint.traits.some((t) => t.symbol === "MARKETPLACE");

  // DOCKED: deliverable contract terms at this waypoint (for manual delivery UI)
  const deliverableTerms: DeliverableTerm[] = (() => {
    if (status !== "DOCKED" || !currentWaypoint) return [];
    const terms: DeliverableTerm[] = [];
    for (const contract of acceptedContracts) {
      for (const term of contract.terms.deliver ?? []) {
        if (term.destinationSymbol !== currentWaypoint.symbol) continue;
      if (term.unitsFulfilled >= term.unitsRequired) continue;
      if (!MINEABLE_GOODS.has(term.tradeSymbol)) continue; // skip processed metals (require refinery)
        const inCargo =
          ship.cargo.inventory.find((i) => i.symbol === term.tradeSymbol)
            ?.units ?? 0;
        if (inCargo === 0) continue;
        terms.push({
          contractId: contract.id,
          tradeSymbol: term.tradeSymbol,
          unitsFulfilled: term.unitsFulfilled,
          unitsRequired: term.unitsRequired,
          remaining: term.unitsRequired - term.unitsFulfilled,
          inCargo,
        });
      }
    }
    return terms;
  })();

  // DOCKED: sellable items — cargo items that appear in the marketplace's
  // tradeGoods list and have a positive sellPrice.
  const sellableItems: SellableItem[] = (() => {
    if (status !== "DOCKED" || !marketTradeGoods) return [];
    const items: SellableItem[] = [];
    for (const cargoItem of ship.cargo.inventory) {
      const good = marketTradeGoods.find((g) => g.symbol === cargoItem.symbol);
      if (!good || good.sellPrice <= 0) continue;
      items.push({
        symbol: cargoItem.symbol,
        units: cargoItem.units,
        sellUnits: Math.min(cargoItem.units, good.tradeVolume),
        sellPrice: good.sellPrice,
        tradeVolume: good.tradeVolume,
      });
    }
    return items;
  })();

  // Shown-but-disabled: hardware qualifies but action not yet implemented
  const dimJump = !showJump && currentWaypoint?.type === "JUMP_GATE" && status === "IN_ORBIT";
  const dimWarp = !showWarp && status === "IN_ORBIT";
  const dimScan = !showScan && status === "IN_ORBIT";

  // ── Action runners ──────────────────────────────────────────────────────────

  async function run(key: string, action: () => Promise<{ error?: string }>) {
    setError(undefined);
    setPending(key);
    const res = await action();
    if (res.error) {
      setError(res.error);
      setPending(null);
    } else {
      router.refresh();
    }
  }

  async function runExtraction(
    key: string,
    action: () => Promise<{
      result?: ActionResult;
      cooldown?: Cooldown;
      error?: string;
    }>,
    onSuccess?: () => void,
    onError?: (errorMsg: string) => void
  ) {
    setError(undefined);
    setPending(key);
    const res = await action();
    if (res.error) {
      setError(res.error);
      setPending(null);
      onError?.(res.error);
    } else {
      if (res.result) setLastResult(res.result);
      if (res.cooldown) {
        setCooldownExpiry(
          Date.now() + res.cooldown.remainingSeconds * 1000
        );
      }
      onSuccess?.();
      router.refresh();
    }
  }

  async function handleFlightModeChange(mode: ShipNavFlightMode) {
    setSelectedFlightMode(mode);
    if (mode === ship.nav.flightMode) return;
    await run("flightMode", () => patchShipNav(ship.symbol, mode));
  }

  async function handleSell(tradeSymbol: string, units: number) {
    // TradeSymbol is a string union — cast is safe since the symbol comes from
    // MarketTradeGood which is already typed as TradeSymbol in the OAS schema.
    await run(
      `sell-${tradeSymbol}`,
      () => sellCargo(ship.symbol, tradeSymbol as Parameters<typeof sellCargo>[1], units)
    );
  }

  async function handleDeliver(
    contractId: string,
    tradeSymbol: string,
    units: number
  ) {
    await run(
      `deliver-${contractId}-${tradeSymbol}`,
      () => deliverCargo(contractId, ship.symbol, tradeSymbol, units)
    );
  }

  // ── Render ──────────────────────────────────────────────────────────────────

  return (
    <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-5">
      <span className="font-mono text-xs tracking-widest uppercase text-green-400">
        Navigation
      </span>

      {/* Toast for last extraction / survey result */}
      {lastResult && (
        <ResultToast result={lastResult} onDismiss={() => setLastResult(null)} />
      )}

      {/* Cooldown indicator */}
      <CooldownIndicator seconds={cooldownRemaining} />

      {isTransit ? (
        <p className="font-mono text-xs text-yellow-400/70">
          Ship is in transit — navigation controls locked.
        </p>
      ) : (
        <>
          {/* Flight mode — available when docked or in orbit */}
          <FlightModeSelector
            current={selectedFlightMode}
            disabled={isAnyPending}
            onChange={handleFlightModeChange}
          />

          <div className="flex flex-col gap-4">
            {/* ── DOCKED actions ───────────────────────────────────────── */}
            {status === "DOCKED" && (
              <>
                <div className="flex flex-col gap-2">
                  <SectionLabel>Actions</SectionLabel>
                  <div className="flex gap-2 flex-wrap">
                    <ActionButton
                      onClick={() => run("orbit", () => orbitShip(ship.symbol))}
                      disabled={isAnyPending}
                      pending={pending === "orbit"}
                      label="Orbit"
                      pendingLabel="Orbiting…"
                    />
                    {showRefuel && (
                      <ActionButton
                        onClick={() =>
                          run("refuel", () => refuelShip(ship.symbol))
                        }
                        disabled={isAnyPending}
                        pending={pending === "refuel"}
                        label="Refuel"
                        pendingLabel="Refueling…"
                      />
                    )}
                    {canRefuelFromCargo(ship) && (
                      <ActionButton
                        onClick={() =>
                          run("refuel-cargo", () => refuelShip(ship.symbol, true))
                        }
                        disabled={isAnyPending}
                        pending={pending === "refuel-cargo"}
                        label="Refuel (Cargo)"
                        pendingLabel="Refueling…"
                      />
                    )}
                    {showSell && (
                      <Link
                        href={`/markets/${ship.nav.waypointSymbol}`}
                        className="font-mono text-xs tracking-wider uppercase px-4 py-2 rounded
                          bg-zinc-800 text-zinc-200 border border-zinc-700
                          hover:bg-zinc-700 transition-all"
                      >
                        Market →
                      </Link>
                    )}
                  </div>
                </div>

                {/* Contract delivery — shown when terms match this waypoint */}
                <ContractDeliverSection
                  terms={deliverableTerms}
                  pending={pending}
                  onDeliver={handleDeliver}
                />

                {/* Sell cargo — shown when docked at marketplace with sellable goods */}
                <QuickSellSection
                  items={sellableItems}
                  pending={pending}
                  onSell={handleSell}
                />
              </>
            )}

            {/* ── IN_ORBIT actions ──────────────────────────────────────── */}
            {status === "IN_ORBIT" && (
              <>
                <div className="flex flex-col gap-2">
                  <SectionLabel>Actions</SectionLabel>
                  <div className="flex gap-2 flex-wrap">
                    {/* Always available in orbit */}
                    <ActionButton
                      onClick={() =>
                        run("dock", () => dockShip(ship.symbol))
                      }
                      disabled={isAnyPending}
                      pending={pending === "dock"}
                      label="Dock"
                      pendingLabel="Docking…"
                    />

                    {showExtract && (
                      <ActionButton
                        onClick={() =>
                          runExtraction("extract", () =>
                            extractResources(ship.symbol)
                          )
                        }
                        disabled={isAnyPending || isCooldown}
                        pending={pending === "extract"}
                        label="Extract"
                        pendingLabel="Extracting…"
                        variant="primary"
                        title={
                          isCooldown
                            ? `Cooldown: ${cooldownRemaining}s`
                            : undefined
                        }
                      />
                    )}

                    {showSiphon && (
                      <ActionButton
                        onClick={() =>
                          runExtraction("siphon", () =>
                            siphonResources(ship.symbol)
                          )
                        }
                        disabled={isAnyPending || isCooldown}
                        pending={pending === "siphon"}
                        label="Siphon"
                        pendingLabel="Siphoning…"
                        variant="primary"
                        title={
                          isCooldown
                            ? `Cooldown: ${cooldownRemaining}s`
                            : undefined
                        }
                      />
                    )}

                    {showSurvey && (
                      <ActionButton
                        onClick={() =>
                          runExtraction("survey", () =>
                            createSurvey(ship.symbol)
                          )
                        }
                        disabled={isAnyPending || isCooldown}
                        pending={pending === "survey"}
                        label="Survey"
                        pendingLabel="Surveying…"
                        title={
                          isCooldown
                            ? `Cooldown: ${cooldownRemaining}s`
                            : undefined
                        }
                      />
                    )}

                    {/* Shown-but-disabled: hardware present, not yet implemented */}
                    {(showJump || dimJump) && (
                      <ActionButton
                        disabled
                        pending={false}
                        label="Jump"
                        pendingLabel=""
                        variant="dim"
                        title="Jump gate navigation not yet implemented"
                      />
                    )}
                    {(showWarp || dimWarp) && (
                      <ActionButton
                        disabled
                        pending={false}
                        label="Warp"
                        pendingLabel=""
                        variant="dim"
                        title="Warp drive navigation not yet implemented"
                      />
                    )}
                    {(showScan || dimScan) && (
                      <ActionButton
                        disabled
                        pending={false}
                        label="Scan"
                        pendingLabel=""
                        variant="dim"
                        title="Scanning not yet implemented"
                      />
                    )}
                  </div>
                </div>

                {/* Navigate picker */}
                <NavigatePicker
                  currentWaypoint={ship.nav.waypointSymbol}
                  currentX={currentWpX}
                  currentY={currentWpY}
                  engineSpeed={ship.engine.speed}
                  flightMode={selectedFlightMode}
                  waypoints={waypoints}
                  disabled={isAnyPending}
                  pending={pending === "navigate"}
                  onNavigate={(wp) =>
                    run("navigate", () => navigateShip(ship.symbol, wp))
                  }
                />
              </>
            )}

            {/* Auto-extract panel removed from here — see below the transit block */}
          </div>
        </>
      )}

      {/* Top-level error */}
      {error && <ErrorLine message={error} />}
    </div>
  );
}
