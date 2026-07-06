"use client";

import { useState, useTransition } from "react";
import {
  enableShipAutomation,
  disableShipAutomation,
} from "@/lib/actions/automation";

interface Props {
  shipSymbol: string;
  initialEnabled: boolean;
}

export default function ShipAutomationToggle({
  shipSymbol,
  initialEnabled,
}: Props) {
  const [enabled, setEnabled] = useState(initialEnabled);
  const [isPending, startTransition] = useTransition();

  function handleToggle() {
    const next = !enabled;
    setEnabled(next); // optimistic
    startTransition(async () => {
      try {
        if (next) {
          await enableShipAutomation(shipSymbol);
        } else {
          await disableShipAutomation(shipSymbol);
        }
      } catch {
        setEnabled(!next); // revert on error
      }
    });
  }

  return (
    <button
      onClick={handleToggle}
      disabled={isPending}
      title={enabled ? "Disable automation for this ship" : "Enable automation for this ship"}
      className={`font-mono text-xs font-semibold tracking-widest uppercase px-2.5 py-0.5 rounded-full border transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
        enabled
          ? "text-green-400 bg-green-400/10 border-green-400/30 hover:bg-green-400/20"
          : "text-zinc-500 bg-zinc-800 border-zinc-700 hover:bg-zinc-700 hover:text-zinc-300"
      }`}
    >
      {isPending ? "…" : enabled ? "Auto On" : "Auto Off"}
    </button>
  );
}
