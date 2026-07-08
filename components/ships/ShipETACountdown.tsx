"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Format a millisecond duration as `H:MM:SS` (or `M:SS` when under an hour).
 * Returns `"0:00"` for non-positive values.
 */
export function formatCountdown(ms: number): string {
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

export type ShipETAVariant = "banner" | "compact" | "inline";

interface ShipETACountdownProps {
  arrival: string;
  origin: string;
  destination: string;
  variant?: ShipETAVariant;
  /**
   * Fires once when the countdown first reaches zero. Useful for callers that
   * want to trigger a data refresh (e.g. `router.refresh()`); pollers that
   * already refresh the underlying data on their own can omit this.
   */
  onComplete?: () => void;
}

/**
 * Live-ticking countdown for an in-transit ship. Ticks every second and calls
 * `onComplete` exactly once when the arrival timestamp is reached.
 *
 * Three visual variants are supported:
 *   - `banner`   Full-width yellow banner (used on the ship detail page)
 *   - `compact`  One-line badge with a subtle yellow chrome
 *   - `inline`   Bare text line, `ORIG → DEST · H:MM:SS`, safe to slot into
 *                arbitrary layouts (used on Fleet tab ship cards)
 */
export default function ShipETACountdown({
  arrival,
  origin,
  destination,
  variant = "compact",
  onComplete,
}: ShipETACountdownProps) {
  const arrivalMs = new Date(arrival).getTime();
  const [remaining, setRemaining] = useState(() =>
    Math.max(0, arrivalMs - Date.now())
  );
  const completedRef = useRef(false);

  useEffect(() => {
    completedRef.current = false;

    const tick = () => {
      const rem = Math.max(0, arrivalMs - Date.now());
      setRemaining(rem);

      if (rem === 0 && !completedRef.current) {
        completedRef.current = true;
        if (onComplete) {
          // Small delay so any upstream data source has a moment to reflect
          // the new state before we ask for a refresh.
          setTimeout(onComplete, 500);
        }
      }
    };

    tick(); // run immediately
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [arrivalMs, onComplete]);

  if (variant === "banner") {
    return (
      <div className="rounded-lg bg-yellow-400/5 border border-yellow-400/20 px-5 py-4 flex items-center justify-between gap-4">
        <div className="flex flex-col gap-1">
          <span className="font-mono text-xs tracking-widest uppercase text-yellow-400/70">
            In Transit
          </span>
          <span className="font-mono text-sm text-zinc-200">
            {origin} → {destination}
          </span>
        </div>
        <div className="flex flex-col items-end gap-1 shrink-0">
          <span className="font-mono text-xs text-yellow-400/60 tracking-wider uppercase">
            ETA
          </span>
          {remaining > 0 ? (
            <span className="font-mono text-xl font-semibold text-yellow-400 tabular-nums">
              {formatCountdown(remaining)}
            </span>
          ) : (
            <span className="font-mono text-sm text-yellow-400 animate-pulse">
              Arriving…
            </span>
          )}
        </div>
      </div>
    );
  }

  if (variant === "compact") {
    return (
      <div className="flex items-center justify-between gap-2 rounded bg-yellow-400/5 border border-yellow-400/20 px-3 py-2">
        <span className="font-mono text-xs text-zinc-400 truncate">
          {origin} → {destination}
        </span>
        <span className="font-mono text-sm font-semibold text-yellow-400 tabular-nums shrink-0">
          {remaining > 0 ? (
            formatCountdown(remaining)
          ) : (
            <span className="animate-pulse text-xs">Arriving…</span>
          )}
        </span>
      </div>
    );
  }

  // inline
  return (
    <span className="font-mono text-[11px] text-zinc-400 truncate">
      {origin} → {destination} ·{" "}
      <span className="text-yellow-400 tabular-nums">
        {remaining > 0 ? (
          formatCountdown(remaining)
        ) : (
          <span className="animate-pulse">Arriving…</span>
        )}
      </span>
    </span>
  );
}
