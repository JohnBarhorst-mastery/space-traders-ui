"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  acceptContract,
  fulfillContract,
  loadMoreContracts,
  negotiateContract,
} from "@/lib/actions/contracts";
import type { components } from "@/lib/api/types";

type Contract = components["schemas"]["Contract"];
type Meta = components["schemas"]["Meta"];
type Ship = components["schemas"]["Ship"];
type ContractStatus = "OFFERED" | "ACTIVE" | "FULFILLED" | "EXPIRED";

// ─── Helpers ────────────────────────────────────────────────────────────────

function deriveStatus(contract: Contract): ContractStatus {
  if (contract.fulfilled) return "FULFILLED";
  if (contract.accepted) return "ACTIVE";
  const deadline = contract.deadlineToAccept ?? contract.expiration;
  if (new Date(deadline) < new Date()) return "EXPIRED";
  return "OFFERED";
}

function formatCredits(n: number) {
  return n.toLocaleString("en-US") + " CR";
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

// ─── Small primitives ────────────────────────────────────────────────────────

const STATUS_STYLES: Record<ContractStatus, string> = {
  OFFERED:   "text-blue-400 bg-blue-400/10 border border-blue-400/20",
  ACTIVE:    "text-yellow-400 bg-yellow-400/10 border border-yellow-400/20",
  FULFILLED: "text-green-400 bg-green-400/10 border border-green-400/20",
  EXPIRED:   "text-zinc-500 bg-zinc-500/10 border border-zinc-500/20",
};

const TYPE_STYLES =
  "text-zinc-300 bg-zinc-800 border border-zinc-700/60";

function Badge({
  label,
  className,
}: {
  label: string;
  className: string;
}) {
  return (
    <span
      className={`font-mono text-xs font-semibold tracking-widest uppercase px-2.5 py-0.5 rounded-full ${className}`}
    >
      {label}
    </span>
  );
}

function DeliveryProgress({
  tradeSymbol,
  unitsFulfilled,
  unitsRequired,
  destinationSymbol,
}: {
  tradeSymbol: string;
  unitsFulfilled: number;
  unitsRequired: number;
  destinationSymbol: string;
}) {
  const pct = unitsRequired > 0
    ? Math.min((unitsFulfilled / unitsRequired) * 100, 100)
    : 100;
  const done = unitsFulfilled >= unitsRequired;

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <span className="font-mono text-xs text-green-400 uppercase tracking-wider">
          {tradeSymbol}
        </span>
        <span className="font-mono text-xs text-green-400/60">
          → {destinationSymbol}
        </span>
      </div>
      <div className="h-1.5 w-full rounded-full bg-zinc-800 overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-500 ${
            done ? "bg-green-400" : "bg-yellow-400"
          }`}
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className="font-mono text-xs text-zinc-400">
        {unitsFulfilled.toLocaleString()} / {unitsRequired.toLocaleString()} units
      </span>
    </div>
  );
}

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
  variant?: "default" | "fulfill";
}) {
  const base =
    "font-mono text-xs tracking-wider uppercase px-4 py-2 rounded transition-all disabled:opacity-50 disabled:cursor-not-allowed";
  const styles =
    variant === "fulfill"
      ? "bg-green-400/10 text-green-400 border border-green-400/30 hover:bg-green-400/20"
      : "bg-zinc-800 text-zinc-200 border border-zinc-700 hover:bg-zinc-700";

  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`${base} ${styles}`}
    >
      {pending ? pendingLabel : label}
    </button>
  );
}

function ErrorLine({ message }: { message: string }) {
  return (
    <p className="font-mono text-xs text-red-400 mt-1" role="alert">
      {message}
    </p>
  );
}

// ─── Contract card ───────────────────────────────────────────────────────────

function ContractCard({
  contract,
  status,
  isPending,
  error,
  onAccept,
  onFulfill,
}: {
  contract: Contract;
  status: ContractStatus;
  isPending: boolean;
  error?: string;
  onAccept?: () => void;
  onFulfill?: () => void;
}) {
  const totalReward =
    contract.terms.payment.onAccepted + contract.terms.payment.onFulfilled;
  const hasDeliveries =
    contract.terms.deliver && contract.terms.deliver.length > 0;
  const allDelivered =
    !hasDeliveries ||
    contract.terms.deliver!.every(
      (d) => d.unitsFulfilled >= d.unitsRequired
    );

  return (
    <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-4">
      {/* Header row */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <Badge label={contract.type} className={TYPE_STYLES} />
          <span className="font-mono text-xs text-green-400/60 truncate max-w-[16ch]">
            {contract.id}
          </span>
        </div>
        <Badge
          label={status}
          className={`${STATUS_STYLES[status]} flex-shrink-0`}
        />
      </div>

      {/* Core details */}
      <div className="flex flex-col gap-1.5">
        <DetailRow label="Faction" value={contract.factionSymbol} />

        {status === "OFFERED" ? (
          <>
            <DetailRow
              label="On Accept"
              value={formatCredits(contract.terms.payment.onAccepted)}
            />
            <DetailRow
              label="On Fulfill"
              value={formatCredits(contract.terms.payment.onFulfilled)}
            />
            <DetailRow
              label="Accept by"
              value={formatDate(
                contract.deadlineToAccept ?? contract.expiration
              )}
            />
          </>
        ) : (
          <>
            <DetailRow
              label="Total reward"
              value={formatCredits(totalReward)}
            />
            <DetailRow
              label="Deadline"
              value={formatDate(contract.terms.deadline)}
            />
          </>
        )}
      </div>

      {/* Delivery progress */}
      {hasDeliveries && (
        <div className="border-t border-zinc-800 pt-4 flex flex-col gap-3">
          <span className="font-mono text-xs tracking-widest uppercase text-green-400/60">
            Deliveries
          </span>
          {contract.terms.deliver!.map((d) => (
            <DeliveryProgress
              key={d.tradeSymbol}
              tradeSymbol={d.tradeSymbol}
              unitsFulfilled={d.unitsFulfilled}
              unitsRequired={d.unitsRequired}
              destinationSymbol={d.destinationSymbol}
            />
          ))}
        </div>
      )}

      {/* Actions */}
      {(onAccept || onFulfill) && (
        <div className="flex items-center justify-end gap-3 border-t border-zinc-800 pt-3">
          {error && <ErrorLine message={error} />}
          {onAccept && (
            <ActionButton
              onClick={onAccept}
              disabled={isPending}
              pending={isPending}
              label="Accept Contract"
              pendingLabel="Accepting…"
            />
          )}
          {onFulfill && status === "ACTIVE" && (
            <ActionButton
              onClick={onFulfill}
              disabled={isPending || !allDelivered}
              pending={isPending}
              label="Fulfill Contract"
              pendingLabel="Fulfilling…"
              variant="fulfill"
            />
          )}
        </div>
      )}
    </div>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline gap-2">
      <span className="font-mono text-xs text-green-400/60 w-24 shrink-0">
        {label}
      </span>
      <span className="font-mono text-sm text-zinc-300">{value}</span>
    </div>
  );
}

// ─── Section wrapper ─────────────────────────────────────────────────────────

function Section({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center gap-2.5">
        <span className="font-mono text-xs tracking-widest uppercase text-green-400">
          {title}
        </span>
        <span className="font-mono text-xs px-2 py-0.5 rounded-full bg-zinc-800 text-zinc-400 border border-zinc-700/50">
          {count}
        </span>
      </div>
      {children}
    </section>
  );
}

function EmptyState({ message }: { message: string }) {
  return (
    <p className="font-mono text-xs text-green-400/60 py-4 px-1">{message}</p>
  );
}

// ─── Negotiate contract section ──────────────────────────────────────────────

/**
 * Shown when the agent has no available or active contracts.
 * Ships that are IN_TRANSIT cannot negotiate — they are excluded from the list.
 */
function NegotiateSection({
  ships,
  isPending,
  error,
  onNegotiate,
}: {
  ships: Ship[];
  isPending: boolean;
  error?: string;
  onNegotiate: (shipSymbol: string) => void;
}) {
  const eligible = ships.filter((s) => s.nav.status !== "IN_TRANSIT");

  return (
    <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <span className="font-mono text-xs tracking-widest uppercase text-green-400">
          Negotiate Contract
        </span>
        <p className="font-mono text-xs text-green-400/60 leading-relaxed">
          No contracts are currently offered. Send a ship to a faction waypoint
          to negotiate one.
        </p>
      </div>

      {eligible.length === 0 ? (
        <p className="font-mono text-xs text-green-400/60">
          All ships are in transit. Wait for a ship to arrive at a waypoint.
        </p>
      ) : (
        <div className="flex items-end gap-3">
          <div className="flex flex-col gap-1.5 flex-1">
            <label
              htmlFor="negotiate-ship"
              className="font-mono text-xs text-green-400/60"
            >
              Ship
            </label>
            <select
              id="negotiate-ship"
              disabled={isPending}
              defaultValue=""
              onChange={(e) => {
                // Controlled via form submit; just store selection on button click
              }}
              className="font-mono text-xs bg-zinc-800 border border-zinc-700 text-zinc-200 rounded px-3 py-2 disabled:opacity-50 focus:outline-none focus:border-zinc-500"
            >
              <option value="" disabled>
                Select a ship…
              </option>
              {eligible.map((s) => (
                <option key={s.symbol} value={s.symbol}>
                  {s.symbol.split("-").slice(1).join("-")} — {s.registration.role} ({s.nav.status.replace("_", " ")})
                </option>
              ))}
            </select>
          </div>
          <button
            disabled={isPending}
            onClick={(e) => {
              const select = (e.currentTarget.parentElement as HTMLElement)
                ?.querySelector("select") as HTMLSelectElement | null;
              if (select?.value) onNegotiate(select.value);
            }}
            className="font-mono text-xs tracking-wider uppercase px-4 py-2 rounded bg-zinc-800 text-zinc-200 border border-zinc-700 hover:bg-zinc-700 transition-all disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
          >
            {isPending ? "Negotiating…" : "Negotiate"}
          </button>
        </div>
      )}

      {error && <ErrorLine message={error} />}
    </div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

export default function ContractsList({
  initialContracts,
  initialMeta,
  ships,
}: {
  initialContracts: Contract[];
  initialMeta: Meta;
  ships: Ship[];
}) {
  const [contracts, setContracts] = useState<Contract[]>(initialContracts);
  const [meta, setMeta] = useState<Meta>(initialMeta);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [negotiatePending, setNegotiatePending] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [isLoadingMore, startLoadMore] = useTransition();
  const router = useRouter();

  // When the server sends fresh data (after router.refresh() + cache bust),
  // sync it into local state and reset all action state.
  useEffect(() => {
    setContracts(initialContracts);
    setMeta(initialMeta);
    setPendingId(null);
    setNegotiatePending(false);
    setErrors({});
  }, [initialContracts, initialMeta]);

  const available = contracts.filter((c) => deriveStatus(c) === "OFFERED");
  const accepted  = contracts.filter((c) => c.accepted);
  const hasMore   = meta.page * meta.limit < meta.total;

  // Show the negotiate section when there's nothing offered AND nothing active+unfulfilled.
  const activeUnfulfilled = accepted.filter((c) => !c.fulfilled);
  const showNegotiate     = available.length === 0 && activeUnfulfilled.length === 0;

  function clearError(id: string) {
    setErrors((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }

  async function handleNegotiate(shipSymbol: string) {
    setErrors((prev) => {
      const next = { ...prev };
      delete next["negotiate"];
      return next;
    });
    setNegotiatePending(true);
    const result = await negotiateContract(shipSymbol);
    if (result.error) {
      setErrors((prev) => ({ ...prev, negotiate: result.error! }));
      setNegotiatePending(false);
    } else {
      router.refresh();
    }
  }

  async function handleAccept(contractId: string) {
    clearError(contractId);
    setPendingId(contractId);
    const result = await acceptContract(contractId);
    if (result.error) {
      setErrors((prev) => ({ ...prev, [contractId]: result.error! }));
      setPendingId(null);
    } else {
      // Cache was busted via updateTag inside the action.
      // router.refresh() re-fetches the RSC tree; the useEffect above
      // will apply the new initialContracts and clear pendingId.
      router.refresh();
    }
  }

  async function handleFulfill(contractId: string) {
    clearError(contractId);
    setPendingId(contractId);
    const result = await fulfillContract(contractId);
    if (result.error) {
      setErrors((prev) => ({ ...prev, [contractId]: result.error! }));
      setPendingId(null);
    } else {
      router.refresh();
    }
  }

  function handleLoadMore() {
    startLoadMore(async () => {
      const result = await loadMoreContracts(meta.page + 1, meta.limit);
      setContracts((prev) => [...prev, ...result.data]);
      setMeta(result.meta);
    });
  }

  return (
    <div className="flex flex-col gap-8">
      {/* ── Available contracts ─────────────────────────────────────── */}
      <Section title="Available" count={available.length}>
        {showNegotiate ? (
          <NegotiateSection
            ships={ships}
            isPending={negotiatePending}
            error={errors["negotiate"]}
            onNegotiate={handleNegotiate}
          />
        ) : available.length === 0 ? (
          <EmptyState message="No contracts offered." />
        ) : (
          <div className="flex flex-col gap-3">
            {available.map((contract) => (
              <ContractCard
                key={contract.id}
                contract={contract}
                status="OFFERED"
                isPending={pendingId === contract.id}
                error={errors[contract.id]}
                onAccept={() => handleAccept(contract.id)}
              />
            ))}
          </div>
        )}
      </Section>

      {/* ── Accepted contracts ──────────────────────────────────────── */}
      <Section title="Accepted" count={accepted.length}>
        {accepted.length === 0 ? (
          <EmptyState message="No active contracts." />
        ) : (
          <div className="flex flex-col gap-3">
            {accepted.map((contract) => (
              <ContractCard
                key={contract.id}
                contract={contract}
                status={deriveStatus(contract)}
                isPending={pendingId === contract.id}
                error={errors[contract.id]}
                onFulfill={() => handleFulfill(contract.id)}
              />
            ))}
          </div>
        )}
      </Section>

      {/* ── Load more ───────────────────────────────────────────────── */}
      {hasMore && (
        <div className="flex items-center justify-center pt-2">
          <button
            onClick={handleLoadMore}
            disabled={isLoadingMore}
            className="font-mono text-xs tracking-wider uppercase px-5 py-2.5 rounded border border-zinc-700 text-zinc-400 hover:text-zinc-200 hover:border-zinc-500 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isLoadingMore
              ? "Loading…"
              : `Load More  ·  ${contracts.length} of ${meta.total}`}
          </button>
        </div>
      )}
    </div>
  );
}
