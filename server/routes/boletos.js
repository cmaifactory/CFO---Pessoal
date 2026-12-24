// Importação em massa de boletos (DDA) do mês escolhido pelo usuário.
import { Router } from 'express';
import { requireAuth } from './auth.js';
import { bad, str, money, isMonth, fromCents, descKey } from '../util.js';
import { lerArquivo, lerTexto, extrairBoletos, chaveBoleto } from '../boletos.js';

export default function boletosRoutes(ctx) {
  const r = Router(), { db } = ctx;
  r.use('/boletos', requireAuth);
  const mesOf = (v) => { const m = String(v || ''); if (!isMonth(m)) throw bad('Escolha o mês dos boletos (AAAA-MM)'); return m; };

  // 1) Lê o documento e devolve a prévia, sem gravar nada.
  r.post('/boletos/previa', async (req, res) => {
    const mes = mesOf(req.body.mes);
    let rows;
    try {
      if (req.body.dados) rows = await lerArquivo(str(req.body.nome, { max: 200, name: 'nome do arquivo' }), Buffer.from(String(req.body.dados), 'base64'));
      else if (req.body.texto) rows = lerTexto(String(req.body.texto).slice(0, 200000));
      else throw new Error('Envie um arquivo ou cole o texto dos boletos.');
    } catch (e) { throw bad(e.message); }
    const { itens, ignoradas } = extrairBoletos(rows, mes);
    const existentes = await db.all('SELECT descricao, valor_cents, vencimento FROM expenses WHERE household_id = ? AND competencia = ?', req.user.household_id, mes);
    const vistos = new Set(existentes.map((e) => `${descKey(e.descricao)}|${e.valor_cents}`));
    res.json({ mes, itens: itens.map((i) => ({ ...i, duplicado: vistos.has(`${descKey(i.descricao)}|${Math.round(i.valor * 100)}`) })), ignoradas });
  });

  // 2) Grava os boletos confirmados como contas a pagar do mês.
  r.post('/boletos/importar', async (req, res) => {
    const mes = mesOf(req.body.mes);
    const lista = Array.isArray(req.body.itens) ? req.body.itens.slice(0, 500) : [];
    if (!lista.length) throw bad('Nenhum boleto selecionado');
    let criados = 0, repetidos = 0;
    await db.tx(async (tx) => {
      for (const i of lista) {
        const descricao = str(i.descricao, { required: true, name: 'descrição', max: 160 }), cents = money(i.valor);
        const venc = String(i.vencimento || '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(venc) || venc.slice(0, 7) !== mes) throw bad(`Vencimento inválido em "${descricao}": deve estar em ${mes}`);
        const ins = await tx.run(`INSERT INTO expenses (household_id, descricao, valor_cents, vencimento, competencia, categoria, status, origem, external_key, nota)
          VALUES (?,?,?,?,?, 'Outros', 'Em aberto', 'boleto', ?, 'Importado do DDA') ON CONFLICT DO NOTHING`, req.user.household_id, descricao, cents, venc, mes, chaveBoleto(mes, descricao, fromCents(cents), venc));
        if (ins.changes) criados++; else repetidos++;
      }
    });
    res.status(201).json({ criados, repetidos });
  });
  return r;
}
