"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { orbitShip, dockShip, refuelShip } from "@/lib/actions/ships";
import { formatApiError } from "@/lib/api/error";
import type { components } from "@/lib/api/types";

type Ship = components["schemas"]["Ship"];
type ShipNavStatus = components["schemas"]["ShipNavStatus"];

// ─── Styles ───────────────────────────────────────────────────────────────────

const NAV_STATUS_STYLES: Record<ShipNavStatus, string> = {
  DOCKED:     "text-green-400 bg-green-400/10 border border-green-400/20",
  IN_ORBIT:   "text-blue-400 bg-blue-400/10 border border-blue-400/20",
  IN_TRANSIT: "text-yellow-400 bg-yellow-400/10 border border-yellow-400/20",
};

// ─── Shared primitives ────────────────────────────────────────────────────────

function Badge({ label, className }: { label: string; className: string }) {
  return (
    <span
      className={`font-mono text-xs font-semibold tracking-widest uppercase px-2.5 py-0.5 rounded-full ${className}`}
    >
      {label}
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
        <span className="font-mono text-xs text-green-400/60">{label}</span>
        <span className="font-mono text-xs text-green-400">
          {current} / {capacity}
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

function ActionButton({
  onClick,
  disabled,
  pending,
  label,
  pendingLabel,
}: {
  onClick: () => void;
  disabled: boolean;
  pending: boolean;
  label: string;
  pendingLabel: string;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className="font-mono text-xs tracking-wider uppercase px-3 py-1.5 rounded bg-zinc-800 text-zinc-200 border border-zinc-700 hover:bg-zinc-700 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
    >
      {pending ? pendingLabel : label}
    </button>
  );
}

// ─── Compact ETA ──────────────────────────────────────────────────────────────

function formatCountdown(ms: number): string {
  if (ms <= 0) return "0:00";
  const totalSec = Math.ceil(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${m}:${String(s).padStart(2, "0")}`;
}

function CompactETA({
  arrival,
  origin,
  destination,
}: {
  arrival: string;
  origin: string;
  destination: string;
}) {
  const router = useRouter();
  const arrivalMs = new Date(arrival).getTime();
  const [remaining, setRemaining] = useState(() =>
    Math.max(0, arrivalMs - Date.now())
  );
  const refreshedRef = useRef(false);

  useEffect(() => {
    refreshedRef.current = false;
    const tick = () => {
      const rem = Math.max(0, arrivalMs - Date.now());
      setRemaining(rem);
      if (rem === 0 && !refreshedRef.current) {
        refreshedRef.current = true;
        setTimeout(() => router.refresh(), 500);
      }
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [arrivalMs, router]);

  return (
    <div className="flex items-center justify-between gap-2 rounded bg-yellow-400/5 border border-yellow-400/20 px-3 py-2">
      <span className="font-mono text-xs text-zinc-400 truncate">
        {origin} → {destination}
      </span>
      <span className="font-mono text-sm font-semibold text-yellow-400 tabular-nums shrink-0">
        {remaining > 0 ? formatCountdown(remaining) : (
          <span className="animate-pulse text-xs">Arriving…</span>
        )}
      </span>
    </div>
  );
}

// ─── Accordion sections ───────────────────────────────────────────────────────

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

function CargoSection({ ship }: { ship: Ship }) {
  const { cargo } = ship;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <SectionHeading>Cargo</SectionHeading>
        <span className="font-mono text-xs text-zinc-400">
          {cargo.units} / {cargo.capacity} units
        </span>
      </div>
      {cargo.inventory.length === 0 ? (
        <p className="font-mono text-xs text-green-400/40">Empty</p>
      ) : (
        <div className="divide-y divide-zinc-800">
          {cargo.inventory.map((item) => (
            <div
              key={item.symbol}
              className="flex items-center justify-between py-1.5"
            >
              <span className="font-mono text-xs text-zinc-300 uppercase tracking-wide">
                {item.symbol}
              </span>
              <span className="font-mono text-xs text-zinc-400">
                {item.units.toLocaleString()} units
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function MountsSection({ ship }: { ship: Ship }) {
  const { mounts, frame } = ship;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <SectionHeading>Mounts</SectionHeading>
        <span className="font-mono text-xs text-zinc-400">
          {mounts.length} / {frame.mountingPoints} slots
        </span>
      </div>
      {mounts.length === 0 ? (
        <p className="font-mono text-xs text-green-400/40">None installed</p>
      ) : (
        <div className="divide-y divide-zinc-800">
          {mounts.map((mount, i) => (
            <div
              key={`${mount.symbol}-${i}`}
              className="flex items-center justify-between py-1.5"
            >
              <div className="flex flex-col gap-0.5">
                <span className="font-mono text-xs text-zinc-300 uppercase tracking-wide">
                  {mount.symbol}
                </span>
                {mount.name && (
                  <span className="font-mono text-xs text-zinc-500">
                    {mount.name}
                  </span>
                )}
              </div>
              {mount.strength !== undefined && (
                <span className="font-mono text-xs text-zinc-400">
                  Str {mount.strength}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ConditionBar({
  label,
  condition,
  integrity,
}: {
  label: string;
  condition: number;
  integrity: number;
}) {
  const condPct = Math.round(condition * 100);
  const intPct = Math.round(integrity * 100);
  const condColor =
    condition < 0.5
      ? "bg-red-400"
      : condition < 0.8
      ? "bg-yellow-400"
      : "bg-green-400";
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <SectionLabel>{label}</SectionLabel>
        <div className="flex items-center gap-3">
          <span className="font-mono text-xs text-zinc-500">
            Integrity {intPct}%
          </span>
          <span className="font-mono text-xs text-zinc-200">{condPct}%</span>
        </div>
      </div>
      <div className="h-1.5 w-full rounded-full bg-zinc-800 overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-500 ${condColor}`}
          style={{ width: `${condPct}%` }}
        />
      </div>
    </div>
  );
}

function ConditionSection({ ship }: { ship: Ship }) {
  return (
    <div className="flex flex-col gap-3">
      <SectionHeading>Condition</SectionHeading>
      <ConditionBar
        label="Frame"
        condition={ship.frame.condition}
        integrity={ship.frame.integrity}
      />
      <ConditionBar
        label="Reactor"
        condition={ship.reactor.condition}
        integrity={ship.reactor.integrity}
      />
      <ConditionBar
        label="Engine"
        condition={ship.engine.condition}
        integrity={ship.engine.integrity}
      />
    </div>
  );
}

// ─── Main card ────────────────────────────────────────────────────────────────

export default function FleetShipCard({ ship }: { ship: Ship }) {
  const router = useRouter();
  const { symbol, registration, nav, fuel, cargo } = ship;
  const shortName = symbol.split("-").slice(1).join("-");

  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | undefined>();

  // Sync fresh server props after router.refresh() — clears action state.
  useEffect(() => {
    setPending(null);
    setError(undefined);
  }, [ship]);

  const isAnyPending = pending !== null;
  const status = nav.status;
  const showRefuel =
    status === "DOCKED" && fuel.capacity > 0 && fuel.current < fuel.capacity;

  async function run(key: string, action: () => Promise<{ error?: string }>) {
    setError(undefined);
    setPending(key);
    const res = await action();
    if (res.error) {
      setError(res.error);
      setPending(null);
    } else {
      router.refresh();
      // pending cleared by useEffect when ship prop updates
    }
  }

  return (
    <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-4">
      {/* ── Header: callsign (link) + role badge ─────────────────────── */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <span className="font-mono text-xs tracking-widest uppercase text-green-400">
            Callsign
          </span>
          <Link
            href={`/ships/${symbol}`}
            className="font-mono text-sm font-semibold text-zinc-100 hover:text-green-400 transition-colors"
          >
            {shortName}
          </Link>
        </div>
        <Badge
          label={registration.role}
          className="text-zinc-300 bg-zinc-800 border border-zinc-700/60 shrink-0"
        />
      </div>

      <div className="border-t border-zinc-800" />

      {/* ── Nav status + location ────────────────────────────────────── */}
      <div className="grid grid-cols-2 gap-x-4 gap-y-3">
        <div className="flex flex-col gap-1.5">
          <span className="font-mono text-xs text-green-400/60">Status</span>
          <Badge
            label={nav.status.replace("_", " ")}
            className={NAV_STATUS_STYLES[nav.status]}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="font-mono text-xs text-green-400/60">Location</span>
          <span className="font-mono text-xs text-zinc-300 break-all">
            {nav.waypointSymbol}
          </span>
        </div>
      </div>

      {/* ── Fuel + Cargo bars ────────────────────────────────────────── */}
      <div className="flex flex-col gap-3">
        <ResourceBar
          label="Fuel"
          current={fuel.current}
          capacity={fuel.capacity}
          colorClass={
            fuel.capacity > 0 && fuel.current / fuel.capacity < 0.25
              ? "bg-red-400"
              : "bg-green-400"
          }
        />
        <ResourceBar
          label="Cargo"
          current={cargo.units}
          capacity={cargo.capacity}
          colorClass={
            cargo.capacity > 0 && cargo.units / cargo.capacity > 0.9
              ? "bg-yellow-400"
              : "bg-blue-400"
          }
        />
      </div>

      {/* ── Action buttons ───────────────────────────────────────────── */}
      {status !== "IN_TRANSIT" && (
        <div className="flex gap-2 flex-wrap">
          {status === "DOCKED" && (
            <ActionButton
              onClick={() => run("orbit", () => orbitShip(symbol))}
              disabled={isAnyPending}
              pending={pending === "orbit"}
              label="Orbit"
              pendingLabel="Orbiting…"
            />
          )}
          {status === "IN_ORBIT" && (
            <ActionButton
              onClick={() => run("dock", () => dockShip(symbol))}
              disabled={isAnyPending}
              pending={pending === "dock"}
              label="Dock"
              pendingLabel="Docking…"
            />
          )}
          {showRefuel && (
            <ActionButton
              onClick={() => run("refuel", () => refuelShip(symbol))}
              disabled={isAnyPending}
              pending={pending === "refuel"}
              label="Refuel"
              pendingLabel="Refueling…"
            />
          )}
        </div>
      )}

      {/* ── Compact ETA for in-transit ships ─────────────────────────── */}
      {status === "IN_TRANSIT" && (
        <CompactETA
          arrival={nav.route.arrival}
          origin={nav.route.origin.symbol}
          destination={nav.route.destination.symbol}
        />
      )}

      {/* ── Inline error ─────────────────────────────────────────────── */}
      {error && (
        <p className="font-mono text-xs text-red-400" role="alert">
          {error}
        </p>
      )}

      {/* ── Accordion toggle ─────────────────────────────────────────── */}
      <button
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1.5 font-mono text-xs tracking-widest uppercase text-green-400/50 hover:text-green-400/80 transition-colors w-fit -mb-1"
      >
        <span>{open ? "▾" : "▸"}</span>
        <span>Details</span>
      </button>

      {/* ── Accordion content ─────────────────────────────────────────── */}
      {open && (
        <div className="flex flex-col gap-5 border-t border-zinc-800 pt-4">
          <CargoSection ship={ship} />
          <MountsSection ship={ship} />
          <ConditionSection ship={ship} />
        </div>
      )}
    </div>
  );
}
