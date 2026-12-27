import type { GatewayConnection } from '../../lib/gatewayClient';
import { UsageContent } from '../UsagePage';

export function UsageTab({
  providerId,
  connections,
  usageConnectionId,
  onUsageConnectionChange,
}: {
  providerId: string;
  connections: GatewayConnection[];
  usageConnectionId: string | undefined;
  onUsageConnectionChange: (connectionId: string | undefined) => void;
}) {
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <label htmlFor="usage-account" className="mono-label">
          Account
        </label>
        <select
          id="usage-account"
          value={usageConnectionId ?? ''}
          onChange={(event) => onUsageConnectionChange(event.target.value || undefined)}
          className="input !w-auto !py-2 !text-xs"
        >
          <option value="">All accounts</option>
          {connections.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
              {item.email ? ` · ${item.email}` : ''}
            </option>
          ))}
        </select>
      </div>
      <UsageContent providerId={providerId} connectionId={usageConnectionId} />
    </div>
  );
}
