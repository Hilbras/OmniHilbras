import { OperatorRecordsPage } from '../components/OperatorRecordsPage';
import { listGatewaySkills } from '../lib/gatewayClient';

const load = (signal: AbortSignal) => listGatewaySkills(signal);

export function SkillsContent() {
  return (
    <OperatorRecordsPage
      title="Skills"
      description="Built-in gateway skills plus your stored skills. Any connected coding agent can read them through the gateway MCP server at /v1/mcp (tools skills_list and skills_get); built-ins are read-only."
      fields={['id', 'description', 'enabled', 'builtin', 'updatedAt']}
      load={load}
    />
  );
}
