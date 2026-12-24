// Leitura de boletos (DDA) a partir de planilha (.xlsx), CSV/TXT ou texto colado.
// O mês é escolhido pelo usuário; o DIA do vencimento vem do documento.
import { readSheet } from 'read-excel-file/node';
import { descKey } from './util.js';

const DATE_RE = /(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?/;
const ISO_RE = /(\d{4})-(\d{2})-(\d{2})/;
const MONEY_RE = /^(?:R\$\s*)?-?\d{1,3}(?:\.\d{3})*,\d{2}$|^(?:R\$\s*)?-?\d+,\d{2}$|^(?:R\$\s*)?-?\d+\.\d{2}$/;

export function parseMoney(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(Math.abs(v) * 100) / 100 : null;
  let s = String(v ?? '').replace(/R\$|\s/g, '');
  if (!s) return null;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(Math.abs(n) * 100) / 100 : null;
}
const ehDinheiro = (c) => (typeof c === 'number' ? true : MONEY_RE.test(String(c ?? '').trim()));

/** Extrai {dia, completa} de Date, serial de Excel já convertido, ISO ou dd/mm[/aaaa]. */
export function parseDia(v) {
  if (v instanceof Date && !Number.isNaN(+v)) return { dia: v.getUTCDate(), mes: v.getUTCMonth() + 1, ano: v.getUTCFullYear() };
  const s = String(v ?? '').trim();
  let m = s.match(ISO_RE);
  if (m) return { dia: +m[3], mes: +m[2], ano: +m[1] };
  m = s.match(DATE_RE);
  if (m && +m[1] >= 1 && +m[1] <= 31 && +m[2] >= 1 && +m[2] <= 12) {
    let ano = m[3] ? +m[3] : null; if (ano != null && ano < 100) ano += 2000;
    return { dia: +m[1], mes: +m[2], ano };
  }
  return null;
}
const ehData = (c) => parseDia(c) != null && (c instanceof Date || /^\s*(\d{1,2}[/.-]\d{1,2}([/.-]\d{2,4})?|\d{4}-\d{2}-\d{2})\s*$/.test(String(c)));

const HEAD = {
  valor: /^(valor|total|montante|valor\s*(do\s*)?(boleto|titulo|documento|nominal|a\s*pagar)?)/i,
  venc: /venc|data/i,
  desc: /benefici|cedente|favorecid|emissor|descri|empresa|nome|sacador|pagador|lancamento|historico/i,
};
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim();

function mapaCabecalho(rows) {
  for (let i = 0; i < Math.min(rows.length, 12); i++) {
    const cells = rows[i].map((c) => norm(c));
    const col = {};
    cells.forEach((c, j) => {
      if (!c || c.length > 40) return;
      if (col.valor == null && HEAD.valor.test(c)) col.valor = j;
      else if (col.venc == null && /venc/i.test(c)) col.venc = j;
      else if (col.desc == null && HEAD.desc.test(c)) col.desc = j;
    });
    if (col.venc == null) cells.forEach((c, j) => { if (col.venc == null && c.length <= 40 && /^data/i.test(c)) col.venc = j; });
    if (col.valor != null && (col.venc != null || col.desc != null)) return { linha: i, col };
  }
  return null;
}

/** Linha de texto único (colada do internet banking): data, valor e descrição soltos. */
function linhaDeTexto(s) {
  const t = String(s).trim();
  if (!t) return null;
  const partes = t.split(/\t|;|\s{2,}/).map((x) => x.trim()).filter(Boolean);
  if (partes.length >= 2) return partes;
  const dm = t.match(/\d{4}-\d{2}-\d{2}|\d{1,2}[/.-]\d{1,2}(?:[/.-]\d{2,4})?/);
  const vm = [...t.matchAll(/(?:R\$\s*)?\d{1,3}(?:\.\d{3})*,\d{2}|(?:R\$\s*)?\d+,\d{2}/g)].pop();
  if (!dm || !vm) return null;
  const resto = t.replace(dm[0], ' ').replace(vm[0], ' ').replace(/R\$/g, ' ').replace(/\s+/g, ' ').trim();
  return [dm[0], resto, vm[0]];
}

export function extrairBoletos(rows, mes) {
  const [ano, mm] = mes.split('-').map(Number);
  const ultimo = new Date(Date.UTC(ano, mm, 0)).getUTCDate();
  const linhas = rows.map((r) => (Array.isArray(r) ? r : linhaDeTexto(r))).filter((r) => r && r.length);
  const cab = mapaCabecalho(linhas);
  const itens = [], ignoradas = [];
  const dados = cab ? linhas.slice(cab.linha + 1) : linhas;
  for (const r of dados) {
    const cells = r.map((c) => (c == null ? '' : c));
    let valor = cab?.col.valor != null ? parseMoney(cells[cab.col.valor]) : null;
    if (valor == null) { const c = cells.find(ehDinheiro); valor = c == null ? null : parseMoney(c); }
    let d = cab?.col.venc != null ? parseDia(cells[cab.col.venc]) : null;
    if (!d) { const c = cells.find(ehData); d = c == null ? null : parseDia(c); }
    let desc = cab?.col.desc != null ? String(cells[cab.col.desc]).trim() : '';
    if (!desc) desc = cells.filter((c) => typeof c === 'string' && !ehData(c) && !ehDinheiro(c) && /[A-Za-zÀ-ú]{3}/.test(c)).sort((a, b) => b.length - a.length)[0]?.trim() || '';
    if (!valor || valor <= 0 || !desc) { if (cells.some((c) => String(c).trim())) ignoradas.push(cells.map((c) => String(c)).join(' | ').slice(0, 120)); continue; }
    const dia = d ? Math.min(d.dia, ultimo) : null;
    itens.push({
      descricao: desc.replace(/\s+/g, ' ').slice(0, 160), valor,
      vencimento: dia ? `${mes}-${String(dia).padStart(2, '0')}` : null,
      dataDocumento: d && d.ano ? `${d.ano}-${String(d.mes).padStart(2, '0')}-${String(d.dia).padStart(2, '0')}` : null,
      aviso: !d ? 'sem data no documento — informe o vencimento' : d.dia > ultimo ? `dia ${d.dia} não existe neste mês — ajustado para ${ultimo}` : null,
    });
  }
  return { itens, ignoradas: ignoradas.slice(0, 20) };
}

export async function lerArquivo(nome, buffer) {
  const n = String(nome || '').toLowerCase();
  if (n.endsWith('.xlsx')) {
    const planilhas = await readSheet(buffer, { trim: true }).catch(() => { throw new Error('Não consegui ler a planilha. Salve como .xlsx ou .csv e tente de novo.'); });
    return planilhas.length && !Array.isArray(planilhas[0]) && planilhas[0]?.data ? planilhas.flatMap((x) => x.data || []) : planilhas; // 1ª aba (ou todas, se vier uma lista de abas)
  }
  if (n.endsWith('.xls') || n.endsWith('.pdf')) throw new Error('Formato não suportado. Salve a planilha como .xlsx ou .csv (ou cole o texto dos boletos).');
  return lerTexto(buffer.toString('utf8'));
}

export function lerTexto(texto) {
  const linhas = String(texto || '').replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
  if (!linhas.length) return [];
  const amostra = linhas.slice(0, 5);
  const sep = [';', '\t', ','].find((c) => { const n = amostra.map((l) => l.split(c).length - 1); return n[0] >= (c === ',' ? 2 : 1) && n.every((x) => x === n[0]); });
  if (!sep) return linhas; // texto livre: uma linha por boleto
  return linhas.map((l) => { const out = []; let cur = '', q = false; for (const ch of l) { if (ch === '"') q = !q; else if (ch === sep && !q) { out.push(cur.trim()); cur = ''; } else cur += ch; } out.push(cur.trim()); return out; });
}

export const chaveBoleto = (mes, descricao, valor, vencimento) => `boleto:${mes}:${descKey(descricao)}:${Math.round(valor * 100)}:${vencimento}`;
