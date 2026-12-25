/**
 * The dashboard's gateway client: typed calls to every gateway route the v4 pages read.
 *
 * The implementation is split by domain under `./gateway/`; this barrel is the single import the
 * pages and components use.
 */
export * from './gateway/backup.ts';
export * from './gateway/chat.ts';
export * from './gateway/connections.ts';
export * from './gateway/core.ts';
export * from './gateway/keys.ts';
export * from './gateway/oauth.ts';
export * from './gateway/resources.ts';
export * from './gateway/settings.ts';
export * from './gateway/usage.ts';
export * from './gateway/virtual-models.ts';
