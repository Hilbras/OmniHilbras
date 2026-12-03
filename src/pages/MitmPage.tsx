import { OperatorRecordsPage } from '../components/OperatorRecordsPage';
import { listGatewayMitm } from '../lib/gatewayClient';

const load = (signal: AbortSignal) => listGatewayMitm(signal);

export function MitmContent() {
  return (
    <OperatorRecordsPage
      title='MITM'
      description="Stored interception profiles. Ports, certificate paths and enabled state are the gateway's own values. Stored only: this build runs no interception proxy, so a profile is configuration and not an active listener."
      fields={['id', 'port', 'enabled', 'certPath']}
      load={load}
    />
  );
}
