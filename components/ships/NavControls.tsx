"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  orbitShip,
  dockShip,
  navigateShip,
  patchShipNav,
  refuelShip,
  extractResources,
  siphonResources,
  createSurvey,
} from "@/lib/actions/ships";
import type { ActionResult } from "@/lib/actions/ships";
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
  canNavigate,
  canRefuel,
  canExtract,
  canSiphon,
  canSurvey,
  canJump,
  canWarp,
  canScan,
  getCooldownRemaining,
} from "@/lib/ship-capabilities";

type Ship = components["schemas"]["Ship"];
type Cooldown = components["schemas"]["Cooldown"];
type ShipNavFlightMode = components["schemas"]["ShipNavFlightMode"];
type Waypoint = components["schemas"]["Waypoint"];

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
    // shown-but-disabled style: visible, clearly inactive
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
    const sizes = result.surveys.map((s) => s.size).join(", ");
    message = (
      <>
        Created{" "}
        <span className="text-green-300">
          {count} survey{count !== 1 ? "s" : ""}
        </span>{" "}
        <span className="text-zinc-400">({sizes})</span>
      </>
    );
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
    <p className="font-mono text-xs text-yellow-400/70">
      Cooldown: {seconds}s
    </p>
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

// ─── Main component ───────────────────────────────────────────────────────────

export default function NavControls({
  ship,
  waypoints,
  currentWaypoint,
}: {
  ship: Ship;
  waypoints: Waypoint[];
  currentWaypoint: Waypoint | undefined;
}) {
  const router = useRouter();

  // One pending key per action so buttons disable independently.
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | undefined>();

  // Track selected flight mode locally so estimate labels update immediately
  // when the user changes the dropdown (before the API call resolves).
  const [selectedFlightMode, setSelectedFlightMode] =
    useState<ShipNavFlightMode>(ship.nav.flightMode);

  // Last extraction/survey result — shown as a dismissable toast.
  // Intentionally NOT cleared by the ship-sync useEffect so the toast persists
  // across router.refresh() calls.
  const [lastResult, setLastResult] = useState<ActionResult | null>(null);

  // Cooldown as a future timestamp (ms). Null = no active cooldown.
  const [cooldownExpiry, setCooldownExpiry] = useState<number | null>(() => {
    const rem = getCooldownRemaining(ship);
    return rem > 0 ? Date.now() + rem * 1000 : null;
  });

  // Countdown timer — ticks every second while cooldown is active.
  const [cooldownRemaining, setCooldownRemaining] = useState<number>(() => {
    const rem = getCooldownRemaining(ship);
    return rem > 0 ? rem : 0;
  });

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
  // Resets pending/error/flight-mode and re-initialises cooldown from server
  // state. Does NOT touch lastResult — the toast should survive a refresh.
  useEffect(() => {
    setPending(null);
    setError(undefined);
    setSelectedFlightMode(ship.nav.flightMode);
    const rem = getCooldownRemaining(ship);
    setCooldownExpiry(rem > 0 ? Date.now() + rem * 1000 : null);
  }, [ship]);

  const status = ship.nav.status;
  const isTransit = status === "IN_TRANSIT";
  const isAnyPending = pending !== null;
  const isCooldown = cooldownRemaining > 0;

  // Current waypoint coords for navigate estimate calculations.
  const currentWpX = currentWaypoint?.x ?? 0;
  const currentWpY = currentWaypoint?.y ?? 0;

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
      // pending is cleared by the ship-sync useEffect
    }
  }

  async function runExtraction(
    key: string,
    action: () => Promise<{
      result?: ActionResult;
      cooldown?: Cooldown;
      error?: string;
    }>
  ) {
    setError(undefined);
    setPending(key);
    const res = await action();
    if (res.error) {
      setError(res.error);
      setPending(null);
    } else {
      if (res.result) setLastResult(res.result);
      if (res.cooldown) {
        setCooldownExpiry(
          Date.now() + res.cooldown.remainingSeconds * 1000
        );
      }
      router.refresh();
      // pending is cleared by the ship-sync useEffect
    }
  }

  async function handleFlightModeChange(mode: ShipNavFlightMode) {
    setSelectedFlightMode(mode);
    if (mode === ship.nav.flightMode) return;
    await run("flightMode", () => patchShipNav(ship.symbol, mode));
  }

  // ── Capability flags ────────────────────────────────────────────────────────

  // currentWaypoint may be undefined only for IN_TRANSIT (where we don't show
  // these buttons anyway). Safe to pass undefined — capability functions check
  // nav.status first.
  const wp = currentWaypoint as Waypoint; // only accessed when not IN_TRANSIT

  const showExtract = currentWaypoint ? canExtract(ship, wp) : false;
  const showSiphon  = currentWaypoint ? canSiphon(ship, wp)  : false;
  const showSurvey  = currentWaypoint ? canSurvey(ship, wp)  : false;
  const showJump    = currentWaypoint ? canJump(ship, wp)     : false;
  const showWarp    = canWarp(ship);
  const showScan    = canScan(ship);
  const showRefuel  = currentWaypoint ? canRefuel(ship, wp)  : false;

  // "Shown but disabled" — hardware qualifies but action not yet implemented.
  const notImplJump = !showJump && currentWaypoint?.type === "JUMP_GATE" && status === "IN_ORBIT";
  const notImplWarp = !showWarp && ship.nav.status === "IN_ORBIT";
  const notImplScan = !showScan && ship.nav.status === "IN_ORBIT";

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

          {/* Status-gated controls */}
          <div className="flex flex-col gap-4">
            {/* ── DOCKED actions ───────────────────────────────────────── */}
            {status === "DOCKED" && (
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
                </div>
              </div>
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

                    {/* Extraction — only when hardware + waypoint match */}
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

                    {/* Siphon — gas giant only */}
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

                    {/* Survey */}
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

                    {/* Jump — shown but disabled (not yet implemented) */}
                    {(showJump || notImplJump) && (
                      <ActionButton
                        disabled
                        pending={false}
                        label="Jump"
                        pendingLabel=""
                        variant="dim"
                        title="Jump gate navigation not yet implemented"
                      />
                    )}

                    {/* Warp — shown but disabled */}
                    {(showWarp || notImplWarp) && (
                      <ActionButton
                        disabled
                        pending={false}
                        label="Warp"
                        pendingLabel=""
                        variant="dim"
                        title="Warp drive navigation not yet implemented"
                      />
                    )}

                    {/* Scan — shown but disabled */}
                    {(showScan || notImplScan) && (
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
          </div>
        </>
      )}

      {error && <ErrorLine message={error} />}
    </div>
  );
}
