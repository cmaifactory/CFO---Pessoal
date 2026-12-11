import { addMonths } from './util.js';

// Plano determinístico: menor valor de negociação primeiro (quitadas por último as maiores).
// Esforço mensal = total de negociação / 12. Mês sugerido = mês em que o acumulado
// das negociações cabe no orçamento mensal (limitado à janela de 12 meses).
export function planoDividas(debts, startMonth, janela = 12) {
  const abertas = debts.filter((d) => !d.quitada).sort((a, b) => a.negociacao_cents - b.negociacao_cents || a.id - b.id);
  const totalNeg = abertas.reduce((s, d) => s + d.negociacao_cents, 0);
  const totalFace = abertas.reduce((s, d) => s + d.face_cents, 0);
  const esforco = Math.round(totalNeg / janela);
  let acum = 0;
  const itens = abertas.map((d, i) => {
    acum += d.negociacao_cents;
    const idx = esforco ? Math.min(janela, Math.max(1, Math.ceil(acum / esforco - 1e-9))) : 1;
    return {
      ordem: i + 1, id: d.id, credor: d.credor, origem: d.origem,
      face_cents: d.face_cents, negociacao_cents: d.negociacao_cents,
      desconto_cents: d.face_cents - d.negociacao_cents,
      desconto_pct: d.face_cents ? Math.round(((d.face_cents - d.negociacao_cents) / d.face_cents) * 1000) / 10 : 0,
      mes: addMonths(startMonth, idx - 1), mes_indice: idx,
    };
  });
  return {
    inicio: startMonth, janela, itens,
    totais: { face_cents: totalFace, negociacao_cents: totalNeg, desconto_cents: totalFace - totalNeg, esforco_mensal_cents: esforco },
  };
}
