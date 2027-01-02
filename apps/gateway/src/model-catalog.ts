import type { ModelCapability } from '@omnihilbras/contract';
import type { Database } from '@omnihilbras/state';
import { readJsonSetting, writeJsonSetting } from './v4.ts';

/**
 * The model catalog store: operator aliases, custom model descriptors and disabled model ids.
 *
 * One JSON setting is the single schema the routes, the router builder and `/v1/models` read, so a
 * saved alias cannot differ from the one a request resolves. Aliases and custom entries are both
 * public model ids backed by an existing model id (`target`); custom entries additionally carry
 * their own display name and advertised facts. Disabled ids are hidden from `/v1/models` and are
 * not routed at all.
 */
export const MODEL_CATALOG_KEY = 'v4.model-catalog';

export interface ModelAlias {
  /** Public model id. */
  alias: string;
  /** Existing model id the alias resolves to. */
  target: string;
  name?: string;
}

export interface CustomModel {
  /** Public model id. */
  id: string;
  /** Existing model id that serves this public id. */
  target: string;
  name?: string;
  capabilities?: ModelCapability[];
  contextLength?: number;
  inputModalities?: string[];
}

export interface ModelCatalog {
  aliases: ModelAlias[];
  custom: CustomModel[];
  disabled: string[];
}

const MODEL_CAPABILITIES: readonly ModelCapability[] = [
  'chat',
  'streaming',
  'tools',
  'vision',
  'files',
  'reasoning',
  'embeddings',
  'images',
  'audio',
  'video',
  'search',
  'rerank',
  'responses',
];

const MAX_ID_LENGTH = 256;
const MAX_ALIASES = 500;
const MAX_CUSTOM = 500;
const MAX_DISABLED = 2000;

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function cleanId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_ID_LENGTH || /\s/.test(trimmed)) return undefined;
  return trimmed;
}

function cleanName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 200) : undefined;
}

export function emptyModelCatalog(): ModelCatalog {
  return { aliases: [], custom: [], disabled: [] };
}

/** Read the stored catalog, dropping any malformed entry instead of failing every request. */
export function readModelCatalog(db: Database): ModelCatalog {
  const raw = record(readJsonSetting<unknown>(db, MODEL_CATALOG_KEY, undefined));
  if (!raw) return emptyModelCatalog();
  const aliases: ModelAlias[] = [];
  const custom: CustomModel[] = [];
  const disabled: string[] = [];
  if (Array.isArray(raw.aliases)) {
    for (const entry of raw.aliases) {
      const row = record(entry);
      const alias = cleanId(row?.alias);
      const target = cleanId(row?.target);
      if (!alias || !target || alias === target) continue;
      aliases.push({ alias, target, ...(cleanName(row?.name) ? { name: cleanName(row?.name) } : {}) });
    }
  }
  if (Array.isArray(raw.custom)) {
    for (const entry of raw.custom) {
      const row = record(entry);
      const id = cleanId(row?.id);
      const target = cleanId(row?.target);
      if (!id || !target || id === target) continue;
      const capabilities = Array.isArray(row?.capabilities)
        ? row.capabilities.filter(
            (value): value is ModelCapability =>
              typeof value === 'string' && (MODEL_CAPABILITIES as readonly string[]).includes(value),
          )
        : undefined;
      const contextLength =
        typeof row?.contextLength === 'number' && Number.isFinite(row.contextLength) && row.contextLength > 0
          ? Math.round(row.contextLength)
          : undefined;
      const inputModalities = Array.isArray(row?.inputModalities)
        ? row.inputModalities.filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
        : undefined;
      custom.push({
        id,
        target,
        ...(cleanName(row?.name) ? { name: cleanName(row?.name) } : {}),
        ...(capabilities && capabilities.length > 0 ? { capabilities } : {}),
        ...(contextLength ? { contextLength } : {}),
        ...(inputModalities && inputModalities.length > 0 ? { inputModalities } : {}),
      });
    }
  }
  if (Array.isArray(raw.disabled)) {
    for (const entry of raw.disabled) {
      const id = cleanId(entry);
      if (id && !disabled.includes(id)) disabled.push(id);
    }
  }
  return { aliases, custom, disabled };
}

export function writeModelCatalog(db: Database, catalog: ModelCatalog): void {
  writeJsonSetting(db, MODEL_CATALOG_KEY, catalog);
}

export type CatalogValidation = { ok: true; catalog: ModelCatalog } | { ok: false; message: string };

/** Strict validation for the PUT route: a malformed catalog is refused, never half-saved. */
export function normalizeModelCatalog(input: unknown): CatalogValidation {
  const raw = record(input);
  if (!raw) return { ok: false, message: 'The catalog body must be a JSON object.' };
  const seen = new Set<string>();
  const claim = (id: string): string | undefined => {
    if (seen.has(id)) return `Model id "${id}" is defined more than once.`;
    seen.add(id);
    return undefined;
  };

  const aliases: ModelAlias[] = [];
  if (raw.aliases !== undefined && !Array.isArray(raw.aliases)) {
    return { ok: false, message: 'aliases must be an array.' };
  }
  for (const entry of (raw.aliases as unknown[] | undefined) ?? []) {
    const row = record(entry);
    const alias = cleanId(row?.alias);
    const target = cleanId(row?.target);
    if (!alias || !target) return { ok: false, message: 'Each alias needs a non-empty alias and target id.' };
    if (alias === target) return { ok: false, message: `Alias "${alias}" cannot point at itself.` };
    const duplicate = claim(alias);
    if (duplicate) return { ok: false, message: duplicate };
    if (aliases.length >= MAX_ALIASES) return { ok: false, message: `At most ${MAX_ALIASES} aliases are allowed.` };
    aliases.push({ alias, target, ...(cleanName(row?.name) ? { name: cleanName(row?.name) } : {}) });
  }

  const custom: CustomModel[] = [];
  if (raw.custom !== undefined && !Array.isArray(raw.custom)) {
    return { ok: false, message: 'custom must be an array.' };
  }
  for (const entry of (raw.custom as unknown[] | undefined) ?? []) {
    const row = record(entry);
    const id = cleanId(row?.id);
    const target = cleanId(row?.target);
    if (!id || !target) return { ok: false, message: 'Each custom model needs a non-empty id and target id.' };
    if (id === target) return { ok: false, message: `Custom model "${id}" cannot point at itself.` };
    const duplicate = claim(id);
    if (duplicate) return { ok: false, message: duplicate };
    if (custom.length >= MAX_CUSTOM) return { ok: false, message: `At most ${MAX_CUSTOM} custom models are allowed.` };
    let capabilities: ModelCapability[] | undefined;
    if (row?.capabilities !== undefined) {
      if (!Array.isArray(row.capabilities)) return { ok: false, message: 'capabilities must be an array.' };
      const invalid = row.capabilities.find(
        (value) => typeof value !== 'string' || !(MODEL_CAPABILITIES as readonly string[]).includes(value),
      );
      if (invalid !== undefined) return { ok: false, message: `Unknown capability "${String(invalid)}".` };
      capabilities = [...new Set(row.capabilities as ModelCapability[])];
    }
    let contextLength: number | undefined;
    if (row?.contextLength !== undefined) {
      if (typeof row.contextLength !== 'number' || !Number.isFinite(row.contextLength) || row.contextLength <= 0) {
        return { ok: false, message: 'contextLength must be a positive number.' };
      }
      contextLength = Math.round(row.contextLength);
    }
    let inputModalities: string[] | undefined;
    if (row?.inputModalities !== undefined) {
      if (!Array.isArray(row.inputModalities)) return { ok: false, message: 'inputModalities must be an array.' };
      const invalid = row.inputModalities.find((value) => typeof value !== 'string' || !value.trim());
      if (invalid !== undefined) return { ok: false, message: 'inputModalities must be non-empty strings.' };
      inputModalities = [...new Set(row.inputModalities as string[])];
    }
    custom.push({
      id,
      target,
      ...(cleanName(row?.name) ? { name: cleanName(row?.name) } : {}),
      ...(capabilities && capabilities.length > 0 ? { capabilities } : {}),
      ...(contextLength ? { contextLength } : {}),
      ...(inputModalities && inputModalities.length > 0 ? { inputModalities } : {}),
    });
  }

  const disabled: string[] = [];
  if (raw.disabled !== undefined && !Array.isArray(raw.disabled)) {
    return { ok: false, message: 'disabled must be an array.' };
  }
  for (const entry of (raw.disabled as unknown[] | undefined) ?? []) {
    const id = cleanId(entry);
    if (!id) return { ok: false, message: 'Each disabled entry must be a non-empty model id.' };
    if (disabled.includes(id)) continue;
    if (disabled.length >= MAX_DISABLED)
      return { ok: false, message: `At most ${MAX_DISABLED} disabled ids are allowed.` };
    disabled.push(id);
  }

  return { ok: true, catalog: { aliases, custom, disabled } };
}

/** Overlay a catalog entry's public facts on a computed `/v1/models` descriptor. */
export function applyCatalogOverlay(
  descriptor: Record<string, unknown>,
  id: string,
  catalog: ModelCatalog,
): Record<string, unknown> {
  const alias = catalog.aliases.find((entry) => entry.alias === id);
  if (alias) {
    return {
      ...descriptor,
      ...(alias.name ? { name: alias.name } : {}),
      alias_of: alias.target,
    };
  }
  const custom = catalog.custom.find((entry) => entry.id === id);
  if (!custom) return descriptor;
  const architecture =
    descriptor.architecture && typeof descriptor.architecture === 'object'
      ? (descriptor.architecture as Record<string, unknown>)
      : undefined;
  const inputs = custom.inputModalities ?? architecture?.input_modalities;
  return {
    ...descriptor,
    ...(custom.name ? { name: custom.name } : {}),
    ...(custom.capabilities ? { capabilities: custom.capabilities } : {}),
    ...(custom.contextLength ? { context_length: custom.contextLength } : {}),
    custom: true,
    custom_target: custom.target,
    ...(architecture && inputs
      ? {
          architecture: {
            ...architecture,
            input_modalities: inputs,
            modality: `${(inputs as string[]).join('+')}->text`,
          },
        }
      : {}),
  };
}
