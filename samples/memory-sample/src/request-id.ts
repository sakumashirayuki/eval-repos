export type Headers = Readonly<Record<string, string>>;

export function forwardRequestId(incoming: Headers, outgoing: Headers = {}): Headers {
  const requestId = incoming["x-request-id"];
  return requestId === undefined
    ? { ...outgoing }
    : { ...outgoing, "x-request-id": requestId };
}
