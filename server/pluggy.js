// Cliente mínimo da API da Pluggy (somente leitura).
// Autenticação: POST /auth com clientId/clientSecret -> apiKey válida por 2h (header X-API-KEY).
export class PluggyError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function createPluggyClient({ baseUrl, clientId, clientSecret, fetchImpl = fetch }) {
  let apiKey = null;
  let expiresAt = 0;

  async function parse(res) {
    const text = await res.text();
    try { return text ? JSON.parse(text) : {}; } catch { return { message: text.slice(0, 200) }; }
  }

  async function authenticate() {
    const res = await fetchImpl(`${baseUrl}/auth`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clientId, clientSecret }),
    });
    const body = await parse(res);
    if (!res.ok || !body.apiKey) {
      // Nunca incluir credenciais na mensagem.
      throw new PluggyError(res.status, res.status === 401 || res.status === 403
        ? 'Client ID/Client Secret rejeitados pela Pluggy (confira se o segredo não expirou: vale 180 dias).'
        : `Falha ao autenticar na Pluggy (HTTP ${res.status}).`);
    }
    apiKey = body.apiKey;
    expiresAt = Date.now() + 110 * 60 * 1000; // chave vale 2h; renova com folga
  }

  async function get(path, params = {}, retried = false) {
    if (!apiKey || Date.now() > expiresAt) await authenticate();
    const url = new URL(baseUrl + path);
    for (const [k, v] of Object.entries(params)) if (v != null) url.searchParams.set(k, String(v));
    const res = await fetchImpl(url, { headers: { 'X-API-KEY': apiKey, accept: 'application/json' } });
    if ((res.status === 401 || res.status === 403) && !retried) {
      apiKey = null;
      return get(path, params, true);
    }
    const body = await parse(res);
    if (!res.ok) throw new PluggyError(res.status, body.message || `Erro da Pluggy (HTTP ${res.status}) em ${path}`);
    return body;
  }

  async function post(path, payload, retried = false) {
    if (!apiKey || Date.now() > expiresAt) await authenticate();
    const res = await fetchImpl(baseUrl + path, { method: 'POST', headers: { 'X-API-KEY': apiKey, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(payload || {}) });
    if ((res.status === 401 || res.status === 403) && !retried) { apiKey = null; return post(path, payload, true); }
    const body = await parse(res);
    if (!res.ok) throw new PluggyError(res.status, body.message || `Erro da Pluggy (HTTP ${res.status}) em ${path}`);
    return body;
  }

  async function getAll(path, params = {}) {
    const out = [];
    let page = 1, totalPages = 1;
    do {
      const body = await get(path, { ...params, pageSize: 500, page });
      out.push(...(body.results || []));
      totalPages = body.totalPages || 1;
      page++;
    } while (page <= totalPages && page < 200);
    return out;
  }

  // GET /transactions foi descontinuado pela Pluggy: usa /v2/transactions com paginação por cursor.
  // Sem acesso à documentação, o formato é lido de forma tolerante: o próximo cursor pode vir em
  // next/nextCursor/cursor/pagination.*/links.next (token ou URL) e o nome do parâmetro é descoberto
  // pela própria resposta de erro da Pluggy ("... is not accepted by this endpoint").
  const CURSOR_PARAMS = ['cursor', 'after', 'next', 'nextCursor', 'pageCursor', 'startingAfter', 'pageToken'];
  async function transactionsV2(accountId, from, to) {
    const out = [];
    let cursor = null, cursorParam = 0;
    for (let n = 0; n < 2000; n++) {
      let body;
      if (!cursor) body = await get('/v2/transactions', { accountId });
      else if (/^(https?:)?\//.test(cursor)) { const u = new URL(cursor, baseUrl); body = await get(u.pathname, Object.fromEntries(u.searchParams)); }
      else {
        for (;;) {
          try { body = await get('/v2/transactions', { accountId, [CURSOR_PARAMS[cursorParam]]: cursor }); break; }
          catch (e) {
            if (e.status === 400 && /not accepted/i.test(e.message) && cursorParam < CURSOR_PARAMS.length - 1) { cursorParam++; continue; }
            throw e;
          }
        }
      }
      const rows = body.results || body.data || [];
      out.push(...rows);
      const nx = body.next ?? body.nextCursor ?? body.cursor ?? body.pagination?.next ?? body.pagination?.nextCursor ?? body.links?.next ?? null;
      cursor = typeof nx === 'string' && nx ? nx : null;
      if (!cursor || !rows.length) break;
    }
    const d = (t) => String(t.date || '').slice(0, 10);
    return out.filter((t) => (!from || d(t) >= from) && (!to || d(t) <= to)); // o v2 não aceita from/to
  }

  return {
    authenticate,
    ping: authenticate,
    connectToken: () => post('/connect_token', {}).then((b) => b.accessToken),
    item: (id) => get(`/items/${encodeURIComponent(id)}`),
    consents: (itemId) => get('/consents', { itemId }).catch(() => ({ results: [] })),
    accounts: (itemId) => get('/accounts', { itemId }).then((b) => b.results || []),
    transactions: (accountId, from, to) => transactionsV2(accountId, from, to),
    bills: (accountId) => getAll('/bills', { accountId }),
    investments: (itemId) => get('/investments', { itemId }).then((b) => b.results || []).catch(() => []),
    loans: (itemId) => get('/loans', { itemId }).then((b) => b.results || []).catch(() => []),
  };
}
