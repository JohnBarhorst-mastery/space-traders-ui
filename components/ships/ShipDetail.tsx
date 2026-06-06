import Link from "next/link";
import { getMyShip, getSystemWaypoints, getMyContracts, getMarket } from "@/lib/dal";
import { getActiveMiningJob } from "@/lib/db/mining-jobs";
import { canExtract, canBuyOrSell, hasMiningLaser } from "@/lib/ship-capabilities";
import { getSurveysForWaypoint } from "@/lib/db/surveys";
import NavControls from "./NavControls";
import ETABanner from "./ETABanner";
import CargoManifest, { type DeliverableMap } from "./CargoManifest";
import type { components } from "@/lib/api/types";

type Ship = components["schemas"]["Ship"];
type ShipNavStatus = components["schemas"]["ShipNavStatus"];

// ─── Shared helpers ──────────────────────────────────────────────────────────

const NAV_STATUS_STYLES: Record<ShipNavStatus, string> = {
  DOCKED:     "text-green-400 bg-green-400/10 border border-green-400/20",
  IN_ORBIT:   "text-blue-400 bg-blue-400/10 border border-blue-400/20",
  IN_TRANSIT: "text-yellow-400 bg-yellow-400/10 border border-yellow-400/20",
};

function Badge({ label, className }: { label: string; className: string }) {
  return (
    <span
      className={`font-mono text-xs font-semibold tracking-widest uppercase px-2.5 py-0.5 rounded-full ${className}`}
    >
      {label}
    </span>
  );
}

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

function DetailRow({
  label,
  value,
  href,
}: {
  label: string;
  value: string;
  href?: string;
}) {
  return (
    <div className="flex items-baseline gap-2">
      <span className="font-mono text-xs text-green-400/60 w-28 shrink-0">
        {label}
      </span>
      {href ? (
        <Link
          href={href}
          className="font-mono text-sm text-green-400 hover:text-green-300 underline underline-offset-2 break-all transition-colors"
        >
          {value}
        </Link>
      ) : (
        <span className="font-mono text-sm text-zinc-300 break-all">{value}</span>
      )}
    </div>
  );
}

// ─── Resource bar ─────────────────────────────────────────────────────────────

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

// ─── Condition bar ─────────────────────────────────────────────────────────────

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

// ─── Mounts ──────────────────────────────────────────────────────────────────

function MountsPanel({ ship }: { ship: Ship }) {
  return (
    <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <SectionHeading>Mounts</SectionHeading>
        <span className="font-mono text-xs text-zinc-400">
          {ship.mounts.length} / {ship.frame.mountingPoints} slots
        </span>
      </div>

      {ship.mounts.length === 0 ? (
        <p className="font-mono text-xs text-green-400/40">None installed</p>
      ) : (
        <div className="divide-y divide-zinc-800">
          {ship.mounts.map((mount, i) => (
            <div
              key={`${mount.symbol}-${i}`}
              className="flex items-center justify-between py-2"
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

// ─── Modules ─────────────────────────────────────────────────────────────────

function ModulesPanel({ ship }: { ship: Ship }) {
  return (
    <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <SectionHeading>Modules</SectionHeading>
        <span className="font-mono text-xs text-zinc-400">
          {ship.modules.length} / {ship.frame.moduleSlots} slots
        </span>
      </div>

      {ship.modules.length === 0 ? (
        <p className="font-mono text-xs text-green-400/40">None installed</p>
      ) : (
        <div className="divide-y divide-zinc-800">
          {ship.modules.map((mod, i) => (
            <div
              key={`${mod.symbol}-${i}`}
              className="flex items-center justify-between py-2"
            >
              <div className="flex flex-col gap-0.5">
                <span className="font-mono text-xs text-zinc-300 uppercase tracking-wide">
                  {mod.symbol}
                </span>
                {mod.name && (
                  <span className="font-mono text-xs text-zinc-500">
                    {mod.name}
                  </span>
                )}
              </div>
              {mod.capacity !== undefined && (
                <span className="font-mono text-xs text-zinc-400">
                  Cap {mod.capacity}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Main ────────────────────────────────────────────────────────────────────

export default async function ShipDetail({
  shipSymbol,
}: {
  shipSymbol: string;
}) {
  // Fetch ship first; fetch waypoints for any non-transit ship so that DOCKED
  // ships can also check marketplace/shipyard traits for capability gating.
  const ship = await getMyShip(shipSymbol);
  const waypoints =
    ship.nav.status !== "IN_TRANSIT"
      ? (await getSystemWaypoints(ship.nav.systemSymbol)).data
      : [];

  const currentWaypoint = waypoints.find(
    (w) => w.symbol === ship.nav.waypointSymbol
  );

  // Active mining job from SQLite (synchronous read).
  const activeJob = getActiveMiningJob(shipSymbol);

  // Load surveys for the active job's target waypoint (or current waypoint)
  // so NavControls can pick the best survey without a round-trip.
  const surveyWaypoint =
    activeJob?.targetWaypoint ?? ship.nav.waypointSymbol;
  const surveys = getSurveysForWaypoint(surveyWaypoint);

  // Fetch contracts when:
  //  a) An active job is tied to a contract — needed for live target units.
  //  b) The ship can extract and has no active job — needed for the creation form.
  //  c) The ship is DOCKED — may have contract delivery terms at this waypoint.
  // getMyContracts is React.cache-wrapped in the DAL, so if already called this
  // render pass the result is free.
  const needsContracts =
    activeJob?.contractId != null ||
    (!activeJob && hasMiningLaser(ship)) ||
    ship.nav.status === "DOCKED";

  const contracts = needsContracts ? (await getMyContracts()).data : [];

  // The live contract for the running job — drives liveTargetUnits in NavControls.
  const activeJobContract =
    activeJob?.contractId
      ? (contracts.find((c) => c.id === activeJob.contractId) ?? null)
      : null;

  // Accepted contracts with at least one unfulfilled delivery term (creation form).
  const acceptedContracts = contracts.filter(
    (c) =>
      c.accepted &&
      !c.fulfilled &&
      (c.terms.deliver ?? []).some((t) => t.unitsFulfilled < t.unitsRequired)
  );

  // Market trade goods — fetched when docked at a marketplace so the sell panel
  // can filter cargo to only items this market trades. getMarket is 'use cache'
  // tagged so it's free on a warm cache (e.g. after visiting the market page).
  const marketTradeGoods =
    !!currentWaypoint && canBuyOrSell(ship, currentWaypoint)
      ? (await getMarket(ship.nav.waypointSymbol).catch(() => null))
          ?.tradeGoods ?? undefined
      : undefined;

  const shortName = ship.symbol.split("-").slice(1).join("-");
  const isTransit = ship.nav.status === "IN_TRANSIT";

  // Build a map of tradeSymbol → deliverable contract entries for CargoManifest.
  // Only applies when the ship is DOCKED at the contract's delivery waypoint
  // and has the required goods in cargo.
  const deliverableMap: DeliverableMap = {};
  if (ship.nav.status === "DOCKED") {
    for (const contract of acceptedContracts) {
      for (const term of contract.terms.deliver ?? []) {
        if (term.destinationSymbol !== ship.nav.waypointSymbol) continue;
        const cargoItem = ship.cargo.inventory.find(
          (i) => i.symbol === term.tradeSymbol
        );
        if (!cargoItem || cargoItem.units <= 0) continue;
        const needed = term.unitsRequired - term.unitsFulfilled;
        if (needed <= 0) continue;
        const units = Math.min(cargoItem.units, needed);
        (deliverableMap[term.tradeSymbol] ??= []).push({
          contractId: contract.id,
          units,
        });
      }
    }
  }

  return (
    <div className="flex flex-col gap-6">
      {/* ── Ship header ──────────────────────────────────────────────── */}
      <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-4">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="flex flex-col gap-1">
            <span className="font-mono text-xs tracking-widest uppercase text-green-400/60">
              Ship
            </span>
            <span className="font-mono text-2xl font-semibold text-zinc-100 tracking-wide">
              {shortName}
            </span>
            <span className="font-mono text-xs text-zinc-500">{ship.symbol}</span>
          </div>
          <div className="flex flex-col items-end gap-2">
            <Badge
              label={ship.registration.role}
              className="text-zinc-300 bg-zinc-800 border border-zinc-700/60"
            />
            <Badge
              label={ship.nav.status.replace(/_/g, " ")}
              className={NAV_STATUS_STYLES[ship.nav.status]}
            />
          </div>
        </div>

        <div className="border-t border-zinc-800" />

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2">
          <DetailRow
            label="System"
            value={ship.nav.systemSymbol}
            href={`/systems/${ship.nav.systemSymbol}`}
          />
          <DetailRow label="Waypoint" value={ship.nav.waypointSymbol} />
          <DetailRow label="Frame" value={ship.frame.symbol} />
          <DetailRow label="Flight Mode" value={ship.nav.flightMode} />
        </div>
      </div>

      {/* ── ETA banner (IN_TRANSIT only) ─────────────────────────────── */}
      {isTransit && (
        <ETABanner
          arrival={ship.nav.route.arrival}
          destination={ship.nav.route.destination.symbol}
          origin={ship.nav.route.origin.symbol}
        />
      )}

      {/* ── Navigation controls ──────────────────────────────────────── */}
      <NavControls
        ship={ship}
        waypoints={waypoints}
        currentWaypoint={currentWaypoint}
        activeJob={activeJob}
        activeJobContract={activeJobContract}
        acceptedContracts={acceptedContracts}
        surveys={surveys}
        marketTradeGoods={marketTradeGoods}
      />

      {/* ── Resources ────────────────────────────────────────────────── */}
      <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-4">
        <SectionHeading>Resources</SectionHeading>
        <ResourceBar
          label="Fuel"
          current={ship.fuel.current}
          capacity={ship.fuel.capacity}
          colorClass={
            ship.fuel.capacity > 0 &&
            ship.fuel.current / ship.fuel.capacity < 0.25
              ? "bg-red-400"
              : "bg-green-400"
          }
        />
      </div>

      {/* ── Condition ────────────────────────────────────────────────── */}
      <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-4">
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

      {/* ── Cargo ────────────────────────────────────────────────────── */}
      <CargoManifest
        ship={ship}
        deliverableMap={deliverableMap}
      />

      {/* ── Mounts + Modules ─────────────────────────────────────────── */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <MountsPanel ship={ship} />
        <ModulesPanel ship={ship} />
      </div>
    </div>
  );
}
