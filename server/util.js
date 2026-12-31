// Valores em centavos (inteiros) no banco; reais (number) na API.
export const toCents = (n) => Math.round(Number(n) * 100);
export const fromCents = (c) => (c == null ? null : Math.round(c) / 100);

const sp = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' });
export const today = (now = new Date()) => sp.format(now); // YYYY-MM-DD no fuso America/Sao_Paulo

export const isDate = (s) => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
};
export const TITULARES = ['Gustavo', 'Jessica', 'Compartilhada'];
export const titularOf = (v) => { const t = String(v ?? '').trim(); if (!t) return null; if (!TITULARES.includes(t)) throw bad('titular inválido'); return t; };
export const isMonth = (s) => typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);

export function addDays(date, n) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export const daysBetween = (a, b) => Math.round((new Date(a + 'T00:00:00Z') - new Date(b + 'T00:00:00Z')) / 86400000);

export function addMonths(month, n) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const bad = (msg) => new HttpError(400, msg);

export function str(v, { max = 200, required = false, name = 'campo' } = {}) {
  if (v == null || v === '') {
    if (required) throw bad(`${name} é obrigatório`);
    return null;
  }
  const s = String(v).trim();
  if (required && !s) throw bad(`${name} é obrigatório`);
  if (s.length > max) throw bad(`${name} muito longo (máx. ${max})`);
  return s || null;
}

export function money(v, { name = 'valor', allowZero = false } = {}) {
  const n = typeof v === 'string' ? Number(v.replace(/\./g, '').replace(',', '.')) : Number(v);
  if (!Number.isFinite(n) || n < 0 || (!allowZero && n === 0) || n > 1e9) throw bad(`${name} inválido`);
  return toCents(n);
}

export function date(v, { name = 'data', required = true } = {}) {
  if (v == null || v === '') {
    if (required) throw bad(`${name} é obrigatória`);
    return null;
  }
  if (!isDate(v)) throw bad(`${name} inválida (use AAAA-MM-DD)`);
  return v;
}

// Chave de comparação de descrições: sem acento, sem dígitos, só letras.
export function descKey(desc) {
  return String(desc || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toUpperCase().replace(/[0-9]+/g, ' ').replace(/[^A-Z]+/g, ' ').trim().replace(/\s+/g, ' ').slice(0, 48);
}
// Chave normalizada SEM truncar (para achar nomes de pessoas em descrições longas).
export const normKey = (desc) => ' ' + String(desc || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z]+/g, ' ').trim().replace(/\s+/g, ' ') + ' ';
const STOP = new Set(['PIX', 'TED', 'DOC', 'PAGAMENTO', 'PGTO', 'PAG', 'COMPRA', 'DEBITO', 'CREDITO', 'ENVIADO', 'ENVIADA', 'RECEBIDO', 'RECEBIDA', 'TRANSFERENCIA', 'BOLETO', 'CONTA', 'DE', 'DA', 'DO', 'DAS', 'DOS', 'LTDA', 'SA', 'COM', 'EM', 'PARA', 'POR', 'CARTAO']);
export function tokens(desc) {
  return new Set(descKey(desc).split(' ').filter((t) => t.length >= 3 && !STOP.has(t)));
}
export function overlap(a, b) {
  const A = tokens(a), B = tokens(b);
  let n = 0;
  for (const t of A) if (B.has(t)) n++;
  return n;
}

export const MONTHS_PT = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];

/** Período de análise: um mês (padrão) ou um intervalo de dias (de/ate). Inclui o período anterior de mesmo tamanho. */
export function periodo(q = {}, hoje = today()) {
  if (q.de || q.ate) {
    for (const [k, v] of [['data inicial', q.de], ['data final', q.ate]]) if (v && !isDate(String(v))) throw bad(`${k} inválida (use AAAA-MM-DD)`);
    let ate = q.ate || hoje, de = q.de || ate.slice(0, 7) + '-01';
    if (de > ate) [de, ate] = [ate, de];
    const n = daysBetween(ate, de) + 1;
    return { dias: true, de, ate, antDe: addDays(de, -n), antAte: addDays(de, -1), mes: ate.slice(0, 7), n };
  }
  const mes = q.mes || hoje.slice(0, 7);
  if (!isMonth(mes)) throw bad('mês inválido (use AAAA-MM)');
  return { dias: false, mes, ant: addMonths(mes, -1) };
}
export const sqlDesp = (P, ant = false) => (P.dias ? ['vencimento BETWEEN ? AND ?', ant ? [P.antDe, P.antAte] : [P.de, P.ate]] : ['competencia = ?', [ant ? P.ant : P.mes]]);
export const sqlRec = (P, ant = false) => (P.dias ? ['data BETWEEN ? AND ?', ant ? [P.antDe, P.antAte] : [P.de, P.ate]] : ['substr(data,1,7) = ?', [ant ? P.ant : P.mes]]);
