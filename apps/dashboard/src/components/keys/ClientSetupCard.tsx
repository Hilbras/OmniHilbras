import { Terminal } from 'lucide-react';
import { gatewayOrigin } from '../../lib/gatewayClient';
import { CodeRow } from './CodeRow';

const gatewayUrl = gatewayOrigin();

export function ClientSetupCard() {
  return (
    <section className="card p-4 sm:p-5" aria-labelledby="client-title">
      <h2 id="client-title" className="flex items-center gap-2 text-sm font-semibold">
        <Terminal className="h-4 w-4 text-gold-text" aria-hidden="true" />
        Client setup
      </h2>
      <p className="muted mt-1 text-xs">Point any OpenAI-compatible client at the local gateway.</p>
      <div className="mt-3 space-y-2">
        <CodeRow label="Base URL" value={`${gatewayUrl}/v1`} />
        <CodeRow label="Header" value="Authorization: Bearer <key>" />
        <CodeRow label="Also accepted" value="x-api-key: <key>" />
      </div>
      <p className="muted mt-3 text-[11px] leading-relaxed">
        Keys are never accepted in the query string, and a paused or deleted key stops working immediately.
      </p>
    </section>
  );
}
