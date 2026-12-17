import { useLocation, useParams } from 'react-router-dom';
import { fallbackProvider } from '../data/providerFallback';
import { getProviderById } from '../data/providers';
import { ProviderDetailContent } from './ProviderDetailPage';

/**
 * The provider detail route.
 *
 * It lives outside `dashboardApp.tsx` so the provider catalogue (`data/providers`, which embeds the
 * full manifest descriptions) does not enter the initial bundle. Every route starts here; only this
 * one needs the catalogue, and it already loads the detail page.
 */
export function ProviderRoute() {
  const { providerId } = useParams();
  const location = useLocation();
  /**
   * A custom endpoint's provider id is derived by the gateway and has no catalog entry. Falling
   * back to the shared `custom` record would make the page read every custom account, because the
   * page filters connections by `provider.catalogId ?? provider.id`. Keep the id from the path.
   */
  const provider = getProviderById(providerId) ?? { ...fallbackProvider, id: providerId ?? fallbackProvider.id };
  // One component serves both paths, so the header and tab strip cannot drift between the two tabs.
  // The tab is read from the pathname rather than passed in, so a reload lands on the same tab.
  const tab = location.pathname.endsWith('/usage') ? 'usage' : 'overview';
  return <ProviderDetailContent key={provider.id} provider={provider} tab={tab} />;
}
