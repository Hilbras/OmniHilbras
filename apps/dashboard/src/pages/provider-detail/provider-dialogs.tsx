import { AddProviderModal } from '../../components/AddProviderModal';
import { ConnectionMethodDialog } from '../../components/ConnectionMethodDialog';
import { KiroConnectDialog } from '../../components/KiroConnectDialog';
import { OauthConnectDialog } from '../../components/OauthConnectDialog';
import type { ProviderRecord } from '../../components/ProviderCard';
import { WebCookieConnectDialog } from '../../components/WebCookieConnectDialog';
import type { GatewayConnection } from '../../lib/gatewayClient';
import { webCookieProviders } from './config';
import { openSignInTab } from './sign-in-tab';
import type { ProviderActionsState } from './use-provider-actions';
import type { ProviderDialogsState } from './use-provider-dialogs';

export function ProviderDialogs({
  provider,
  connection,
  dialogs,
  onAddConnection,
  onAddConnections,
  onOauthConnected,
}: {
  provider: ProviderRecord;
  connection: GatewayConnection | undefined;
  dialogs: ProviderDialogsState;
  onAddConnection: ProviderActionsState['handleAddConnection'];
  onAddConnections: ProviderActionsState['handleAddConnections'];
  onOauthConnected: ProviderActionsState['handleOauthConnected'];
}) {
  const {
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
    descriptor,
    isOauth,
    oauthFlowAvailable,
    signInProviderId,
    beginOauthConnection,
    openApiKeyConnection,
  } = dialogs;
  return (
    <>
      {/* Not for a web-cookie provider: that one connects by pasting an exported session,
          so the API-key modal would open underneath the right one and be the one on top. */}
      {methodOpen && (
        <ConnectionMethodDialog
          providerName={provider.name}
          onSignIn={beginOauthConnection}
          onApiKey={openApiKeyConnection}
          onClose={() => setMethodOpen(false)}
        />
      )}
      <AddProviderModal
        open={addOpen && (!isOauth || apiKeyMode) && !webCookieProviders.has(provider.id)}
        initialProviderId={provider.id}
        initialModelPolicy={connection?.modelPolicy}
        {...(editSeed ? { initialConnection: editSeed } : {})}
        onClose={() => {
          setAddOpen(false);
          setEditingConnection(null);
          setApiKeyMode(false);
          setMethodOpen(false);
        }}
        onSave={onAddConnection}
        onSaveMany={onAddConnections}
      />
      {descriptor && addOpen && (
        <WebCookieConnectDialog
          provider={descriptor}
          {...(provider.riskNotice ? { riskNotice: provider.riskNotice } : {})}
          {...(provider.riskSeverity ? { riskSeverity: provider.riskSeverity } : {})}
          onClose={() => {
            setAddOpen(false);
            setAddAccountOpen(false);
            setSignInWindow(null);
            setEditingConnection(null);
            setApiKeyMode(false);
            setMethodOpen(false);
          }}
          onConnected={onOauthConnected}
          addAccount={addAccountOpen}
        />
      )}{' '}
      {isOauth && oauthFlowAvailable && addOpen && !apiKeyMode && signInProviderId === 'kiro' && (
        <KiroConnectDialog
          providerName={provider.name}
          signInWindow={signInWindow}
          {...(provider.riskNotice ? { riskNotice: provider.riskNotice } : {})}
          onClose={() => {
            setAddOpen(false);
            setAddAccountOpen(false);
            setSignInWindow(null);
            setEditingConnection(null);
            setApiKeyMode(false);
            setMethodOpen(false);
          }}
          onConnected={onOauthConnected}
          addAccount={addAccountOpen}
          {...(editingConnection ? { targetConnectionId: editingConnection.id } : {})}
        />
      )}
      {isOauth && oauthFlowAvailable && addOpen && !apiKeyMode && signInProviderId !== 'kiro' && (
        <OauthConnectDialog
          // The card's own id unless it deliberately shares an account (`connectionProviderId`). Cline
          // and ClinePass share neither a connection nor a route now, so each starts its own flow.
          providerId={signInProviderId}
          providerName={provider.name}
          {...(provider.riskNotice ? { riskNotice: provider.riskNotice } : {})}
          signInWindow={signInWindow}
          onAcknowledged={() => setSignInWindow(openSignInTab())}
          onClose={() => {
            setAddOpen(false);
            setAddAccountOpen(false);
            setSignInWindow(null);
            setEditingConnection(null);
            setApiKeyMode(false);
            setMethodOpen(false);
          }}
          onConnected={onOauthConnected}
          addAccount={addAccountOpen}
          {...(editingConnection ? { targetConnectionId: editingConnection.id } : {})}
        />
      )}
    </>
  );
}
