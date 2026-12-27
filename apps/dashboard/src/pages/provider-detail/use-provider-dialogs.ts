import { useMemo, useState } from 'react';
import type { ProviderRecord } from '../../components/ProviderCard';
import type { GatewayConnection } from '../../lib/gatewayClient';
import { webSessionDescriptor } from '../../lib/webSessionProviders';
import { oauthProvidersWithFlow, webCookieProviders } from './config';
import { openSignInTab } from './sign-in-tab';

export function useProviderDialogs({
  provider,
  connection,
  connections,
  flash,
}: {
  provider: ProviderRecord;
  connection: GatewayConnection | undefined;
  connections: GatewayConnection[];
  flash: (message: string, tone?: 'success' | 'error') => void;
}) {
  /**
   * The connect dialog's per-provider instructions. A web-session card with no descriptor
   * has no connect path at all, which is deliberate: it is better than a card whose button
   * opens a dialog that cannot describe its own credential.
   */
  const descriptor = webSessionDescriptor(provider.id);
  /**
   * A catalogued provider with no working connection offers no Connect action. The card says
   * why; repeating it here is what stops a shared page-level control from offering one anyway.
   */
  const planned = provider.status === 'planned';
  const [addOpen, setAddOpen] = useState(false);
  /**
   * The connect dialog opened from the accounts panel's **Add account** button rather than the page's
   * connect button: the sign-in this dialog starts saves a second connection beside the existing ones
   * instead of repairing the first. The gateway decides the target when the sign-in starts, so the
   * flag rides the start request and the ordinary connect path keeps repairing.
   */
  const [addAccountOpen, setAddAccountOpen] = useState(false);
  /** The key dialog was chosen by name on a card that also has a sign-in, so it must not be gated off. */
  const [apiKeyMode, setApiKeyMode] = useState(false);
  /** The method chooser, for a card with two ways in. Neither flow starts until one is picked. */
  const [methodOpen, setMethodOpen] = useState(false);
  const [signInWindow, setSignInWindow] = useState<Window | null>(null);
  /**
   * The account an Edit is updating, if any. Both update paths carry its id: the connect dialog starts
   * the flow against this connection, and the save dialog sends `id` so the gateway rewrites that row
   * instead of minting a second one. Cleared whenever a dialog closes, so "Add connection" can never
   * inherit a stale target and silently overwrite the wrong account.
   */
  const [editingConnection, setEditingConnection] = useState<GatewayConnection | null>(null);
  /**
   * The save dialog's seed for that account, memoized: the dialog reseeds from `initialConnection` when
   * its identity changes, so a fresh object on every render would empty the fields being typed into.
   */
  const editSeed = useMemo(
    () =>
      editingConnection
        ? {
            id: editingConnection.id,
            name: editingConnection.name ?? provider.name,
            endpoint: editingConnection.endpoint ?? provider.endpoint,
            priority: editingConnection.priority ?? 1,
            modelPolicy: (editingConnection.modelPolicy ?? connection?.modelPolicy ?? 'all') as 'free' | 'all',
          }
        : undefined,
    [editingConnection, provider.name, provider.endpoint, connection?.modelPolicy],
  );
  /**
   * What this card can actually do. `auth` is the label; `authModes` is the truth when a provider offers
   * more than one way in. Nous Research is the first: a portal device sign-in, and an API key.
   */
  const authModes = provider.authModes ?? (provider.auth === 'OAuth' ? (['oauth'] as const) : (['api-key'] as const));
  const isOauth = authModes.includes('oauth');
  const supportsApiKey = authModes.includes('api-key');
  /**
   * The provider whose sign-in this card uses.
   *
   * Usually the card's own id. For a card that shares another's connection — `clinepass` reads Cline's —
   * there is no sign-in route of its own: the account is the same, so the flow is Cline's, and the one
   * connection it saves is what both cards then read. Sending the dialog to the owner's id is what makes
   * "Add connection" work on the sibling card instead of calling a route that does not exist.
   */
  const signInProviderId = provider.connectionProviderId ?? provider.id;
  /**
   * Whether a sign-in can be *started* for this card.
   *
   * Two ways to be available: the gateway serves a start route for this card's own id, or the card
   * shares a connection with a card that does. A card that is neither is disabled and says so, rather
   * than opening a flow that would fail or, worse, borrow another provider's.
   */
  const oauthFlowAvailable =
    !isOauth || oauthProvidersWithFlow.has(provider.id) || oauthProvidersWithFlow.has(signInProviderId);

  // Browsers only allow window.open inside the click that granted the gesture,
  // so the tab is opened blank here and the dialog navigates it once the
  // gateway hands back the sign-in URL.
  /** The save dialog, for a card that has a key path — including one that also has a sign-in. */
  function openApiKeyConnection() {
    setEditingConnection(null);
    setAddAccountOpen(false);
    setSignInWindow(null);
    setMethodOpen(false);
    setApiKeyMode(true);
    setAddOpen(true);
  }

  /**
   * Starts the sign-in flow.
   *
   * Split out because two things reach it now — a card whose only path is a sign-in, and the chooser on a
   * card that has both. The tab is opened here, inside the click that chose it, because a browser only
   * allows `window.open` from a user gesture and that click is the gesture.
   */
  function beginOauthConnection() {
    setApiKeyMode(false);
    setMethodOpen(false);
    // "Add connection" does what it says: when the provider already holds an account, the sign-in saves a
    // second connection beside it. With none, it is a first connect and the two are the same. The gateway
    // decides the target when the sign-in starts, so the flag rides the start request — an empty body
    // still repairs, which is what old clients send.
    setAddAccountOpen(isOauth && connections.length > 0);
    if (!oauthFlowAvailable) {
      flash(`${provider.name} sign-in is not available yet.`, 'error');
      return;
    }
    // Kiro opens its own tab from the click that picks a method, which is closer to the gesture a popup
    // needs. A card carrying a caution opens none here: its flow waits for the warning to be accepted.
    const opensOnAcknowledge = Boolean(provider.riskNotice) && signInProviderId !== 'kiro';
    setSignInWindow(opensOnAcknowledge || signInProviderId === 'kiro' ? null : openSignInTab());
    setAddOpen(true);
  }

  function openAddConnection() {
    setApiKeyMode(false);
    if (webCookieProviders.has(provider.id)) {
      setSignInWindow(null);
      setAddOpen(true);
      return;
    }
    // Two ways in: ask which, once, before either flow starts. The previous two-button attempt could
    // open both dialogs at once, and picking differently after a device code is on screen is not possible.
    if (isOauth && supportsApiKey) {
      setMethodOpen(true);
      return;
    }
    if (isOauth) {
      beginOauthConnection();
      return;
    }
    openApiKeyConnection();
  }

  /**
   * Repairs the account the row is showing.
   *
   * This called `openAddConnection` — the *Add* path, which sets `addAccount` whenever the provider already
   * holds an account — so reconnecting an existing row signed in and saved a **second** connection beside it.
   * Reported from the field: *"when I click on the account reconnect and log in with the same email it adds a
   * new one"*, and there was no other way out: an OAuth row renders no Edit button, so Reconnect was the only
   * repair path a signed-in account had and it was wired to the one action that duplicates it.
   *
   * Reconnecting is repairing, and the row's id is what the sign-in has to target. `openEditConnection` is the
   * path that already does that — it sets `addAccount` off and passes the row's id to the start request. A web
   * session has no sign-in to target, so it keeps the paste flow it had.
   */
  function reconnectAccount(row: GatewayConnection) {
    if (webCookieProviders.has(provider.id)) {
      openAddConnection();
      return;
    }
    openEditConnection(row);
  }

  /**
   * Updates one account in place.
   *
   * A signed-in account has no credential the dashboard could show or patch, so editing it means
   * signing in again — into **that** connection, which the gateway honours via the id in the start
   * request. An API-key account opens the save dialog, which asks for the new key: the vault never
   * returns an old one, and offering a blank field that "keeps" it would leave a row nobody could
   * prove still works.
   */
  function openEditConnection(row: GatewayConnection) {
    setEditingConnection(row);
    setAddAccountOpen(false);
    // The credential the row actually holds decides how it is edited. The card's `isOauth` is true for
    // every dual-mode provider (`nous`, `opencode`), so branching on it sent an API-key account into a
    // sign-in flow and, with a target id, would replace its key with an OAuth credential.
    const rowIsOauth = row.credentialType === 'oauth';
    setApiKeyMode(!rowIsOauth);
    if (webCookieProviders.has(provider.id)) {
      flash(`${provider.name} accounts are edited by pasting a fresh session.`, 'error');
      setEditingConnection(null);
      return;
    }
    if (rowIsOauth) {
      if (!oauthFlowAvailable) {
        flash(`${provider.name} sign-in is not available yet.`, 'error');
        setEditingConnection(null);
        return;
      }
      // Same popup rule as Add connection: the dialog opens the tab from the click that needs it,
      // except for a card whose warning must be acknowledged first.
      const opensOnAcknowledge = Boolean(provider.riskNotice) && signInProviderId !== 'kiro';
      setSignInWindow(opensOnAcknowledge || signInProviderId === 'kiro' ? null : openSignInTab());
      setAddOpen(true);
      return;
    }
    setSignInWindow(null);
    setAddOpen(true);
  }

  return {
    descriptor,
    planned,
    addOpen,
    setAddOpen,
    addAccountOpen,
    setAddAccountOpen,
    apiKeyMode,
    setApiKeyMode,
    methodOpen,
    setMethodOpen,
    signInWindow,
    setSignInWindow,
    editingConnection,
    setEditingConnection,
    editSeed,
    isOauth,
    supportsApiKey,
    signInProviderId,
    oauthFlowAvailable,
    openApiKeyConnection,
    beginOauthConnection,
    openAddConnection,
    reconnectAccount,
    openEditConnection,
  };
}

export type ProviderDialogsState = ReturnType<typeof useProviderDialogs>;
