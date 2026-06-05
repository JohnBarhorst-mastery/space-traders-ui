"use client";

import { useEffect, useTransition } from "react";
import { useRouter } from "next/navigation";

/**
 * Top-level error boundary for the dashboard route.
 *
 * Last-resort fallback — PanelErrorBoundary catches panel errors first.
 * This fires only if something throws outside a panel boundary (e.g.
 * DashboardContent itself failing before any panel renders).
 *
 * Uses startTransition so isPending stays true while router.refresh()
 * completes its server round-trip, giving the button a loading state.
 */
export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  useEffect(() => {
    console.error("[dashboard error]", error);
  }, [error]);

  function handleReset() {
    startTransition(() => {
      router.refresh();
      reset();
    });
  }

  return (
    <div className="flex-1 flex items-center justify-center px-6">
      <div className="rounded-lg bg-zinc-900 border border-red-400/20 p-8 flex flex-col gap-4 max-w-md w-full">
        <span className="font-mono text-xs tracking-widest uppercase text-red-400">
          Error
        </span>
        <p className="font-mono text-sm text-zinc-300 leading-relaxed">
          {error.message || "Something went wrong. Please try again."}
        </p>
        <div className="flex items-center gap-3 pt-1">
          <button
            onClick={handleReset}
            disabled={isPending}
            className="font-mono text-xs tracking-wider uppercase px-4 py-2 rounded bg-zinc-800 border border-zinc-700 text-zinc-200 hover:bg-zinc-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            {isPending ? "Retrying…" : "Try Again"}
          </button>
        </div>
      </div>
    </div>
  );
}
