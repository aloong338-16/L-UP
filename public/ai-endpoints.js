// Use the same paths for the confirmation dialog and the outgoing request.
export function aiEndpoints(endpoint) {
  const url = new URL(endpoint);
  if (/\/v1\/?$/.test(url.pathname)) {
    url.pathname = url.pathname.replace(/\/?$/, '/chat/completions');
  }
  const chat = url.href;
  url.pathname = url.pathname.replace(/(?:\/chat\/completions)?\/?$/, '/models');
  return { chat, models: url.href };
}
