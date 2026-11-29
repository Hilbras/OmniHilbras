import { ProviderError } from './provider-error.js';

export function normalizeProviderBaseUrl(value: string, providerId: string) {
  try {
    const url = new URL(value);
    if (url.search || url.hash) throw new Error('URL query and fragment are not allowed');
    assertSafeProviderRequestUrl(url.toString(), providerId);
    return url.toString().replace(/\/$/, '');
  } catch (error) {
    throw new ProviderError('CONFIGURATION_ERROR', `Invalid base URL for provider ${providerId}.`, { providerId, cause: error });
  }
}

export function assertSafeProviderRequestUrl(value: string, providerId: string) {
  try {
    const url = new URL(value);
    if (url.username || url.password) throw new Error('URL userinfo is not allowed');
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHostname(url.hostname))) {
      throw new Error('Remote provider URLs must use HTTPS');
    }
    if (url.protocol === 'https:' && isPrivateHostname(url.hostname)) throw new Error('Private provider destinations are not allowed.');
    return url.toString();
  } catch (error) {
    throw new ProviderError('CONFIGURATION_ERROR', `Invalid provider URL for ${providerId}.`, { providerId, cause: error });
  }
}

export function resolveProviderUrl(baseUrl: string, path: string, providerId: string) {
  const normalizedPath = path.trim();
  if (!normalizedPath || /^[a-z][a-z\d+.-]*:/i.test(normalizedPath) || normalizedPath.startsWith('//') || normalizedPath.includes('\\')) {
    throw new ProviderError('CONFIGURATION_ERROR', `Invalid provider path for ${providerId}.`, { providerId });
  }

  assertSafeProviderRequestUrl(baseUrl, providerId);
  const base = new URL(`${baseUrl}/`);
  if (base.search || base.hash) throw new ProviderError('CONFIGURATION_ERROR', `Provider base URL cannot contain a query or fragment for ${providerId}.`, { providerId });
  const resolved = new URL(normalizedPath.replace(/^\/+/, ''), base);
  const basePath = base.pathname.replace(/\/$/, '');
  if (resolved.origin !== base.origin || (basePath && resolved.pathname !== basePath && !resolved.pathname.startsWith(`${basePath}/`))) {
    throw new ProviderError('CONFIGURATION_ERROR', `Provider path escaped the configured base URL for ${providerId}.`, { providerId });
  }
  return resolved.toString();
}

const credentialHeaderNames = new Set(['authorization', 'proxy-authorization', 'cookie', 'set-cookie', 'x-api-key', 'x-goog-api-key']);
const transportHeaderNames = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'upgrade', 'te', 'trailer']);

export function assertSafeProviderHeaderName(name: string, providerId: string, options: { allowCredential?: boolean } = {}) {
  const normalized = name.toLowerCase();
  if (!/^[!#$%&'*+\-.^_`|~0-9a-z]+$/i.test(name) || transportHeaderNames.has(normalized) || (!options.allowCredential && credentialHeaderNames.has(normalized))) {
    throw new ProviderError('CONFIGURATION_ERROR', `Header ${name} is not allowed for provider ${providerId}.`, { providerId });
  }
}

export function assertSafeProviderHeaderValue(name: string, value: string, providerId: string) {
  if (/[\r\n\0]/.test(value)) {
    throw new ProviderError('CONFIGURATION_ERROR', `Header ${name} contains an unsafe value for provider ${providerId}.`, { providerId });
  }
}

export function sanitizeProviderHeaders(
  headers: Record<string, string> | undefined,
  providerId: string,
  options: { allowCredential?: boolean } = {},
) {
  const safe: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    assertSafeProviderHeaderName(name, providerId, options);
    assertSafeProviderHeaderValue(name, value, providerId);
    safe[name] = value;
  }
  return safe;
}

export function isPrivateHostname(hostname: string) {
  // `localhost.` and `nas.local.` are the same DNS names with a fully qualified trailing dot. Stripping it keeps
  // the suffix checks below from being bypassed by a single character.
  const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (normalized === 'localhost' || normalized.endsWith('.local') || normalized.endsWith('.internal')) return true;
  // An IPv4-mapped or -compatible IPv6 address is an IPv4 address wearing a hat: `::ffff:169.254.169.254`
  // reaches the same host as `169.254.169.254`, and the prefix checks below cannot see that. Without this,
  // the cloud metadata endpoint is reachable as `https://[::ffff:169.254.169.254]/` while the plain form
  // is correctly refused — verified against a live listener, which received the connection. Unwrap the
  // embedded IPv4 first and judge it by the same rules as a bare IPv4 literal.
  if (isStrictIpv4(normalized)) {
    const parts = normalized.split('.').map(Number);
    const first = parts[0] ?? -1;
    const second = parts[1] ?? -1;
    // Reserved and special-purpose ranges a provider endpoint must never reach: this machine,
    // private networks, link-local (cloud metadata), CGNAT, benchmarking, multicast, and the
    // reserved 240/4 block. 192.0.0.0/24 matters specifically because 192.0.0.192 is a metadata
    // service on some clouds.
    return first === 0
      || first === 10
      || first === 127
      || (first === 172 && second >= 16 && second <= 31)
      || (first === 192 && second === 168)
      || (first === 192 && second === 0 && (parts[2] ?? 0) === 0)
      || (first === 169 && second === 254)
      || (first === 100 && second >= 64 && second <= 127)
      || (first === 198 && (second === 18 || second === 19))
      || first >= 224;
  }
  if (!normalized.includes(':')) return false;
  return isNonPublicIpv6(normalized);
}
/**
 * IPv6 special-purpose ranges a destination must never reach, judged on the **parsed** address.
 *
 * Prefix matching on the textual form is what made the first version miss them: it knew `fc`/`fd` and
 * `fe8`–`feb` and nothing else, so a NAT64-synthesised answer (`64:ff9b::a9fe:a9fe`), 6to4 (`2002:a9fe:a9fe::`),
 * site-local (`fec0::1`) and multicast (`ff02::1`) all read as public. On a DNS64 network a private A record
 * becomes exactly the first form, with a valid certificate for the internal name when dialled over HTTPS.
 */
function ipv6Groups(value: string): number[] | undefined {
  if (!value.includes(':')) return undefined;
  const address = value.split('%')[0] ?? '';
  const halves = address.split('::');
  if (halves.length > 2) return undefined;
  // A dotted quad is two 16-bit groups written as four decimals. Expand it here so `::ffff:8.8.8.8` and
  // `::ffff:808:808` are the same eight groups; `parseInt` on the dotted form stops at the first dot.
  const expand = (text: string | undefined): string[] | undefined => {
    if (!text) return [];
    const out: string[] = [];
    for (const part of text.split(':')) {
      if (!part.includes('.')) { out.push(part); continue; }
      const quad: number[] = part.split('.').map((value) => Number(value));
      if (quad.length !== 4 || quad.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) return undefined;
      out.push((((quad[0] ?? 0) << 8) | (quad[1] ?? 0)).toString(16), (((quad[2] ?? 0) << 8) | (quad[3] ?? 0)).toString(16));
    }
    return out;
  };
  const head = expand(halves[0]);
  const tail = halves.length === 2 ? expand(halves[1]) : [];
  if (!head || !tail || head.length + tail.length > 8) return undefined;
  const groups = [...head, ...Array(halves.length === 2 ? 8 - head.length - tail.length : 0).fill('0'), ...tail];
  if (groups.length !== 8) return undefined;
  const numbers = groups.map((group) => Number.parseInt(group, 16));
  return numbers.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff) ? undefined : numbers;
}

function isNonPublicIpv6(value: string): boolean {
  const groups = ipv6Groups(value);
  if (!groups) return false;
  const [first = 0, second = 0, third = 0] = groups;
  const embedded = (high: number, low: number) => isPrivateHostname([high >> 8, high & 0xff, low >> 8, low & 0xff].join('.'));
  // `::` and the loopback `::1`.
  if (groups.every((group) => group === 0)) return true;
  if (groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1) return true;
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((first & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local (deprecated)
  if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (first === 0x2001 && second === 0x0db8) return true; // 2001:db8::/32 documentation
  if (first === 0x0064 && second === 0xff9b) {
    // 64:ff9b:1::/48 is local-use NAT64; 64:ff9b::/96 embeds the IPv4 address in the last 32 bits.
    if (third === 0x0001) return true;
    if (groups.slice(2, 6).every((group) => group === 0)) return embedded(groups[6] ?? 0, groups[7] ?? 0);
    return true;
  }
  if (first === 0x2002) return embedded(second, third); // 6to4 embeds IPv4 in groups 1–2
  // IPv4-mapped `::ffff:a.b.c.d`: groups 0–4 are zero, group 5 is the marker, the address is in 6–7.
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    return embedded(groups[6] ?? 0, groups[7] ?? 0);
  }
  // IPv4-translated `::ffff:0:a.b.c.d` (RFC 2765): the marker sits in group 4 and group 5 is zero.
  if (groups.slice(0, 4).every((group) => group === 0) && groups[4] === 0xffff && groups[5] === 0) {
    return embedded(groups[6] ?? 0, groups[7] ?? 0);
  }
  return false;
}


/**
 * The URL a loopback gateway advertises, with an IPv6 literal bracketed.
 *
 * `assertLoopbackHost` accepts `::1`, so `http://${host}:${port}` produced `http://::1:20138`, which
 * `new URL()` refuses. Every OAuth redirect is built from this string, so binding on IPv6 loopback
 * broke sign-in rather than merely displaying an odd URL.
 */
export function loopbackBaseUrl(host: string, port: number) {
  const normalized = host.trim().replace(/^\[|\]$/g, '');
  return `http://${normalized.includes(':') ? `[${normalized}]` : normalized}:${port}`;
}

export function isLoopbackHostname(hostname: string) {  const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (normalized === 'localhost') return true;
  if (isStrictIpv4(normalized)) return normalized.split('.')[0] === '127';
  return normalized === '::1' || normalized === '0:0:0:0:0:0:0:1';
}

export function canonicalLoopbackHost(hostname: string) {
  const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (normalized === 'localhost') return '127.0.0.1';
  if (isStrictIpv4(normalized) && normalized.split('.')[0] === '127') return normalized;
  if (normalized === '::1' || normalized === '0:0:0:0:0:0:0:1') return '::1';
  throw new Error('Host must be a loopback address.');
}

function isStrictIpv4(value: string) {
  const parts = value.split('.');
  return parts.length === 4 && parts.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255);
}
