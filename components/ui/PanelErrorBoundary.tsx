"use client";

import React, { useRef, useTransition } from "react";
import { useRouter } from "next/navigation";

// ─── Inner class boundary ─────────────────────────────────────────────────────
// Class components are required for error boundaries in React.
// This inner component handles only error-catching logic; all hook-based work
// (router refresh, transition pending state) lives in the functional wrapper below.

interface BaseProps {
  children: React.ReactNode;
  label?: string;
  /** True while the router refresh + remount transition is in flight. */
  isPending: boolean;
  /** Called when the user clicks "Try Again". Provided by the functional wrapper. */
  onReset: () => void;
}

interface State {
  hasError: boolean;
  message: string;
}

class PanelErrorBoundaryBase extends React.Component<BaseProps, State> {
  constructor(props: BaseProps) {
    super(props);
    this.state = { hasError: false, message: "" };
  }

  static getDerivedStateFromError(error: unknown): State {
    const message =
      error instanceof Error
        ? error.message
        : "Something went wrong. Please try again.";
    return { hasError: true, message };
  }

  /** Called by the functional wrapper inside startTransition to remount children. */
  reset() {
    this.setState({ hasError: false, message: "" });
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const { isPending, onReset, label } = this.props;

    return (
      <div className="rounded-lg bg-zinc-900 border border-red-400/20 p-5 flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <span className="font-mono text-xs tracking-widest uppercase text-red-400">
            {label ? `${label} — Error` : "Error"}
          </span>
          <button
            onClick={onReset}
            disabled={isPending}
            className="font-mono text-xs tracking-wider uppercase px-3 py-1.5 rounded bg-zinc-800 border border-zinc-700 text-zinc-200 hover:bg-zinc-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            {isPending ? "Retrying…" : "Try Again"}
          </button>
        </div>
        <p className="font-mono text-xs text-red-400/80 leading-relaxed">
          {this.state.message}
        </p>
      </div>
    );
  }
}

// ─── Public functional wrapper ────────────────────────────────────────────────
// Uses hooks (useRouter, useTransition, useRef) and passes everything the inner
// class needs. Public API is unchanged: just `label` + `children`.

interface Props {
  children: React.ReactNode;
  label?: string;
}

export default function PanelErrorBoundary({ label, children }: Props) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const ref = useRef<PanelErrorBoundaryBase>(null);

  function handleReset() {
    startTransition(() => {
      // Invalidate the Next.js RSC/route cache so the retry fetches fresh data.
      // router.refresh() inside startTransition keeps isPending=true until the
      // server responds, giving us a natural loading indicator for free.
      router.refresh();
      // Remount the child tree. Because this setState is inside the same
      // startTransition, React defers it until the transition commits — i.e.
      // after the router refresh completes and fresh data is available.
      ref.current?.reset();
    });
  }

  return (
    <PanelErrorBoundaryBase
      ref={ref}
      label={label}
      isPending={isPending}
      onReset={handleReset}
    >
      {children}
    </PanelErrorBoundaryBase>
  );
}
