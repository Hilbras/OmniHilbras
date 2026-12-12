import { OperatorRecordsPage } from '../components/OperatorRecordsPage';
import { listGatewayProxyPools } from '../lib/gatewayClient';

const load = (signal: AbortSignal) => listGatewayProxyPools(signal);

export function ProxyPoolsContent() {
  return (
    <OperatorRecordsPage
      title="Proxy pools"
      description="Stored proxy pools. A connection that names a pool sends provider traffic through its HTTP(S) entries, round-robin. SOCKS entries are stored but refused clearly until a dispatcher ships; a missing or disabled pool refuses dispatch."
      fields={['id', 'proxy', 'enabled', 'size']}
      load={load}
    />
  );
}
