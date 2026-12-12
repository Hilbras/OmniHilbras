import { AlertTriangle, Check, LoaderCircle, Play, Plug, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { PaginationBar } from '../components/PaginationBar';
import {
  type GatewayMcpServer,
  type GatewayMcpServerInput,
  type GatewayMcpTest,
  listGatewayMcpServers,
  removeGatewayMcpServer,
  saveGatewayMcpServer,
  testGatewayMcpServer,
} from '../lib/gatewayClient';
import { usePagedList } from '../lib/usePagedList';
import { badgeTone } from '../ui/primitives';
import { CardSkeletons } from '../ui/Skeleton';

/**
 * Outbound MCP servers: the ones whose tools reach providers.
 *
 * This page is not the `/v1/mcp` server endpoint and not the `/v1/mcp/plugins` browser bridge. Those are
 * inbound surfaces — something else calls this gateway. Here the gateway is the client: it connects to the
 * server, lists its tools, declares them to a provider as `mcp__<server>__<tool>`, executes the call and
 * continues the turn. A header value is a credential for a remote server and the gateway never returns it,
 * which is why the edit form says "stored" instead of showing an empty field it cannot fill.
 */

type Form = {
  id: string;
  name: string;
  transport: 'stdio' | 'http';
  command: string;
  argsText: string;
  envText: string;
  cwd: string;
  url: string;
  headersText: string;
  allowText: string;
  denyText: string;
  timeoutMs: string;
  enabled: boolean;
  clearSecrets: boolean;
};

const blank: Form = {
  id: '',
  name: '',
  transport: 'stdio',
  command: '',
  argsText: '',
  envText: '',
  cwd: '',
  url: '',
  headersText: '',
  allowText: '',
  denyText: '',
  timeoutMs: '20000',
  enabled: true,
  clearSecrets: false,
};

const inputClass = 'input !h-10 !rounded-lg !border !border-line !bg-surface-2 !px-3 !text-sm';
const areaClass = 'input min-h-20 !rounded-lg !border !border-line !bg-surface-2 !px-3 !py-2 font-mono !text-[11px]';

function lines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

function splitList(text: string): string[] | undefined {
  const values = text
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  return values.length > 0 ? values : undefined;
}

function parsePairs(text: string, separator: ':' | '='): Record<string, string> {
  const pairs: Record<string, string> = {};
  for (const line of lines(text)) {
    const index = line.indexOf(separator);
    if (index <= 0) continue;
    pairs[line.slice(0, index).trim()] = line.slice(index + 1).trim();
  }
  return pairs;
}

function toForm(server: GatewayMcpServer): Form {
  return {
    id: server.id,
    name: server.name ?? '',
    transport: server.transport,
    command: server.command ?? '',
    argsText: (server.args ?? []).join('\n'),
    envText: '',
    cwd: server.cwd ?? '',
    url: server.url ?? '',
    headersText: '',
    allowText: (server.toolPolicy?.allow ?? []).join(', '),
    denyText: (server.toolPolicy?.deny ?? []).join(', '),
    timeoutMs: String(server.timeoutMs),
    enabled: server.enabled,
    clearSecrets: false,
  };
}

function toInput(form: Form, editing: boolean): GatewayMcpServerInput {
  const timeoutMs = Number(form.timeoutMs);
  const input: GatewayMcpServerInput = {
    transport: form.transport,
    enabled: form.enabled,
    ...(Number.isInteger(timeoutMs) && timeoutMs > 0 ? { timeoutMs } : {}),
    ...(form.name.trim() ? { name: form.name.trim() } : {}),
  };
  const allow = splitList(form.allowText);
  const deny = splitList(form.denyText);
  if (allow || deny) input.tools = { ...(allow ? { allow } : {}), ...(deny ? { deny } : {}) };
  if (form.transport === 'stdio') {
    input.command = form.command.trim();
    input.args = lines(form.argsText);
    if (form.cwd.trim()) input.cwd = form.cwd.trim();
    // On edit, an empty textarea means "keep what is stored"; typing new pairs replaces them. Clearing
    // requires the explicit checkbox, so an accidental blank field cannot delete a credential.
    if (form.envText.trim()) input.env = parsePairs(form.envText, '=');
    else if (editing && form.clearSecrets) input.env = {};
  } else {
    input.url = form.url.trim();
    if (form.headersText.trim()) input.headers = parsePairs(form.headersText, ':');
    else if (editing && form.clearSecrets) input.headers = {};
  }
  return input;
}

export function McpContent() {
  const [servers, setServers] = useState<GatewayMcpServer[]>([]);
  const [enabled, setEnabled] = useState(true);
  const [loading, setLoading] = useState(true);
  const serverPages = usePagedList(servers, 8);
  const [form, setForm] = useState<Form>(blank);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState(false);
  const [tests, setTests] = useState<Record<string, GatewayMcpTest>>({});

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const result = await listGatewayMcpServers(signal);
      setServers(result.data);
      setEnabled(result.enabled);
      if (!result.enabled)
        setNotice('MCP is turned off for this gateway (OMNIHILBRAS_MCP=off), so no recorded server can run.');
    } catch (caught) {
      if (signal?.aborted) return;
      setError(true);
      setNotice(caught instanceof Error ? caught.message : 'The MCP registry could not be read.');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  function update<K extends keyof Form>(key: K, value: Form[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function reset() {
    setForm(blank);
    setEditing(false);
  }

  async function save() {
    if (busy || !form.id.trim()) return;
    const id = form.id.trim();
    if (!/^[a-z][a-z0-9-]{0,19}$/.test(id)) {
      setError(true);
      setNotice('The id must match ^[a-z][a-z0-9-]{0,19}$ — lowercase letters, digits and dashes.');
      return;
    }
    setBusy('save');
    try {
      const saved = await saveGatewayMcpServer(id, toInput(form, editing));
      setServers((current) =>
        [...current.filter((server) => server.id !== saved.id), saved].sort((a, b) => a.id.localeCompare(b.id)),
      );
      setTests((current) => {
        const next = { ...current };
        delete next[saved.id];
        return next;
      });
      setError(false);
      setNotice(`${saved.id} was saved. Press Test to make the gateway connect.`);
      reset();
    } catch (caught) {
      setError(true);
      setNotice(caught instanceof Error ? caught.message : 'The server could not be saved.');
    } finally {
      setBusy(null);
    }
  }

  async function test(server: GatewayMcpServer) {
    if (busy) return;
    setBusy(server.id);
    try {
      const result = await testGatewayMcpServer(server.id);
      setTests((current) => ({ ...current, [server.id]: result }));
      setError(!result.ok);
      setNotice(
        result.ok
          ? `${server.id} answered in ${result.latencyMs} ms with ${result.tools.length} tool${result.tools.length === 1 ? '' : 's'}.`
          : `${server.id} could not be reached: ${result.error ?? 'no reason was reported'}`,
      );
      void load();
    } catch (caught) {
      setError(true);
      setNotice(caught instanceof Error ? caught.message : 'The connection test could not be run.');
    } finally {
      setBusy(null);
    }
  }

  async function remove(server: GatewayMcpServer) {
    if (busy) return;
    setBusy(server.id);
    try {
      await removeGatewayMcpServer(server.id);
      setServers((current) => current.filter((entry) => entry.id !== server.id));
      setError(false);
      setNotice(`${server.id} was removed.`);
      if (editing && form.id === server.id) reset();
    } catch (caught) {
      setError(true);
      setNotice(caught instanceof Error ? caught.message : 'The server could not be removed.');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <div className="mb-6 flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <span className="eyebrow">
            <span className="eyebrow-dot" aria-hidden="true" />
            MCP servers
          </span>
          <h2 className="mt-4 text-2xl font-semibold tracking-[-0.035em] sm:text-3xl">
            Tools the gateway runs itself.
          </h2>
          <p className="muted mt-2 max-w-2xl text-sm leading-relaxed">
            Each enabled server is connected by the gateway, its tools are declared to tool-capable providers as
            <span className="font-mono text-text"> mcp__&lt;server&gt;__&lt;tool&gt;</span>, and a call the model makes
            is executed here and fed back — for streaming and non-streaming turns. A header value is stored and never
            returned.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="btn-ghost !px-3 !py-2.5 !text-xs"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" /> Refresh
        </button>
      </div>

      {notice && (
        <p
          className={`mb-4 rounded-lg border px-3 py-2 text-xs ${error ? 'border-danger/40 bg-danger/10 text-danger' : 'border-success/30 bg-success/10 text-success'}`}
          role="status"
        >
          {error ? (
            <AlertTriangle className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Check className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />
          )}
          {notice}
        </p>
      )}

      {!enabled && (
        <p className="card mb-4 p-4 text-sm text-muted">
          MCP is off for this gateway. The records below are kept; nothing is connected or declared until
          `OMNIHILBRAS_MCP` allows it.
        </p>
      )}

      <div className="card mb-4 p-4">
        <p className="text-xs font-semibold">{editing ? `Edit ${form.id}` : 'Add a server'}</p>
        <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <label className="text-[10px] uppercase tracking-wide text-muted">
            id
            <input
              value={form.id}
              onChange={(event) => update('id', event.target.value.toLowerCase())}
              disabled={editing}
              placeholder="github"
              aria-label="Server id"
              className={`${inputClass} mt-1 w-full disabled:opacity-60`}
            />
          </label>
          <label className="text-[10px] uppercase tracking-wide text-muted">
            name (optional)
            <input
              value={form.name}
              onChange={(event) => update('name', event.target.value)}
              placeholder="GitHub tools"
              aria-label="Server name"
              className={`${inputClass} mt-1 w-full`}
            />
          </label>
          <label className="text-[10px] uppercase tracking-wide text-muted">
            transport
            <select
              value={form.transport}
              onChange={(event) => update('transport', event.target.value as Form['transport'])}
              aria-label="Transport"
              className={`${inputClass} mt-1 w-full`}
            >
              <option value="stdio">stdio</option>
              <option value="http">http</option>
            </select>
          </label>
          <label className="text-[10px] uppercase tracking-wide text-muted">
            timeout (ms)
            <input
              value={form.timeoutMs}
              onChange={(event) => update('timeoutMs', event.target.value)}
              inputMode="numeric"
              aria-label="Timeout in milliseconds"
              className={`${inputClass} mt-1 w-full`}
            />
          </label>
        </div>

        {form.transport === 'stdio' ? (
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            <label className="text-[10px] uppercase tracking-wide text-muted sm:col-span-2">
              command (absolute path)
              <input
                value={form.command}
                onChange={(event) => update('command', event.target.value)}
                placeholder="/usr/local/bin/mcp-server-github"
                aria-label="Absolute command"
                className={`${inputClass} mt-1 w-full font-mono !text-xs`}
              />
            </label>
            <label className="text-[10px] uppercase tracking-wide text-muted">
              arguments (one per line)
              <textarea
                value={form.argsText}
                onChange={(event) => update('argsText', event.target.value)}
                aria-label="Arguments, one per line"
                className={`${areaClass} mt-1 w-full`}
              />
            </label>
            <label className="text-[10px] uppercase tracking-wide text-muted">
              environment (KEY=value, one per line{editing ? '; leave empty to keep' : ''})
              <textarea
                value={form.envText}
                onChange={(event) => update('envText', event.target.value)}
                placeholder={
                  editing && servers.find((server) => server.id === form.id)?.envNames.length
                    ? `stored: ${servers.find((server) => server.id === form.id)?.envNames.join(', ')}`
                    : ''
                }
                aria-label="Environment variables"
                className={`${areaClass} mt-1 w-full`}
              />
            </label>
            <label className="text-[10px] uppercase tracking-wide text-muted sm:col-span-2">
              working directory (optional, absolute)
              <input
                value={form.cwd}
                onChange={(event) => update('cwd', event.target.value)}
                aria-label="Working directory"
                className={`${inputClass} mt-1 w-full font-mono !text-xs`}
              />
            </label>
          </div>
        ) : (
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            <label className="text-[10px] uppercase tracking-wide text-muted sm:col-span-2">
              URL
              <input
                value={form.url}
                onChange={(event) => update('url', event.target.value)}
                placeholder="https://mcp.example.com/mcp"
                aria-label="Server URL"
                className={`${inputClass} mt-1 w-full font-mono !text-xs`}
              />
            </label>
            <label className="text-[10px] uppercase tracking-wide text-muted sm:col-span-2">
              headers (Name: value, one per line{editing ? '; leave empty to keep' : ''})
              <textarea
                value={form.headersText}
                onChange={(event) => update('headersText', event.target.value)}
                placeholder={
                  editing && servers.find((server) => server.id === form.id)?.headerNames.length
                    ? `stored: ${servers.find((server) => server.id === form.id)?.headerNames.join(', ')}`
                    : ''
                }
                aria-label="Headers"
                className={`${areaClass} mt-1 w-full`}
              />
            </label>
          </div>
        )}

        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          <label className="text-[10px] uppercase tracking-wide text-muted">
            allow these tools (comma-separated, optional)
            <input
              value={form.allowText}
              onChange={(event) => update('allowText', event.target.value)}
              aria-label="Allowed tools"
              className={`${inputClass} mt-1 w-full font-mono !text-xs`}
            />
          </label>
          <label className="text-[10px] uppercase tracking-wide text-muted">
            deny these tools (comma-separated, optional)
            <input
              value={form.denyText}
              onChange={(event) => update('denyText', event.target.value)}
              aria-label="Denied tools"
              className={`${inputClass} mt-1 w-full font-mono !text-xs`}
            />
          </label>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-muted">
            <input
              type="checkbox"
              checked={form.enabled}
              onChange={(event) => update('enabled', event.target.checked)}
            />{' '}
            Enabled
          </label>
          {editing && (
            <label className="flex items-center gap-2 text-xs text-muted">
              <input
                type="checkbox"
                checked={form.clearSecrets}
                onChange={(event) => update('clearSecrets', event.target.checked)}
              />{' '}
              Clear stored {form.transport === 'stdio' ? 'environment' : 'headers'}
            </label>
          )}
          <div className="ml-auto flex gap-2">
            {editing && (
              <button type="button" onClick={reset} className="btn-ghost !px-3 !py-2 !text-xs">
                Cancel
              </button>
            )}
            <button
              type="button"
              onClick={() => void save()}
              disabled={busy !== null || !form.id.trim()}
              className="btn-gold !px-4 !py-2 !text-xs disabled:opacity-60"
            >
              {busy === 'save' ? (
                <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              )}{' '}
              {editing ? 'Save changes' : 'Add server'}
            </button>
          </div>
        </div>
      </div>

      {servers.length === 0 && !loading && (
        <p className="card p-6 text-sm text-muted">
          No MCP servers yet. Until one is enabled, no provider is given an MCP tool and no process is started.
        </p>
      )}

      {loading && servers.length === 0 && <CardSkeletons count={3} />}

      <div key={serverPages.page} className="page-swap space-y-3">
        {serverPages.visible.map((server) => {
          const result = tests[server.id];
          return (
            <div key={server.id} className="card p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="flex items-center gap-2 text-sm font-semibold">
                    <Plug className="h-4 w-4 text-gold" aria-hidden="true" />
                    {server.name ?? server.id}
                    <span className="font-mono text-[10px] font-normal text-muted">{server.id}</span>
                  </p>
                  <p className="muted mt-0.5 font-mono text-[10px]">
                    {server.transport} · {server.transport === 'stdio' ? (server.command ?? '') : (server.url ?? '')} ·
                    timeout {server.timeoutMs} ms
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <span
                    className={`rounded-full border px-2 py-0.5 font-mono text-[9px] ${server.enabled ? badgeTone.ok : 'border-line-strong bg-surface text-muted'}`}
                  >
                    {server.enabled ? 'enabled' : 'disabled'}
                  </span>
                  <span
                    className={`rounded-full border px-2 py-0.5 font-mono text-[9px] ${server.connected ? badgeTone.ok : server.lastError ? badgeTone.bad : 'border-line-strong bg-surface text-muted'}`}
                  >
                    {server.connected
                      ? `connected · ${server.toolCount ?? 0} tools`
                      : server.lastError
                        ? 'unreachable'
                        : 'not tested'}
                  </span>
                  <button
                    type="button"
                    onClick={() => void test(server)}
                    disabled={busy !== null}
                    className="btn-ghost !px-2.5 !py-1.5 !text-[10px]"
                    aria-label={`Test ${server.id}`}
                  >
                    {busy === server.id ? (
                      <LoaderCircle className="h-3 w-3 animate-spin" aria-hidden="true" />
                    ) : (
                      <Play className="h-3 w-3" aria-hidden="true" />
                    )}{' '}
                    Test
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setForm(toForm(server));
                      setEditing(true);
                      setNotice('');
                      setError(false);
                    }}
                    disabled={busy !== null}
                    className="btn-ghost !px-2.5 !py-1.5 !text-[10px]"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => void remove(server)}
                    disabled={busy !== null}
                    aria-label={`Remove ${server.id}`}
                    className="rounded-md p-1.5 text-muted hover:bg-danger/10 hover:text-danger disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>

              {server.lastError && (
                <p className="mt-2 rounded-lg border border-danger/30 bg-danger/10 px-2.5 py-1.5 font-mono text-[10px] text-danger">
                  {server.lastError}
                </p>
              )}

              {(server.tools?.length ?? 0) > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {server.tools!.map((tool) => (
                    <span
                      key={tool}
                      className="rounded-full border border-line-strong bg-surface-2 px-2 py-0.5 font-mono text-[10px] text-muted"
                    >
                      {tool}
                    </span>
                  ))}
                </div>
              )}

              {result && (
                <div className="mt-2 rounded-lg border border-line bg-surface-2 p-2.5">
                  <p className={`text-[11px] ${result.ok ? 'text-success' : 'text-danger'}`}>
                    {result.ok
                      ? `Connected in ${result.latencyMs} ms.`
                      : `Failed after ${result.latencyMs} ms: ${result.error}`}
                  </p>
                  {result.tools.length > 0 && (
                    <ul className="mt-1 space-y-0.5">
                      {result.tools.map((tool) => (
                        <li key={tool.name} className="font-mono text-[10px] text-muted">
                          <span className="text-text">{tool.name}</span>
                          {tool.description ? ` — ${tool.description}` : ''}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <PaginationBar
        page={serverPages.page}
        totalPages={serverPages.totalPages}
        total={serverPages.total}
        pageSize={serverPages.pageSize}
        onChange={serverPages.setPage}
        label="servers"
      />
    </div>
  );
}
