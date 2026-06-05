import { getMyAgent, getMyAccount } from "@/lib/dal";

function StatCard({
  label,
  value,
}: {
  label: string;
  value: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 rounded-lg bg-zinc-900 border border-zinc-700/50 p-5">
      <span className="font-mono text-xs tracking-widest uppercase text-green-400">
        {label}
      </span>
      <span className="font-mono text-lg font-semibold text-zinc-100 truncate">
        {value}
      </span>
    </div>
  );
}

function AccountField({
  label,
  value,
}: {
  label: string;
  value: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="font-mono text-xs text-green-400/60 uppercase tracking-wider">
        {label}
      </span>
      <span className="font-mono text-sm text-zinc-300 truncate">{value}</span>
    </div>
  );
}

function formatCredits(credits: number): string {
  return credits.toLocaleString("en-US") + " CR";
}

function formatDate(isoString: string): string {
  return new Date(isoString).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export default async function AgentData() {
  const [agent, account] = await Promise.all([getMyAgent(), getMyAccount()]);

  return (
    <div className="flex flex-col gap-6">
      {/* Stat cards */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <StatCard label="Callsign" value={agent.symbol} />
        <StatCard label="Credits" value={formatCredits(agent.credits)} />
        <StatCard label="Headquarters" value={agent.headquarters} />
        <StatCard label="Ships" value={agent.shipCount} />
      </div>

      {/* Faction card */}
      <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <span className="font-mono text-xs tracking-widest uppercase text-green-400">
            Faction
          </span>
          <span className="font-mono text-xs font-semibold tracking-widest uppercase px-2.5 py-1 rounded-full bg-green-400/10 text-green-400 border border-green-400/20">
            {agent.startingFaction}
          </span>
        </div>
        <p className="font-mono text-xs text-green-400 leading-relaxed">
          Starting faction for this agent. Full faction details available via
          the Factions endpoint.
        </p>
      </div>

      {/* Account section */}
      <div className="rounded-lg bg-zinc-900 border border-zinc-700/50 p-5 flex flex-col gap-4">
        <span className="font-mono text-xs tracking-widest uppercase text-green-400">
          Account
        </span>
        <div className="grid grid-cols-2 gap-x-8 gap-y-3 sm:grid-cols-3">
          <AccountField label="Account ID" value={account.id} />
          <AccountField label="Email" value={account.email ?? "—"} />
          <AccountField label="Created" value={formatDate(account.createdAt)} />
        </div>
      </div>
    </div>
  );
}
