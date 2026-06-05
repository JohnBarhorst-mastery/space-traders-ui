"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  orbitShip,
  dockShip,
  navigateShip,
  patchShipNav,
  refuelShip,
} from "@/lib/actions/ships";
import type { components } from "@/lib/api/types";
import {
  calcDistance,
  calcFuelCost,
  calcTravelTime,
  formatDuration,
} from "@/lib/nav-estimates";

type Ship = components["schemas"]["Ship"];
type ShipNavStatus = components["schemas"]["ShipNavStatus"];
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
}: {
  onClick: () => void;
  disabled: boolean;
  pending: boolean;
  label: string;
  pendingLabel: string;
  variant?: "default" | "primary" | "danger";
}) {
  const variants = {
    default:
      "bg-zinc-800 text-zinc-200 border border-zinc-700 hover:bg-zinc-700",
    primary:
      "bg-green-400/10 text-green-400 border border-green-400/30 hover:bg-green-400/20",
    danger:
      "bg-red-400/10 text-red-400 border border-red-400/30 hover:bg-red-400/20",
  };
  return (
    <button
      onClick={onClick}
      disabled={disabled}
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
            const time = formatDuration(calcTravelTime(dist, flightMode, engineSpeed));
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
}: {
  ship: Ship;
  waypoints: Waypoint[];
}) {
  const router = useRouter();

  // One pending key per action so buttons disable independently.
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | undefined>();

  // Track selected flight mode locally so estimate labels update immediately
  // when the user changes the dropdown (before the API call resolves).
  const [selectedFlightMode, setSelectedFlightMode] =
    useState<ShipNavFlightMode>(ship.nav.flightMode);

  // Sync fresh server data (after router.refresh) — clears all action state.
  useEffect(() => {
    setPending(null);
    setError(undefined);
    setSelectedFlightMode(ship.nav.flightMode);
  }, [ship]);

  const status: ShipNavStatus = ship.nav.status;
  const isTransit = status === "IN_TRANSIT";
  const isAnyPending = pending !== null;

  // Current waypoint coords for estimate calculations (present when IN_ORBIT).
  const currentWp = waypoints.find((w) => w.symbol === ship.nav.waypointSymbol);

  async function run(
    key: string,
    action: () => Promise<{ error?: string }>
  ) {
    setError(undefined);
    setPending(key);
    const result = await action();
    if (result.error) {
      setError(result.error);
      setPending(null);
    } else {
      router.refresh();
      // pending is cleared by the useEffect when ship prop updates
    }
  }

  async function handleFlightModeChange(mode: ShipNavFlightMode) {
    setSelectedFlightMode(mode);
    if (mode === ship.nav.flightMode) return;
    await run("flightMode", () => patchShipNav(ship.symbol, mode));
  }

  return (
    <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-5">
      <span className="font-mono text-xs tracking-widest uppercase text-green-400">
        Navigation
      </span>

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
            {status === "DOCKED" && (
              <div className="flex items-center gap-3 flex-wrap">
                <SectionLabel>Actions</SectionLabel>
                <div className="flex gap-2 flex-wrap">
                  <ActionButton
                    onClick={() => run("orbit", () => orbitShip(ship.symbol))}
                    disabled={isAnyPending}
                    pending={pending === "orbit"}
                    label="Orbit"
                    pendingLabel="Orbiting…"
                  />
                  <ActionButton
                    onClick={() => run("refuel", () => refuelShip(ship.symbol))}
                    disabled={isAnyPending}
                    pending={pending === "refuel"}
                    label="Refuel"
                    pendingLabel="Refueling…"
                  />
                </div>
              </div>
            )}

            {status === "IN_ORBIT" && (
              <>
                <div className="flex items-center gap-3 flex-wrap">
                  <SectionLabel>Actions</SectionLabel>
                  <ActionButton
                    onClick={() => run("dock", () => dockShip(ship.symbol))}
                    disabled={isAnyPending}
                    pending={pending === "dock"}
                    label="Dock"
                    pendingLabel="Docking…"
                  />
                </div>
                <NavigatePicker
                  currentWaypoint={ship.nav.waypointSymbol}
                  currentX={currentWp?.x ?? 0}
                  currentY={currentWp?.y ?? 0}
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
