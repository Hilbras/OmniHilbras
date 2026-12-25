/**
 * OAuth descriptors for the coding-tool providers. The catalog lives in `./oauth-descriptors/catalog.ts`
 * and the flow functions in `./oauth-descriptors/flows.ts`; this barrel keeps the public surface.
 */
export { descriptor, OAUTH_DESCRIPTORS } from './oauth-descriptors/catalog.ts';
export {
  beginDescriptorCallback,
  beginDescriptorSignIn,
  type DescriptorCallback,
  type DescriptorPoll,
  type DescriptorStart,
  exchangeDescriptorCode,
  pollDescriptorSignIn,
  refreshDescriptorCredential,
} from './oauth-descriptors/flows.ts';
export type { DescriptorModel, DescriptorWire, OAuthDescriptor } from './oauth-descriptors/types.ts';
