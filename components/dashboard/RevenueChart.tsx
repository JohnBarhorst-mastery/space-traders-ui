"use client";

import { useState } from "react";

// ─── Public types (imported by the RSC that feeds us data) ───────────────────

export type BalancePoint = {
  /** Unix timestamp ms */
  t: number;
  /** creditsAfter at that moment */
  v: number;
};

export type HourlyBucket = {
  /** Unix timestamp ms of the bucket start (floored to the hour) */
  hour: number;
  income: number;
  expenses: number;
};

interface Props {
  balancePoints: BalancePoint[];
  hourlyBuckets: HourlyBucket[];
}

// ─── SVG canvas constants ─────────────────────────────────────────────────────

const W = 800;
const H = 210;
const PL = 76; // left padding (y-axis labels)
const PR = 16;
const PT = 14;
const PB = 42; // bottom padding (x-axis labels)
const CW = W - PL - PR; // chart area width
const CH = H - PT - PB; // chart area height

// ─── Utilities ────────────────────────────────────────────────────────────────

/** Linear interpolation from domain [d0,d1] to range [r0,r1]. */
function lin(v: number, d0: number, d1: number, r0: number, r1: number): number {
  if (d0 === d1) return (r0 + r1) / 2;
  return r0 + ((v - d0) / (d1 - d0)) * (r1 - r0);
}

/** Round up to a "nice" number for axis max. */
function niceMax(v: number): number {
  if (v <= 0) return 10;
  const mag = 10 ** Math.floor(Math.log10(v));
  return Math.ceil(v / mag) * mag;
}

/** Short credit label for y-axis. */
function fmtY(v: number): string {
  const a = Math.abs(v);
  if (a >= 1_000_000) return `${(v / 1e6).toFixed(1)}M`;
  if (a >= 1_000) return `${Math.round(v / 1_000)}K`;
  return v.toString();
}

/** Human-readable credit string for tooltips. */
function fmtCR(v: number): string {
  const a = Math.abs(v);
  if (a >= 1_000_000) return `${(v / 1e6).toFixed(2)}M CR`;
  if (a >= 1_000) return `${(v / 1_000).toFixed(1)}K CR`;
  return `${v.toLocaleString("en-US")} CR`;
}

/** Short date+hour for x-axis labels. */
function fmtTime(ms: number): string {
  return new Date(ms).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    hour12: true,
  });
}

/**
 * Pick ~`target` evenly-spaced indices from an array of length `n`,
 * always including 0 and n-1.
 */
function evenIndices(n: number, target = 6): number[] {
  if (n === 0) return [];
  if (n <= target) return Array.from({ length: n }, (_, i) => i);
  const out: number[] = [0];
  const step = (n - 1) / (target - 1);
  for (let i = 1; i < target - 1; i++) out.push(Math.round(i * step));
  out.push(n - 1);
  return [...new Set(out)]; // deduplicate edge cases
}

// ─── Tooltip state ────────────────────────────────────────────────────────────

type Tip = {
  /** % from left of SVG container */
  xPct: number;
  /** % from top of SVG container */
  yPct: number;
  lines: string[];
} | null;

// ─── Shared axis frame ────────────────────────────────────────────────────────

/**
 * Renders y-grid lines, y-labels, and the x/y axis lines.
 * Children (x-labels, chart geometry) are rendered inside the same SVG fragment.
 */
function ChartFrame({
  yMax,
  children,
}: {
  yMax: number;
  children?: React.ReactNode;
}) {
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => yMax * f);

  return (
    <>
      {ticks.map((tick, i) => {
        const y = PT + lin(tick, 0, yMax, CH, 0);
        return (
          <g key={i}>
            <line
              x1={PL}
              y1={y}
              x2={PL + CW}
              y2={y}
              stroke={i === 0 ? "#52525b" : "#3f3f46"}
              strokeWidth={i === 0 ? 0.8 : 0.4}
              strokeDasharray={i > 0 ? "3 3" : undefined}
            />
            <text
              x={PL - 8}
              y={y}
              fill="#71717a"
              fontSize={10}
              fontFamily="monospace"
              textAnchor="end"
              dominantBaseline="middle"
            >
              {fmtY(tick)}
            </text>
          </g>
        );
      })}

      {/* Bottom axis line */}
      <line
        x1={PL}
        y1={PT + CH}
        x2={PL + CW}
        y2={PT + CH}
        stroke="#52525b"
        strokeWidth={0.8}
      />
      {/* Left axis line */}
      <line
        x1={PL}
        y1={PT}
        x2={PL}
        y2={PT + CH}
        stroke="#52525b"
        strokeWidth={0.8}
      />

      {children}
    </>
  );
}

function EmptyChart() {
  return (
    <text
      x={W / 2}
      y={H / 2}
      fill="#52525b"
      fontSize={12}
      fontFamily="monospace"
      textAnchor="middle"
    >
      No data for this reset yet.
    </text>
  );
}

// ─── Balance chart ────────────────────────────────────────────────────────────

function BalanceChart({
  points,
  setTip,
}: {
  points: BalancePoint[];
  setTip: (t: Tip) => void;
}) {
  if (points.length === 0) return <EmptyChart />;

  const tMin = points[0].t;
  const tMax = points[points.length - 1].t;
  const vMax = niceMax(Math.max(...points.map((p) => p.v)));

  const cx = (t: number) => PL + lin(t, tMin, tMax, 0, CW);
  const cy = (v: number) => PT + lin(v, 0, vMax, CH, 0);

  const pathD = points
    .map((p, i) => `${i === 0 ? "M" : "L"} ${cx(p.t)} ${cy(p.v)}`)
    .join(" ");

  const areaD = `M ${cx(tMin)} ${PT + CH} ${pathD.slice(1)} L ${cx(tMax)} ${PT + CH} Z`;

  const labelIdxs = evenIndices(points.length);

  function onMove(e: React.MouseEvent<SVGRectElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratioX = (e.clientX - rect.left) / rect.width;
    const tHover = tMin + ratioX * (tMax - tMin);
    let best = points[0];
    let bestDist = Math.abs(points[0].t - tHover);
    for (const p of points) {
      const d = Math.abs(p.t - tHover);
      if (d < bestDist) {
        best = p;
        bestDist = d;
      }
    }
    setTip({
      xPct: (cx(best.t) / W) * 100,
      yPct: (cy(best.v) / H) * 100,
      lines: [fmtTime(best.t), `Balance: ${fmtCR(best.v)}`],
    });
  }

  return (
    <>
      <defs>
        <linearGradient id="balGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#22c55e" stopOpacity={0.35} />
          <stop offset="100%" stopColor="#22c55e" stopOpacity={0} />
        </linearGradient>
        <clipPath id="balClip">
          <rect x={PL} y={PT} width={CW} height={CH} />
        </clipPath>
      </defs>

      <ChartFrame yMax={vMax}>
        {/* X labels */}
        {labelIdxs.map((idx, pos) => {
          const p = points[idx];
          const anchor =
            pos === 0
              ? "start"
              : pos === labelIdxs.length - 1
                ? "end"
                : "middle";
          return (
            <text
              key={idx}
              x={cx(p.t)}
              y={PT + CH + 18}
              fill="#71717a"
              fontSize={9}
              fontFamily="monospace"
              textAnchor={anchor}
            >
              {fmtTime(p.t)}
            </text>
          );
        })}

        {/* Area fill */}
        <path d={areaD} fill="url(#balGrad)" clipPath="url(#balClip)" />

        {/* Balance line */}
        <path
          d={pathD}
          fill="none"
          stroke="#22c55e"
          strokeWidth={1.5}
          strokeLinejoin="round"
          clipPath="url(#balClip)"
        />

        {/* Invisible hover overlay */}
        <rect
          x={PL}
          y={PT}
          width={CW}
          height={CH}
          fill="transparent"
          onMouseMove={onMove}
          onMouseLeave={() => setTip(null)}
        />
      </ChartFrame>
    </>
  );
}

// ─── Hourly grouped-bar chart ─────────────────────────────────────────────────

function HourlyChart({
  buckets,
  setTip,
}: {
  buckets: HourlyBucket[];
  setTip: (t: Tip) => void;
}) {
  if (buckets.length === 0) return <EmptyChart />;

  const maxVal = niceMax(
    Math.max(...buckets.map((b) => Math.max(b.income, b.expenses)))
  );

  const n = buckets.length;
  const groupW = CW / n;
  // Keep bars visible even with many buckets; two bars + gap per group
  const barW = Math.max(2, Math.min(14, groupW * 0.36));
  const halfGap = barW * 0.15;

  const cy = (v: number) => PT + lin(v, 0, maxVal, CH, 0);
  const bh = (v: number) => CH - lin(v, 0, maxVal, CH, 0);

  const labelIdxs = evenIndices(n);

  return (
    <>
      <defs>
        <clipPath id="hourClip">
          <rect x={PL} y={PT} width={CW} height={CH} />
        </clipPath>
      </defs>

      <ChartFrame yMax={maxVal}>
        {/* X labels */}
        {labelIdxs.map((idx, pos) => {
          const gCx = PL + (idx + 0.5) * groupW;
          const anchor =
            pos === 0
              ? "start"
              : pos === labelIdxs.length - 1
                ? "end"
                : "middle";
          return (
            <text
              key={idx}
              x={gCx}
              y={PT + CH + 18}
              fill="#71717a"
              fontSize={9}
              fontFamily="monospace"
              textAnchor={anchor}
            >
              {fmtTime(buckets[idx].hour)}
            </text>
          );
        })}

        {/* Bars */}
        <g clipPath="url(#hourClip)">
          {buckets.map((b, i) => {
            const gCx = PL + (i + 0.5) * groupW;
            const incX = gCx - halfGap - barW;
            const expX = gCx + halfGap;

            const tip: Tip = {
              xPct: (gCx / W) * 100,
              yPct: 10,
              lines: [
                fmtTime(b.hour),
                `Income:   ${fmtCR(b.income)}`,
                `Expenses: ${fmtCR(b.expenses)}`,
              ],
            };

            return (
              <g
                key={i}
                onMouseEnter={() => setTip(tip)}
                onMouseLeave={() => setTip(null)}
              >
                {/* Income bar (green) */}
                {b.income > 0 && (
                  <rect
                    x={incX}
                    y={cy(b.income)}
                    width={barW}
                    height={bh(b.income)}
                    fill="#22c55e"
                    opacity={0.8}
                    rx={1}
                  />
                )}
                {/* Expenses bar (red) */}
                {b.expenses > 0 && (
                  <rect
                    x={expX}
                    y={cy(b.expenses)}
                    width={barW}
                    height={bh(b.expenses)}
                    fill="#ef4444"
                    opacity={0.8}
                    rx={1}
                  />
                )}
                {/* Transparent hover target spanning the full group */}
                <rect
                  x={PL + i * groupW}
                  y={PT}
                  width={groupW}
                  height={CH}
                  fill="transparent"
                />
              </g>
            );
          })}
        </g>

        {/* Legend */}
        <g transform={`translate(${PL + 8}, ${PT + 8})`}>
          <rect width={8} height={8} fill="#22c55e" rx={1} opacity={0.8} />
          <text
            x={12}
            y={7}
            fill="#a1a1aa"
            fontSize={9}
            fontFamily="monospace"
            dominantBaseline="middle"
          >
            Income
          </text>
          <rect x={62} width={8} height={8} fill="#ef4444" rx={1} opacity={0.8} />
          <text
            x={74}
            y={7}
            fill="#a1a1aa"
            fontSize={9}
            fontFamily="monospace"
            dominantBaseline="middle"
          >
            Expenses
          </text>
        </g>
      </ChartFrame>
    </>
  );
}

// ─── Cumulative income vs expenses chart ──────────────────────────────────────

function VersusChart({
  buckets,
  setTip,
}: {
  buckets: HourlyBucket[];
  setTip: (t: Tip) => void;
}) {
  if (buckets.length === 0) return <EmptyChart />;

  // Build cumulative series
  let cumInc = 0;
  let cumExp = 0;
  const series = buckets.map((b) => {
    cumInc += b.income;
    cumExp += b.expenses;
    return { hour: b.hour, income: cumInc, expenses: cumExp };
  });

  const last = series[series.length - 1];
  const maxVal = niceMax(Math.max(last.income, last.expenses));
  const n = series.length;

  const cx = (i: number) => PL + lin(i, 0, n - 1, 0, CW);
  const cy = (v: number) => PT + lin(v, 0, maxVal, CH, 0);

  const incPath = series
    .map((p, i) => `${i === 0 ? "M" : "L"} ${cx(i)} ${cy(p.income)}`)
    .join(" ");
  const expPath = series
    .map((p, i) => `${i === 0 ? "M" : "L"} ${cx(i)} ${cy(p.expenses)}`)
    .join(" ");

  const labelIdxs = evenIndices(n);

  function onMove(e: React.MouseEvent<SVGRectElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratioX = (e.clientX - rect.left) / rect.width;
    const idx = Math.max(0, Math.min(n - 1, Math.round(ratioX * (n - 1))));
    const p = series[idx];
    setTip({
      xPct: (cx(idx) / W) * 100,
      yPct: 10,
      lines: [
        fmtTime(p.hour),
        `Income:   ${fmtCR(p.income)}`,
        `Expenses: ${fmtCR(p.expenses)}`,
        `Net:      ${fmtCR(p.income - p.expenses)}`,
      ],
    });
  }

  return (
    <>
      <defs>
        <clipPath id="vsClip">
          <rect x={PL} y={PT} width={CW} height={CH} />
        </clipPath>
      </defs>

      <ChartFrame yMax={maxVal}>
        {/* X labels */}
        {labelIdxs.map((idx, pos) => {
          const anchor =
            pos === 0
              ? "start"
              : pos === labelIdxs.length - 1
                ? "end"
                : "middle";
          return (
            <text
              key={idx}
              x={cx(idx)}
              y={PT + CH + 18}
              fill="#71717a"
              fontSize={9}
              fontFamily="monospace"
              textAnchor={anchor}
            >
              {fmtTime(series[idx].hour)}
            </text>
          );
        })}

        {/* Cumulative income line (green) */}
        <path
          d={incPath}
          fill="none"
          stroke="#22c55e"
          strokeWidth={1.5}
          strokeLinejoin="round"
          clipPath="url(#vsClip)"
        />

        {/* Cumulative expenses line (red) */}
        <path
          d={expPath}
          fill="none"
          stroke="#ef4444"
          strokeWidth={1.5}
          strokeLinejoin="round"
          clipPath="url(#vsClip)"
        />

        {/* Legend */}
        <g transform={`translate(${PL + 8}, ${PT + 8})`}>
          <line x1={0} y1={4} x2={16} y2={4} stroke="#22c55e" strokeWidth={1.5} />
          <text
            x={20}
            y={7}
            fill="#a1a1aa"
            fontSize={9}
            fontFamily="monospace"
            dominantBaseline="middle"
          >
            Cumulative Income
          </text>
          <line x1={130} y1={4} x2={146} y2={4} stroke="#ef4444" strokeWidth={1.5} />
          <text
            x={150}
            y={7}
            fill="#a1a1aa"
            fontSize={9}
            fontFamily="monospace"
            dominantBaseline="middle"
          >
            Cumulative Expenses
          </text>
        </g>

        {/* Invisible hover overlay */}
        <rect
          x={PL}
          y={PT}
          width={CW}
          height={CH}
          fill="transparent"
          onMouseMove={onMove}
          onMouseLeave={() => setTip(null)}
        />
      </ChartFrame>
    </>
  );
}

// ─── Main export ──────────────────────────────────────────────────────────────

type TabId = "balance" | "hourly" | "versus";

const TABS: { id: TabId; label: string }[] = [
  { id: "balance", label: "Balance" },
  { id: "hourly", label: "Hourly Rate" },
  { id: "versus", label: "Income vs Expenses" },
];

export default function RevenueChart({ balancePoints, hourlyBuckets }: Props) {
  const [tab, setTab] = useState<TabId>("balance");
  const [tip, setTip] = useState<Tip>(null);

  return (
    <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-4 flex flex-col gap-3">
      {/* Header + tab switcher */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <span className="font-mono text-xs tracking-widest uppercase text-green-400">
          Income Over Time
        </span>
        <div className="flex gap-1">
          {TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => { setTab(t.id); setTip(null); }}
              className={`font-mono text-[11px] px-2.5 py-1 rounded border transition-colors cursor-pointer ${
                tab === t.id
                  ? "bg-zinc-800 border-zinc-600 text-zinc-100"
                  : "bg-transparent border-zinc-800 text-zinc-500 hover:text-zinc-300 hover:border-zinc-700"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Chart area */}
      <div className="relative">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="w-full h-auto"
          style={{ display: "block" }}
        >
          {tab === "balance" && (
            <BalanceChart points={balancePoints} setTip={setTip} />
          )}
          {tab === "hourly" && (
            <HourlyChart buckets={hourlyBuckets} setTip={setTip} />
          )}
          {tab === "versus" && (
            <VersusChart buckets={hourlyBuckets} setTip={setTip} />
          )}
        </svg>

        {/* Floating tooltip */}
        {tip !== null && (
          <div
            className="pointer-events-none absolute z-10 rounded border border-zinc-700 bg-zinc-950/95 px-2.5 py-1.5 shadow-lg"
            style={{
              left: `calc(${tip.xPct}% + 10px)`,
              top: `${tip.yPct}%`,
              transform: tip.xPct > 72 ? "translateX(calc(-100% - 20px))" : undefined,
            }}
          >
            {tip.lines.map((line, i) => (
              <p
                key={i}
                className={`font-mono text-[11px] whitespace-nowrap ${
                  i === 0 ? "text-zinc-400 mb-0.5" : "text-zinc-100"
                }`}
              >
                {line}
              </p>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
