"use client";

import { useEffect, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

/**
 * Route-level error boundary for the system browser page.
 *
 * Last-resort fallback — PanelErrorBoundary inside page.tsx catches errors
 * from SystemContent first, preserving the ← Fleet back-nav.
 * This fires only if something throws outside that inner boundary.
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
    console.error("[system error]", error);
  }, [error]);

  function handleReset() {
    startTransition(() => {
      router.refresh();
      reset();
    });
  }

  return (
    <div className="flex flex-col gap-4 rounded-lg bg-zinc-900 border border-red-400/20 p-6">
      <span className="font-mono text-xs tracking-widest uppercase text-red-400">
        System Load Error
      </span>
      <p className="font-mono text-sm text-zinc-300 leading-relaxed">
        {error.message || "Something went wrong. Please try again."}
      </p>
      <div className="flex items-center gap-3">
        <button
          onClick={handleReset}
          disabled={isPending}
          className="font-mono text-xs tracking-wider uppercase px-3 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          {isPending ? "Retrying…" : "Try Again"}
        </button>
        <Link
          href="/?tab=fleet"
          className="font-mono text-xs text-zinc-400 hover:text-zinc-200 tracking-wider uppercase transition-colors"
        >
          ← Fleet
        </Link>
      </div>
    </div>
  );
}
