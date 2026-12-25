/**
 * A sign-in tab whose opener is already severed.
 *
 * The tab is opened blank inside the click (browsers allow nothing else), then navigated to the provider once
 * the gateway hands back a URL. Without this line the provider page keeps `window.opener` and can navigate the
 * dashboard tab to a page of its choosing — a phishing surface on an admin console. `rel="noreferrer"` on the
 * fallback links implies the same thing for anchors, but it does nothing for a `window.open`ed WindowProxy.
 */
export function openSignInTab(): Window | null {
  const opened = window.open('about:blank', '_blank');
  if (opened) opened.opener = null;
  return opened;
}
