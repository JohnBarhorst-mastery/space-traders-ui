"use client";

import { useEffect, useState, useTransition } from "react";
import type { AutomationSettings, PurchaseEntry } from "@/lib/settings";
import {
  updateSettingsAction,
  resetSettingsAction,
} from "@/lib/actions/settings";

// ─── Known ship types ──────────────────────────────────────────────────────────

const KNOWN_SHIP_TYPES = [
  "SHIP_MINING_DRONE",
  "SHIP_SIPHON_DRONE",
  "SHIP_LIGHT_SHUTTLE",
  "SHIP_LIGHT_HAULER",
  "SHIP_SURVEYOR",
  "SHIP_COMMAND_FRIGATE",
  "SHIP_EXPLORER",
  "SHIP_PROBE",
];

// ─── Sub-components ────────────────────────────────────────────────────────────

function SectionCard({
  title,
  description,
  children,
  onSave,
  dirty,
  saving,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
  onSave: () => void;
  dirty: boolean;
  saving: boolean;
}) {
  return (
    <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="font-mono text-xs tracking-widest uppercase text-green-400">
            {title}
          </h2>
          <p className="font-mono text-xs text-zinc-500 mt-1">{description}</p>
        </div>
        <button
          onClick={onSave}
          disabled={!dirty || saving}
          className="shrink-0 font-mono text-xs px-3 py-1.5 rounded border transition-colors disabled:opacity-40 disabled:cursor-not-allowed border-green-500/40 text-green-400 hover:bg-green-500/10 disabled:hover:bg-transparent"
        >
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
      <div className="flex flex-col gap-3">{children}</div>
    </div>
  );
}

function FieldRow({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <label className="font-mono text-xs text-zinc-400 uppercase tracking-wide">
        {label}
      </label>
      {hint && (
        <p className="font-mono text-xs text-zinc-600">{hint}</p>
      )}
      {children}
    </div>
  );
}

function NumberInput({
  value,
  onChange,
  min,
  max,
  step = 1,
}: {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
}) {
  return (
    <input
      type="number"
      value={value}
      min={min}
      max={max}
      step={step}
      onChange={(e) => {
        const v = parseFloat(e.target.value);
        if (!Number.isNaN(v)) onChange(v);
      }}
      className="w-36 font-mono text-sm bg-zinc-800 border border-zinc-700 rounded px-3 py-1.5 text-zinc-100 focus:outline-none focus:border-green-500/60"
    />
  );
}

function NullableNumberInput({
  value,
  onChange,
  min,
  nullLabel = "No cap",
}: {
  value: number | null;
  onChange: (v: number | null) => void;
  min?: number;
  nullLabel?: string;
}) {
  return (
    <div className="flex items-center gap-3">
      <label className="flex items-center gap-2 font-mono text-xs text-zinc-400 cursor-pointer">
        <input
          type="checkbox"
          checked={value === null}
          onChange={(e) => onChange(e.target.checked ? null : (min ?? 0))}
          className="accent-green-500"
        />
        {nullLabel}
      </label>
      {value !== null && (
        <NumberInput value={value} onChange={onChange} min={min} />
      )}
    </div>
  );
}

function Toggle({
  checked,
  onChange,
  label,
  savedValue,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  savedValue: boolean;
}) {
  const isPending = checked !== savedValue;
  return (
    <label className="flex items-center gap-3 cursor-pointer font-mono text-sm text-zinc-300">
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        title={checked ? "Click to disable" : "Click to enable"}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
          checked ? "bg-green-500" : "bg-zinc-700"
        } ${isPending ? "ring-2 ring-yellow-400/60 ring-offset-1 ring-offset-zinc-900" : ""}`}
      >
        <span
          className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
            checked ? "translate-x-4" : "translate-x-1"
          }`}
        />
      </button>
      <span className="flex-1">{label}</span>
      <span
        className={`text-xs font-mono font-semibold tracking-wider ${
          checked ? "text-green-400" : "text-zinc-500"
        }`}
      >
        {checked ? "On" : "Off"}
      </span>
    </label>
  );
}

// ─── Purchase Priority Editor ─────────────────────────────────────────────────

function PurchasePriorityEditor({
  priority,
  onChange,
}: {
  priority: PurchaseEntry[];
  onChange: (p: PurchaseEntry[]) => void;
}) {
  function updateEntry(i: number, field: keyof PurchaseEntry, val: string | number) {
    const next = priority.map((entry, idx) =>
      idx === i ? { ...entry, [field]: val } : entry
    );
    onChange(next);
  }

  function removeEntry(i: number) {
    onChange(priority.filter((_, idx) => idx !== i));
  }

  function addEntry() {
    onChange([...priority, { shipType: "SHIP_MINING_DRONE", count: 1 }]);
  }

  function moveEntry(i: number, dir: -1 | 1) {
    const j = i + dir;
    if (j < 0 || j >= priority.length) return;
    const next = [...priority];
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
  }

  return (
    <div className="flex flex-col gap-2">
      {priority.map((entry, i) => (
        <div
          key={i}
          className="flex items-center gap-2 font-mono text-sm"
        >
          <span className="text-zinc-600 w-5 text-right shrink-0">{i + 1}.</span>
          <select
            value={entry.shipType}
            onChange={(e) => updateEntry(i, "shipType", e.target.value)}
            className="flex-1 bg-zinc-800 border border-zinc-700 rounded px-2 py-1.5 text-zinc-100 text-xs focus:outline-none focus:border-green-500/60"
          >
            {KNOWN_SHIP_TYPES.map((type) => (
              <option key={type} value={type}>
                {type
                  .replace("SHIP_", "")
                  .replace(/_/g, " ")
                  .toLowerCase()
                  .replace(/\b\w/g, (c) => c.toUpperCase())}
              </option>
            ))}
            {!KNOWN_SHIP_TYPES.includes(entry.shipType) && (
              <option value={entry.shipType}>{entry.shipType}</option>
            )}
          </select>
          <span className="text-zinc-500 text-xs">×</span>
          <input
            type="number"
            min={1}
            max={99}
            value={entry.count}
            onChange={(e) => {
              const v = parseInt(e.target.value, 10);
              if (!Number.isNaN(v) && v >= 1) updateEntry(i, "count", v);
            }}
            className="w-14 bg-zinc-800 border border-zinc-700 rounded px-2 py-1.5 text-zinc-100 text-xs text-center focus:outline-none focus:border-green-500/60"
          />
          <button
            type="button"
            onClick={() => moveEntry(i, -1)}
            disabled={i === 0}
            className="text-zinc-600 hover:text-zinc-300 disabled:opacity-30 px-1"
            title="Move up"
          >
            ↑
          </button>
          <button
            type="button"
            onClick={() => moveEntry(i, 1)}
            disabled={i === priority.length - 1}
            className="text-zinc-600 hover:text-zinc-300 disabled:opacity-30 px-1"
            title="Move down"
          >
            ↓
          </button>
          <button
            type="button"
            onClick={() => removeEntry(i)}
            className="text-zinc-600 hover:text-red-400 px-1"
            title="Remove"
          >
            ✕
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={addEntry}
        className="mt-1 self-start font-mono text-xs px-3 py-1.5 rounded border border-zinc-600 text-zinc-400 hover:text-zinc-200 hover:border-zinc-500 transition-colors"
      >
        + Add entry
      </button>
    </div>
  );
}

// ─── Status banner ─────────────────────────────────────────────────────────────

// ─── Route Planner status panel ────────────────────────────────────────────────

interface DriftUsageSnapshot {
  updatedAt: number;
  totalShipsInDrift: number;
  driftInTransit: number;
  driftIdle: number;
  totalShips: number;
  shipSymbols: string[];
}

interface RoutingStatus {
  driftUsage: DriftUsageSnapshot | null;
  cache: { size: number };
  updatedAt: number;
}

/**
 * Live status panel embedded inside the Route Planner section.
 *
 * Polls `/api/routing/status` every 5s. Read-only; used purely for
 * observability of the unified planner.
 */
function RoutePlannerStatusPanel() {
  const [status, setStatus] = useState<RoutingStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Tracked "now" so the "Xs ago" label stays fresh without calling Date.now
  // in the render body (which fails react-hooks/purity).
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let cancelled = false;

    async function poll() {
      try {
        const res = await fetch("/api/routing/status", { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as RoutingStatus;
        if (!cancelled) {
          setStatus(data);
          setError(null);
        }
      } catch (err) {
        if (!cancelled) setError(String(err));
      }
    }

    poll();
    const interval = setInterval(poll, 5000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, []);

  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);

  if (error) {
    return (
      <div className="rounded border border-red-500/30 bg-red-500/5 p-3 font-mono text-xs text-red-400">
        Failed to load routing status: {error}
      </div>
    );
  }

  if (!status) {
    return (
      <div className="rounded border border-zinc-700/50 bg-zinc-900/50 p-3 font-mono text-xs text-zinc-500">
        Loading routing status…
      </div>
    );
  }

  const driftUsage = status.driftUsage;

  return (
    <div className="flex flex-col gap-3">
      {/* DRIFT usage read-only stat */}
      <div className="rounded border border-zinc-700/50 bg-zinc-950/50 p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="font-mono text-xs uppercase tracking-wider text-zinc-400">
            Ships currently in DRIFT
          </div>
          <div className="font-mono text-xs text-zinc-500">
            {driftUsage
              ? `updated ${Math.max(0, Math.round((now - driftUsage.updatedAt) / 1000))}s ago`
              : "no data yet"}
          </div>
        </div>
        {driftUsage ? (
          <div className="mt-2 flex items-baseline gap-3 font-mono">
            <span
              className={`text-2xl ${
                driftUsage.totalShipsInDrift === 0
                  ? "text-green-400"
                  : "text-yellow-400"
              }`}
            >
              {driftUsage.totalShipsInDrift}
            </span>
            <span className="text-sm text-zinc-500">
              / {driftUsage.totalShips} non-probe automated ships
            </span>
            {driftUsage.totalShipsInDrift > 0 && (
              <span className="ml-auto text-xs text-zinc-400">
                {driftUsage.driftInTransit} in transit · {driftUsage.driftIdle}{" "}
                idle
              </span>
            )}
          </div>
        ) : (
          <div className="mt-2 font-mono text-xs text-zinc-500">
            Awaiting first orchestrator tick.
          </div>
        )}
        {driftUsage && driftUsage.shipSymbols.length > 0 && (
          <details className="mt-2">
            <summary className="cursor-pointer font-mono text-xs text-zinc-500 hover:text-zinc-300">
              Show {driftUsage.shipSymbols.length} ship symbol
              {driftUsage.shipSymbols.length === 1 ? "" : "s"}
            </summary>
            <div className="mt-1 flex flex-wrap gap-1 font-mono text-xs text-zinc-400">
              {driftUsage.shipSymbols.map((s) => (
                <span
                  key={s}
                  className="rounded bg-zinc-800 px-2 py-0.5"
                >
                  {s}
                </span>
              ))}
            </div>
          </details>
        )}
      </div>

      {/* Cache stats */}
      <div className="rounded border border-zinc-700/50 bg-zinc-950/50 p-2 font-mono text-xs text-zinc-500">
        Route cache size: {status.cache.size}
      </div>
    </div>
  );
}

function StatusBanner({ message, kind }: { message: string; kind: "success" | "error" }) {
  return (
    <div
      className={`font-mono text-xs px-4 py-2 rounded border ${
        kind === "success"
          ? "bg-green-500/10 border-green-500/30 text-green-400"
          : "bg-red-500/10 border-red-500/30 text-red-400"
      }`}
    >
      {message}
    </div>
  );
}

// ─── Main component ────────────────────────────────────────────────────────────

export default function SettingsForm({
  initialSettings,
}: {
  initialSettings: AutomationSettings;
}) {
  const [settings, setSettings] = useState(initialSettings);
  const [savedSettings, setSavedSettings] = useState(initialSettings);
  const [status, setStatus] = useState<{ message: string; kind: "success" | "error" } | null>(null);
  const [isPending, startTransition] = useTransition();

  // Per-section dirty tracking
  const [dirtyDaemon, setDirtyDaemon] = useState(false);
  const [dirtyFleet, setDirtyFleet] = useState(false);
  const [dirtyPurchase, setDirtyPurchase] = useState(false);
  const [dirtyCredits, setDirtyCredits] = useState(false);
  const [dirtyMaintenance, setDirtyMaintenance] = useState(false);
  const [dirtyTrading, setDirtyTrading] = useState(false);
  const [dirtyExpansion, setDirtyExpansion] = useState(false);
  const [dirtyContracts, setDirtyContracts] = useState(false);
  const [dirtyRouting, setDirtyRouting] = useState(false);

  // Per-section saving tracking
  const [savingSection, setSavingSection] = useState<string | null>(null);

  function patchSettings<K extends keyof AutomationSettings>(
    section: K,
    value: AutomationSettings[K],
    markDirty: () => void
  ) {
    setSettings((prev) => ({ ...prev, [section]: value }));
    markDirty();
    setStatus(null);
  }

  async function saveSection<K extends keyof AutomationSettings>(
    section: K,
    markClean: () => void
  ) {
    setSavingSection(section);
    startTransition(async () => {
      const result = await updateSettingsAction({ [section]: settings[section] });
      setSavingSection(null);
      if (result.success) {
        setSettings(result.settings);
        setSavedSettings(result.settings);
        markClean();
        setStatus({ message: `${String(section)} settings saved.`, kind: "success" });
      } else {
        setStatus({ message: result.error, kind: "error" });
      }
      setTimeout(() => setStatus(null), 3000);
    });
  }

  async function handleReset() {
    startTransition(async () => {
      const result = await resetSettingsAction();
      if (result.success) {
        setSettings(result.settings);
        setSavedSettings(result.settings);
        setDirtyDaemon(false);
        setDirtyFleet(false);
        setDirtyPurchase(false);
        setDirtyCredits(false);
        setDirtyMaintenance(false);
        setDirtyTrading(false);
        setDirtyExpansion(false);
        setDirtyContracts(false);
        setDirtyRouting(false);
        setStatus({ message: "All settings reset to defaults.", kind: "success" });
      } else {
        setStatus({ message: result.error, kind: "error" });
      }
      setTimeout(() => setStatus(null), 3000);
    });
  }

  return (
    <div className="flex flex-col gap-5">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="font-mono text-sm tracking-widest uppercase text-zinc-100">
            Automation Settings
          </h1>
          <p className="font-mono text-xs text-zinc-500 mt-1">
            Changes take effect on the next automation tick.
          </p>
        </div>
        <button
          onClick={handleReset}
          disabled={isPending}
          className="font-mono text-xs px-3 py-1.5 rounded border border-zinc-700 text-zinc-500 hover:text-zinc-300 hover:border-zinc-500 disabled:opacity-40 transition-colors"
        >
          Reset to defaults
        </button>
      </div>

      {status && <StatusBanner message={status.message} kind={status.kind} />}

      {/* ── Section 0: Automation ─────────────────────────────────────────── */}
      <SectionCard
        title="Automation"
        description="Master switch for the automation loop. Disabling pauses all ship automation persistently across server restarts."
        onSave={() => saveSection("daemon", () => setDirtyDaemon(false))}
        dirty={dirtyDaemon}
        saving={savingSection === "daemon"}
      >
        <Toggle
          checked={settings.daemon.automationEnabled}
          savedValue={savedSettings.daemon.automationEnabled}
          onChange={(v) =>
            patchSettings(
              "daemon",
              { ...settings.daemon, automationEnabled: v },
              () => setDirtyDaemon(true)
            )
          }
          label="Enable automation"
        />
      </SectionCard>

      {/* ── Section 1: Fleet Strategies ───────────────────────────────────── */}
      <SectionCard
        title="Fleet Strategies"
        description="Master toggles for each team type. Disabling a strategy prevents new teams and ships from being assigned to it."
        onSave={() => saveSection("fleet", () => setDirtyFleet(false))}
        dirty={dirtyFleet}
        saving={savingSection === "fleet"}
      >
        <Toggle
          checked={settings.fleet.traderTeamsEnabled}
          savedValue={savedSettings.fleet.traderTeamsEnabled}
          onChange={(v) =>
            patchSettings(
              "fleet",
              { ...settings.fleet, traderTeamsEnabled: v },
              () => setDirtyFleet(true)
            )
          }
          label="Enable Trader Teams"
        />
      </SectionCard>

      {/* ── Section 2: Purchase Priority ──────────────────────────────────── */}
      <SectionCard
        title="Ship Purchase Priority"
        description="Ordered list of ship types to acquire. Ships are purchased in sequence — buy all of one entry before moving to the next."
        onSave={() => saveSection("purchase", () => setDirtyPurchase(false))}
        dirty={dirtyPurchase}
        saving={savingSection === "purchase"}
      >
        <PurchasePriorityEditor
          priority={settings.purchase.priority}
          onChange={(p) =>
            patchSettings(
              "purchase",
              { ...settings.purchase, priority: p },
              () => setDirtyPurchase(true)
            )
          }
        />

        <div className="border-t border-zinc-800 pt-3 grid gap-4 sm:grid-cols-2">
          <FieldRow
            label="Shuttle Bootstrap Target"
            hint="Number of shuttle traders needed before the fleet transitions out of BOOTSTRAP and begins buying haulers."
          >
            <NumberInput
              value={settings.purchase.haulerTransitionAt}
              onChange={(v) =>
                patchSettings(
                  "purchase",
                  { ...settings.purchase, haulerTransitionAt: v },
                  () => setDirtyPurchase(true)
                )
              }
              min={1}
            />
          </FieldRow>

          <FieldRow
            label="Mature Phase At (ships)"
            hint="Total fleet size to transition from GROWTH to MATURE phase."
          >
            <NumberInput
              value={settings.purchase.maturePhaseAt}
              onChange={(v) =>
                patchSettings(
                  "purchase",
                  { ...settings.purchase, maturePhaseAt: v },
                  () => setDirtyPurchase(true)
                )
              }
              min={1}
            />
          </FieldRow>
        </div>
      </SectionCard>

      {/* ── Section 3: Credit Management ──────────────────────────────────── */}
      <SectionCard
        title="Credit Management"
        description="Spending floors and contract acceptance thresholds."
        onSave={() => saveSection("credits", () => setDirtyCredits(false))}
        dirty={dirtyCredits}
        saving={savingSection === "credits"}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <FieldRow
            label="Ship Purchase Floor"
            hint="Minimum balance to maintain after buying a ship. Purchases blocked if they would drop credits below this."
          >
            <NumberInput
              value={settings.credits.shipPurchaseCreditFloor}
              onChange={(v) =>
                patchSettings(
                  "credits",
                  { ...settings.credits, shipPurchaseCreditFloor: v },
                  () => setDirtyCredits(true)
                )
              }
              min={0}
              step={1000}
            />
          </FieldRow>

          <FieldRow
            label="Trade Credit Floor"
            hint="Minimum balance to maintain when buying trade goods. Buy orders are capped to stay above this."
          >
            <NumberInput
              value={settings.credits.tradeCreditFloor}
              onChange={(v) =>
                patchSettings(
                  "credits",
                  { ...settings.credits, tradeCreditFloor: v },
                  () => setDirtyCredits(true)
                )
              }
              min={0}
              step={1000}
            />
          </FieldRow>

          <FieldRow
            label="Jump Gate Construction Floor"
            hint="Minimum balance to maintain when purchasing jump gate construction materials. Only evaluated against cached snapshot prices before each supply run."
          >
            <NumberInput
              value={settings.credits.jumpGateCreditFloor}
              onChange={(v) =>
                patchSettings(
                  "credits",
                  { ...settings.credits, jumpGateCreditFloor: v },
                  () => setDirtyCredits(true)
                )
              }
              min={0}
              step={100000}
            />
          </FieldRow>

          <FieldRow
            label="Contract Profit Multiplier"
            hint="Minimum ratio of contract payout to free-market value. 1.0 = accept at break-even; 1.2 = require 20% premium."
          >
            <NumberInput
              value={settings.credits.contractProfitMultiplier}
              onChange={(v) =>
                patchSettings(
                  "credits",
                  { ...settings.credits, contractProfitMultiplier: v },
                  () => setDirtyCredits(true)
                )
              }
              min={0}
              max={5}
              step={0.05}
            />
          </FieldRow>
        </div>
      </SectionCard>

      {/* ── Section 4: Maintenance ────────────────────────────────────────── */}
      <SectionCard
        title="Maintenance Thresholds"
        description="Controls when ships are pulled from work for refueling, repairs, or hauler handoff."
        onSave={() => saveSection("maintenance", () => setDirtyMaintenance(false))}
        dirty={dirtyMaintenance}
        saving={savingSection === "maintenance"}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <FieldRow
            label="Fuel Low Threshold"
            hint="Fuel fraction (0–1) below which a REFUEL task preempts work. Default 0.2."
          >
            <NumberInput
              value={settings.maintenance.fuelLowThreshold}
              onChange={(v) =>
                patchSettings(
                  "maintenance",
                  { ...settings.maintenance, fuelLowThreshold: v },
                  () => setDirtyMaintenance(true)
                )
              }
              min={0}
              max={1}
              step={0.05}
            />
          </FieldRow>

          <FieldRow
            label="Proactive Refuel Threshold"
            hint="Fuel fraction (0–1) below which a ship tops up at every trade stop. Default 0.4. Must be above Fuel Low Threshold."
          >
            <NumberInput
              value={settings.maintenance.proactiveRefuelMinFuelPercent}
              onChange={(v) =>
                patchSettings(
                  "maintenance",
                  { ...settings.maintenance, proactiveRefuelMinFuelPercent: v },
                  () => setDirtyMaintenance(true)
                )
              }
              min={0}
              max={1}
              step={0.05}
            />
          </FieldRow>

          <FieldRow
            label="Condition Low Threshold"
            hint="Component condition (0–1) below which a REPAIR is scheduled. Default 0.5."
          >
            <NumberInput
              value={settings.maintenance.conditionLowThreshold}
              onChange={(v) =>
                patchSettings(
                  "maintenance",
                  { ...settings.maintenance, conditionLowThreshold: v },
                  () => setDirtyMaintenance(true)
                )
              }
              min={0}
              max={1}
              step={0.05}
            />
          </FieldRow>

          <FieldRow
            label="Miner Handoff Threshold"
            hint="Cargo fill fraction (0–1) at which a miner signals its hauler. Default 0.9."
          >
            <NumberInput
              value={settings.maintenance.minerHandoffThreshold}
              onChange={(v) =>
                patchSettings(
                  "maintenance",
                  { ...settings.maintenance, minerHandoffThreshold: v },
                  () => setDirtyMaintenance(true)
                )
              }
              min={0}
              max={1}
              step={0.05}
            />
          </FieldRow>
        </div>
      </SectionCard>

      {/* ── Section 5: Trading ────────────────────────────────────────────── */}
      <SectionCard
        title="Trading Strategy"
        description="Controls trade route scoring, supplemental cargo fills, probe sentinels, and fleet scaling."
        onSave={() => saveSection("trading", () => setDirtyTrading(false))}
        dirty={dirtyTrading}
        saving={savingSection === "trading"}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <FieldRow
            label="Min Profit Margin %"
            hint="Minimum spread between buy and sell price to consider a route viable."
          >
            <NumberInput
              value={settings.trading.minProfitMarginPercent}
              onChange={(v) =>
                patchSettings(
                  "trading",
                  { ...settings.trading, minProfitMarginPercent: v },
                  () => setDirtyTrading(true)
                )
              }
              min={0}
              max={100}
              step={5}
            />
          </FieldRow>

          <FieldRow
            label="Max Capital Per Trade"
            hint="null = no cap (limited only by cargo space and fleet credits)"
          >
            <NullableNumberInput
              value={settings.trading.maxCapitalPerTrade}
              onChange={(v) =>
                patchSettings(
                  "trading",
                  { ...settings.trading, maxCapitalPerTrade: v },
                  () => setDirtyTrading(true)
                )
              }
              min={0}
              nullLabel="No cap"
            />
          </FieldRow>

          <FieldRow
            label="Max Trader Ships (per system)"
            hint="Maximum ships receiving TRADE tasks in each system independently. Uses per-system override if set. 0 = trading disabled fleet-wide."
          >
            <NumberInput
              value={settings.trading.maxTraderShips}
              onChange={(v) =>
                patchSettings(
                  "trading",
                  { ...settings.trading, maxTraderShips: v },
                  () => setDirtyTrading(true)
                )
              }
              min={0}
            />
          </FieldRow>

          <FieldRow
            label="Probe Scan Interval (s)"
            hint="Seconds between market/shipyard scans for stationed probe sentinels. Probes are staggered across this window. Default 120 (2 min)."
          >
            <NumberInput
              value={settings.trading.probeScanIntervalMs / 1000}
              onChange={(v) =>
                patchSettings(
                  "trading",
                  { ...settings.trading, probeScanIntervalMs: v * 1000 },
                  () => setDirtyTrading(true)
                )
              }
              min={30}
              step={30}
            />
          </FieldRow>
        </div>

        <div className="border-t border-zinc-800 pt-3 flex flex-col gap-3">
          <Toggle
            checked={settings.trading.burnModeEnabled}
            savedValue={savedSettings.trading.burnModeEnabled}
            onChange={(v) =>
              patchSettings(
                "trading",
                { ...settings.trading, burnModeEnabled: v },
                () => setDirtyTrading(true)
              )
            }
            label="Enable BURN flight mode for short high-margin routes"
          />
          {settings.trading.burnModeEnabled && (
            <div className="pl-2">
              <FieldRow
                label="BURN Max Fuel Cost Fraction"
                hint="BURN is only used when fuel cost is below this fraction of gross profit. Default 0.15 (15%)."
              >
                <NumberInput
                  value={settings.trading.burnModeMaxFuelCostFraction}
                  onChange={(v) =>
                    patchSettings(
                      "trading",
                      { ...settings.trading, burnModeMaxFuelCostFraction: v },
                      () => setDirtyTrading(true)
                    )
                  }
                  min={0}
                  max={1}
                  step={0.05}
                />
              </FieldRow>
            </div>
          )}
        </div>
      </SectionCard>

      {/* ── Section 6: Expansion ──────────────────────────────────────────── */}
      <SectionCard
        title="Expansion"
        description="Multi-system expansion mission. When enabled, COMMAND will travel to new systems via jump gates and establish probes + traders there once enough shuttle traders are active."
        onSave={() => saveSection("expansion", () => setDirtyExpansion(false))}
        dirty={dirtyExpansion}
        saving={savingSection === "expansion"}
      >
        <Toggle
          checked={settings.expansion.enabled}
          savedValue={savedSettings.expansion.enabled}
          onChange={(v) =>
            patchSettings(
              "expansion",
              { ...settings.expansion, enabled: v },
              () => setDirtyExpansion(true)
            )
          }
          label="Enable system expansion"
        />

        <div className="border-t border-zinc-800 pt-3 grid gap-4 sm:grid-cols-2">
          <FieldRow
            label="Coverage Timeout (min)"
            hint="Minutes to wait for probe market coverage before moving on. Default 20."
          >
            <NumberInput
              value={settings.expansion.coverageTimeoutMinutes}
              onChange={(v) =>
                patchSettings(
                  "expansion",
                  { ...settings.expansion, coverageTimeoutMinutes: v },
                  () => setDirtyExpansion(true)
                )
              }
              min={1}
            />
          </FieldRow>
        </div>
      </SectionCard>

      {/* ── Section 7: Contracts ──────────────────────────────────────────── */}
      <SectionCard
        title="Contracts"
        description="Contract automation loop — accept, buy-to-fulfill, deliver, fulfill, and negotiate new contracts. The Phase 1 auto-fulfill safety net always runs regardless of this toggle."
        onSave={() => saveSection("contracts", () => setDirtyContracts(false))}
        dirty={dirtyContracts}
        saving={savingSection === "contracts"}
      >
        <Toggle
          checked={settings.contracts.enabled}
          savedValue={savedSettings.contracts.enabled}
          onChange={(v) =>
            patchSettings(
              "contracts",
              { ...settings.contracts, enabled: v },
              () => setDirtyContracts(true)
            )
          }
          label="Enable contract automation loop"
        />

        <div className="border-t border-zinc-800 pt-3 flex flex-col gap-3">
          <Toggle
            checked={settings.contracts.autoAccept}
            savedValue={savedSettings.contracts.autoAccept}
            onChange={(v) =>
              patchSettings(
                "contracts",
                { ...settings.contracts, autoAccept: v },
                () => setDirtyContracts(true)
              )
            }
            label="Auto-accept profitable offered contracts"
          />
          <Toggle
            checked={settings.contracts.autoNegotiate}
            savedValue={savedSettings.contracts.autoNegotiate}
            onChange={(v) =>
              patchSettings(
                "contracts",
                { ...settings.contracts, autoNegotiate: v },
                () => setDirtyContracts(true)
              )
            }
            label="Auto-negotiate a new contract when none are active"
          />
          <Toggle
            checked={settings.contracts.autoBuyToFulfill}
            savedValue={savedSettings.contracts.autoBuyToFulfill}
            onChange={(v) =>
              patchSettings(
                "contracts",
                { ...settings.contracts, autoBuyToFulfill: v },
                () => setDirtyContracts(true)
              )
            }
            label="Buy contract goods on the open market to fulfill"
          />
          <Toggle
            checked={settings.contracts.includeFuelCostInMargin}
            savedValue={savedSettings.contracts.includeFuelCostInMargin}
            onChange={(v) =>
              patchSettings(
                "contracts",
                { ...settings.contracts, includeFuelCostInMargin: v },
                () => setDirtyContracts(true)
              )
            }
            label="Include fuel cost when checking contract profit margin"
          />
        </div>

        <div className="border-t border-zinc-800 pt-3 grid gap-4 sm:grid-cols-2">
          <FieldRow
            label="Min Profit Margin"
            hint="Minimum ratio of net profit to total payout to accept a contract. 0.15 = 15%."
          >
            <NumberInput
              value={settings.contracts.minMargin}
              onChange={(v) =>
                patchSettings(
                  "contracts",
                  { ...settings.contracts, minMargin: v },
                  () => setDirtyContracts(true)
                )
              }
              min={0}
              max={5}
              step={0.05}
            />
          </FieldRow>

          <FieldRow
            label="Min Hours Before Deadline"
            hint="Reject contracts whose deadline is closer than this. Guards against accepting jobs we can't finish in time. Default 12."
          >
            <NumberInput
              value={settings.contracts.minHoursBeforeDeadline}
              onChange={(v) =>
                patchSettings(
                  "contracts",
                  { ...settings.contracts, minHoursBeforeDeadline: v },
                  () => setDirtyContracts(true)
                )
              }
              min={0}
              step={1}
            />
          </FieldRow>
        </div>

        <div className="border-t border-zinc-800 pt-3 flex flex-col gap-3">
          <Toggle
            checked={settings.contracts.upfrontOnlyStrategy}
            savedValue={savedSettings.contracts.upfrontOnlyStrategy}
            onChange={(v) =>
              patchSettings(
                "contracts",
                { ...settings.contracts, upfrontOnlyStrategy: v },
                () => setDirtyContracts(true)
              )
            }
            label="Accept unprofitable contracts for the upfront payment"
          />
          <p className="font-mono text-xs text-zinc-600 -mt-2">
            When enabled, contracts we can&apos;t profitably fulfill may still be accepted if the
            on-accept payment is large and the deadline is short. Contracts just clear on
            expiration — no reputation penalty — but they occupy the 1-concurrent-contract slot.
          </p>

          <div className="grid gap-4 sm:grid-cols-2">
            <FieldRow
              label="Min Upfront Credits"
              hint="Minimum on-accept payment required for the upfront-only strategy."
            >
              <NumberInput
                value={settings.contracts.upfrontOnlyMinCredits}
                onChange={(v) =>
                  patchSettings(
                    "contracts",
                    { ...settings.contracts, upfrontOnlyMinCredits: v },
                    () => setDirtyContracts(true)
                  )
                }
                min={0}
                step={1_000}
              />
            </FieldRow>

            <FieldRow
              label="Max Deadline Hours (upfront-only)"
              hint="Only accept-and-walk when the deadline is within this many hours. Frees the contract slot sooner. Default 24."
            >
              <NumberInput
                value={settings.contracts.upfrontOnlyMaxDeadlineHours}
                onChange={(v) =>
                  patchSettings(
                    "contracts",
                    { ...settings.contracts, upfrontOnlyMaxDeadlineHours: v },
                    () => setDirtyContracts(true)
                  )
                }
                min={1}
                step={1}
              />
            </FieldRow>
          </div>
        </div>
      </SectionCard>

      {/* ── Section 8: Route Planner ──────────────────────────────────────── */}
      <SectionCard
        title="Route Planner"
        description="Unified Dijkstra route planner. Ships plan multi-hop CRUISE routes through fuel sources and only DRIFT as a last-resort fallback when no fuel-viable path exists."
        onSave={() => saveSection("routing", () => setDirtyRouting(false))}
        dirty={dirtyRouting}
        saving={savingSection === "routing"}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <FieldRow
            label="Drift Penalty Multiplier"
            hint="Multiplier applied to DRIFT edge travel time during planning. Higher = DRIFT is more strongly a last resort. Multiplicative (not additive) so engineSpeed scales cost uniformly, letting fast and slow ships share route structure. Default 10."
          >
            <NumberInput
              value={settings.routing.driftPenaltyMultiplier}
              onChange={(v) =>
                patchSettings(
                  "routing",
                  { ...settings.routing, driftPenaltyMultiplier: v },
                  () => setDirtyRouting(true)
                )
              }
              min={1}
              step={1}
            />
          </FieldRow>

          <FieldRow
            label="Plausible Fuel Cost Multiplier"
            hint="Cost multiplier on legs that refuel at an unscanned marketplace. 1.0 = trust equally with confirmed fuel sources. Default 1.1."
          >
            <NumberInput
              value={settings.routing.plausibleFuelCostMultiplier}
              onChange={(v) =>
                patchSettings(
                  "routing",
                  { ...settings.routing, plausibleFuelCostMultiplier: v },
                  () => setDirtyRouting(true)
                )
              }
              min={1}
              max={3}
              step={0.05}
            />
          </FieldRow>

          <FieldRow
            label="Cache Max Entries"
            hint="In-memory route cache size (LRU). Rarely needs changing. Default 512."
          >
            <NumberInput
              value={settings.routing.cacheMaxEntries}
              onChange={(v) =>
                patchSettings(
                  "routing",
                  { ...settings.routing, cacheMaxEntries: v },
                  () => setDirtyRouting(true)
                )
              }
              min={32}
              max={4096}
              step={32}
            />
          </FieldRow>
        </div>

        {/* Live status panel */}
        <div className="border-t border-zinc-800 pt-3">
          <RoutePlannerStatusPanel />
        </div>
      </SectionCard>
    </div>
  );
}
