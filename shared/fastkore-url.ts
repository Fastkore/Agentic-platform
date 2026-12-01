const ticketPath = '/api/ai/validate-ticket';
const guid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function parseFastkoreCardUri(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048 || !/^fastkore:\/\//i.test(value) || /[\s\\<>\u0000-\u001f\u007f]/.test(value)) return;
  let url: URL;
  try {
    url = new URL(value);
    // Older Android WebViews expose the authority of a custom scheme as part of its path.
    if (!url.hostname && url.pathname.startsWith('//') && /^fastkore:\/\/[^/?#]/i.test(value)) {
      url = new URL(value.replace(/^fastkore:/i, 'https:'));
    }
  } catch { return; }
  if (!url.hostname || url.username || url.password || value.includes('#') || !/^\/(?:[^/]+\/)?ShowEntity$/i.test(url.pathname)) return;
  if (url.search.includes('%') || url.search.split('&').length !== 2) return;
  const args = new Map([...url.searchParams].map(([name, id]) => [name.toLowerCase(), id.toLowerCase()]));
  const entitySetId = args.get('entityset'), entityId = args.get('entity');
  if (entitySetId && entityId && [entitySetId, entityId].every(id => guid.test(id) && id !== '00000000-0000-0000-0000-000000000000')) {
    return { uri: value, entitySetId, entityId };
  }
}

export function fastkoreCardUri(server: { name: string; instance: string; port: number }, entitySetId: string, entityId: string) {
  if (!/^[\w.-]+$/.test(server.name) || !/^[\w.-]*$/.test(server.instance) || !Number.isInteger(server.port) || server.port < 1 || server.port > 65535) return;
  // ShowEntityUri uses the advertised instance path or native port, independent of the HTTPS/CLI endpoint.
  const instance = server.instance ? '/' + server.instance : server.port === 17017 ? '' : ':' + server.port;
  return parseFastkoreCardUri(`fastkore://${server.name}${instance}/ShowEntity?entitySet=${entitySetId}&entity=${entityId}`)?.uri;
}

export function normalizeFastkoreTicketUrl(value: string): string | undefined {
  const input = value.trim();
  if (!input || input.startsWith('/') || /[\s\\]/.test(input)) return;

  let url: URL;
  try {
    url = new URL(input.includes('://') ? input : 'https://' + input);
  } catch {
    return;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.href !== url.origin + url.pathname) return;
  if (url.pathname === '/' || url.pathname === ticketPath) return url.origin + ticketPath;
}
