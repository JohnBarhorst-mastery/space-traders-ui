"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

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

/**
 * Displays a live countdown until the ship arrives at its destination.
 * Calls router.refresh() when the arrival time is reached so the server
 * tree re-fetches the updated nav status.
 */
export default function ETABanner({
  arrival,
  destination,
  origin,
}: {
  arrival: string;
  destination: string;
  origin: string;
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
        // Small delay so the server cache has a moment to reflect the new state.
        setTimeout(() => router.refresh(), 500);
      }
    };

    tick(); // run immediately
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [arrivalMs, router]);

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
