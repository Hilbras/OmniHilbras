import type { GatewayConnection } from '../../lib/gatewayClient';
import type { DraftTarget } from '../models-draft';

export function blankTarget(connections: GatewayConnection[], priority = 0): DraftTarget {
  const connection = connections[0];
  return {
    connectionId: connection?.id ?? '',
    upstreamModelId: connection?.modelIds[0] ?? '',
    priority,
    enabled: true,
  };
}
