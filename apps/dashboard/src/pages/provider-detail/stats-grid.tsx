import { Activity, Clock3, Cpu, KeyRound } from 'lucide-react';
import { DetailStat } from './primitives';

export function StatsGrid({
  connectionState,
  activeConnectionCount,
  connectionsCount,
  connectionAdded,
  allModelsCount,
  connectionPingMs,
  connectionHealthy,
  providerLatency,
  connectionVerified,
}: {
  connectionState: 'loading' | 'ready' | 'failed';
  activeConnectionCount: number;
  connectionsCount: number;
  connectionAdded: boolean;
  allModelsCount: number;
  connectionPingMs: number | undefined;
  connectionHealthy: boolean;
  providerLatency: string;
  connectionVerified: 'credential' | 'inference' | undefined;
}) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
      <DetailStat
        label="Accounts"
        value={
          connectionState !== 'ready'
            ? '—'
            : // The count, not a hard-coded 1. A provider may hold several accounts since the
              // `addAccount` sign-in, and this card said "1 active" while the accounts panel below
              // listed three — the same page disagreeing with itself.
              //
              // And "active" means active: once an account can be switched off, counting every row as
              // active made a paused account indistinguishable from a working one in the first number
              // a reader sees. Disabled accounts are named separately rather than folded in.
              activeConnectionCount === 0
              ? `0 active · ${connectionsCount} disabled`
              : activeConnectionCount === connectionsCount
                ? `${activeConnectionCount} active`
                : `${activeConnectionCount} active · ${connectionsCount - activeConnectionCount} disabled`
        }
        icon={KeyRound}
        tone={connectionAdded && connectionState === 'ready' ? 'green' : 'muted'}
      />
      <DetailStat label="Models" value={allModelsCount > 0 ? String(allModelsCount) : '—'} icon={Cpu} tone="blue" />
      <DetailStat
        label="Latency"
        value={
          connectionPingMs === undefined
            ? connectionHealthy
              ? 'Checked just now'
              : providerLatency
            : `${connectionPingMs} ms`
        }
        icon={Clock3}
        tone="gold"
      />
      {/*
          "Route health" claimed a question about traffic and answered it with a credential poll.
          The label now follows what was actually established, exactly as the providers card does —
          same fact, same wording, two places.
        */}
      <DetailStat
        label={connectionVerified === 'inference' ? 'Route health' : 'Credential check'}
        value={
          connectionVerified === undefined
            ? connectionAdded
              ? 'Not read yet'
              : '—'
            : connectionHealthy
              ? '100%'
              : 'Failed'
        }
        icon={Activity}
        tone={connectionVerified === undefined ? 'muted' : connectionHealthy ? 'green' : 'gold'}
      />
    </div>
  );
}
