"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

export default function ShipyardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  return (
    <main className="flex-1 px-6 py-8 max-w-5xl w-full mx-auto flex flex-col gap-6">
        <div className="rounded-lg bg-zinc-900 border border-red-500/30 p-6 flex flex-col gap-4">
          <span className="font-mono text-xs tracking-widest uppercase text-red-400">
            Error
          </span>
          <p className="font-mono text-sm text-zinc-300">
            {error.message || "Failed to load shipyard data."}
          </p>
          <div className="flex gap-3">
            <button
              onClick={() =>
                startTransition(() => {
                  router.refresh();
                  reset();
                })
              }
              disabled={isPending}
              className="font-mono text-xs tracking-wider uppercase px-4 py-2 rounded bg-zinc-800 text-zinc-200 border border-zinc-700 hover:bg-zinc-700 disabled:opacity-50 disabled:cursor-not-allowed transition-all"
            >
              {isPending ? "Retrying…" : "Try Again"}
            </button>
            <Link
              href="/shipyards"
              className="font-mono text-xs tracking-wider uppercase px-4 py-2 rounded bg-zinc-800 text-zinc-400 border border-zinc-700 hover:bg-zinc-700 transition-all"
            >
              ← Shipyards
            </Link>
          </div>
        </div>
    </main>
  );
}
