"use client";

import { useEffect, useMemo, useState } from "react";

function formatRelative(ms: number): string {
  if (ms < 60_000) return "just now";

  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes}m ago`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;

  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export default function RelativeTime({
  timestamp,
}: {
  timestamp: number;
}) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

  const text = useMemo(() => formatRelative(Math.max(0, now - timestamp)), [
    now,
    timestamp,
  ]);

  return (
    <span
      className="font-mono text-xs text-zinc-500"
      title={new Date(timestamp).toLocaleString()}
    >
      {text}
    </span>
  );
}
