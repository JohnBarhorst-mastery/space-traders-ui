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
import {
  startMiningJob,
  stopMiningJob,
  recordExtraction,
  setMiningJobPhase,
} from "@/lib/actions/mining";
import { removeSurvey } from "@/lib/actions/surveys";
import type { MiningJob } from "@/lib/db/mining-jobs";
import type { StoredSurvey } from "@/lib/mining-utils";
import { pickBestSurvey, storedSurveyToApiSurvey, MINEABLE_GOODS } from "@/lib/mining-utils";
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
  hasMiningLaser,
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

// ─── Auto-extract panel ───────────────────────────────────────────────────────

/**
 * Flatten accepted contracts into single-dropdown options.
 * Value format: "{contractId}::{tradeSymbol}" — empty string = cargo-full only.
 */
function buildDropdownOptions(
  acceptedContracts: Contract[]
): { value: string; label: string }[] {
  const options: { value: string; label: string }[] = [
    { value: "", label: "— stop when cargo full —" },
  ];
  for (const contract of acceptedContracts) {
    for (const term of contract.terms.deliver ?? []) {
      if (term.unitsFulfilled >= term.unitsRequired) continue;
      const remaining = term.unitsRequired - term.unitsFulfilled;
      options.push({
        value: `${contract.id}::${term.tradeSymbol}`,
        label: `${contract.type}: ${remaining}× ${term.tradeSymbol} → ${term.destinationSymbol}`,
      });
    }
  }
  return options;
}

/** Returns a human-readable relative time for a future timestamp (ms). */
function relativeMinutes(expirationMs: number): string {
  const diff = expirationMs - Date.now();
  if (diff <= 0) return "expired";
  const mins = Math.ceil(diff / 60_000);
  return `${mins}m`;
}

function AutoExtractPanel({
  ship,
  activeJob,
  activeJobContract,
  liveTargetUnits,
  inCargoUnits,
  cooldownRemaining,
  isExtracting,
  isSurveying,
  isNavigating,
  isNavigatingToDeliver,
  isDockingForDelivery,
  isDeliveringCargo,
  acceptedContracts,
  surveys,
  onStart,
  onStop,
  error,
}: {
  ship: Ship;
  activeJob: MiningJob | null;
  activeJobContract: Contract | null;
  liveTargetUnits: number | null;
  inCargoUnits: number;
  cooldownRemaining: number;
  isExtracting: boolean;
  isSurveying: boolean;
  isNavigating: boolean;
  isNavigatingToDeliver: boolean;
  isDockingForDelivery: boolean;
  isDeliveringCargo: boolean;
  acceptedContracts: Contract[];
  surveys: StoredSurvey[];
  onStart: (contractId?: string, deliverSymbol?: string) => void;
  onStop: () => void;
  error: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [selectedValue, setSelectedValue] = useState("");

  const dropdownOptions = buildDropdownOptions(acceptedContracts);
  const hasContractOptions = dropdownOptions.length > 1;

  // ── Running state ──────────────────────────────────────────────────────────
  if (activeJob?.status === "running") {
    const cargoFull = ship.cargo.units >= ship.cargo.capacity;
    const contractMet =
      liveTargetUnits !== null && inCargoUnits >= liveTargetUnits;
    const isDelivering = activeJob.phase === "delivering";

    // Survey summary line (only shown for contract mining jobs)
    const surveyCount = surveys.filter((s) => s.expiration > Date.now()).length;
    const bestSurveyExpiry =
      surveys.length > 0
        ? Math.max(...surveys.map((s) => s.expiration))
        : null;

    let statusLine: React.ReactNode;
    if (isDelivering) {
      if (isNavigatingToDeliver) {
        statusLine = (
          <span className="text-yellow-400/70 animate-pulse">
            Navigating to delivery…
          </span>
        );
      } else if (isDockingForDelivery) {
        statusLine = (
          <span className="text-yellow-400/70 animate-pulse">Docking…</span>
        );
      } else if (isDeliveringCargo) {
        statusLine = (
          <span className="text-blue-400/70 animate-pulse">
            Delivering cargo…
          </span>
        );
      } else {
        statusLine = (
          <span className="text-blue-400/70">Ready to deliver…</span>
        );
      }
    } else if (isNavigating) {
      statusLine = (
        <span className="text-yellow-400/70 animate-pulse">
          Navigating to target…
        </span>
      );
    } else if (isSurveying) {
      statusLine = (
        <span className="text-blue-400/70 animate-pulse">Surveying…</span>
      );
    } else if (isExtracting) {
      statusLine = (
        <span className="text-green-400/70 animate-pulse">Extracting…</span>
      );
    } else if (cooldownRemaining > 0) {
      statusLine = (
        <span className="text-yellow-400/70">Next in {cooldownRemaining}s</span>
      );
    } else {
      statusLine = <span className="text-green-400/70">Ready…</span>;
    }

    return (
      <div className="flex flex-col gap-3 rounded bg-green-400/5 border border-green-400/20 px-4 py-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="inline-block w-2 h-2 rounded-full bg-green-400 animate-pulse" />
            <span className="font-mono text-xs tracking-widest uppercase text-green-400 font-semibold">
              Auto-Extract
            </span>
            <span className="font-mono text-xs text-green-400/60">Running</span>
          </div>
          <button
            onClick={onStop}
            className="font-mono text-xs tracking-wider uppercase px-3 py-1 rounded bg-red-400/10 text-red-400 border border-red-400/30 hover:bg-red-400/20 transition-all"
          >
            Stop
          </button>
        </div>

        <div className="flex flex-wrap gap-x-4 gap-y-1">
          <span className="font-mono text-xs text-zinc-400">
            {activeJob.extractions.toLocaleString()} extraction
            {activeJob.extractions !== 1 ? "s" : ""}
          </span>
          <span className="font-mono text-xs text-zinc-400">
            cargo{" "}
            <span
              className={cargoFull ? "text-yellow-400" : "text-zinc-200"}
            >
              {ship.cargo.units} / {ship.cargo.capacity}
            </span>
          </span>
          {statusLine}
        </div>

        {/* Target waypoint (contract mining jobs only) */}
        {activeJob.targetWaypoint && !isDelivering && (
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs text-zinc-500">Target</span>
            <span className="font-mono text-xs text-zinc-300">
              {activeJob.targetWaypoint}
            </span>
            {ship.nav.waypointSymbol !== activeJob.targetWaypoint && (
              <span className="font-mono text-xs text-yellow-400/70">
                (not at target)
              </span>
            )}
          </div>
        )}

        {/* Survey summary (contract mining jobs only) */}
        {activeJob.deliverSymbol && !isDelivering && (
          <div className="font-mono text-xs text-zinc-500">
            {surveyCount > 0 && bestSurveyExpiry !== null ? (
              <>
                {surveyCount} survey{surveyCount !== 1 ? "s" : ""} held, best
                expires {relativeMinutes(bestSurveyExpiry)}
              </>
            ) : (
              "No surveys held"
            )}
          </div>
        )}

        {/* Contract delivery progress */}
        {activeJob.deliverSymbol && liveTargetUnits !== null && (
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between">
              <span className="font-mono text-xs text-zinc-500">
                {activeJob.deliverSymbol} in cargo
              </span>
              <span
                className={`font-mono text-xs ${contractMet ? "text-green-400" : "text-zinc-200"}`}
              >
                {inCargoUnits} / {liveTargetUnits}
                {contractMet && " ✓"}
              </span>
            </div>
            <div className="h-1 w-full rounded-full bg-zinc-800 overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-500 ${contractMet ? "bg-green-400" : "bg-blue-400"}`}
                style={{
                  width: `${Math.min((inCargoUnits / liveTargetUnits) * 100, 100)}%`,
                }}
              />
            </div>
          </div>
        )}

        {error && <ErrorLine message={error} />}
      </div>
    );
  }

  // ── Creation form ──────────────────────────────────────────────────────────
  return (
    <div className="flex flex-col gap-2">
      <button
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1.5 font-mono text-xs tracking-widest uppercase text-green-400/60 hover:text-green-400/80 transition-colors w-fit"
      >
        <span>{open ? "▾" : "▸"}</span>
        <span>Auto-Extract</span>
      </button>

      {open && (
        <div className="flex flex-col gap-3 rounded bg-zinc-800/50 border border-zinc-700/50 px-4 py-3">
          {hasContractOptions ? (
            <div className="flex flex-col gap-1.5">
              <SectionLabel>Stop when</SectionLabel>
              <select
                value={selectedValue}
                onChange={(e) => setSelectedValue(e.target.value)}
                className="font-mono text-xs bg-zinc-800 border border-zinc-700 text-zinc-200 rounded px-3 py-2 focus:outline-none focus:border-zinc-500 w-full"
              >
                {dropdownOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <p className="font-mono text-xs text-zinc-500">
              Will stop when cargo is full.
            </p>
          )}

          <button
            onClick={() => {
              if (selectedValue) {
                const [contractId, deliverSymbol] =
                  selectedValue.split("::");
                onStart(contractId, deliverSymbol);
              } else {
                onStart();
              }
            }}
            className="font-mono text-xs tracking-wider uppercase px-4 py-2 rounded bg-green-400/10 text-green-400 border border-green-400/30 hover:bg-green-400/20 transition-all w-fit"
          >
            Start Auto-Extract
          </button>

          {error && <ErrorLine message={error} />}
        </div>
      )}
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
  activeJob,
  activeJobContract,
  acceptedContracts,
  surveys,
  marketTradeGoods,
}: {
  ship: Ship;
  waypoints: Waypoint[];
  currentWaypoint: Waypoint | undefined;
  activeJob: MiningJob | null;
  activeJobContract: Contract | null;
  acceptedContracts: Contract[];
  surveys: StoredSurvey[];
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

  // True whenever the ship has a mining laser, regardless of nav status or
  // waypoint type — gates the auto-extract UI so any mining ship can start a
  // job from anywhere (the loop navigates to the nearest asteroid on its own).
  const showAutoExtract = hasMiningLaser(ship);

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

  // Auto-extract: job phase and delivery destination
  const jobPhase = activeJob?.phase ?? "mining";
  const isDelivering = jobPhase === "delivering";

  const deliverTerm =
    activeJobContract && activeJob?.deliverSymbol
      ? (activeJobContract.terms.deliver ?? []).find(
          (t) => t.tradeSymbol === activeJob.deliverSymbol
        )
      : undefined;
  const destinationSymbol = deliverTerm?.destinationSymbol ?? null;

  // Auto-extract: live contract stats
  const liveTargetUnits: number | null =
    activeJob?.deliverSymbol && activeJobContract
      ? (() => {
          const term = (activeJobContract.terms.deliver ?? []).find(
            (t) => t.tradeSymbol === activeJob.deliverSymbol
          );
          return term ? term.unitsRequired - term.unitsFulfilled : null;
        })()
      : null;

  const inCargoUnits =
    activeJob?.deliverSymbol
      ? (ship.cargo.inventory.find(
          (i) => i.symbol === activeJob.deliverSymbol
        )?.units ?? 0)
      : 0;

  // Whether the ship needs to navigate to the job's mining target.
  // Only fires during the 'mining' phase.
  const shouldNavigateToTarget =
    activeJob?.status === "running" &&
    !isDelivering &&
    !!activeJob.targetWaypoint &&
    ship.nav.waypointSymbol !== activeJob.targetWaypoint &&
    status !== "IN_TRANSIT" &&
    !isAnyPending;

  // Main extraction loop fires when ship is in orbit at the correct waypoint
  // (or no target required), cooldown is done, and nothing else is pending.
  const atTarget =
    !activeJob?.targetWaypoint ||
    ship.nav.waypointSymbol === activeJob.targetWaypoint;

  const shouldAutoExtract =
    activeJob?.status === "running" &&
    !isDelivering &&
    status === "IN_ORBIT" &&
    atTarget &&
    cooldownRemaining === 0 &&
    !isAnyPending &&
    !!currentWaypoint &&
    canExtract(ship, wp);

  // Delivery phase booleans.
  const shouldNavigateToDeliver =
    activeJob?.status === "running" &&
    isDelivering &&
    !!destinationSymbol &&
    ship.nav.waypointSymbol !== destinationSymbol &&
    status !== "IN_TRANSIT" &&
    !isAnyPending;

  const shouldDockForDelivery =
    activeJob?.status === "running" &&
    isDelivering &&
    !!destinationSymbol &&
    ship.nav.waypointSymbol === destinationSymbol &&
    status === "IN_ORBIT" &&
    !isAnyPending;

  const shouldDeliverAndSell =
    activeJob?.status === "running" &&
    isDelivering &&
    !!destinationSymbol &&
    ship.nav.waypointSymbol === destinationSymbol &&
    status === "DOCKED" &&
    !isAnyPending;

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

  // ── Auto-extract loop effects ───────────────────────────────────────────────

  // Navigate to mining target when ship is not at the right waypoint.
  // Orbit first if DOCKED, then navigate.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!shouldNavigateToTarget || !activeJob?.targetWaypoint) return;

    async function goToTarget() {
      const target = activeJob!.targetWaypoint!;

      if (status === "DOCKED") {
        // Orbit first, then the next shouldNavigateToTarget tick will navigate.
        setPending("auto-nav");
        const res = await orbitShip(ship.symbol);
        if (res.error) {
          setError(res.error);
          setPending(null);
        } else {
          router.refresh();
        }
        return;
      }

      // IN_ORBIT → navigate
      setPending("auto-nav");
      const res = await navigateShip(ship.symbol, target);
      if (res.error) {
        setError(res.error);
        setPending(null);
      } else {
        router.refresh();
      }
    }

    goToTarget();
  }, [shouldNavigateToTarget]); // eslint-disable-line react-hooks/exhaustive-deps

  // Arrival watcher: when IN_TRANSIT with an active job, refresh 500ms after
  // the arrival timestamp so the loop resumes automatically.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!isTransit || !activeJob) return;

    const arrivalMs = new Date(ship.nav.route.arrival).getTime();
    const delay = Math.max(0, arrivalMs - Date.now()) + 500;

    const id = setTimeout(() => {
      router.refresh();
    }, delay);

    return () => clearTimeout(id);
  }, [ship.nav.route.arrival, isTransit]); // eslint-disable-line react-hooks/exhaustive-deps

  // Main extraction loop.
  // Branches:
  //   A — no deliverSymbol → plain extract unchanged
  //   B — deliverSymbol + valid bestSurvey → extractResourcesWithSurvey
  //   C — deliverSymbol + no surveys → createSurvey if capable, else plain extract
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!shouldAutoExtract || !activeJob) return;

    // Stop / phase-switch conditions
    const cargoFull = ship.cargo.units >= ship.cargo.capacity;
    const contractMet =
      activeJob.deliverSymbol &&
      liveTargetUnits !== null &&
      inCargoUnits >= liveTargetUnits;

    if (cargoFull || contractMet) {
      if (activeJob.deliverSymbol && inCargoUnits > 0) {
        // Has contract goods — switch to deliver phase instead of stopping
        setMiningJobPhase(activeJob.id, "delivering").then(() =>
          router.refresh()
        );
      } else {
        stopMiningJob(activeJob.id).then(() => router.refresh());
      }
      return;
    }

    // Branch A: no deliverSymbol — plain extract
    if (!activeJob.deliverSymbol) {
      runExtraction(
        "auto-extract",
        () => extractResources(ship.symbol),
        () => recordExtraction(activeJob.id),
        () => stopMiningJob(activeJob.id).then(() => router.refresh())
      );
      return;
    }

    // Branches B & C: contract job — pick best survey
    const bestSurvey = pickBestSurvey(surveys, activeJob.deliverSymbol);

    if (bestSurvey) {
      // Branch B: use survey
      const apiSurvey = storedSurveyToApiSurvey(bestSurvey);
      runExtraction(
        "auto-extract",
        () => extractResourcesWithSurvey(ship.symbol, apiSurvey),
        () => recordExtraction(activeJob.id),
        (errMsg) => {
          // Survey exhaustion — remove and let next tick re-survey or plain extract
          const isExhausted =
            errMsg.toLowerCase().includes("exhaust") ||
            errMsg.toLowerCase().includes("expir");
          if (isExhausted) {
            removeSurvey(bestSurvey.signature).then(() => {
              setError(undefined); // clear exhaustion error — not fatal
              router.refresh();
            });
          } else {
            stopMiningJob(activeJob.id).then(() => router.refresh());
          }
        }
      );
      return;
    }

    // Branch C: no valid survey
    const shipCanSurvey = !!currentWaypoint && canSurvey(ship, wp);
    if (shipCanSurvey) {
      // Re-survey at current waypoint
      runExtraction(
        "auto-survey",
        () => createSurvey(ship.symbol),
        () => {
          // surveys are persisted inside createSurvey; router.refresh() in
          // runExtraction will re-render with new surveys prop from ShipDetail.
        },
        () => stopMiningJob(activeJob.id).then(() => router.refresh())
      );
    } else {
      // No surveyor — fall back to plain extract
      runExtraction(
        "auto-extract",
        () => extractResources(ship.symbol),
        () => recordExtraction(activeJob.id),
        () => stopMiningJob(activeJob.id).then(() => router.refresh())
      );
    }
  }, [shouldAutoExtract]); // eslint-disable-line react-hooks/exhaustive-deps

  // Guard: stop job if ship leaves orbit while running (e.g. manual navigate).
  // Does NOT fire during deliver phase — DOCKED and IN_TRANSIT are both expected there.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (
      activeJob?.status === "running" &&
      !isDelivering &&
      ship.nav.status !== "IN_ORBIT"
    ) {
      // Don't stop when IN_TRANSIT with an active job — that's intentional
      // (auto-navigation to target). The arrival watcher will resume the loop.
      if (ship.nav.status !== "IN_TRANSIT") {
        stopMiningJob(activeJob.id).then(() => router.refresh());
      }
    }
  }, [ship.nav.status]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Auto-extract handlers ───────────────────────────────────────────────────

  // Effect 1 (deliver phase): navigate to the contract delivery destination.
  // Cross-system deliveries are not supported — error and stop.
  // Orbit first if DOCKED, then navigate.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!shouldNavigateToDeliver || !destinationSymbol || !activeJob) return;

    // Cross-system guard
    const destSystem = destinationSymbol.split("-").slice(0, 2).join("-");
    if (destSystem !== ship.nav.systemSymbol) {
      setError(
        `Delivery destination ${destinationSymbol} is in a different system — stopping job.`
      );
      stopMiningJob(activeJob.id).then(() => router.refresh());
      return;
    }

    async function goToDeliver() {
      const dest = destinationSymbol!;
      if (status === "DOCKED") {
        setPending("deliver-nav");
        const res = await orbitShip(ship.symbol);
        if (res.error) {
          setError(res.error);
          setPending(null);
        } else {
          router.refresh();
        }
        return;
      }
      setPending("deliver-nav");
      const res = await navigateShip(ship.symbol, dest);
      if (res.error) {
        setError(res.error);
        setPending(null);
      } else {
        router.refresh();
      }
    }

    goToDeliver();
  }, [shouldNavigateToDeliver]); // eslint-disable-line react-hooks/exhaustive-deps

  // Effect 2 (deliver phase): dock at the delivery waypoint.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!shouldDockForDelivery || !activeJob) return;

    setPending("deliver-dock");
    dockShip(ship.symbol).then((res) => {
      if (res.error) {
        setError(res.error);
        setPending(null);
      } else {
        router.refresh();
      }
    });
  }, [shouldDockForDelivery]); // eslint-disable-line react-hooks/exhaustive-deps

  // Effect 3 (deliver phase): deliver contract cargo and auto-sell non-target
  // items if the destination has a MARKETPLACE trait (best-effort).
  // After delivery: if term still unsatisfied → set phase back to 'mining';
  // if fulfilled → stop the job.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (
      !shouldDeliverAndSell ||
      !activeJob ||
      !activeJob.contractId ||
      !activeJob.deliverSymbol ||
      !destinationSymbol
    )
      return;

    async function doDeliverAndSell() {
      const units = Math.min(inCargoUnits, liveTargetUnits ?? inCargoUnits);
      if (units <= 0) {
        // Nothing to deliver — go back to mining
        await setMiningJobPhase(activeJob!.id, "mining");
        router.refresh();
        return;
      }

      setPending("deliver-cargo");
      const deliverRes = await deliverCargo(
        activeJob!.contractId!,
        ship.symbol,
        activeJob!.deliverSymbol!,
        units
      );

      if (deliverRes.error) {
        setError(deliverRes.error);
        setPending(null);
        return;
      }

      // Dispose of non-target, non-fuel cargo: sell if marketplace available,
      // jettison on any failure. FUEL is always skipped — may be needed for travel.
      const destWp = waypoints.find((w) => w.symbol === destinationSymbol);
      const hasMarket =
        destWp?.traits.some((t) => t.symbol === "MARKETPLACE") ?? false;
      const freshInventory =
        deliverRes.cargo?.inventory ?? ship.cargo.inventory;
      const nonTargetItems = freshInventory.filter(
        (i) => i.symbol !== activeJob!.deliverSymbol && i.symbol !== "FUEL"
      );
      for (const item of nonTargetItems) {
        let sold = false;
        if (hasMarket) {
          const sellResult = await sellCargo(
            ship.symbol,
            item.symbol as TradeSymbol,
            item.units
          );
          sold = !sellResult.error;
        }
        if (!sold) {
          // Best-effort — silently ignore jettison failures
          await jettisonCargo(ship.symbol, item.symbol, item.units).catch(
            () => undefined
          );
        }
      }

      // Decide next phase based on fresh contract data from the delivery response.
      const freshContract = deliverRes.contract;
      const freshTerm = freshContract
        ? (freshContract.terms.deliver ?? []).find(
            (t) => t.tradeSymbol === activeJob!.deliverSymbol
          )
        : undefined;

      if (freshTerm && freshTerm.unitsFulfilled < freshTerm.unitsRequired) {
        // Term still unsatisfied — resume mining
        await setMiningJobPhase(activeJob!.id, "mining");
      } else {
        // Fully fulfilled (or can't determine) — stop job
        await stopMiningJob(activeJob!.id);
      }

      router.refresh();
    }

    doDeliverAndSell();
  }, [shouldDeliverAndSell]); // eslint-disable-line react-hooks/exhaustive-deps

  async function handleStartJob(
    contractId?: string,
    deliverSymbol?: string
  ) {
    setError(undefined);
    const res = await startMiningJob(ship.symbol, { contractId, deliverSymbol });
    if (res.error) {
      setError(res.error);
    } else {
      router.refresh();
    }
  }

  async function handleStopJob() {
    if (!activeJob) return;
    await stopMiningJob(activeJob.id);
    router.refresh();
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

      {/* Cooldown indicator (single-extraction mode only — loop has its own) */}
      {!activeJob && <CooldownIndicator seconds={cooldownRemaining} />}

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

                    {/* Manual extraction — hidden while auto-extract job is running */}
                    {!activeJob && (
                      <>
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
                      </>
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

      {/* Auto-extract panel — shown for any ship with a mining laser, regardless
          of nav status or waypoint type. The loop navigates to the nearest
          extractable waypoint on its own when the ship isn't already there. */}
      {(showAutoExtract || activeJob?.status === "running") && (
        <AutoExtractPanel
          ship={ship}
          activeJob={activeJob}
          activeJobContract={activeJobContract}
          liveTargetUnits={liveTargetUnits}
          inCargoUnits={inCargoUnits}
          cooldownRemaining={cooldownRemaining}
          isExtracting={pending === "auto-extract"}
          isSurveying={pending === "auto-survey"}
          isNavigating={pending === "auto-nav"}
          isNavigatingToDeliver={pending === "deliver-nav"}
          isDockingForDelivery={pending === "deliver-dock"}
          isDeliveringCargo={pending === "deliver-cargo"}
          acceptedContracts={acceptedContracts}
          surveys={surveys}
          onStart={handleStartJob}
          onStop={handleStopJob}
          error={error}
        />
      )}

      {/* Top-level error (non-job errors only — job errors surface inside the panel) */}
      {!activeJob && error && <ErrorLine message={error} />}
    </div>
  );
}
