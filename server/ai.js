import { fromCents, MONTHS_PT } from './util.js';

const brl = (c) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
export const mesLabel = (m) => `${MONTHS_PT[Number(m.slice(5, 7)) - 1]}/${m.slice(0, 4)}`;

const SYSTEM = `Você é o consultor financeiro pessoal de um casal brasileiro (visão consolidada, sem separar por pessoa).
Regras invioláveis:
- Use SOMENTE os números do contexto JSON fornecido. Nunca invente valores, datas ou contas. Se faltar dado, diga que falta.
- Você apenas analisa e recomenda. Nunca execute, prometa ou simule pagamento, negociação ou qualquer movimentação de dinheiro.
- Transferências entre contas do casal são movimentação interna (já excluídas dos totais).
- Responda em português do Brasil, valores em reais (R$), de forma direta e prática, em Markdown curto.`;

async function callAnthropic(config, fetchImpl, user) {
  const res = await fetchImpl(`${config.anthropicBase}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': config.anthropicKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: config.anthropicModel, max_tokens: 1500, system: SYSTEM, messages: [{ role: 'user', content: user }] }),
  });
  if (!res.ok) throw new Error(`IA indisponível (HTTP ${res.status})`);
  const body = await res.json();
  const text = (body.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
  if (!text) throw new Error('IA retornou resposta vazia');
  return text;
}

export async function consult(config, fetchImpl, { tarefa, contexto, pergunta, localText }) {
  if (config.anthropicKey) {
    try {
      const prompt = `${tarefa}\n\nContexto (JSON com números reais do banco de dados):\n${JSON.stringify(contexto)}\n\n${pergunta ? `Pergunta do usuário: ${pergunta}` : 'Sem pergunta específica.'}`;
      return { texto: await callAnthropic(config, fetchImpl, prompt), fonte: 'ia' };
    } catch (e) {
      return { texto: `${localText}\n\n_(IA indisponível agora: ${e.message}. Análise determinística exibida.)_`, fonte: 'local' };
    }
  }
  return { texto: localText, fonte: 'local' };
}

export function contextoMensal(r) {
  return {
    mes: r.mes, receitas: fromCents(r.receitas_cents), despesas: fromCents(r.despesas_cents), saldo: fromCents(r.receitas_cents - r.despesas_cents),
    por_categoria: r.por_categoria.map((c) => ({ categoria: c.categoria, total: fromCents(c.cents) })),
    por_status: r.por_status.map((s) => ({ status: s.status, total: fromCents(s.cents), quantidade: s.n })),
    vencidas: r.vencidas.map((e) => ({ descricao: e.descricao, valor: fromCents(e.valor_cents), vencimento: e.vencimento })),
    proximas: r.proximas.map((e) => ({ descricao: e.descricao, valor: fromCents(e.valor_cents), vencimento: e.vencimento })),
    maiores_despesas: r.maiores.map((e) => ({ descricao: e.descricao, valor: fromCents(e.valor_cents), categoria: e.categoria })),
    mes_anterior: r.anterior && { mes: r.anterior.mes, receitas: fromCents(r.anterior.receitas_cents), despesas: fromCents(r.anterior.despesas_cents) },
    saldo_em_conta: r.saldo_bancos_cents == null ? null : fromCents(r.saldo_bancos_cents),
  };
}

export function analiseLocal(r) {
  const L = [];
  const saldo = r.receitas_cents - r.despesas_cents;
  L.push(`## Análise de ${mesLabel(r.mes)}`);
  L.push(`- **Receitas:** ${brl(r.receitas_cents)} · **Despesas:** ${brl(r.despesas_cents)} · **Saldo do mês:** ${brl(saldo)}${saldo < 0 ? ' ⚠️ (despesas acima das receitas)' : ''}`);
  if (r.anterior) {
    const dif = r.despesas_cents - r.anterior.despesas_cents;
    const pct = r.anterior.despesas_cents ? Math.round((dif / r.anterior.despesas_cents) * 100) : 0;
    L.push(`- **Vs. ${mesLabel(r.anterior.mes)}:** despesas ${dif >= 0 ? 'subiram' : 'caíram'} ${brl(Math.abs(dif))} (${pct}%).`);
  }
  if (r.por_categoria.length) L.push(`- **Maior categoria:** ${r.por_categoria[0].categoria}, ${brl(r.por_categoria[0].cents)} (${r.despesas_cents ? Math.round((r.por_categoria[0].cents / r.despesas_cents) * 100) : 0}% das despesas).`);
  if (r.maiores.length) L.push(`- **Maiores despesas:** ${r.maiores.slice(0, 3).map((e) => `${e.descricao} (${brl(e.valor_cents)})`).join('; ')}.`);
  if (r.vencidas.length) {
    const tot = r.vencidas.reduce((s, e) => s + e.valor_cents, 0);
    L.push(`\n### Atenção: ${r.vencidas.length} conta(s) vencida(s), ${brl(tot)}`);
    for (const e of r.vencidas.slice(0, 8)) L.push(`- ${e.descricao} — ${brl(e.valor_cents)} (venceu em ${e.vencimento.split('-').reverse().join('/')})`);
  }
  if (r.proximas.length) {
    L.push(`\n### Próximas a vencer`);
    for (const e of r.proximas.slice(0, 8)) L.push(`- ${e.descricao} — ${brl(e.valor_cents)} (${e.vencimento.split('-').reverse().join('/')})`);
  }
  if (r.saldo_bancos_cents != null) {
    const aberto = r.por_status.filter((s) => s.status !== 'Pago').reduce((s, x) => s + x.cents, 0);
    L.push(`\n**Caixa:** saldo em conta ${brl(r.saldo_bancos_cents)} vs. ${brl(aberto)} ainda a pagar no mês — ${r.saldo_bancos_cents >= aberto ? 'cobre as contas em aberto.' : 'não cobre todas as contas em aberto: priorize juros e vencidas.'}`);
  }
  L.push(`\n_Análise determinística sobre os números reais. Configure ANTHROPIC_API_KEY para respostas do consultor de IA._`);
  return L.join('\n');
}

export function contextoDividas(plano, abertas, quitadas) {
  return {
    inicio: plano.inicio, janela_meses: plano.janela,
    totais: Object.fromEntries(Object.entries(plano.totais).map(([k, v]) => [k.replace('_cents', ''), fromCents(v)])),
    cronograma: plano.itens.map((i) => ({ ordem: i.ordem, credor: i.credor, origem: i.origem, face: fromCents(i.face_cents), negociacao: fromCents(i.negociacao_cents), desconto_pct: i.desconto_pct, mes_sugerido: i.mes })),
    dividas_em_aberto: abertas, dividas_quitadas: quitadas,
  };
}

export function planoLocal(plano) {
  const t = plano.totais;
  if (!plano.itens.length) return '## Plano de dívidas\nNenhuma dívida em aberto cadastrada. Cadastre as dívidas na aba **Dívidas** para gerar o plano.';
  const L = [`## Plano de quitação em ${plano.janela} meses`,
    `**Resumo:** ${plano.itens.length} dívida(s) em aberto. Face ${brl(t.face_cents)}; negociando por ${brl(t.negociacao_cents)} (economia de ${brl(t.desconto_cents)}). Esforço mensal: **${brl(t.esforco_mensal_cents)}**.`,
    '\n### Passos (menor valor de negociação primeiro)'];
  for (const i of plano.itens) L.push(`${i.ordem}. **${i.credor}** — negociar por ${brl(i.negociacao_cents)} (face ${brl(i.face_cents)}, desconto ${i.desconto_pct}%) até **${mesLabel(i.mes)}**.`);
  L.push('\n### Riscos', '- Propostas de negociação mudam e expiram: confirme valores antes de pagar.', '- Não pague nada por link recebido por SMS/WhatsApp; use apenas canais oficiais do credor ou do Serasa.',
    '- Se a renda do mês não comportar o esforço mensal, preserve primeiro as contas essenciais e reordene o cronograma.',
    '\n_Este plano apenas recomenda; nenhuma negociação ou pagamento é feito pelo sistema._');
  return L.join('\n');
}
