import { OperatorRecordsPage } from '../components/OperatorRecordsPage';
import { listGatewayProxyPools } from '../lib/gatewayClient';

const load = (signal: AbortSignal) => listGatewayProxyPools(signal);

export function ProxyPoolsContent() {
  return (
    <OperatorRecordsPage
      title='Proxy pools'
      description="Stored proxy pools. Membership and health figures are the gateway's own values. Stored only: dispatch refuses a non-&quot;none&quot; pool rather than applying it, and local connections are sent direct."
      fields={['id', 'proxy', 'enabled', 'size']}
      load={load}
    />
  );
}
