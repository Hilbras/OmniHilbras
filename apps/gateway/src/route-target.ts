import type { ChatTarget, ModelRouter } from '@omnihilbras/providers';

/**
 * Resolve a model with the provider-page test headers attached.
 *
 * The dashboard's model Test names the provider and account it means to spend
 * (`x-omnihilbras-provider` / `x-omnihilbras-connection`). The headers were sent but never read, so
 * the gateway resolved the bare model id — which several providers publish — and spent whichever
 * account had claimed that id first. Applying the filter makes "test this row" mean that row.
 */
export function resolveRequestedTarget(
  request: { req: { header(name: string): string | undefined } },
  router: ModelRouter | undefined,
  model: string,
): { target: ChatTarget | undefined; providerId?: string; connectionId?: string } {
  const providerId = request.req.header('x-omnihilbras-provider')?.trim() || undefined;
  const connectionId = request.req.header('x-omnihilbras-connection')?.trim() || undefined;
  const target = router?.resolve(model, {
    ...(providerId ? { providerId } : {}),
    ...(connectionId ? { connectionId } : {}),
  });
  return {
    target,
    ...(providerId ? { providerId } : {}),
    ...(connectionId ? { connectionId } : {}),
  };
}

/** The 404 sentence a route should say when a narrowed test finds no route. */
export function noRouteMessage(model: string, providerId: string | undefined): string {
  return providerId
    ? `The provider "${providerId}" has no route for model ${model}.`
    : `No provider is configured for model ${model}.`;
}
