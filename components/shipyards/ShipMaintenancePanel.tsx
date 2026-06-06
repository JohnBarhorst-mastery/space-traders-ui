"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  repairShip,
  scrapShip,
  installMount,
  removeMount,
  installModule,
  removeModule,
} from "@/lib/actions/shipyard";
import { formatApiError } from "@/lib/api/error";
import type { components } from "@/lib/api/types";

type Ship = components["schemas"]["Ship"];
type ShipMount = components["schemas"]["ShipMount"];
type ShipModule = components["schemas"]["ShipModule"];
type ShipCargoItem = components["schemas"]["ShipCargoItem"];

// ─── Shared helpers ───────────────────────────────────────────────────────────

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <span className="font-mono text-xs tracking-widest uppercase text-green-400/80">
      {children}
    </span>
  );
}

function ErrorLine({ message }: { message: string }) {
  return (
    <p className="font-mono text-xs text-red-400 mt-1" role="alert">
      {message}
    </p>
  );
}

// ─── Condition bar ────────────────────────────────────────────────────────────

function ConditionBar({ label, condition }: { label: string; condition: number }) {
  const pct = Math.round(condition * 100);
  const color =
    condition >= 0.8
      ? "bg-green-500"
      : condition >= 0.5
      ? "bg-yellow-500"
      : "bg-red-500";

  return (
    <div className="flex items-center gap-2">
      <span className="font-mono text-xs text-zinc-500 w-16 shrink-0">{label}</span>
      <div className="flex-1 h-1.5 bg-zinc-800 rounded-full overflow-hidden">
        <div className={`h-full rounded-full transition-all ${color}`} style={{ width: `${pct}%` }} />
      </div>
      <span className="font-mono text-xs text-zinc-400 w-8 text-right">{pct}%</span>
    </div>
  );
}

// ─── Repair subsection ────────────────────────────────────────────────────────

function RepairSection({
  ship,
  repairCost,
}: {
  ship: Ship;
  repairCost: number;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string>();
  const [done, setDone] = useState(false);

  const frameCondition   = ship.frame.condition   ?? 1;
  const reactorCondition = ship.reactor.condition ?? 1;
  const engineCondition  = ship.engine.condition  ?? 1;
  const needsRepair = frameCondition < 1 || reactorCondition < 1 || engineCondition < 1;

  async function handleRepair() {
    if (isPending || done) return;
    setError(undefined);
    const result = await repairShip(ship.symbol);
    if (result.error) {
      setError(result.error);
    } else {
      setDone(true);
      startTransition(() => router.refresh());
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <SectionLabel>Condition</SectionLabel>
      <div className="flex flex-col gap-1.5">
        <ConditionBar label="Frame"   condition={frameCondition} />
        <ConditionBar label="Reactor" condition={reactorCondition} />
        <ConditionBar label="Engine"  condition={engineCondition} />
      </div>
      {needsRepair && (
        <div className="flex items-center gap-3 mt-1">
          <button
            onClick={handleRepair}
            disabled={isPending || done}
            className="font-mono text-xs tracking-wider uppercase px-3 py-1.5 rounded transition-all disabled:opacity-50 disabled:cursor-not-allowed bg-blue-400/10 text-blue-400 border border-blue-400/30 hover:bg-blue-400/20"
          >
            {done ? "Repaired" : isPending ? "Repairing…" : `Repair — ${repairCost.toLocaleString()} cr`}
          </button>
          {error && <ErrorLine message={error} />}
        </div>
      )}
    </div>
  );
}

// ─── Mounts subsection ────────────────────────────────────────────────────────

function MountsSection({
  ship,
  modificationsFee,
}: {
  ship: Ship;
  modificationsFee: number;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string>();
  const [installSymbol, setInstallSymbol] = useState("");

  const installedMounts = ship.mounts ?? [];
  const availableSlots = ship.frame.mountingPoints - installedMounts.length;

  // Cargo items that are mounts (symbol starts with MOUNT_)
  const mountsInCargo = (ship.cargo.inventory ?? []).filter((item) =>
    item.symbol.startsWith("MOUNT_")
  );

  function refresh() {
    startTransition(() => router.refresh());
  }

  async function handleInstall() {
    if (!installSymbol || isPending) return;
    setError(undefined);
    const result = await installMount(ship.symbol, installSymbol);
    if (result.error) setError(result.error);
    else { setInstallSymbol(""); refresh(); }
  }

  async function handleRemove(mountSymbol: string) {
    if (isPending) return;
    setError(undefined);
    const result = await removeMount(ship.symbol, mountSymbol);
    if (result.error) setError(result.error);
    else refresh();
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <SectionLabel>Mounts</SectionLabel>
        <span className="font-mono text-xs text-zinc-600">
          {installedMounts.length}/{ship.frame.mountingPoints} slots
          {modificationsFee > 0 && ` · ${modificationsFee.toLocaleString()} cr/mount`}
        </span>
      </div>

      {/* Installed mounts */}
      {installedMounts.length > 0 ? (
        <div className="flex flex-col gap-1">
          {installedMounts.map((m) => (
            <div key={m.symbol} className="flex items-center justify-between gap-2 py-1 border-b border-zinc-800/50 last:border-0">
              <span className="font-mono text-xs text-zinc-300">{m.name}</span>
              <button
                onClick={() => handleRemove(m.symbol)}
                disabled={isPending}
                className="font-mono text-xs px-2 py-0.5 rounded transition-all disabled:opacity-40 bg-zinc-800 text-zinc-400 border border-zinc-700 hover:text-zinc-200 hover:border-zinc-600"
              >
                Remove
              </button>
            </div>
          ))}
        </div>
      ) : (
        <span className="font-mono text-xs text-zinc-600">No mounts installed</span>
      )}

      {/* Install from cargo */}
      {mountsInCargo.length > 0 && availableSlots > 0 && (
        <div className="flex items-center gap-2 mt-1">
          <select
            value={installSymbol}
            onChange={(e) => setInstallSymbol(e.target.value)}
            disabled={isPending}
            className="font-mono text-xs bg-zinc-800 border border-zinc-700 text-zinc-300 rounded px-2 py-1 focus:outline-none focus:border-zinc-500 disabled:opacity-50"
          >
            <option value="">— select mount —</option>
            {mountsInCargo.map((item) => (
              <option key={item.symbol} value={item.symbol}>
                {item.symbol} ×{item.units}
              </option>
            ))}
          </select>
          <button
            onClick={handleInstall}
            disabled={!installSymbol || isPending}
            className="font-mono text-xs tracking-wider uppercase px-3 py-1 rounded transition-all disabled:opacity-50 disabled:cursor-not-allowed bg-green-400/10 text-green-400 border border-green-400/30 hover:bg-green-400/20"
          >
            {isPending ? "…" : "Install"}
          </button>
        </div>
      )}
      {mountsInCargo.length > 0 && availableSlots === 0 && (
        <span className="font-mono text-xs text-zinc-600">No mounting slots available</span>
      )}

      {error && <ErrorLine message={error} />}
    </div>
  );
}

// ─── Modules subsection ───────────────────────────────────────────────────────

function ModulesSection({
  ship,
  modificationsFee,
}: {
  ship: Ship;
  modificationsFee: number;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string>();
  const [installSymbol, setInstallSymbol] = useState("");

  const installedModules = ship.modules ?? [];
  const usedSlots = installedModules.reduce(
    (sum, m) => sum + (m.requirements?.slots ?? 1),
    0
  );
  const totalSlots = ship.frame.moduleSlots;
  const freeSlots = totalSlots - usedSlots;

  // Cargo items that are modules (symbol starts with MODULE_)
  const modulesInCargo = (ship.cargo.inventory ?? []).filter((item) =>
    item.symbol.startsWith("MODULE_")
  );

  function refresh() {
    startTransition(() => router.refresh());
  }

  async function handleInstall() {
    if (!installSymbol || isPending) return;
    setError(undefined);
    const result = await installModule(ship.symbol, installSymbol);
    if (result.error) setError(result.error);
    else { setInstallSymbol(""); refresh(); }
  }

  async function handleRemove(moduleSymbol: string) {
    if (isPending) return;
    setError(undefined);
    const result = await removeModule(ship.symbol, moduleSymbol);
    if (result.error) setError(result.error);
    else refresh();
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <SectionLabel>Modules</SectionLabel>
        <span className="font-mono text-xs text-zinc-600">
          {usedSlots}/{totalSlots} slots
          {modificationsFee > 0 && ` · ${modificationsFee.toLocaleString()} cr/slot`}
        </span>
      </div>

      {/* Installed modules */}
      {installedModules.length > 0 ? (
        <div className="flex flex-col gap-1">
          {installedModules.map((m) => {
            const slots = m.requirements?.slots ?? 1;
            return (
              <div key={m.symbol} className="flex items-center justify-between gap-2 py-1 border-b border-zinc-800/50 last:border-0">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs text-zinc-300">{m.name}</span>
                  {slots > 1 && (
                    <span className="font-mono text-xs text-zinc-600">{slots} slots</span>
                  )}
                </div>
                <button
                  onClick={() => handleRemove(m.symbol)}
                  disabled={isPending}
                  className="font-mono text-xs px-2 py-0.5 rounded transition-all disabled:opacity-40 bg-zinc-800 text-zinc-400 border border-zinc-700 hover:text-zinc-200 hover:border-zinc-600"
                >
                  Remove
                </button>
              </div>
            );
          })}
        </div>
      ) : (
        <span className="font-mono text-xs text-zinc-600">No modules installed</span>
      )}

      {/* Install from cargo */}
      {modulesInCargo.length > 0 && freeSlots > 0 && (
        <div className="flex items-center gap-2 mt-1">
          <select
            value={installSymbol}
            onChange={(e) => setInstallSymbol(e.target.value)}
            disabled={isPending}
            className="font-mono text-xs bg-zinc-800 border border-zinc-700 text-zinc-300 rounded px-2 py-1 focus:outline-none focus:border-zinc-500 disabled:opacity-50"
          >
            <option value="">— select module —</option>
            {modulesInCargo.map((item) => (
              <option key={item.symbol} value={item.symbol}>
                {item.symbol} ×{item.units}
              </option>
            ))}
          </select>
          <button
            onClick={handleInstall}
            disabled={!installSymbol || isPending}
            className="font-mono text-xs tracking-wider uppercase px-3 py-1 rounded transition-all disabled:opacity-50 disabled:cursor-not-allowed bg-green-400/10 text-green-400 border border-green-400/30 hover:bg-green-400/20"
          >
            {isPending ? "…" : "Install"}
          </button>
        </div>
      )}
      {modulesInCargo.length > 0 && freeSlots === 0 && (
        <span className="font-mono text-xs text-zinc-600">No module slots available</span>
      )}

      {error && <ErrorLine message={error} />}
    </div>
  );
}

// ─── Scrap subsection ─────────────────────────────────────────────────────────

function ScrapSection({
  ship,
  scrapValue,
}: {
  ship: Ship;
  scrapValue: number;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string>();
  const [confirming, setConfirming] = useState(false);

  async function handleScrap() {
    if (isPending) return;
    setError(undefined);
    const result = await scrapShip(ship.symbol);
    if (result.error) {
      setError(result.error);
      setConfirming(false);
    } else {
      startTransition(() => router.refresh());
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <SectionLabel>Scrap</SectionLabel>
      <div className="flex items-center gap-3">
        {!confirming ? (
          <button
            onClick={() => setConfirming(true)}
            className="font-mono text-xs tracking-wider uppercase px-3 py-1.5 rounded transition-all bg-zinc-800 text-zinc-400 border border-zinc-700 hover:text-red-400 hover:border-red-400/30"
          >
            Scrap for {scrapValue.toLocaleString()} cr
          </button>
        ) : (
          <>
            <span className="font-mono text-xs text-red-400">
              This cannot be undone. Destroy {ship.symbol}?
            </span>
            <button
              onClick={handleScrap}
              disabled={isPending}
              className="font-mono text-xs tracking-wider uppercase px-3 py-1.5 rounded transition-all disabled:opacity-50 disabled:cursor-not-allowed bg-red-500/10 text-red-400 border border-red-500/30 hover:bg-red-500/20"
            >
              {isPending ? "Scrapping…" : "Confirm Scrap"}
            </button>
            <button
              onClick={() => setConfirming(false)}
              disabled={isPending}
              className="font-mono text-xs px-3 py-1.5 rounded transition-all disabled:opacity-50 bg-zinc-800 text-zinc-400 border border-zinc-700 hover:bg-zinc-700"
            >
              Cancel
            </button>
          </>
        )}
      </div>
      {error && <ErrorLine message={error} />}
    </div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

export default function ShipMaintenancePanel({
  ship,
  repairCost,
  scrapValue,
  modificationsFee,
}: {
  ship: Ship;
  /** Total repair cost in credits (from GET /my/ships/{s}/repair) */
  repairCost: number;
  /** Scrap value in credits (from GET /my/ships/{s}/scrap) */
  scrapValue: number;
  /** Fee per mount / per module slot from the shipyard */
  modificationsFee: number;
}) {
  const shortName = ship.symbol.split("-").slice(1).join("-");

  return (
    <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-5">
      {/* Ship header */}
      <div className="flex items-baseline gap-2">
        <span className="font-mono text-sm font-semibold text-zinc-100">
          {shortName}
        </span>
        <span className="font-mono text-xs text-zinc-500">{ship.symbol}</span>
        <span className="font-mono text-xs text-zinc-600">
          {ship.frame.name}
        </span>
      </div>

      <RepairSection ship={ship} repairCost={repairCost} />
      <div className="h-px bg-zinc-800" />
      <MountsSection ship={ship} modificationsFee={modificationsFee} />
      <div className="h-px bg-zinc-800" />
      <ModulesSection ship={ship} modificationsFee={modificationsFee} />
      <div className="h-px bg-zinc-800" />
      <ScrapSection ship={ship} scrapValue={scrapValue} />
    </div>
  );
}
