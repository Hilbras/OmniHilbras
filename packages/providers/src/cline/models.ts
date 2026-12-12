import { providerFetch } from '../http.ts';

/**
 * Cline's model catalog. `/api/v1/models` is the account catalog; the free tier is published in a
 * separate unauthenticated recommended-models feed. OAuth access tokens are WorkOS JWTs and must be
 * sent as `Bearer workos:<jwt>`; ClinePass API keys are sent verbatim.
 */
export function clineAccessToken(token: string | undefined): string {
  if (!token) return '';
  const trimmed = token.trim();
  if (!trimmed) return '';
  if (trimmed.toLowerCase().startsWith('workos:')) return trimmed;
  return /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/.test(trimmed) ? `workos:${trimmed}` : trimmed;
}

const CLINE_VERSION = '5.0.0';

export function clineHeaders(token: string | undefined, extra: Record<string, string> = {}): Record<string, string> {
  const accessToken = clineAccessToken(token);
  return {
    accept: 'application/json',
    'HTTP-Referer': 'https://cline.bot',
    'X-Title': 'Cline',
    'User-Agent': `OmniHilbras/${CLINE_VERSION}`,
    'X-PLATFORM': process.platform,
    'X-PLATFORM-VERSION': process.version,
    'X-CLIENT-TYPE': 'omnihilbras',
    'X-CLIENT-VERSION': CLINE_VERSION,
    'X-CORE-VERSION': CLINE_VERSION,
    'X-IS-MULTIROOT': 'false',
    ...extra,
    ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
  };
}

interface ClineModelRow {
  id?: unknown;
  name?: unknown;
}

function parseRows(body: unknown): ClineModelRow[] {
  if (Array.isArray(body)) return body as ClineModelRow[];
  const data = (body as { data?: unknown } | null)?.data;
  return Array.isArray(data) ? (data as ClineModelRow[]) : [];
}

export interface ClineCatalogModel {
  id: string;
  name: string;
}

export async function listClineModels(
  credential: { accessToken?: string; apiKey?: string },
  kind: 'cline' | 'clinepass',
  options: { fetchImpl?: typeof fetch } = {},
): Promise<ClineCatalogModel[]> {
  const fetchImpl = options.fetchImpl ?? providerFetch;
  const token = credential.apiKey ?? credential.accessToken;
  if (!token) return [];
  const headers = clineHeaders(token);
  const response = await fetchImpl('https://api.cline.bot/api/v1/models', { headers });
  if (!response.ok) throw new Error(`Cline catalog failed (${response.status})`);
  const rows = parseRows(await response.json());
  const byId = new Map<string, ClineCatalogModel>();
  for (const row of rows) {
    if (typeof row.id !== 'string' || !row.id) continue;
    if (kind === 'clinepass' && !row.id.startsWith('cline-pass/')) continue;
    byId.set(row.id, { id: row.id, name: typeof row.name === 'string' && row.name ? row.name : row.id });
  }
  // The recommended feed is unauthenticated and authoritative for tiers /models omits:
  // `free[]` for Cline and `clinePass[]` for ClinePass. A dead feed stays additive — it must
  // never lose the account catalog.
  try {
    const feed = await fetchImpl('https://api.cline.bot/api/v1/ai/cline/recommended-models', {
      headers: { accept: 'application/json' },
    });
    if (feed.ok) {
      const body = (await feed.json()) as { free?: ClineModelRow[]; clinePass?: ClineModelRow[] };
      const rows = kind === 'cline' ? (body.free ?? []) : (body.clinePass ?? []);
      for (const row of rows) {
        if (typeof row.id !== 'string' || !row.id || byId.has(row.id)) continue;
        if (kind === 'clinepass' && !row.id.startsWith('cline-pass/')) continue;
        byId.set(row.id, { id: row.id, name: typeof row.name === 'string' && row.name ? row.name : row.id });
      }
    }
  } catch {
    // Additive only.
  }
  return [...byId.values()];
}
