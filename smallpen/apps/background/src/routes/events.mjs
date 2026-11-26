// Streams every workspace event to the open /v1/events responses, without
// locators, snapshots or values. Returns the unsubscribe function.
export function publishWorkspaceEvents(ctx) {
  const { eventStreams, packageSessionId, workspace } = ctx;
return workspace.subscribe((event) => {
  if (event.locator) packageSessionId(event.locator);
  const snapshot = event.snapshot;
  const safeEvent = {
    ...event,
    error: event.error
      ? {
          code: event.error.code ?? "invalid_external_state",
          details: event.error.details ?? {},
          message:
            event.error instanceof Error
              ? event.error.message
              : String(event.error),
        }
      : undefined,
    locator: undefined,
    revision: event.revision ?? snapshot?.revision ?? event.result?.revision,
    sessionId: event.locator ? packageSessionId(event.locator) : undefined,
    snapshot: undefined,
    value: undefined,
  };
  const payload = `data: ${JSON.stringify(safeEvent)}\n\n`;
  for (const stream of eventStreams) stream.write(payload);
});
}

export async function handleEventRoute(ctx, request, response, url, route, description) {
  const { eventStreams } = ctx;
  if (request.method === "GET" && route === "/v1/events") {
    response.writeHead(200, {
      "cache-control": "no-cache",
      connection: "keep-alive",
      "content-type": "text/event-stream",
    });
    response.write(": connected\n\n");
    eventStreams.add(response);
    request.on("close", () => eventStreams.delete(response));
    return true;
  }
  return false;
}
