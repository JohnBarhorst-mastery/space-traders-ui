import { getServerResetDate } from "@/lib/api/queries/server-status";
import { getAllCreditEvents } from "@/lib/db/fleet";
import RevenueChart, {
  type BalancePoint,
  type HourlyBucket,
} from "./RevenueChart";

type CreditEvent = ReturnType<typeof getAllCreditEvents>[number];

function formatCredits(value: number): string {
  const sign = value < 0 ? "-" : "";
  return `${sign}${Math.abs(value).toLocaleString("en-US")} CR`;
}

function formatAgo(timestampMs: number): string {
  const diff = Date.now() - timestampMs;
  if (diff < 60_000) return `${Math.max(0, Math.floor(diff / 1000))}s ago`;
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  return `${Math.floor(diff / 3_600_000)}h ago`;
}

function formatDateTime(date: Date): string {
  return date.toLocaleString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function eventLabel(eventType: string): string {
  switch (eventType) {
    case "SELL":
      return "Sale";
    case "PURCHASE":
      return "Purchase";
    case "REFUEL":
      return "Refuel";
    case "REPAIR":
      return "Repair";
    case "MINE":
      return "Mine";
    case "SIPHON":
      return "Siphon";
    case "CONTRACT":
      return "Contract";
    default:
      return eventType;
  }
}

function StatCard({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-4 flex flex-col gap-2">
      <span className="font-mono text-xs tracking-widest uppercase text-green-400">
        {label}
      </span>
      <span className="font-mono text-2xl font-semibold text-zinc-100">{value}</span>
      {hint && <span className="font-mono text-xs text-zinc-500">{hint}</span>}
    </div>
  );
}

function ShipRates({ events }: { events: CreditEvent[] }) {
  if (events.length === 0) {
    return (
      <p className="font-mono text-xs text-zinc-500">
        No credit events recorded this reset yet.
      </p>
    );
  }

  const INCOME_EVENT_TYPES = new Set(["SELL", "MINE", "SIPHON", "CONTRACT"]);

  const now = Date.now();
  const byShip = new Map<string, { sum: number; firstAt: number; lastAt: number }>();

  for (const ev of events) {
    if (!INCOME_EVENT_TYPES.has(ev.eventType)) continue;
    const current = byShip.get(ev.shipSymbol);
    if (!current) {
      byShip.set(ev.shipSymbol, {
        sum: ev.creditDelta,
        firstAt: ev.recordedAt,
        lastAt: ev.recordedAt,
      });
      continue;
    }
    current.sum += ev.creditDelta;
    current.firstAt = Math.min(current.firstAt, ev.recordedAt);
    current.lastAt = Math.max(current.lastAt, ev.recordedAt);
  }

  const rows = Array.from(byShip.entries())
    .map(([shipSymbol, agg]) => {
      const spanMs = Math.max(60_000, now - agg.firstAt);
      const perHour = (agg.sum / spanMs) * 3_600_000;
      return {
        shipSymbol,
        total: agg.sum,
        perHour,
        lastAt: agg.lastAt,
      };
    })
    .sort((a, b) => b.perHour - a.perHour);

  return (
    <div className="flex flex-col gap-2">
      {rows.map((row) => (
        <div
          key={row.shipSymbol}
          className="rounded bg-zinc-900/60 border border-zinc-800 px-3 py-2 flex items-center justify-between gap-3"
        >
          <div className="min-w-0">
            <p className="font-mono text-xs text-zinc-200 truncate">{row.shipSymbol}</p>
            <p className="font-mono text-[11px] text-zinc-500">last event {formatAgo(row.lastAt)}</p>
          </div>
          <div className="text-right">
            <p
              className={`font-mono text-xs ${
                row.perHour >= 0 ? "text-green-400" : "text-red-400"
              }`}
            >
              {formatCredits(Math.round(row.perHour))}/h
            </p>
            <p className="font-mono text-[11px] text-zinc-500">
              total {formatCredits(row.total)}
            </p>
          </div>
        </div>
      ))}
    </div>
  );
}

function RecentEvents({ events }: { events: CreditEvent[] }) {
  if (events.length === 0) {
    return (
      <p className="font-mono text-xs text-zinc-500">No events recorded yet.</p>
    );
  }

  const recent = events.slice(0, 50);

  return (
    <div className="overflow-x-auto rounded-lg border border-zinc-800">
      <table className="w-full border-collapse">
        <thead className="bg-zinc-900/70">
          <tr className="font-mono text-[11px] tracking-wider uppercase text-zinc-400">
            <th className="text-left px-3 py-2">When</th>
            <th className="text-left px-3 py-2">Ship</th>
            <th className="text-left px-3 py-2">Type</th>
            <th className="text-left px-3 py-2">Trade Good</th>
            <th className="text-left px-3 py-2">Location</th>
            <th className="text-right px-3 py-2">Units</th>
            <th className="text-right px-3 py-2">Delta</th>
            <th className="text-right px-3 py-2">Credits After</th>
          </tr>
        </thead>
        <tbody>
          {recent.map((ev) => (
            <tr key={ev.id} className="border-t border-zinc-800/80">
              <td className="px-3 py-2 font-mono text-xs text-zinc-400">{formatAgo(ev.recordedAt)}</td>
              <td className="px-3 py-2 font-mono text-xs text-zinc-200">{ev.shipSymbol}</td>
              <td className="px-3 py-2 font-mono text-xs text-zinc-300">{eventLabel(ev.eventType)}</td>
              <td className="px-3 py-2 font-mono text-xs text-zinc-300">{ev.tradeSymbol ?? "-"}</td>
              <td className="px-3 py-2 font-mono text-xs text-zinc-300">{ev.waypointSymbol ?? "-"}</td>
              <td className="px-3 py-2 font-mono text-xs text-zinc-300 text-right">
                {ev.units?.toLocaleString("en-US") ?? "-"}
              </td>
              <td
                className={`px-3 py-2 font-mono text-xs text-right ${
                  ev.creditDelta >= 0 ? "text-green-400" : "text-red-400"
                }`}
              >
                {formatCredits(ev.creditDelta)}
              </td>
              <td className="px-3 py-2 font-mono text-xs text-zinc-300 text-right">
                {ev.creditsAfter.toLocaleString("en-US")}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default async function RevenueData() {
  const { resetDate, resetNext } = await getServerResetDate();
  const events = getAllCreditEvents(resetDate.toISOString());

  const totalDelta = events.reduce((sum, ev) => sum + ev.creditDelta, 0);

  const elapsedMs = Math.max(60_000, Date.now() - resetDate.getTime());
  const creditsPerHour = (totalDelta / elapsedMs) * 3_600_000;

  const income = events
    .filter((ev) => ev.creditDelta > 0)
    .reduce((sum, ev) => sum + ev.creditDelta, 0);
  const expenses = events
    .filter((ev) => ev.creditDelta < 0)
    .reduce((sum, ev) => sum + Math.abs(ev.creditDelta), 0);

  // ── Chart data ──────────────────────────────────────────────────────────────

  // Balance over time: events come newest-first, so reverse to chronological.
  // Downsample to ≤500 points to keep serialized props small.
  const chronological = [...events].reverse();
  const stride = Math.max(1, Math.floor(chronological.length / 500));
  const balancePoints: BalancePoint[] = chronological
    .filter((_, i) => i % stride === 0 || i === chronological.length - 1)
    .map((ev) => ({ t: ev.recordedAt, v: ev.creditsAfter }));

  // Hourly buckets: floor each event's timestamp to the hour, accumulate.
  const bucketMap = new Map<number, { income: number; expenses: number }>();
  for (const ev of events) {
    const hour = Math.floor(ev.recordedAt / 3_600_000) * 3_600_000;
    const b = bucketMap.get(hour) ?? { income: 0, expenses: 0 };
    if (ev.creditDelta > 0) b.income += ev.creditDelta;
    else b.expenses += Math.abs(ev.creditDelta);
    bucketMap.set(hour, b);
  }
  const hourlyBuckets: HourlyBucket[] = Array.from(bucketMap.entries())
    .sort(([a], [b]) => a - b)
    .map(([hour, { income, expenses }]) => ({ hour, income, expenses }));

  // ── Render ───────────────────────────────────────────────────────────────────

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center gap-3">
        <span className="font-mono text-xs tracking-widest uppercase text-green-400">
          Revenue
        </span>
        <span className="font-mono text-xs px-2 py-0.5 rounded-full bg-zinc-800 text-zinc-400 border border-zinc-700/50">
          Cycle Start {formatDateTime(resetDate)}
        </span>
        <span className="font-mono text-xs px-2 py-0.5 rounded-full bg-zinc-800 text-zinc-400 border border-zinc-700/50">
          Next Reset {formatDateTime(resetNext)}
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <StatCard
          label="Net Credits"
          value={formatCredits(totalDelta)}
          hint="All recorded credit events this reset"
        />
        <StatCard
          label="Credits / Hour"
          value={`${formatCredits(Math.round(creditsPerHour))}/h`}
          hint="Net rate since reset"
        />
        <StatCard label="Income" value={formatCredits(income)} />
        <StatCard label="Expenses" value={formatCredits(-expenses)} />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-4 flex flex-col gap-3">
          <span className="font-mono text-xs tracking-widest uppercase text-green-400">
            Per-Ship Rate
          </span>
          <ShipRates events={events} />
        </div>

        <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-4 flex flex-col gap-3">
          <span className="font-mono text-xs tracking-widest uppercase text-green-400">
            Current Balance
          </span>
          <p className="font-mono text-3xl text-zinc-100 leading-none">
            {events[0] != null
              ? events[0].creditsAfter.toLocaleString("en-US") + " CR"
              : "—"}
          </p>
          <p className="font-mono text-xs text-zinc-500">
            As of last recorded event
          </p>

          <div className="border-t border-zinc-700/50 pt-3 mt-1 flex flex-col gap-1">
            <span className="font-mono text-xs tracking-widest uppercase text-green-400">
              Event Count
            </span>
            <p className="font-mono text-3xl text-zinc-100 leading-none">
              {events.length.toLocaleString("en-US")}
            </p>
            <p className="font-mono text-xs text-zinc-500">
              From `credit_events` during this reset
            </p>
          </div>
        </div>
      </div>

      <RevenueChart balancePoints={balancePoints} hourlyBuckets={hourlyBuckets} />

      <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-4 flex flex-col gap-3">
        <span className="font-mono text-xs tracking-widest uppercase text-green-400">
          Recent Events
        </span>
        <RecentEvents events={events} />
      </div>
    </div>
  );
}
