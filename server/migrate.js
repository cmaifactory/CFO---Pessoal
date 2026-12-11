import { toCents } from './util.js';

const MONTH_KEYS = {
  Janeiro: '01', Fevereiro: '02', 'Março': '03', Abril: '04', Maio: '05', Junho: '06',
  Julho: '07', Agosto: '08', Setembro: '09', Outubro: '10', Novembro: '11', Dezembro: '12',
};
const CATS = { 'Custo Fixo': 'Custo Fixo', 'Custo Variavel': 'Custo Variável', 'Custo Diario': 'Custo Diário', Primicia: 'Primícia' };
const isoOk = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(new Date(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;

// Corrige datas de pagamento claramente erradas e devolve o aviso para o relatório.
export function sanitizePagamento(pag, venc) {
  if (pag == null || pag === '') return { value: null };
  if (isoOk(pag)) {
    const y = Number(pag.slice(0, 4));
    const vy = Number(venc.slice(0, 4));
    if (y === vy) return { value: pag };
    const fixed = `${vy}${pag.slice(4)}`;
    if (isoOk(fixed) && Math.abs(Date.parse(fixed) - Date.parse(venc)) <= 90 * 86400000) return { value: fixed, warn: `ano ${y} corrigido para ${vy}` };
    return { value: null, warn: `data ${pag} descartada` };
  }
  let m = pag.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  let y, mo, d;
  if (m) { [, d, mo, y] = m; } else if ((m = pag.match(/^(\d{2})\/(\d{2})(\d{4})$/))) { [, d, mo, y] = m; }
  if (!m) return { value: null, warn: `formato inválido "${pag}" descartado` };
  const last = new Date(Date.UTC(Number(y), Number(mo), 0)).getUTCDate();
  const dd = String(Math.min(Number(d), last)).padStart(2, '0');
  return { value: `${y}-${mo}-${dd}`, warn: `"${pag}" interpretado como ${y}-${mo}-${dd}` };
}

export function parseDespesas(json) {
  const out = [];
  const warnings = [];
  for (const [mes, lista] of Object.entries(json.months || {})) {
    let competencia;
    if (MONTH_KEYS[mes]) competencia = `2026-${MONTH_KEYS[mes]}`;
    else if (/^Jan 27$/i.test(mes)) competencia = '2027-01';
    else { warnings.push(`Mês desconhecido "${mes}" ignorado`); continue; }
    for (const l of lista) {
      if (!isoOk(l.venc) || !(l.valor >= 0)) { warnings.push(`${mes}: lançamento inválido "${l.desc}" ignorado`); continue; }
      if (l.valor === 0) warnings.push(`${mes} · ${l.desc}: valor R$ 0,00 importado como está (defina o valor quando souber)`);
      const pago = l.status === 'Pago';
      const p = pago ? sanitizePagamento(l.pag, l.venc) : { value: null };
      if (p.warn) warnings.push(`${mes} · ${l.desc}: pagamento ${p.warn}`);
      out.push({
        descricao: String(l.desc).trim().replace(/\s+/g, ' '), valor_cents: toCents(l.valor), vencimento: l.venc, competencia,
        categoria: CATS[l.cat] || l.cat || 'Custo Variável', status: pago ? 'Pago' : 'Em aberto', pago_em: p.value,
      });
    }
  }
  return { rows: out, warnings };
}

// Importação única: só com a tabela vazia, nunca sobrescreve.
export async function importDespesas(db, hid, json) {
  const have = (await db.get('SELECT COUNT(*) n FROM expenses WHERE household_id = ?', hid)).n;
  if (have > 0) return { imported: 0, skipped: true, reason: 'A tabela de despesas não está vazia; importação única não sobrescreve dados.', warnings: [] };
  const { rows, warnings } = parseDespesas(json);
  await db.tx(async (t) => {
    for (let i = 0; i < rows.length; i += 100) {
      const part = rows.slice(i, i + 100);
      await t.run(`INSERT INTO expenses (household_id, descricao, valor_cents, vencimento, competencia, categoria, status, pago_em, origem) VALUES ${part.map(() => "(?,?,?,?,?,?,?,?,'migracao')").join(',')}`,
        ...part.flatMap((r) => [hid, r.descricao, r.valor_cents, r.vencimento, r.competencia, r.categoria, r.status, r.pago_em]));
    }
  });
  return { imported: rows.length, skipped: false, warnings };
}
