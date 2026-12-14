export const icon = name => `<i data-lucide="${name}" aria-hidden="true"></i>`;
export const escape = value => String(value).replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

export async function request(url, body, method = 'PUT', timeout = 10000) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(timeout),
    ...(body && { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.message), { status: response.status, current: data.current });
  return data;
}
