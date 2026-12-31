// CFO Pessoal — SPA sem dependências. Todo texto dinâmico passa por esc() (sem innerHTML cru).
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const brl = (n) => (n == null ? '—' : Number(n).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));
const fdate = (d) => (d ? d.slice(0, 10).split('-').reverse().join('/') : '—');
const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
const mlabel = (m) => `${MESES[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`;
const mshort = (m) => MESES[Number(m.slice(5)) - 1].slice(0, 3);
const shift = (m, n) => { const d = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5) - 1 + n, 1)); return d.toISOString().slice(0, 7); };
const hoje = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());

const S = { mods: null, modMap: { despesas: {}, receitas: {} }, user: null, view: 'visao', mes: hoje().slice(0, 7), cats: [], de: '', ate: '', filtros: { q: '', status: '', categoria: '' }, txFiltro: 'revisar' };

async function api(method, path, body) {
  const res = await fetch('/api' + path, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin' });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && S.user) { S.user = null; render(); }
  if (!res.ok) throw new Error(data.erro || `Erro ${res.status}`);
  return data;
}
function toast(msg, err = false) {
  const t = document.createElement('div');
  t.className = 'toast' + (err ? ' err' : ''); t.textContent = msg;
  $('#toasts').append(t); setTimeout(() => t.remove(), err ? 6500 : 3200);
}
const guard = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { toast(e.message, true); } };

// Markdown mínimo e seguro (escapa primeiro).
function md(text) {
  const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/(^|\s)_(.+?)_(?=\s|$|[.,;])/g, '$1<em>$2</em>');
  let out = '', list = null;
  const close = () => { if (list) { out += `</${list}>`; list = null; } };
  for (const line of String(text).split('\n')) {
    let m;
    if ((m = /^(#{1,3})\s+(.*)/.exec(line))) { close(); out += `<h${m[1].length === 1 ? 2 : m[1].length}>${inline(m[2])}</h${m[1].length === 1 ? 2 : m[1].length}>`; }
    else if ((m = /^\s*[-*]\s+(.*)/.exec(line))) { if (list !== 'ul') { close(); out += '<ul>'; list = 'ul'; } out += `<li>${inline(m[1])}</li>`; }
    else if ((m = /^\s*\d+\.\s+(.*)/.exec(line))) { if (list !== 'ol') { close(); out += '<ol>'; list = 'ol'; } out += `<li>${inline(m[1])}</li>`; }
    else if (!line.trim()) close();
    else { close(); out += `<p>${inline(line)}</p>`; }
  }
  close(); return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let watching = false;
// Acompanha a sincronização em segundo plano (Netlify) até terminar e recarrega a tela.
async function watchSync() {
  if (watching) return; watching = true;
  try {
    for (let i = 0; i < 200; i++) { await sleep(3000); const b = await api('GET', '/bancos'); if (!b.sincronizando) break; }
  } finally { watching = false; loadView(); }
}
async function runSync(itemId) {
  const r = await api('POST', '/bancos/sincronizar', itemId ? { itemId } : {});
  if (Array.isArray(r.itens)) {
    toast(`${r.itens.reduce((s, i) => s + i.novas, 0)} nova(s) transação(ões); ${r.transferenciasInternas} transferência(s) interna(s)`);
    r.itens.filter((i) => i.erro).forEach((i) => toast(i.erro, true)); loadView(); return;
  }
  if (!r.iniciada) { toast(r.motivo || 'Nada para sincronizar'); loadView(); return; }
  toast('Sincronizando em segundo plano. Na primeira vez (histórico de meses) pode levar alguns minutos.');
  watchSync();
}

// CSV simples (aceita ; ou , e aspas). Cabeçalhos tolerantes a acento/caixa.
function parseCsv(text) {
  const sep = (text.split('\n')[0].match(/;/g) || []).length >= (text.split('\n')[0].match(/,/g) || []).length ? ';' : ',';
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
    else if (c === '"') q = true;
    else if (c === sep) { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); cur = ''; if (row.some((x) => x.trim())) rows.push(row); row = []; }
    else cur += c;
  }
  row.push(cur); if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}
const norm = (h) => h.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]+/g, ' ').trim();
const brNum = (v) => Number(String(v).replace(/[^\d,.-]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'));
const isoDate = (v) => { const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec((v || '').trim()); return m ? `${m[3]}-${m[2]}-${m[1]}` : (/^\d{4}-\d{2}-\d{2}$/.test((v || '').trim()) ? v.trim() : undefined); };
function dividasDeCsv(text) {
  const [head, ...body] = parseCsv(text);
  const idx = (names) => head.findIndex((h) => names.includes(norm(h)));
  const c = { credor: idx(['credor', 'empresa', 'nome']), origem: idx(['origem', 'contrato', 'produto']), face: idx(['face', 'valor face', 'valor de face', 'valor original', 'valor']),
    neg: idx(['negociacao', 'valor negociacao', 'valor de negociacao', 'valor para negociacao', 'valor negociado']), venc: idx(['vencimento', 'data vencimento', 'data']), nota: idx(['nota', 'observacao']) };
  if (c.credor < 0 || c.face < 0) throw new Error('CSV precisa ao menos das colunas "credor" e "face" (valor de face).');
  return body.map((r) => ({ credor: r[c.credor]?.trim(), origem: c.origem >= 0 ? r[c.origem]?.trim() : undefined, face: brNum(r[c.face]),
    negociacao: c.neg >= 0 && r[c.neg]?.trim() ? brNum(r[c.neg]) : 0, vencimento: c.venc >= 0 ? isoDate(r[c.venc]) : undefined, nota: c.nota >= 0 ? r[c.nota]?.trim() : undefined }));
}

// ---------- modal / formulário ----------
function formModal({ title, fields, values = {}, submit = 'Salvar', onSave }) {
  const dlg = $('#modal');
  const input = (f) => {
    const v = values[f.name] ?? f.default ?? '';
    const common = `name="${f.name}" ${f.required ? 'required' : ''} ${f.autocomplete ? `autocomplete="${f.autocomplete}"` : ''}`;
    if (f.type === 'select') return `<select ${common}>${f.options.map((o) => `<option value="${esc(o)}" ${o === v ? 'selected' : ''}>${esc(f.labels?.[o] ?? o)}</option>`).join('')}</select>`;
    if (f.type === 'textarea') return `<textarea ${common} rows="2">${esc(v)}</textarea>`;
    if (f.type === 'checkbox') return `<input type="checkbox" ${common} ${v ? 'checked' : ''} style="width:auto">`;
    return `<input type="${f.type || 'text'}" ${common} ${f.step ? `step="${f.step}"` : ''} ${f.min != null ? `min="${f.min}"` : ''} value="${esc(v)}">`;
  };
  dlg.innerHTML = `<form class="form" method="dialog"><h2>${esc(title)}</h2>
    ${fields.map((f) => f.row ? '' : `<label>${esc(f.label)}${input(f)}${f.hint ? `<span class="small">${esc(f.hint)}</span>` : ''}</label>`).join('')}
    <div class="row sp"><button type="button" class="btn" value="cancel">Cancelar</button><button class="btn primary" id="msubmit">${esc(submit)}</button></div></form>`;
  const form = $('form', dlg);
  $('[value=cancel]', dlg).onclick = () => dlg.close();
  form.onsubmit = guard(async (e) => {
    e.preventDefault();
    const data = {};
    for (const f of fields) { const el = form.elements[f.name]; data[f.name] = f.type === 'checkbox' ? el.checked : el.value; }
    $('#msubmit').disabled = true;
    try { await onSave(data); dlg.close(); } finally { $('#msubmit').disabled = false; }
  });
  dlg.showModal();
}

// ---------- modalidades (ícones) ----------
const modById = (id) => (S.mods || []).find((m) => m.id === id) || { id, nome: id, icone: '📦', cor: '#adb5bd' };
const chip = (id, attrs = '') => { const m = modById(id); return `<span class="mchip" style="--c:${esc(m.cor)}" title="${esc(m.nome)}" ${attrs}><i aria-hidden="true">${m.icone}</i><span>${esc(m.nome)}</span></span>`; };
async function loadMods() { S.mods = await api('GET', '/modalidades'); }
async function loadModMap() { await loadMods(); S.modMap = await api('GET', `/modalidades/mapa?${periodoQS()}`); }
const pickMod = (tipo, id) => formModal({ title: 'Modalidade deste lançamento', submit: 'Salvar e aprender', fields: [{ name: 'modalidade', label: 'Modalidade (vale para todos os lançamentos com a mesma descrição)', type: 'select', options: S.mods.filter((m) => m.tipo === tipo).map((m) => m.id), labels: Object.fromEntries(S.mods.map((m) => [m.id, `${m.icone} ${m.nome}`])), default: S.modMap[tipo === 'receita' ? 'receitas' : 'despesas'][id] }],
  onSave: async (d) => { const r = await api('POST', '/modalidades/definir', { id, tipo, modalidade: d.modalidade }); toast(`${r.atualizados} lançamento(s) atualizado(s)`); loadView(); } });

// ---------- shell ----------
const NAV = [['visao', 'Visão geral', '▦'], ['pagar', 'Contas a pagar', '🧾'], ['anual', 'Receitas do ano', '📅'], ['despesas', 'Despesas', '↓'], ['receitas', 'Receitas', '↑'], ['dividas', 'Dívidas', '⚖'], ['bancos', 'Bancos', '🏦'], ['cartoes', 'Cartões', '💳'], ['investimentos', 'Investimentos', '📈'], ['insights', 'Insights', '💡'], ['ajustes', 'Ajustes', '🛠️'], ['consultor', 'Consultor IA', '✦'], ['conta', 'Conta', '⚙']];

function render() {
  const app = $('#app');
  if (!S.user) return renderAuth(app);
  app.innerHTML = `<div class="shell"><nav class="side" aria-label="Principal">
    <div class="brand"><i><svg viewBox="0 0 24 24" fill="none" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4 17l5-6 4 4 7-9"/></svg></i>CFO Pessoal</div>
    ${NAV.map(([k, l, i]) => `<button class="nav" data-act="nav" data-v="${k}" ${S.view === k ? 'aria-current="page"' : ''}><span aria-hidden="true">${i}</span>${l}${k === 'bancos' && S.revisar ? `<span class="badge warn">${S.revisar}</span>` : ''}</button>`).join('')}
    <div class="grow"></div><div class="small muted" style="padding:6px 10px">${esc(S.user.nome)}<br>${esc(S.user.household.nome)}</div>
    <button class="nav" data-act="logout">Sair</button></nav><main class="main" id="view"></main></div>`;
  loadView();
}
const loadView = guard(async () => {
  const v = $('#view');
  v.innerHTML = '<p class="muted">Carregando…</p>';
  await ({ visao, anual, pagar, despesas, receitas, dividas, bancos, cartoes, investimentos, insights, ajustes, consultor, conta }[S.view])(v);
});

const periodoAtivo = () => !!(S.de || S.ate);
const periodoQS = () => (periodoAtivo() ? `${S.de ? `de=${S.de}` : ''}${S.de && S.ate ? '&' : ''}${S.ate ? `ate=${S.ate}` : ''}` : `mes=${S.mes}`);
const periodoLabel = () => (periodoAtivo() ? `${S.de ? fdate(S.de) : 'início'} a ${S.ate ? fdate(S.ate) : 'hoje'}` : mlabel(S.mes));
// Filtro por dias (Despesas e Receitas): data inicial/final + atalhos. Vazio = usa o mês.
const diasBar = () => `<div class="row" style="gap:8px;flex-wrap:wrap;margin:0 0 12px;align-items:center"><span class="small muted">Filtrar por dias:</span>
  <input type="date" id="pde" value="${S.de}" aria-label="De" style="width:auto"><span class="small muted">até</span><input type="date" id="pate" value="${S.ate}" aria-label="Até" style="width:auto">
  <button class="btn sm" data-act="per" data-d="hoje">Hoje</button><button class="btn sm" data-act="per" data-d="7">7 dias</button><button class="btn sm" data-act="per" data-d="30">30 dias</button><button class="btn sm" data-act="per" data-d="mes">Este mês</button>
  ${periodoAtivo() ? '<button class="btn sm danger" data-act="per" data-d="limpar">Voltar ao mês</button>' : ''}</div>`;
function bindDias() {
  $('#pde').onchange = (e) => { S.de = e.target.value; loadView(); };
  $('#pate').onchange = (e) => { S.ate = e.target.value; loadView(); };
}
function monthBar(title, extra = '', dias = false) {
  if (dias && periodoAtivo()) return `<div class="top"><h1>${esc(title)}</h1>${extra}<div class="monthpick"><b>${periodoLabel()}</b></div></div>`;
  return `<div class="top"><h1>${esc(title)}</h1>${extra}<div class="monthpick"><button class="btn sm" data-act="mes" data-n="-1" aria-label="Mês anterior">‹</button><b>${mlabel(S.mes)}</b><button class="btn sm" data-act="mes" data-n="1" aria-label="Próximo mês">›</button></div></div>`;
}

// ---------- Visão geral ----------
async function visao(v) {
  await loadMods();
  const [r, b, md, ins] = await Promise.all([api('GET', `/resumo?${periodoQS()}`), api('GET', '/bancos'), api('GET', `/modalidades/resumo?${periodoQS()}`), api('GET', `/insights?${periodoQS()}`).catch(() => ({ itens: [] }))]);
  S.revisar = b.revisar;
  const aberto = r.porStatus.filter((s) => s.status !== 'Pago').reduce((s, x) => s + x.total, 0);
  const max = Math.max(1, ...r.serie.map((s) => Math.max(s.despesas, s.receitas)));
  const bw = 100 / r.serie.length;
  const chart = `<svg class="chart" viewBox="0 0 400 190" role="img" aria-label="Receitas e despesas dos últimos 12 meses">
    ${r.serie.map((s, i) => { const x = i * 33 + 4, hd = (s.despesas / max) * 150, hr = (s.receitas / max) * 150;
      return `<rect x="${x}" y="${160 - hr}" width="13" height="${hr}" rx="2" fill="var(--ok)" opacity=".85"><title>${mlabel(s.mes)} · receitas ${brl(s.receitas)}</title></rect>
      <rect x="${x + 14}" y="${160 - hd}" width="13" height="${hd}" rx="2" fill="var(--brand)"><title>${mlabel(s.mes)} · despesas ${brl(s.despesas)}</title></rect>
      <text x="${x + 13}" y="176" text-anchor="middle">${mshort(s.mes)}</text>`; }).join('')}</svg>`;
  const tot = r.porCategoria.reduce((s, c) => s + c.total, 0) || 1;
  const lista = (arr, vazio) => arr.length ? `<div class="scroll"><table><tbody>${arr.map((e) => `<tr><td>${esc(e.descricao)}<div class="small muted">${fdate(e.vencimento)}</div></td><td class="r num">${brl(e.valor)}</td>
    <td class="act"><button class="btn sm" data-act="pagar" data-id="${e.id}">Dar baixa</button></td></tr>`).join('')}</tbody></table></div>` : `<div class="empty">${vazio}</div>`;
  v.innerHTML = `${monthBar('Visão geral', '', true)}${diasBar()}
    ${b.alertas.map((a) => `<div class="alert ${a.tipo === 'erro' ? 'bad' : ''}" style="margin-bottom:10px">${esc(a.mensagem)}</div>`).join('')}
    <div class="grid g4">
      <div class="card kpi"><div class="label">Receitas</div><div class="value num ok">${brl(r.receitas)}</div></div>
      <div class="card kpi"><div class="label">Despesas</div><div class="value num">${brl(r.despesas)}</div><div class="small muted">${r.dias ? 'período anterior' : 'mês anterior'} ${brl(r.anterior.despesas)}</div></div>
      <div class="card kpi"><div class="label">Saldo ${r.dias ? 'do período' : 'do mês'}</div><div class="value num ${r.saldo < 0 ? 'bad' : 'ok'}">${brl(r.saldo)}</div></div>
      <div class="card kpi"><div class="label">A pagar ${r.dias ? 'no período' : 'no mês'}</div><div class="value num ${aberto ? 'warn' : ''}">${brl(aberto)}</div>${r.saldoEmConta != null ? `<div class="small muted">em conta ${brl(r.saldoEmConta)}</div>` : '<div class="small muted">conecte seus bancos</div>'}</div>
    </div>
    <div class="grid g3" style="margin-top:14px">
      <div class="card"><h3>Últimos 12 meses <span class="small muted">(<span class="ok">■</span> receitas · <span style="color:var(--brand)">■</span> despesas)</span></h3>${chart}</div>
      <div class="card"><h3>Por status</h3>${r.porStatus.length ? r.porStatus.map((s) => `<div class="row sp" style="padding:5px 0"><span class="badge ${s.status === 'Em aberto' ? 'Aberto' : s.status}">${s.status}</span><span class="num">${brl(s.total)} <span class="muted small">(${s.quantidade})</span></span></div>`).join('') : '<div class="empty">Sem despesas neste mês</div>'}</div>
    </div>
    <div class="grid g2" style="margin-top:14px">
      <div class="card"><div class="row sp"><h3>Para onde vai o dinheiro <span class="small muted">por modalidade</span></h3><span class="small muted">${brl(md.totalDespesas)}</span></div>
        ${md.despesas.length ? md.despesas.slice(0, 9).map((m) => `<div class="mrow"><span class="mico" style="--c:${esc(m.cor)}" aria-hidden="true">${m.icone}</span>
          <div class="mbody"><div class="row sp"><b>${esc(m.nome)}</b><span class="num">${brl(m.total)}</span></div>
          <div class="bar"><span style="width:${m.pct}%;background:${esc(m.cor)}"></span></div>
          <div class="small muted">${m.pct}% · ${m.quantidade} lanç.${m.variacaoPct != null ? ` · <span class="${m.variacaoPct > 10 ? 'bad' : m.variacaoPct < -10 ? 'ok' : ''}">${m.variacaoPct > 0 ? '▲' : '▼'} ${Math.abs(m.variacaoPct)}% vs mês anterior</span>` : ''}</div></div></div>`).join('') : '<div class="empty">Sem despesas neste mês</div>'}</div>
      <div class="card"><div class="row sp"><h3>💡 Insights do mês</h3><button class="btn sm" data-act="nav" data-v="insights">Ver todos</button></div>
        ${ins.itens.length ? ins.itens.slice(0, 4).map((i) => `<div class="ins ${i.tipo}"><i aria-hidden="true">${i.icone}</i><div><b>${esc(i.titulo)}</b><div class="small muted">${esc(i.texto)}</div></div></div>`).join('') : '<div class="empty">Lance despesas e receitas para ver análises</div>'}
        ${ins.economiaPotencial ? `<p class="small" style="margin:8px 0 0">Economia potencial estimada: <b class="ok num">${brl(ins.economiaPotencial)}</b>/mês</p>` : ''}</div>
    </div>
    <div class="grid g2" style="margin-top:14px">
      <div class="card"><h3>Despesas por categoria</h3>${r.porCategoria.map((c) => `<div class="cat"><span>${esc(c.categoria)}</span><div class="bar"><span style="width:${(c.total / tot) * 100}%"></span></div><span class="num r">${brl(c.total)}</span></div>`).join('') || '<div class="empty">Nada por aqui</div>'}</div>
      <div class="card"><h3>Maiores despesas</h3>${r.maiores.map((e) => `<div class="row sp" style="padding:5px 0"><span>${esc(e.descricao)}</span><span class="num">${brl(e.valor)}</span></div>`).join('') || '<div class="empty">Nada por aqui</div>'}</div>
    </div>
    <div class="grid g2" style="margin-top:14px">
      <div class="card"><h3 class="${r.vencidas.length ? 'bad' : ''}">Contas vencidas (${r.vencidas.length})</h3>${lista(r.vencidas, 'Nenhuma conta vencida 🎉')}</div>
      <div class="card"><h3>Próximas a vencer (15 dias)</h3>${lista(r.proximas, 'Nada vencendo nos próximos dias')}</div>
    </div>`;
  bindDias();
}

// ---------- Visão anual por titular (por enquanto, só receitas) ----------
async function anual(v) {
  S.ano = S.ano || hoje().slice(0, 4);
  let d = await api('GET', `/anual?ano=${S.ano}`);
  if (d.contasSemTitular.length && !S.autoTit) { // descobre o titular sozinho, pela identidade do banco
    S.autoTit = true;
    try { await api('POST', '/bancos/titulares-auto'); d = await api('GET', `/anual?ano=${S.ano}`); } catch { /* segue com o que tem */ }
  }
  const pessoas = ['Gustavo', 'Jessica', 'Compartilhada', 'Sem titular'].filter((k) => k === 'Gustavo' || k === 'Jessica' || d.totais[k].receitas);
  const cor = { Gustavo: '#2563eb', Jessica: '#db2777', Compartilhada: '#7c3aed', 'Sem titular': '#6b7280' };
  const total = pessoas.reduce((s, k) => s + d.totais[k].receitas, 0);
  const pend = d.lancamentosSemTitular.receitas;
  v.innerHTML = `<div class="top"><h1>Receitas do ano <span class="small muted">${S.ano}</span></h1><div class="row"><button class="btn sm" data-act="ano" data-n="-1" aria-label="Ano anterior">‹</button><b>${S.ano}</b><button class="btn sm" data-act="ano" data-n="1" aria-label="Próximo ano">›</button></div></div>
    ${pend || d.contasSemTitular.length ? `<div class="ins dica"><i aria-hidden="true">⚠️</i><div><b>${d.contasSemTitular.length ? `${d.contasSemTitular.length} conta(s) do banco sem titular` : ''}${d.contasSemTitular.length && pend ? ' · ' : ''}${pend ? `${pend} receita(s) sem titular` : ''}</b>
      <div class="small muted">Defina o titular de cada banco em <b>Bancos</b> (lista “Titular” ao lado de cada banco conectado) e dos lançamentos manuais ao editá-los. Até lá, aparecem em “Sem titular”.</div></div></div>` : ''}
    <div class="grid g4" style="margin-top:10px">${pessoas.map((k) => `<div class="card kpi" style="border-top:4px solid ${cor[k]}"><div class="label">${esc(k)}</div><div class="value num ok">${brl(d.totais[k].receitas)}</div><div class="small muted">${total ? Math.round((d.totais[k].receitas / total) * 1000) / 10 : 0}% das receitas do ano</div></div>`).join('')}
      <div class="card kpi" style="border-top:4px solid var(--ink)"><div class="label">Casal (total)</div><div class="value num ok">${brl(total)}</div><div class="small muted">receitas de ${S.ano}</div></div></div>
    <div class="card tablewrap" style="margin-top:14px"><h3>Receitas mês a mês</h3><table><thead><tr><th>Mês</th>${pessoas.map((k) => `<th class="r" style="color:${cor[k]}">${esc(k)}</th>`).join('')}<th class="r">Casal</th></tr></thead><tbody>
      ${d.meses.map((m) => { const r = pessoas.reduce((s, k) => s + m[k].receitas, 0); return `<tr><td>${mlabel(m.mes)}</td>${pessoas.map((k) => `<td class="r num ${m[k].receitas ? 'ok' : 'muted'}">${m[k].receitas ? brl(m[k].receitas) : '—'}</td>`).join('')}<td class="r num ok"><b>${r ? brl(r) : '—'}</b></td></tr>`; }).join('')}
      <tr><td><b>Ano</b></td>${pessoas.map((k) => `<td class="r num ok"><b>${brl(d.totais[k].receitas)}</b></td>`).join('')}<td class="r num ok"><b>${brl(total)}</b></td></tr></tbody></table></div>
    <div class="card" style="margin-top:14px"><h3>Regra: o que um recebe do outro não conta <span class="badge ok">automático</span></h3>
      <p class="small muted">A receita de cada um é só o que entrou nas contas dele vindo de <b>outras pessoas</b>. O app lê o titular de cada banco na Pluggy ${d.automatico.length ? `(${d.automatico.map((a) => `${esc(a.nome)} → ${esc(a.titular || '?')}`).join('; ')})` : '(ainda não identificou nenhum — sincronize os bancos)'} e descarta sozinho o que um recebeu do outro. Os campos abaixo são opcionais, só para acrescentar apelidos.</p>
      <form class="row" id="fnomes" style="gap:10px;flex-wrap:wrap;align-items:end"><label style="flex:1;min-width:220px">Nome do Gustavo no banco<input name="Gustavo" value="${esc(d.nomes.Gustavo)}" placeholder="Ex.: Luiz Gustavo da Cunha"></label>
        <label style="flex:1;min-width:220px">Nome da Jessica no banco<input name="Jessica" value="${esc(d.nomes.Jessica)}" placeholder="Ex.: Jessica Martins"></label><button class="btn primary">Salvar</button></form>
      <p class="small" style="margin:10px 0 0">Desconsiderado por vir do outro: <b>Gustavo</b> ${brl(d.entreVoces.Gustavo.total)} (${d.entreVoces.Gustavo.n} lanç.) · <b>Jessica</b> ${brl(d.entreVoces.Jessica.total)} (${d.entreVoces.Jessica.n} lanç.)<br>Desconsiderado por vir do próprio titular (entre as contas dele): <b>Gustavo</b> ${brl(d.proprias.Gustavo.total)} (${d.proprias.Gustavo.n} lanç.) · <b>Jessica</b> ${brl(d.proprias.Jessica.total)} (${d.proprias.Jessica.n} lanç.)</p></div>
    ${d.semTitular.length ? `<div class="card tablewrap" style="margin-top:14px"><h3>Receitas ainda sem titular <span class="small muted">(agrupadas pela descrição)</span></h3><table><thead><tr><th>Descrição</th><th>Origem</th><th class="r">Qtd.</th><th class="r">Total</th><th>De quem é?</th></tr></thead><tbody>
      ${d.semTitular.map((x) => `<tr><td>${esc(x.descricao)}</td><td class="small muted">${esc(x.origem)}</td><td class="r num">${x.n}</td><td class="r num ok">${brl(x.total)}</td><td><select data-rec-titular="${esc(x.chave)}" aria-label="Titular">${TITULAR_OPTS.map((t) => `<option value="${t}">${t || '— escolher —'}</option>`).join('')}</select></td></tr>`).join('')}</tbody></table>
      <p class="small muted">Escolher o titular vale para todas as receitas com essa mesma descrição (de qualquer ano) que ainda estão sem dono. Receitas que vêm de contas bancárias seguem o titular da conta.</p></div>` : ''}
    <p class="muted small" style="margin-top:14px">Por enquanto só receitas. Transferências entre as contas do casal não entram (são movimentação interna). Receitas do banco contam para o titular da conta; receitas lançadas à mão contam para o titular escolhido no lançamento.</p>`;
}

// ---------- Importar boletos (DDA) ----------
const toBase64 = (buf) => { let s = ''; const b = new Uint8Array(buf); for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
function boletosModal() {
  const dlg = $('#modal');
  dlg.style.width = 'min(900px, 96vw)';
  dlg.onclose = () => { dlg.style.width = ''; };
  const passo1 = () => {
    dlg.innerHTML = `<form class="form" method="dialog"><h2>Importar boletos do DDA</h2>
      <p class="small muted">Envie a planilha (.xlsx), CSV ou TXT exportado do DDA do banco — ou cole a lista. O CFO lê o <b>dia</b> do vencimento no documento e coloca todos no <b>mês que você escolher</b>.</p>
      <label>Mês dos boletos<input type="month" name="mes" required value="${hoje().slice(0, 7)}"></label>
      <label>Arquivo (.xlsx, .csv, .txt)<input type="file" name="arq" accept=".xlsx,.csv,.txt,.tsv"></label>
      <label>…ou cole aqui (um boleto por linha: vencimento, beneficiário e valor)<textarea name="texto" rows="4" placeholder="15/12/2026  ENEL DISTRIBUICAO  R$ 312,45"></textarea></label>
      <div class="row sp"><button type="button" class="btn" value="cancel">Cancelar</button><button class="btn primary" id="blread">Ler documento</button></div></form>`;
    $('[value=cancel]', dlg).onclick = () => dlg.close();
    $('form', dlg).onsubmit = guard(async (e) => {
      e.preventDefault();
      const f = e.target.elements, mes = f.mes.value, arq = f.arq.files[0];
      if (!arq && !f.texto.value.trim()) throw new Error('Escolha um arquivo ou cole a lista de boletos.');
      $('#blread').disabled = true;
      try {
        const body = arq ? { mes, nome: arq.name, dados: toBase64(await arq.arrayBuffer()) } : { mes, texto: f.texto.value };
        passo2(await api('POST', '/boletos/previa', body));
      } finally { const b = $('#blread'); if (b) b.disabled = false; }
    });
  };
  const passo2 = (p) => {
    dlg.innerHTML = `<form class="form" method="dialog"><h2>Conferir boletos de ${mlabel(p.mes)}</h2>
      ${p.itens.length ? `<p class="small muted">Confira, ajuste o que precisar e desmarque o que não quer importar. Itens marcados como <b>já existe</b> começam desmarcados.</p>
      <div class="tablewrap" style="max-height:50vh;overflow:auto"><table><thead><tr><th></th><th>Beneficiário</th><th>Vencimento</th><th class="r">Valor (R$)</th></tr></thead><tbody>
      ${p.itens.map((i, n) => `<tr data-n="${n}"><td><input type="checkbox" class="bl-ok" ${i.duplicado ? '' : 'checked'} style="width:auto" aria-label="Importar"></td>
        <td><input class="bl-desc" value="${esc(i.descricao)}">${i.duplicado ? '<div class="small bad">já existe neste mês</div>' : ''}${i.aviso ? `<div class="small muted">${esc(i.aviso)}</div>` : ''}</td>
        <td><input type="date" class="bl-venc" min="${p.mes}-01" max="${p.mes}-31" value="${esc(i.vencimento || '')}" ${i.vencimento ? '' : 'required'}></td>
        <td class="r"><input type="number" step="0.01" min="0" class="bl-val" value="${i.valor}" style="text-align:right"></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">Não encontrei boletos nesse documento. Confira se ele tem colunas de beneficiário, vencimento e valor.</div>'}
      ${p.ignoradas.length ? `<details class="small muted"><summary>${p.ignoradas.length} linha(s) ignorada(s)</summary>${p.ignoradas.map((l) => `<div>${esc(l)}</div>`).join('')}</details>` : ''}
      <div class="row sp"><button type="button" class="btn" id="blback">Voltar</button>${p.itens.length ? '<button class="btn primary" id="blgo">Importar selecionados</button>' : ''}</div></form>`;
    $('#blback').onclick = passo1;
    $('form', dlg).onsubmit = guard(async (e) => {
      e.preventDefault();
      const itens = [...dlg.querySelectorAll('tbody tr')].filter((tr) => $('.bl-ok', tr).checked).map((tr) => ({ descricao: $('.bl-desc', tr).value, vencimento: $('.bl-venc', tr).value, valor: Number($('.bl-val', tr).value) }));
      if (!itens.length) throw new Error('Nenhum boleto selecionado.');
      $('#blgo').disabled = true;
      try {
        const r = await api('POST', '/boletos/importar', { mes: p.mes, itens });
        toast(`${r.criados} boleto(s) importado(s)${r.repetidos ? `, ${r.repetidos} já existia(m)` : ''}`);
        S.mes = p.mes; dlg.close(); loadView();
      } finally { const b = $('#blgo'); if (b) b.disabled = false; }
    });
  };
  passo1();
  dlg.showModal();
}

// ---------- Contas a pagar (mês atual: vencidas no mês + a vencer até o fim do mês) ----------
async function pagar(v) {
  const h = hoje(), mes = h.slice(0, 7);
  const todas = await api('GET', `/despesas?mes=${mes}`);
  const abertas = todas.filter((e) => e.status !== 'Pago');
  const vencidas = abertas.filter((e) => e.vencimento < h), aVencer = abertas.filter((e) => e.vencimento >= h);
  const soma = (l) => l.reduce((s, e) => s + e.valor, 0);
  const dias = (d) => Math.round((new Date(d + 'T12:00:00Z') - new Date(h + 'T12:00:00Z')) / 864e5);
  S._list = Object.fromEntries(abertas.map((e) => [e.id, e]));
  const linha = (e, venc) => `<tr><td class="num">${fdate(e.vencimento)}<div class="small ${venc ? 'bad' : 'muted'}">${venc ? `venceu há ${-dias(e.vencimento)} dia(s)` : dias(e.vencimento) === 0 ? 'vence hoje' : `em ${dias(e.vencimento)} dia(s)`}</div></td>
    <td>${esc(e.descricao)}${e.origem === 'boleto' ? ' <span class="badge">boleto</span>' : e.origem === 'fatura' ? ' <span class="badge">fatura</span>' : e.origem === 'banco' ? ' <span class="badge">banco</span>' : ''}<div class="small muted">${esc(e.categoria)}</div></td><td class="r num"><b>${brl(e.valor)}</b></td>
    <td class="act"><button class="btn sm" data-act="pagar" data-id="${e.id}">Dar baixa</button> <button class="btn sm" data-act="edit-desp" data-id="${e.id}">Editar</button></td></tr>`;
  const tabela = (l, venc) => `<table><thead><tr><th>Vencimento</th><th>Conta</th><th class="r">Valor</th><th></th></tr></thead><tbody>${l.map((e) => linha(e, venc)).join('')}</tbody></table>`;
  v.innerHTML = `<div class="top"><h1>Contas a pagar <span class="small muted">${mlabel(mes)}</span></h1><span><button class="btn" data-act="boletos-import">⬆ Importar boletos (DDA)</button> <button class="btn primary" data-act="nova-desp">+ Nova conta</button></span></div>
    <div class="grid g4">
      <div class="card kpi"><div class="label">Total em aberto no mês</div><div class="value num">${brl(soma(abertas))}</div><div class="small muted">${abertas.length} conta(s)</div></div>
      <div class="card kpi"><div class="label">Vencidas no mês</div><div class="value num ${vencidas.length ? 'bad' : ''}">${brl(soma(vencidas))}</div><div class="small muted">${vencidas.length} conta(s) sem baixa</div></div>
      <div class="card kpi"><div class="label">A vencer até o fim do mês</div><div class="value num">${brl(soma(aVencer))}</div><div class="small muted">${aVencer.length} conta(s)</div></div>
      <div class="card kpi"><div class="label">Próximo vencimento</div><div class="value num">${aVencer[0] ? fdate(aVencer[0].vencimento) : '—'}</div><div class="small muted">${aVencer[0] ? esc(aVencer[0].descricao) : 'nada a vencer'}</div></div>
    </div>
    <div class="card tablewrap" style="margin-top:14px"><h3 class="bad">⏰ Vencidas em ${mlabel(mes)} e não pagas</h3>${vencidas.length ? tabela(vencidas, true) : '<div class="empty">Nenhuma conta vencida sem baixa 🎉</div>'}</div>
    <div class="card tablewrap" style="margin-top:14px"><h3>📅 A vencer de ${fdate(h)} até o fim do mês</h3>${aVencer.length ? tabela(aVencer, false) : '<div class="empty">Nada a vencer no restante do mês</div>'}</div>
    <p class="muted small" style="margin-top:14px">Mostra só o mês atual: o que venceu e ainda não foi pago, e o que ainda vai vencer. Na virada do mês a lista passa a mostrar o mês seguinte. Entram contas lançadas por você, faturas de cartão e contas importadas do banco. <b>DDA:</b> a Pluggy não fornece os boletos, então use <b>Importar boletos (DDA)</b> para subir a planilha do banco, ou <b>+ Nova conta</b> para um boleto avulso.</p>`;
}

// ---------- Cartões ----------
async function cartoes(v) {
  await loadMods();
  const d = await api('GET', `/cartoes?mes=${S.mes}`);
  const uso = (c) => (c.usoPct == null ? '' : `<div class="bar" title="${c.usoPct}% do limite usado"><span style="width:${Math.min(100, c.usoPct)}%;background:${c.usoPct > 80 ? 'var(--bad)' : c.usoPct > 50 ? 'var(--warn)' : 'var(--ok)'}"></span></div>`);
  v.innerHTML = `${monthBar('Cartões de crédito', '<button class="btn" data-act="nav" data-v="bancos">Sincronizar nos Bancos</button>')}
    <div class="grid g4">
      <div class="card kpi"><div class="label">Fatura atual (todos)</div><div class="value num ${d.totalFaturas > 0 ? 'bad' : ''}">${brl(d.totalFaturas)}</div><div class="small muted">${d.faturaPctRenda != null ? `${d.faturaPctRenda}% da renda do mês` : 'sem renda lançada no mês'}</div></div>
      <div class="card kpi"><div class="label">Limite total</div><div class="value num">${brl(d.totalLimite)}</div><div class="small muted">${d.totalLimite ? `disponível ${brl(d.totalDisponivel)}` : 'o banco não informou o limite'}</div></div>
      <div class="card kpi"><div class="label">Compras no mês</div><div class="value num">${brl(d.comprasMes)}</div><div class="small muted">no(s) cartão(ões), em ${mlabel(d.mes)}</div></div>
      <div class="card kpi"><div class="label">Cartões</div><div class="value num">${d.cartoes.length}</div><div class="small muted">conectados</div></div>
    </div>
    ${d.cartoes.length ? d.cartoes.map((c) => `<div class="card" style="margin-top:14px"><div class="row sp"><h3>💳 ${esc(c.nome)}${c.final ? ` <span class="small muted">final ${esc(c.final)}</span>` : ''}</h3>${c.vencimento ? `<span class="badge warn">vence ${fdate(c.vencimento)}</span>` : ''}</div>
      <div class="grid g3" style="margin-top:8px">
        <div><div class="grid g2"><div><div class="small muted">Fatura atual</div><div class="num" style="font-size:1.3rem"><b>${brl(c.faturaAtual)}</b></div></div>
          <div><div class="small muted">Limite disponível</div><div class="num" style="font-size:1.3rem"><b>${c.disponivel == null ? '—' : brl(c.disponivel)}</b></div></div></div>
          ${uso(c)}<div class="small muted">${c.limite != null ? `limite ${brl(c.limite)}${c.usoPct != null ? ` · ${c.usoPct}% usado` : ''}` : ''}${c.fechamento ? ` · fecha ${fdate(c.fechamento)}` : ''}</div>
          <h3 style="margin-top:14px">Compras em ${mlabel(d.mes)}: ${brl(c.comprasMes)} <span class="small muted">(${c.quantidadeMes} lanç.${c.comprasMesAnterior ? ` · mês anterior ${brl(c.comprasMesAnterior)}` : ''})</span></h3>
          ${c.porModalidade.length ? c.porModalidade.map((m) => `<div class="mrow"><span class="mico" style="--c:${esc(m.cor)}" aria-hidden="true">${m.icone}</span><div class="mbody"><div class="row sp"><b>${esc(m.nome)}</b><span class="num">${brl(m.total)}</span></div><div class="bar"><span style="width:${m.pct}%;background:${esc(m.cor)}"></span></div></div></div>`).join('') : '<div class="empty">Sem compras neste mês</div>'}</div>
        <div><h3>Maiores compras</h3>${c.maiores.length ? c.maiores.map((t) => `<div class="row sp small" style="padding:3px 0"><span>${fdate(t.data)} · ${esc(t.descricao)}</span><b class="num">${brl(t.valor)}</b></div>`).join('') : '<div class="empty">—</div>'}
          ${c.faturas.length ? `<h3 style="margin-top:14px">Faturas anteriores</h3>${c.faturas.map((f) => `<div class="row sp small" style="padding:3px 0"><span>vencimento ${fdate(f.vencimento)}</span><b class="num">${brl(f.total)}</b></div>`).join('')}` : ''}</div>
      </div></div>`).join('') : '<div class="card" style="margin-top:14px"><div class="empty">Nenhum cartão de crédito encontrado. Conecte um banco com cartão em Bancos e sincronize.</div></div>'}
    <p class="muted small" style="margin-top:14px">Compras no cartão não entram como despesa: o que conta é o pagamento da fatura (vira conta a pagar em Despesas). Assim nada é contado em dobro.</p>`;
}

// ---------- Investimentos ----------
const invForm = (conta, saldo, pct) => formModal({ title: conta ? `Valor guardado — ${conta}` : 'Informar valor guardado', submit: 'Salvar', fields: [
  { name: 'conta', label: 'Banco / cofrinho (ex.: Nubank, Itaú, Mercado Pago - Reserva)', required: true, default: conta },
  { name: 'saldo', label: 'Valor guardado hoje (R$)', type: 'number', step: '0.01', min: 0, required: true, default: saldo },
  { name: 'pctCdi', label: 'Rende quantos % do CDI? (100 se não souber)', type: 'number', step: '1', min: 0, default: pct }],
  onSave: async (d) => { await api('PUT', '/investimentos-manual', { conta: d.conta, saldo: Number(d.saldo), pctCdi: Number(d.pctCdi || 100) }); toast('Valor salvo'); loadView(); } });
const pctf = (n) => (n == null ? '—' : `${Number(n).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%`);
async function investimentos(v) {
  const d = await api('GET', '/investimentos');
  const tx = d.taxas || {};
  v.innerHTML = `<div class="top"><h1>Investimentos</h1><button class="btn primary" data-act="inv-add">+ Informar valor guardado</button></div>
    <div class="grid g4">
      <div class="card kpi"><div class="label">Total guardado</div><div class="value num">${brl(d.total)}</div><div class="small muted">${d.itens.length ? `soma dos ${d.itens.length} valor(es) que você informou` : 'nada informado ainda'}</div></div>
      <div class="card kpi"><div class="label">Rendimento estimado/mês</div><div class="value num ok">${d.rendimentoMensalEstimado == null ? '—' : brl(d.rendimentoMensalEstimado)}</div><div class="small muted">usando o % do CDI de cada item</div></div>
      <div class="card kpi"><div class="label">CDI (a.a.)</div><div class="value num">${pctf(tx.cdi?.valor)}</div><div class="small muted">${tx.cdi ? `em ${esc(tx.cdi.data)}` : 'indisponível agora'}</div></div>
      <div class="card kpi"><div class="label">Selic meta · IPCA 12m</div><div class="value num">${pctf(tx.selic?.valor)} · ${pctf(tx.ipca12?.valor)}</div><div class="small muted">Banco Central</div></div>
    </div>
    <div class="card tablewrap" style="margin-top:14px"><h3>Onde está o dinheiro guardado</h3>${d.itens.length ? `<table><thead><tr><th>Banco / cofrinho</th><th class="r">Valor guardado</th><th class="r">% CDI</th><th class="r">Rende/mês</th><th></th></tr></thead><tbody>
      ${d.itens.map((i) => `<tr><td><b>${esc(i.banco)}</b><div class="small muted">atualizado em ${fdate(i.atualizadoEm)}</div></td><td class="r num"><b>${brl(i.saldo)}</b></td><td class="r num">${i.pctCdi}%</td><td class="r num ok">${i.rendimentoMensalEstimado == null ? '—' : brl(i.rendimentoMensalEstimado)}</td>
        <td class="act"><button class="btn sm" data-act="inv-edit" data-conta="${esc(i.banco)}" data-saldo="${i.saldo}" data-pct="${i.pctCdi}">Editar</button> <button class="btn sm danger" data-act="inv-del" data-id="${i.id}" aria-label="Remover">✕</button></td></tr>`).join('')}</tbody></table>
      <p class="small muted">Valores 100% informados por você. Quando o saldo mudar, clique em Editar e digite o novo valor.</p>` : '<div class="empty">Nenhum valor informado. Clique em <b>+ Informar valor guardado</b> e digite quanto há guardado em cada banco.</div>'}</div>
    <div class="grid g2" style="margin-top:14px">
      <div class="card tablewrap"><h3>O que rende mais <span class="small muted">(R$ 10.000 por 12 meses, líquido de IR)</span></h3>${d.comparativo.length ? `<table><thead><tr><th>Aplicação</th><th class="r">a.a.</th><th class="r">Ganho</th><th class="r">Ganho real*</th></tr></thead><tbody>
        ${d.comparativo.map((c, i) => `<tr><td>${i === 0 ? '🏆 ' : ''}${esc(c.nome)}</td><td class="r num">${pctf(c.aa)}</td><td class="r num ok">${brl(c.ganho12m)}</td><td class="r num">${pctf(c.real)}</td></tr>`).join('')}</tbody></table>
        <p class="small muted">Estimativa com as taxas do Banco Central e IR de 17,5% (361–720 dias). *Acima da inflação (IPCA 12m). As taxas reais variam por banco — não é recomendação de investimento.</p>` : '<div class="empty">Taxas do Banco Central indisponíveis no momento.</div>'}</div>
      <div class="card" id="noticias"><div class="row sp"><h3>📰 Notícias de investimentos e economia</h3></div><p class="muted small">Carregando…</p></div>
    </div>`;
  loadNoticias();
}
async function loadNoticias() {
  try { S.noticias = await api('GET', '/mercado/noticias'); } catch { S.noticias = { itens: [], fontesOk: 0, fontes: 0 }; }
  renderNoticias();
}
function renderNoticias() {
  const box = $('#noticias'); if (!box) return;
  const n = S.noticias || { itens: [] }, f = S.noticiaFiltro || 'todas';
  const filtros = [['todas', 'Todas'], ['investimentos', 'Investimentos'], ['pf', 'Pessoa física'], ['pj', 'Empresa (PJ)']];
  const itens = n.itens.filter((i) => f === 'todas' || i.tags.includes(f)).slice(0, 12);
  const ago = (iso) => { if (!iso) return ''; const h = Math.round((Date.now() - new Date(iso)) / 36e5); return h < 1 ? 'agora' : h < 24 ? `há ${h} h` : `há ${Math.round(h / 24)} d`; };
  box.innerHTML = `<div class="row sp"><h3>📰 Notícias de investimentos e economia</h3><span class="small muted">${n.fontesOk}/${n.fontes} fontes</span></div>
    <div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:8px">${filtros.map(([k, l]) => `<button class="btn sm ${f === k ? 'primary' : ''}" data-act="noticia-filtro" data-f="${k}">${l}</button>`).join('')}</div>
    ${itens.length ? `<div class="news scroll">${itens.map((i) => `<a class="newsitem" href="${esc(i.link)}" target="_blank" rel="noopener noreferrer"><b>${esc(i.titulo)}</b><span class="small muted">${esc(i.fonte)} · ${ago(i.data)}${i.tags.map((t) => ` · <span class="badge">${t === 'pf' ? 'PF' : t === 'pj' ? 'PJ' : 'invest.'}</span>`).join('')}</span></a>`).join('')}</div>` : `<div class="empty">${n.fontesOk ? 'Nenhuma notícia neste filtro.' : 'Não foi possível carregar as notícias agora. Tente novamente mais tarde.'}</div>`}`;
}

// ---------- Insights ----------
async function outros(v) {
  await loadMods();
  S.outTipo = S.outTipo || 'despesa'; if (S.outAno === undefined) S.outAno = '';
  const d = await api('GET', `/modalidades/outros?tipo=${S.outTipo}&ano=${S.outAno}`);
  const opts = S.mods.filter((m) => m.tipo === S.outTipo && m.id !== (S.outTipo === 'receita' ? 'outras_receitas' : 'outros'));
  const anos = [''].concat(Array.from({ length: 4 }, (_, i) => String(new Date().getFullYear() - i)));
  v.innerHTML = `<div class="row sp" style="margin-bottom:10px"><h3>Classificar “Outros”</h3><div class="row" style="gap:8px;flex-wrap:nowrap"><select id="outTipo" style="width:auto" aria-label="Tipo"><option value="despesa" ${S.outTipo === 'despesa' ? 'selected' : ''}>Despesas</option><option value="receita" ${S.outTipo === 'receita' ? 'selected' : ''}>Receitas</option></select>
    <select id="outAno" aria-label="Ano" style="width:auto">${anos.map((a) => `<option value="${a}" ${S.outAno === a ? 'selected' : ''}>${a || 'Todos os anos'}</option>`).join('')}</select></div></div>
    ${S.mods.filter((m) => m.custom && m.tipo !== S.outTipo).length ? `<div class="ins dica"><i aria-hidden="true">ℹ️</i><div class="small">Você tem ${S.mods.filter((m) => m.custom && m.tipo !== S.outTipo).length} modalidade(s) criada(s) do tipo <b>${S.outTipo === 'despesa' ? 'receita' : 'despesa'}</b> (${S.mods.filter((m) => m.custom && m.tipo !== S.outTipo).map((m) => esc(m.nome)).join(', ')}); elas só aparecem em “${S.outTipo === 'despesa' ? 'Receitas' : 'Despesas'}”. Para mudar o tipo, edite em Ajustes → Modalidades.</div></div>` : ''}
    <p class="muted small">${d.totalLancamentos} lançamento(s) em “${S.outTipo === 'receita' ? 'Outras receitas' : 'Outros'}”, somando <b>${brl(d.totalValor)}</b>, agrupados pela descrição. Escolha a modalidade: vale para todos com a mesma descrição (de qualquer data) e o app aprende para os próximos.</p>
    ${d.grupos.length ? `<div class="card tablewrap"><table><thead><tr><th>Descrição</th><th class="r">Qtd.</th><th class="r">Total</th><th>Último</th><th>Modalidade</th></tr></thead><tbody>
      ${d.grupos.map((g) => `<tr><td>${esc(g.descricao)}</td><td class="r num">${g.n}</td><td class="r num">${brl(g.total)}</td><td class="num small muted">${fdate(g.ultima)}</td>
        <td><select data-out="${g.id}" aria-label="Modalidade"><option value="">— escolher —</option>${opts.map((m) => `<option value="${m.id}">${m.icone} ${esc(m.nome)}</option>`).join('')}</select></td></tr>`).join('')}</tbody></table>
      ${d.restantes ? `<p class="small muted">Mostrando os 150 maiores grupos; faltam ${d.restantes}. Classifique estes e a lista renova.</p>` : ''}</div>` : '<div class="card"><p class="muted">Nada em “Outros”. Tudo classificado. 🎉</p></div>'}`;
}

// ---------- Ajustes (todas as configurações) ----------
const AJ_TABS = [['mod', '🏷️ Modalidades'], ['regras', '🧠 Regras de classificação'], ['outros', '📦 Classificar “Outros”'], ['tit', '👥 Titulares e nomes'], ['banco', '🏦 Regras do banco'], ['pessoas', '🚫 Pessoas ignoradas']];
async function ajustes(v) {
  S.ajTab = S.ajTab || 'mod';
  v.innerHTML = `<div class="top"><h1>Ajustes</h1></div><div class="row" role="tablist" style="flex-wrap:wrap;margin-bottom:14px">${AJ_TABS.map(([k, l]) => `<button class="btn sm" role="tab" data-act="ajtab" data-t="${k}" aria-pressed="${S.ajTab === k}" ${S.ajTab === k ? 'aria-selected="true"' : ''}>${l}</button>`).join('')}</div><div id="ajbody"></div>`;
  const b = $('#ajbody');
  await ({ mod: ajMod, regras: ajRegras, outros, tit: ajTit, banco: ajBanco, pessoas: ajPessoas }[S.ajTab])(b);
}
const modTipoLabel = { despesa: 'Despesa', receita: 'Receita' };
async function ajMod(b) {
  S.mods = await api('GET', '/modalidades');
  const linha = (m) => `<tr><td>${chip(m.id)}</td><td class="small">${modTipoLabel[m.tipo] || m.tipo}</td><td class="small muted">${m.custom ? 'criada por você' : m.editada ? 'padrão (editada)' : 'padrão do sistema'}</td>
    <td class="act"><button class="btn sm" data-act="mod-edit" data-id="${esc(m.id)}">Editar</button> ${m.custom ? `<button class="btn sm danger" data-act="mod-del" data-id="${esc(m.id)}">Excluir</button>` : m.editada ? `<button class="btn sm" data-act="mod-del" data-id="${esc(m.id)}">Restaurar padrão</button>` : ''}</td></tr>`;
  b.innerHTML = `<div class="card tablewrap"><div class="row sp"><h3>Modalidades</h3><button class="btn primary" data-act="mod-new">+ Nova modalidade</button></div>
    <p class="small muted">Edite nome, ícone e cor de qualquer uma. As criadas por você podem ser excluídas (os lançamentos delas voltam à classificação automática). As padrão do sistema não podem ser excluídas, só restauradas ao original. Para ensinar o app a usar uma modalidade, crie uma regra na aba “Regras de classificação”.</p>
    <table><thead><tr><th>Modalidade</th><th>Tipo</th><th>Origem</th><th></th></tr></thead><tbody>${S.mods.map(linha).join('')}</tbody></table></div>`;
}
const modFields = (novo, custom) => [{ name: 'nome', label: 'Nome', required: true }, { name: 'icone', label: 'Ícone (um emoji)', hint: 'Ex.: 🐶 🎁 🧾' }, { name: 'cor', label: 'Cor', type: 'color' }].concat(novo || custom ? [{ name: 'tipo', label: 'Tipo', type: 'select', options: ['despesa', 'receita'], labels: { despesa: 'Despesa', receita: 'Receita' } }] : []);
const modForm = (m) => formModal({ title: m ? `Editar modalidade — ${m.nome}` : 'Nova modalidade', fields: modFields(!m, m?.custom), values: m ? { nome: m.nome, icone: m.icone, cor: m.cor, tipo: m.tipo } : { cor: '#4c6ef5', icone: '🏷️' },
  onSave: async (d) => { if (m) await api('PUT', `/ajustes/modalidades/${m.id}`, d); else await api('POST', '/ajustes/modalidades', d); toast('Salvo'); loadView(); } });
async function ajRegras(b) {
  S.mods = await api('GET', '/modalidades');
  const regras = await api('GET', '/ajustes/regras');
  const opts = (sel) => S.mods.map((m) => `<option value="${esc(m.id)}" ${m.id === sel ? 'selected' : ''}>${m.icone} ${esc(m.nome)} (${m.tipo === 'receita' ? 'receita' : 'despesa'})</option>`).join('');
  b.innerHTML = `<div class="card tablewrap"><div class="row sp"><h3>Regras de classificação</h3><button class="btn primary" data-act="regra-new">+ Nova regra</button></div>
    <p class="small muted">Quando a descrição de um lançamento contém o texto da regra, ele recebe a modalidade escolhida. Regras criadas ao classificar um lançamento aparecem aqui. Mudar ou excluir uma regra vale para os próximos lançamentos; os já classificados mantêm a modalidade que têm.</p>
    ${regras.length ? `<table><thead><tr><th>Texto na descrição</th><th>Modalidade</th><th></th></tr></thead><tbody>${regras.map((x) => `<tr><td>${esc(x.pattern)}</td><td><select data-regra="${x.id}" aria-label="Modalidade">${opts(x.modalidade)}</select></td><td class="act"><button class="btn sm" data-act="regra-edit" data-id="${x.id}" data-p="${esc(x.pattern)}" data-m="${esc(x.modalidade)}">Editar texto</button> <button class="btn sm danger" data-act="regra-del" data-id="${x.id}">Excluir</button></td></tr>`).join('')}</tbody></table>` : '<p class="muted">Nenhuma regra ainda. Crie uma ou classifique um lançamento.</p>'}</div>`;
}
const regraForm = (r) => formModal({ title: r ? 'Editar texto da regra' : 'Nova regra', fields: [{ name: 'pattern', label: 'Texto que aparece na descrição', required: true, hint: 'Ex.: PETZ, ZECA MARCENARIA (mín. 3 letras)' }].concat(r ? [] : [{ name: 'modalidade', label: 'Modalidade', type: 'select', options: S.mods.map((m) => m.id), labels: Object.fromEntries(S.mods.map((m) => [m.id, `${m.icone} ${m.nome} (${m.tipo})`])) }]), values: r ? { pattern: r.pattern } : {},
  onSave: async (d) => { if (r) await api('PUT', `/ajustes/regras/${r.id}`, { pattern: d.pattern, modalidade: r.modalidade }); else await api('POST', '/ajustes/regras', d); toast('Salvo'); loadView(); } });
const CLASSE_LABEL = { despesa: 'Despesa', receita: 'Receita', interna: 'Transferência interna (não conta)', ignorada: 'Ignorada (não conta)' };
async function ajBanco(b) {
  S.cats = S.cats.length ? S.cats : await api('GET', '/categorias');
  const regras = await api('GET', '/ajustes/regras-banco');
  b.innerHTML = `<div class="card tablewrap"><div class="row sp"><h3>Regras do banco</h3><button class="btn primary" data-act="rb-new">+ Nova regra</button></div>
    <p class="small muted">Dizem como tratar movimentações do banco pela descrição: se é despesa, receita, transferência interna ou algo a ignorar, e qual categoria. Valem nas próximas sincronizações; para aplicar ao histórico, use “Reaplicar regras ao histórico” em Bancos.</p>
    ${regras.length ? `<table><thead><tr><th>Texto na descrição</th><th>Classe</th><th>Categoria</th><th class="r">Usos</th><th></th></tr></thead><tbody>${regras.map((x) => `<tr><td>${esc(x.pattern)}</td><td class="small">${esc(CLASSE_LABEL[x.classe] || '—')}</td><td class="small">${esc(x.categoria || '—')}</td><td class="r num">${x.hits}</td>
      <td class="act"><button class="btn sm" data-act="rb-edit" data-id="${x.id}" data-p="${esc(x.pattern)}" data-c="${esc(x.classe || '')}" data-k="${esc(x.categoria || '')}">Editar</button> <button class="btn sm danger" data-act="rb-del" data-id="${x.id}">Excluir</button></td></tr>`).join('')}</tbody></table>` : '<p class="muted">Nenhuma regra ainda. Elas nascem quando você corrige uma movimentação em Bancos.</p>'}</div>`;
}
const rbForm = (r) => formModal({ title: r ? 'Editar regra do banco' : 'Nova regra do banco', submit: 'Salvar',
  fields: [{ name: 'pattern', label: 'Texto na descrição', required: !r, hint: r ? 'Para mudar o texto, exclua e crie outra' : 'Ex.: NETFLIX (mín. 3 letras)' }, { name: 'classe', label: 'Classe', type: 'select', options: ['', 'despesa', 'receita', 'interna', 'ignorada'], labels: { '': '— não definir —', ...CLASSE_LABEL } }, { name: 'categoria', label: 'Categoria', type: 'select', options: ['', ...S.cats], labels: { '': '— não definir —' } }],
  values: r ? { pattern: r.pattern, classe: r.classe, categoria: r.categoria } : {},
  onSave: async (d) => { if (r) await api('PUT', `/ajustes/regras-banco/${r.id}`, { classe: d.classe, categoria: d.categoria }); else await api('POST', '/ajustes/regras-banco', d); toast('Salvo'); loadView(); } });
async function ajPessoas(b) {
  const lista = await api('GET', '/bancos/pessoas');
  b.innerHTML = `<div class="card"><div class="row sp"><h3>Pessoas ignoradas</h3><button class="btn primary" data-act="pes-new">+ Adicionar pessoa</button></div>
    <p class="small muted">Movimentações do banco com o nome destas pessoas não contam como receita nem despesa (ex.: empréstimos de familiares). Ao adicionar, o histórico já importado é reclassificado; ao remover, volta a contar.</p>
    ${lista.length ? `<table><tbody>${lista.map((x) => `<tr><td>${esc(x.nome)}</td><td class="act"><button class="btn sm danger" data-act="del-pessoa" data-id="${x.id}">Remover</button></td></tr>`).join('')}</tbody></table>` : '<p class="muted">Ninguém na lista.</p>'}</div>`;
}
async function ajTit(b) {
  const [bk, an] = await Promise.all([api('GET', '/bancos'), api('GET', `/anual?ano=${hoje().slice(0, 4)}`)]);
  const itens = bk.conexoes.flatMap((c) => c.itens);
  b.innerHTML = `<div class="card"><div class="row sp"><h3>Titular de cada banco</h3><button class="btn sm" data-act="tit-auto">Identificar automaticamente</button></div>
    <p class="small muted">O titular é lido da Pluggy. Você pode corrigir manualmente; o que for marcado aqui vale para todas as contas do banco.</p>
    ${itens.length ? `<table><tbody>${itens.map((i) => { const ts = [...new Set(bk.contas.filter((a) => a.item === i.itemId.slice(0, 8)).map((a) => a.titular || ''))]; const atual = ts.length === 1 ? ts[0] : ''; return `<tr><td>${esc(i.nome || i.banco || 'Banco')}<div class="small muted">${esc(i.banco || '')} · ${esc(i.itemId.slice(0, 8))}…</div></td><td class="act"><select data-titular-item="${i.id}" aria-label="Titular">${TITULAR_OPTS.map((t) => `<option value="${t}" ${atual === t ? 'selected' : ''}>${t ? `Titular: ${t}` : 'Titular: definir'}</option>`).join('')}</select></td></tr>`; }).join('')}</tbody></table>` : '<p class="muted">Nenhum banco conectado.</p>'}</div>
    <div class="card" style="margin-top:14px"><h3>Nomes do casal (apelidos extras)</h3><p class="small muted">Opcional: nomes extras com que cada um aparece em transferências, separados por vírgula. Já detectados: ${an.automatico.length ? an.automatico.map((a) => `${esc(a.nome)} → ${esc(a.titular || '?')}`).join('; ') : 'nenhum ainda'}.</p>
      <form class="row" id="fnomes" style="gap:10px;flex-wrap:wrap;align-items:end"><label style="flex:1;min-width:220px">Gustavo<input name="Gustavo" value="${esc(an.nomes.Gustavo)}"></label><label style="flex:1;min-width:220px">Jessica<input name="Jessica" value="${esc(an.nomes.Jessica)}"></label><button class="btn primary">Salvar</button></form></div>
    <p class="small muted" style="margin-top:14px">Pessoas ignoradas, categorias e conexões bancárias ficam em <button class="btn sm" data-act="nav" data-v="bancos">Bancos</button>; exportar dados, trilha e exclusão (LGPD) em <button class="btn sm" data-act="nav" data-v="conta">Conta</button>.</p>`;
}

async function insights(v) {
  await loadMods();
  const [i, md] = await Promise.all([api('GET', `/insights?${periodoQS()}`), api('GET', `/modalidades/resumo?${periodoQS()}`)]);
  const grupos = [['alerta', '🚨 Atenção'], ['dica', '💡 Onde economizar'], ['ok', '✅ Indo bem']];
  v.innerHTML = `${monthBar('Insights', '<button class="btn primary" data-act="nav" data-v="consultor">Pedir análise ao Consultor IA</button>', true)}${diasBar()}
    <div class="grid g4"><div class="card kpi"><div class="label">Receitas</div><div class="value num ok">${brl(i.totalReceitas)}</div></div>
      <div class="card kpi"><div class="label">Despesas</div><div class="value num">${brl(i.totalDespesas)}</div></div>
      <div class="card kpi"><div class="label">Sobra do mês</div><div class="value num ${i.totalReceitas - i.totalDespesas < 0 ? 'bad' : 'ok'}">${brl(i.totalReceitas - i.totalDespesas)}</div></div>
      <div class="card kpi"><div class="label">Economia potencial</div><div class="value num ok">${brl(i.economiaPotencial)}</div><div class="small muted">por mês, estimada</div></div></div>
    <div class="grid g2" style="margin-top:14px">
      <div>${grupos.map(([t, l]) => { const arr = i.itens.filter((x) => x.tipo === t); return arr.length ? `<div class="card" style="margin-bottom:14px"><h3>${l}</h3>${arr.map((x) => `<div class="ins ${x.tipo}"><i aria-hidden="true">${x.icone}</i><div><b>${esc(x.titulo)}</b><div class="small muted">${esc(x.texto)}</div></div></div>`).join('')}</div>` : ''; }).join('') || '<div class="card"><div class="empty">Sem dados suficientes neste mês. Lance despesas/receitas ou sincronize os bancos.</div></div>'}</div>
      <div class="card"><h3>Despesas por modalidade vs mês anterior</h3>${md.despesas.map((m) => `<div class="mrow"><span class="mico" style="--c:${esc(m.cor)}" aria-hidden="true">${m.icone}</span><div class="mbody"><div class="row sp"><b>${esc(m.nome)}</b><span class="num">${brl(m.total)} <span class="small muted">(antes ${brl(m.anterior)})</span></span></div>
        <div class="bar"><span style="width:${m.pct}%;background:${esc(m.cor)}"></span></div></div></div>`).join('') || '<div class="empty">Sem despesas</div>'}
        ${md.receitas.length ? `<h3 style="margin-top:16px">Entradas por modalidade</h3>${md.receitas.map((m) => `<div class="mrow"><span class="mico" style="--c:${esc(m.cor)}" aria-hidden="true">${m.icone}</span><div class="mbody"><div class="row sp"><b>${esc(m.nome)}</b><span class="num ok">${brl(m.total)}</span></div></div></div>`).join('')}` : ''}</div>
    </div>`;
  bindDias();
}

const TITULAR_OPTS = ['', 'Gustavo', 'Jessica', 'Compartilhada'];
const TITULAR_LABELS = { '': '— pela conta do banco —' };
// ---------- Despesas ----------
const expFields = () => [
  { name: 'descricao', label: 'Descrição', required: true }, { name: 'valor', label: 'Valor (R$)', type: 'number', step: '0.01', min: 0, required: true },
  { name: 'vencimento', label: 'Vencimento', type: 'date', required: true }, { name: 'categoria', label: 'Categoria', type: 'select', options: S.cats },
  { name: 'titular', label: 'De quem é? (vazio = pela conta do banco)', type: 'select', options: TITULAR_OPTS, labels: TITULAR_LABELS }, { name: 'pago', label: 'Já está paga', type: 'checkbox' }, { name: 'pagoEm', label: 'Data do pagamento (se paga)', type: 'date' }, { name: 'nota', label: 'Nota', type: 'textarea' },
];
async function despesas(v) {
  S.cats = S.cats.length ? S.cats : await api('GET', '/categorias');
  const f = S.filtros;
  const qs = new URLSearchParams({ ...Object.fromEntries(new URLSearchParams(periodoQS())), ...(f.q && { q: f.q }), ...(f.status && { status: f.status }), ...(f.categoria && { categoria: f.categoria }) });
  const list = await api('GET', `/despesas?${qs}`);
  await loadModMap();
  const total = list.reduce((s, e) => s + e.valor, 0);
  v.innerHTML = `${monthBar('Despesas', '<button class="btn primary" data-act="nova-desp">+ Nova despesa</button>', true)}${diasBar()}
    <div class="row filters" style="margin-bottom:12px"><input type="search" id="fq" placeholder="Buscar…" value="${esc(f.q)}" aria-label="Buscar">
      <select id="fs" aria-label="Status"><option value="">Todos os status</option>${['Em aberto', 'Vencido', 'Pago'].map((s) => `<option ${f.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select>
      <select id="fc" aria-label="Categoria"><option value="">Todas as categorias</option>${S.cats.map((c) => `<option ${f.categoria === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
      <span class="muted small" style="margin-left:auto">${list.length} itens · <b class="num">${brl(total)}</b></span></div>
    <div class="card tablewrap">${list.length ? `<table><thead><tr><th>Vencimento</th><th>Descrição</th><th>Categoria</th><th class="r">Valor</th><th>Status</th><th></th></tr></thead><tbody>
    ${list.map((e) => `<tr><td class="num">${fdate(e.vencimento)}</td><td>${chip(S.modMap.despesas[e.id], `data-act="mod" data-tipo="despesa" data-id="${e.id}" role="button" tabindex="0"`)} ${esc(e.descricao)}${e.origem !== 'manual' && e.origem !== 'migracao' ? ` <span class="badge" title="Origem">${esc(e.origem)}</span>` : ''}${e.conciliada ? ' <span class="badge ok" title="Conciliada com o banco">✓ banco</span>' : ''}</td>
      <td>${esc(e.categoria)}</td><td class="r num">${brl(e.valor)}</td><td><span class="badge ${e.statusExibido === 'Em aberto' ? 'Aberto' : e.statusExibido}">${e.statusExibido}</span>${e.pagoEm ? `<div class="small muted">${fdate(e.pagoEm)}</div>` : ''}</td>
      <td class="act">${e.status === 'Pago' ? `<button class="btn sm" data-act="reabrir" data-id="${e.id}">Reabrir</button>` : `<button class="btn sm" data-act="pagar" data-id="${e.id}">Dar baixa</button>`}
        <button class="btn sm" data-act="edit-desp" data-id="${e.id}">Editar</button> <button class="btn sm danger" data-act="del-desp" data-id="${e.id}" aria-label="Excluir">✕</button></td></tr>`).join('')}
    </tbody></table>` : '<div class="empty">Nenhuma despesa neste filtro.</div>'}</div>`;
  S._list = Object.fromEntries(list.map((e) => [e.id, e]));
  bindDias();
  $('#fq').onchange = (e) => { S.filtros.q = e.target.value; loadView(); };
  $('#fs').onchange = (e) => { S.filtros.status = e.target.value; loadView(); };
  $('#fc').onchange = (e) => { S.filtros.categoria = e.target.value; loadView(); };
}
const salvarDesp = (id) => async (d) => {
  const body = { ...d, valor: Number(d.valor), pagoEm: d.pagoEm || undefined };
  await api(id ? 'PUT' : 'POST', id ? `/despesas/${id}` : '/despesas', body); toast('Despesa salva'); loadView();
};

// ---------- Receitas ----------
async function receitas(v) {
  const list = await api('GET', `/receitas?${periodoQS()}`);
  await loadModMap();
  const total = list.reduce((s, e) => s + e.valor, 0);
  v.innerHTML = `${monthBar('Receitas', '<button class="btn primary" data-act="nova-rec">+ Nova receita</button>', true)}${diasBar()}
    <p class="muted small">Transferências entre as contas do casal não entram aqui (são movimentação interna). Total ${periodoAtivo() ? 'do período' : 'do mês'}: <b class="num">${brl(total)}</b></p>
    <div class="card tablewrap">${list.length ? `<table><thead><tr><th>Data</th><th>Descrição</th><th class="r">Valor</th><th></th></tr></thead><tbody>${list.map((e) => `<tr><td class="num">${fdate(e.data)}</td>
      <td>${chip(S.modMap.receitas[e.id], `data-act="mod" data-tipo="receita" data-id="${e.id}" role="button" tabindex="0"`)} ${esc(e.descricao)}${e.origem === 'banco' ? ' <span class="badge ok">banco</span>' : ''}${e.conciliada && e.origem !== 'banco' ? ' <span class="badge ok">✓ banco</span>' : ''}</td><td class="r num ok">${brl(e.valor)}</td>
      <td class="act"><button class="btn sm" data-act="edit-rec" data-id="${e.id}">Editar</button> <button class="btn sm danger" data-act="del-rec" data-id="${e.id}" aria-label="Excluir">✕</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty">Nenhuma receita neste mês.</div>'}</div>`;
  S._list = Object.fromEntries(list.map((e) => [e.id, e]));
  bindDias();
}
const recFields = [{ name: 'descricao', label: 'Descrição', required: true }, { name: 'valor', label: 'Valor (R$)', type: 'number', step: '0.01', min: 0, required: true }, { name: 'data', label: 'Data', type: 'date', required: true }, { name: 'titular', label: 'De quem é? (vazio = pela conta do banco)', type: 'select', options: TITULAR_OPTS, labels: TITULAR_LABELS }, { name: 'nota', label: 'Nota', type: 'textarea' }];

// ---------- Dívidas ----------
const debtFields = [{ name: 'credor', label: 'Credor', required: true }, { name: 'origem', label: 'Origem (contrato/produto)' },
  { name: 'face', label: 'Valor de face (R$)', type: 'number', step: '0.01', min: 0, required: true }, { name: 'negociacao', label: 'Valor para negociação (R$)', type: 'number', step: '0.01', min: 0, required: true },
  { name: 'vencimento', label: 'Vencimento (opcional)', type: 'date' }, { name: 'nota', label: 'Nota', type: 'textarea' }];
async function dividas(v) {
  const [list, plano] = await Promise.all([api('GET', '/dividas'), api('GET', '/dividas-plano')]);
  S._list = Object.fromEntries(list.map((d) => [d.id, d]));
  const t = plano.totais;
  v.innerHTML = `<div class="top"><h1>Dívidas negativadas</h1><label class="btn" style="cursor:pointer;display:inline-block">Importar CSV (Serasa)<input type="file" id="csvdiv" accept=".csv,text/csv" hidden></label><button class="btn primary" data-act="nova-div">+ Nova dívida</button></div>
    <p class="muted small">O Serasa não oferece API pública para pessoa física. Baixe/copie seu relatório de dívidas para uma planilha com as colunas <code>credor; origem; face; negociacao; vencimento</code> e importe aqui (CSV com ; ou ,).</p>
    <div class="grid g4"><div class="card kpi"><div class="label">Valor de face</div><div class="value num">${brl(t.face)}</div></div>
      <div class="card kpi"><div class="label">Para negociação</div><div class="value num">${brl(t.negociacao)}</div></div>
      <div class="card kpi"><div class="label">Desconto</div><div class="value num ok">${brl(t.desconto)}</div></div>
      <div class="card kpi"><div class="label">Esforço mensal (÷${plano.janela})</div><div class="value num warn">${brl(t.esforcoMensal)}</div></div></div>
    <div class="card" style="margin-top:14px"><h3>Plano de quitação em ${plano.janela} meses</h3><p class="muted small">Menor valor de negociação primeiro; as maiores ficam por último. O sistema só recomenda: nunca negocia nem paga.</p>
    ${plano.itens.length ? `<div class="tablewrap"><table><thead><tr><th>#</th><th>Credor</th><th class="r">Face</th><th class="r">Negociação</th><th class="r">Desconto</th><th>Mês sugerido</th></tr></thead><tbody>${plano.itens.map((i) => `<tr><td>${i.ordem}</td><td>${esc(i.credor)}</td><td class="r num">${brl(i.face)}</td><td class="r num">${brl(i.negociacao)}</td><td class="r num">${i.descontoPct}%</td><td>${mlabel(i.mes)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">Cadastre as dívidas para gerar o plano.</div>'}</div>
    <div class="card tablewrap" style="margin-top:14px"><h3>Todas as dívidas</h3>${list.length ? `<table><thead><tr><th>Credor</th><th class="r">Face</th><th class="r">Negociação</th><th>Situação</th><th></th></tr></thead><tbody>${list.map((d) => `<tr><td>${esc(d.credor)}<div class="small muted">${esc(d.origem || '')} ${esc(d.nota || '')}</div></td><td class="r num">${brl(d.face)}</td><td class="r num">${brl(d.negociacao)}</td>
      <td>${d.quitada ? `<span class="badge Pago">Quitada ${fdate(d.quitadaEm)}</span>` : '<span class="badge Aberto">Em aberto</span>'}</td>
      <td class="act">${d.quitada ? `<button class="btn sm" data-act="reabrir-div" data-id="${d.id}">Reabrir</button>` : `<button class="btn sm" data-act="quitar" data-id="${d.id}">Quitar</button>`}
      <button class="btn sm" data-act="edit-div" data-id="${d.id}">Editar</button> <button class="btn sm danger" data-act="del-div" data-id="${d.id}" aria-label="Excluir">✕</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty">Nenhuma dívida cadastrada.</div>'}</div>`;
  $('#csvdiv').onchange = guard(async (e) => {
    const f = e.target.files[0]; if (!f) return;
    const linhas = dividasDeCsv(await f.text());
    if (!linhas.length) throw new Error('Nenhuma linha encontrada no CSV.');
    const r = await api('POST', '/dividas/importar', { linhas });
    toast(`${r.importadas} dívida(s) importada(s)` + (r.duplicadas ? `, ${r.duplicadas} já existiam` : '')); loadView();
  });
}

// ---------- Bancos (Pluggy) ----------
const CLASSES = ['despesa', 'receita', 'interna', 'ignorada'];
async function bancos(v) {
  S.cats = S.cats.length ? S.cats : await api('GET', '/categorias');
  const [b, txs, rec] = await Promise.all([api('GET', '/bancos'), api('GET', `/bancos/transacoes?${S.txFiltro === 'revisar' ? 'revisar=1' : 'limite=100'}`), api('GET', '/bancos/recorrencias')]);
  S.revisar = b.revisar;
  if (b.sincronizando) watchSync();
  const nItens = b.conexoes.reduce((s, c) => s + c.itens.length, 0);
  v.innerHTML = `<div class="top"><h1>Bancos conectados</h1><button class="btn primary" data-act="sync" ${nItens ? '' : 'disabled'}>↻ Sincronizar agora</button></div>
    ${b.sincronizando ? '<div class="alert" style="margin-bottom:10px">↻ Sincronização em andamento… esta tela atualiza sozinha.</div>' : ''}
    ${b.alertas.map((a) => `<div class="alert ${a.tipo === 'erro' ? 'bad' : ''}" style="margin-bottom:10px">${esc(a.mensagem)}</div>`).join('')}
    <div class="card"><h3>Como conectar (grátis, Open Finance, somente leitura)</h3>
      <ol class="small muted"><li>Cada titular cria conta em <b>meu.pluggy.ai</b> e conecta os próprios bancos (até 5), autorizando no app do banco.</li>
      <li>No Dashboard da Pluggy, crie uma aplicação e copie o <b>Client ID</b> e o <b>Client Secret</b> (o segredo vale 180 dias). Ative o conector <b>MeuPluggy</b> na aplicação.</li>
      <li>Aqui, cadastre o par de credenciais abaixo. Ele é validado, cifrado (AES-256-GCM) no servidor e <b>nunca volta ao navegador</b>.</li>
      <li>Para cada banco conectado, adicione o <b>ID do item</b> (UUID). A sincronização roda sozinha a cada 24 h.</li></ol>
      <button class="btn" data-act="nova-conn">+ Adicionar credenciais da Pluggy</button></div>
    <div class="card" style="margin-top:14px"><div class="row sp"><h3>Pessoas ignoradas <span class="small muted">não contam como receita nem despesa</span></h3><span><button class="btn sm" data-act="reclassificar" title="Marca como movimentação interna os resgates/aplicações de cofrinho já importados">Reaplicar regras ao histórico</button> <button class="btn sm" data-act="nova-pessoa">+ Pessoa</button></span></div>
      ${b.pessoas.length ? `<table><tbody>${b.pessoas.map((x) => `<tr><td>${esc(x.nome)}</td><td class="act"><button class="btn sm danger" data-act="del-pessoa" data-id="${x.id}" aria-label="Remover pessoa">✕</button></td></tr>`).join('')}</tbody></table>` : '<p class="muted small">Ninguém na lista. Ex.: o nome da sua esposa, para não contar Pix entre vocês.</p>'}</div>
    ${b.conexoes.map((c) => `<div class="card" style="margin-top:14px"><div class="row sp"><h3>${esc(c.nome)} <span class="small muted">credenciais cifradas</span></h3>
      <span><button class="btn sm" data-act="connect" data-id="${c.id}">Conectar via Pluggy</button> <button class="btn sm" data-act="novo-item" data-id="${c.id}">+ Banco (ID manual)</button> <button class="btn sm danger" data-act="del-conn" data-id="${c.id}">Remover</button></span></div>
      ${c.itens.length ? `<table><tbody>${c.itens.map((i) => `<tr><td>${esc(i.nome || i.banco || 'Item')}<div class="small muted">${esc(i.banco || '')} · ${esc(i.itemId.slice(0, 8))}…</div>${i.erro ? `<div class="small" style="color:#b42318;margin-top:4px">${esc(i.erro)}</div>` : ''}</td>
        <td><span class="badge ${i.erro ? 'bad' : 'ok'}">${esc(i.erro ? 'erro' : i.status || '—')}</span></td><td class="small muted">${i.ultimaSync ? `sync ${new Date(i.ultimaSync).toLocaleString('pt-BR')}` : 'nunca sincronizado'}</td>
        <td class="act"><select data-titular-item="${i.id}" aria-label="Titular de todas as contas deste banco" title="Titular de todas as contas deste banco">${TITULAR_OPTS.map((t) => { const ts = [...new Set(b.contas.filter((a) => a.item === i.itemId.slice(0, 8)).map((a) => a.titular || ''))]; const atual = ts.length === 1 ? ts[0] : ''; return `<option value="${t}" ${atual === t ? 'selected' : ''}>${t ? `Titular: ${t}` : 'Titular: definir'}</option>`; }).join('')}</select> <button class="btn sm danger" data-act="del-item" data-id="${i.id}" aria-label="Remover banco">✕</button></td></tr>`).join('')}</tbody></table>` : '<p class="muted small">Nenhum banco adicionado ainda.</p>'}</div>`).join('')}
    ${b.contas.length ? `<div class="card tablewrap" style="margin-top:14px"><h3>Contas e saldos</h3><table><thead><tr><th>Banco</th><th>Conta</th><th>Tipo</th><th>Titular</th><th class="r">Saldo</th></tr></thead><tbody>${b.contas.map((a) => `<tr><td>${esc(a.banco || '')} <span class="muted small">${esc(a.item || '')}…</span></td><td>${esc(a.nome)}${a.final ? ` <span class="muted small">••${esc(a.final)}</span>` : ''}</td><td>${a.tipo === 'CREDIT' ? 'Cartão' : 'Conta'}${a.subtipo ? ` <span class="muted small">${esc(a.subtipo)}</span>` : ''}</td><td><select data-titular="${a.id}" aria-label="Titular da conta">${TITULAR_OPTS.map((t) => `<option value="${t}" ${a.titular === t || (!a.titular && !t) ? 'selected' : ''}>${t || '— definir —'}</option>`).join('')}</select></td><td class="r num">${brl(a.saldo)}</td></tr>`).join('')}</tbody></table>
      ${b.produtos.length ? `<h3 style="margin-top:14px">Investimentos e empréstimos</h3><table><tbody>${b.produtos.map((p) => `<tr><td>${esc(p.nome)}</td><td>${esc(p.tipo)}</td><td class="r num">${brl(p.saldo)}</td></tr>`).join('')}</tbody></table>` : ''}</div>` : ''}
    <div class="card tablewrap" style="margin-top:14px"><div class="row sp"><h3>Transações do banco</h3><span class="row">
      <button class="btn sm" data-act="txf" data-v="revisar" aria-pressed="${S.txFiltro === 'revisar'}">Para revisar (${b.revisar})</button><button class="btn sm" data-act="txf" data-v="todas" aria-pressed="${S.txFiltro !== 'revisar'}">Últimas 100</button></span></div>
      <p class="muted small">Corrija a classificação: o sistema aprende. “Interna” = transferência entre contas do casal (fora de receita e despesa).</p>
      ${txs.length ? `<table><thead><tr><th>Data</th><th>Descrição</th><th class="r">Valor</th><th>Classe</th><th>Categoria</th><th></th></tr></thead><tbody>${txs.map((t) => `<tr data-tx="${t.id}"><td class="num">${fdate(t.data)}</td><td>${esc(t.descricao)}<div class="small muted">${esc(t.conta || '')}${t.conciliada ? ' · conciliada' : ''}</div></td>
        <td class="r num ${t.tipo === 'CREDIT' ? 'ok' : ''}">${t.tipo === 'CREDIT' ? '+' : '−'}${brl(t.valor)}</td>
        <td>${t.classe === 'cartao' ? '<span class="badge">cartão</span>' : `<select data-f="classe" aria-label="Classe">${CLASSES.filter((c) => (t.tipo === 'CREDIT' ? c !== 'despesa' : c !== 'receita')).map((c) => `<option ${c === t.classe ? 'selected' : ''}>${c}</option>`).join('')}</select>`}</td>
        <td>${t.classe === 'despesa' ? `<select data-f="categoria" aria-label="Categoria">${[...new Set([t.categoria, ...S.cats])].filter(Boolean).map((c) => `<option ${c === t.categoria ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>` : '—'}</td>
        <td class="act">${t.revisar ? `<button class="btn sm" data-act="tx-ok" data-id="${t.id}">Confirmar</button>` : ''}</td></tr>`).join('')}</tbody></table>` : `<div class="empty">${S.txFiltro === 'revisar' ? 'Nada para revisar 🎉' : 'Nenhuma transação ainda. Conecte um banco e sincronize.'}</div>`}</div>
    ${rec.length ? `<div class="card" style="margin-top:14px"><h3>Recorrências detectadas</h3>${rec.slice(0, 12).map((r) => `<div class="row sp" style="padding:4px 0"><span>${esc(r.descricao)} <span class="muted small">${r.meses} meses</span></span><span class="num">${brl(r.valorMedio)}</span></div>`).join('')}</div>` : ''}
    <p class="muted small" style="margin-top:14px">Leitura apenas: o sistema nunca inicia pagamentos. Compras no cartão não viram despesa; a <b>fatura</b> é a conta a pagar e o débito do pagamento dá baixa nela. Boleto avulso não registrado no banco continua manual.</p>`;
}

// ---------- Consultor ----------
async function consultor(v) {
  const [fin, div] = await Promise.all([api('GET', '/consultor/financeiro'), api('GET', '/consultor/dividas')]);
  const hist = (arr, titulo) => arr.length ? arr.map((a) => `<details class="card" style="margin-top:10px"><summary><b>${titulo(a)}</b> <span class="small muted">· ${new Date(a.criadaEm.replace(' ', 'T') + 'Z').toLocaleString('pt-BR')} · ${a.fonte === 'ia' ? 'IA' : 'determinística'}</span></summary><div class="md">${md(a.texto)}</div></details>`).join('') : '<p class="muted small">Nenhuma análise salva ainda.</p>';
  v.innerHTML = `<div class="top"><h1>Consultor financeiro</h1></div>
    <p class="muted small">${S.user.iaConfigurada ? 'IA ativa: o consultor recebe apenas os números reais do mês (totais, categorias, vencidas, maiores despesas) e nunca executa pagamentos.' : 'IA não configurada (ANTHROPIC_API_KEY): você recebe uma análise determinística sobre os números reais.'}</p>
    <div class="grid g2"><div class="card stack"><h3>Análise do mês</h3><label>Mês<input type="month" id="cmes" value="${S.mes}"></label><label>Pergunta (opcional)<textarea id="cperg" rows="2" maxlength="500" placeholder="Ex.: onde posso economizar este mês?"></textarea></label>
      <button class="btn primary" data-act="analisar">Analisar</button></div>
    <div class="card stack"><h3>Plano de dívidas</h3><label>Pergunta (opcional)<textarea id="dperg" rows="2" maxlength="500" placeholder="Ex.: por qual começo?"></textarea></label><button class="btn primary" data-act="analisar-div">Gerar plano de ação</button></div></div>
    <div id="resultado"></div>
    <h3 style="margin-top:20px">Histórico — finanças</h3>${hist(fin, (a) => mlabel(a.mes) + (a.pergunta ? ` — ${esc(a.pergunta)}` : ''))}
    <h3 style="margin-top:20px">Histórico — dívidas</h3>${hist(div, (a) => a.pergunta ? esc(a.pergunta) : 'Plano de dívidas')}`;
}

// ---------- Conta ----------
async function conta(v) {
  const [eu, aud] = await Promise.all([api('GET', '/auth/eu'), api('GET', '/conta/auditoria')]);
  v.innerHTML = `<div class="top"><h1>Conta e dados</h1></div><div class="grid g2">
    <div class="card stack"><h3>Household (visão consolidada)</h3><div>${eu.membros.map((m) => `<div>${esc(m.nome)} <span class="muted small">${esc(m.email)}</span></div>`).join('')}</div>
      <div class="small muted">Para o outro titular entrar no mesmo household, ele se cadastra com o código:</div><div class="card num" style="font-size:1.3rem;letter-spacing:.12em;text-align:center">${esc(eu.household.codigoConvite)}</div></div>
    <div class="card stack"><h3>Exportar seus dados</h3><p class="small muted">Backup completo a qualquer momento (sem credenciais bancárias).</p>
      <a class="btn" href="/api/conta/exportar">JSON completo</a>
      <div class="row">${['despesas', 'receitas', 'dividas', 'transacoes'].map((t) => `<a class="btn sm" href="/api/conta/exportar?formato=csv&tabela=${t}">CSV ${t}</a>`).join('')}</div></div>
    <div class="card stack"><h3>Importar planilha de despesas</h3><p class="small muted">Importação única (só com a tabela de despesas vazia; nunca sobrescreve). Arquivo <code>dados-cfo-2026.json</code>.</p>
      <input type="file" id="imp" accept="application/json,.json"></div>
    <div class="card stack"><h3>Excluir tudo (LGPD)</h3><p class="small muted">Remove definitivamente dados, conexões bancárias e usuários do household.</p><button class="btn danger" data-act="excluir">Excluir minha conta e dados…</button></div></div>
    <div class="card tablewrap" style="margin-top:14px"><h3>Trilha de auditoria</h3><table><tbody>${aud.map((a) => `<tr><td class="small muted num">${new Date(a.em.replace(' ', 'T') + 'Z').toLocaleString('pt-BR')}</td><td>${esc(a.acao)}</td><td class="small muted">${esc(a.detalhe || '')}</td></tr>`).join('')}</tbody></table></div>`;
  $('#imp').onchange = guard(async (e) => {
    const f = e.target.files[0]; if (!f) return;
    const json = JSON.parse(await f.text());
    try { const r = await api('POST', '/importar/despesas', json); toast(`${r.imported} lançamentos importados` + (r.warnings.length ? ` (${r.warnings.length} avisos de datas corrigidas)` : '')); }
    catch (err) { toast(err.message, true); }
  });
}

// ---------- Auth ----------
function renderAuth(app) {
  let modo = 'login';
  const draw = () => {
    app.innerHTML = `<div class="auth"><div class="card"><div class="brand" style="padding:0 0 6px"><i><svg viewBox="0 0 24 24" fill="none" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4 17l5-6 4 4 7-9"/></svg></i>CFO Pessoal</div>
      <p class="muted" style="margin:0">Entradas, saídas e contas a pagar do casal, com seus bancos via Open Finance.</p>
      <div class="tabs"><button class="btn" data-m="login" aria-pressed="${modo === 'login'}">Entrar</button><button class="btn" data-m="registro" aria-pressed="${modo === 'registro'}">Criar conta</button></div>
      <form class="form" id="af">${modo === 'registro' ? '<label>Seu nome<input name="nome" required autocomplete="name"></label>' : ''}
        <label>E-mail<input name="email" type="email" required autocomplete="email"></label>
        <label>Senha${modo === 'registro' ? ' (mín. 10 caracteres)' : ''}<input name="senha" type="password" required minlength="${modo === 'registro' ? 10 : 1}" autocomplete="${modo === 'registro' ? 'new-password' : 'current-password'}"></label>
        ${modo === 'registro' ? '<label>Código de convite (se o outro titular já criou a conta)<input name="convite" autocomplete="off"></label>' : ''}
        <button class="btn primary">${modo === 'login' ? 'Entrar' : 'Criar conta'}</button></form></div></div>`;
    app.querySelectorAll('[data-m]').forEach((b) => (b.onclick = () => { modo = b.dataset.m; draw(); }));
    $('#af').onsubmit = guard(async (e) => {
      e.preventDefault();
      const d = Object.fromEntries(new FormData(e.target));
      S.user = await api('POST', `/auth/${modo}`, d);
      S.user = await api('GET', '/auth/eu');
      S.cats = await api('GET', '/categorias');
      render();
    });
  };
  draw();
}

// ---------- ações ----------
const A = {
  mod: (el) => pickMod(el.dataset.tipo, Number(el.dataset.id)),
  ajtab: (el) => { S.ajTab = el.dataset.t; loadView(); },
  'mod-new': () => modForm(null),
  'mod-edit': (el) => modForm(S.mods.find((m) => m.id === el.dataset.id)),
  'mod-del': async (el) => { const m = S.mods.find((x) => x.id === el.dataset.id); if (!confirm(m.custom ? `Excluir a modalidade “${m.nome}”? Os lançamentos dela voltam à classificação automática.` : `Restaurar “${m.nome}” ao padrão?`)) return; await api('DELETE', `/ajustes/modalidades/${m.id}`); toast(m.custom ? 'Excluída' : 'Restaurada'); loadView(); },
  'rb-new': () => rbForm(null),
  'rb-edit': (el) => rbForm({ id: el.dataset.id, pattern: el.dataset.p, classe: el.dataset.c, categoria: el.dataset.k }),
  'rb-del': async (el) => { if (!confirm('Excluir esta regra?')) return; await api('DELETE', `/ajustes/regras-banco/${el.dataset.id}`); toast('Excluída'); loadView(); },
  'pes-new': () => formModal({ title: 'Adicionar pessoa ignorada', fields: [{ name: 'nome', label: 'Nome como aparece no banco', required: true, hint: 'Pelo menos 4 letras, ex.: Maria Souza' }], onSave: async (d) => { const r = await api('POST', '/bancos/pessoas', d); toast(`${r.reclassificadas} movimentação(ões) reclassificada(s)`); loadView(); } }),
  'regra-new': () => regraForm(null),
  'regra-edit': (el) => regraForm({ id: el.dataset.id, pattern: el.dataset.p, modalidade: el.dataset.m }),
  'regra-del': async (el) => { if (!confirm('Excluir esta regra?')) return; await api('DELETE', `/ajustes/regras/${el.dataset.id}`); toast('Excluída'); loadView(); },
  'tit-auto': async () => { const r = await api('POST', '/bancos/titulares-auto', {}); toast(`${r.contas} conta(s) identificada(s)`); loadView(); },
  reclassificar: async () => { const r = await api('POST', '/bancos/reclassificar', {}); toast(`${r.reclassificadas} movimentação(ões) entre cofrinhos/aplicações deixaram de contar como receita/despesa.`); loadView(); },
  ano: (el) => { S.ano = String(Number(S.ano) + Number(el.dataset.n)); loadView(); },
  'boletos-import': () => boletosModal(),
  'inv-add': () => invForm('', '', 100),
  'inv-edit': (el) => invForm(el.dataset.conta, el.dataset.saldo, el.dataset.pct),
  'inv-del': async (el) => { if (!confirm('Remover este valor guardado?')) return; await api('DELETE', `/investimentos-manual/${el.dataset.id}`); loadView(); },
  'noticia-filtro': (el) => { S.noticiaFiltro = el.dataset.f; renderNoticias(); },
  nav: (el) => { S.view = el.dataset.v; render(); },
  logout: async () => { await api('POST', '/auth/logout'); S.user = null; render(); },
  per: (el) => {
    const d = el.dataset.d, iso = (dt) => dt.toISOString().slice(0, 10), now = new Date(hoje() + 'T12:00:00');
    if (d === 'limpar') { S.de = ''; S.ate = ''; }
    else if (d === 'hoje') { S.de = S.ate = hoje(); }
    else if (d === 'mes') { S.de = `${S.mes}-01`; S.ate = iso(new Date(Number(S.mes.slice(0, 4)), Number(S.mes.slice(5)), 0, 12)); }
    else { const f = new Date(now); f.setDate(f.getDate() - (Number(d) - 1)); S.de = iso(f); S.ate = hoje(); }
    loadView();
  },
  mes: (el) => { S.mes = shift(S.mes, Number(el.dataset.n)); loadView(); },
  'nova-desp': () => formModal({ title: 'Nova despesa', fields: expFields(), values: { vencimento: hoje(), categoria: 'Custo Variável' }, onSave: salvarDesp(null) }),
  'edit-desp': (el) => { const e = S._list[el.dataset.id]; formModal({ title: 'Editar despesa', fields: expFields(), values: { ...e, pago: e.status === 'Pago' }, onSave: salvarDesp(e.id) }); },
  'del-desp': async (el) => { if (confirm('Excluir esta despesa?')) { await api('DELETE', `/despesas/${el.dataset.id}`); loadView(); } },
  pagar: async (el) => { await api('POST', `/despesas/${el.dataset.id}/pagar`, {}); toast('Baixa registrada'); loadView(); },
  reabrir: async (el) => { await api('POST', `/despesas/${el.dataset.id}/reabrir`, {}); loadView(); },
  'nova-rec': () => formModal({ title: 'Nova receita', fields: recFields, values: { data: hoje() }, onSave: async (d) => { await api('POST', '/receitas', { ...d, valor: Number(d.valor) }); loadView(); } }),
  'edit-rec': (el) => { const e = S._list[el.dataset.id]; formModal({ title: 'Editar receita', fields: recFields, values: e, onSave: async (d) => { await api('PUT', `/receitas/${e.id}`, { ...d, valor: Number(d.valor) }); loadView(); } }); },
  'del-rec': async (el) => { if (confirm('Excluir esta receita?')) { await api('DELETE', `/receitas/${el.dataset.id}`); loadView(); } },
  'nova-div': () => formModal({ title: 'Nova dívida', fields: debtFields, onSave: async (d) => { await api('POST', '/dividas', { ...d, face: Number(d.face), negociacao: Number(d.negociacao), vencimento: d.vencimento || undefined }); loadView(); } }),
  'edit-div': (el) => { const d0 = S._list[el.dataset.id]; formModal({ title: 'Editar dívida', fields: debtFields, values: d0, onSave: async (d) => { await api('PUT', `/dividas/${d0.id}`, { ...d, face: Number(d.face), negociacao: Number(d.negociacao), vencimento: d.vencimento || undefined }); loadView(); } }); },
  'del-div': async (el) => { if (confirm('Excluir esta dívida?')) { await api('DELETE', `/dividas/${el.dataset.id}`); loadView(); } },
  quitar: async (el) => { await api('POST', `/dividas/${el.dataset.id}/quitar`, {}); loadView(); },
  'reabrir-div': async (el) => { await api('POST', `/dividas/${el.dataset.id}/reabrir`, {}); loadView(); },
  'nova-conn': () => formModal({ title: 'Credenciais da Pluggy', submit: 'Validar e salvar', fields: [
    { name: 'nome', label: 'Titular (ex.: Gustavo)', required: true }, { name: 'clientId', label: 'Client ID', required: true, autocomplete: 'off' },
    { name: 'clientSecret', label: 'Client Secret', type: 'password', required: true, autocomplete: 'off', hint: 'Fica cifrado no servidor. Nunca cole este segredo em chat ou e-mail.' }],
    onSave: async (d) => { await api('POST', '/bancos/conexoes', d); toast('Credenciais validadas e salvas'); loadView(); } }),
  'nova-pessoa': () => formModal({ title: 'Ignorar movimentações com uma pessoa', submit: 'Adicionar', fields: [{ name: 'nome', label: 'Nome como aparece no extrato (ex.: Jessica Martins)', required: true, autocomplete: 'off' }],
    onSave: async (d) => { const r = await api('POST', '/bancos/pessoas', d); toast(`${r.reclassificadas} movimentação(ões) já importada(s) deixaram de contar.`); loadView(); } }),
  'del-pessoa': async (el) => { if (confirm('Voltar a contar as movimentações com esta pessoa?')) { await api('DELETE', `/bancos/pessoas/${el.dataset.id}`); loadView(); } },
  connect: async (el) => {
    const r = await api('POST', `/bancos/conexoes/${el.dataset.id}/connect-token`, {});
    if (!window.PluggyConnect) await new Promise((ok, no) => { const s = document.createElement('script'); s.src = r.connectUrl; s.onload = ok; s.onerror = () => no(new Error('Não foi possível carregar o Pluggy Connect')); document.head.appendChild(s); });
    new window.PluggyConnect({
      connectToken: r.accessToken,
      onSuccess: async ({ item }) => { try { const n = await api('POST', `/bancos/conexoes/${el.dataset.id}/itens`, { itemId: item.id, nome: item.connector?.name || '' }); toast(`Conectado: ${n.banco || 'banco'}. Sincronizando…`); await runSync(n.id); } catch (e) { toast(e.message, true); loadView(); } },
      onError: (e) => toast(`Pluggy Connect: ${e?.message || 'erro'}`, true),
    }).init();
  },
  'novo-item': (el) => formModal({ title: 'Adicionar banco (item da Pluggy)', fields: [{ name: 'nome', label: 'Apelido (ex.: Nubank Gustavo)' }, { name: 'itemId', label: 'ID do item (UUID)', required: true, autocomplete: 'off' }],
    onSave: async (d) => { const r = await api('POST', `/bancos/conexoes/${el.dataset.id}/itens`, d); toast(`Banco ${r.banco || ''} adicionado. Sincronizando…`); await runSync(r.id); } }),
  'del-conn': async (el) => { if (confirm('Remover estas credenciais e todos os bancos/transações importados desta conexão? Despesas e receitas já lançadas permanecem.')) { await api('DELETE', `/bancos/conexoes/${el.dataset.id}`); loadView(); } },
  'del-item': async (el) => { if (confirm('Remover este banco e suas transações importadas?')) { await api('DELETE', `/bancos/itens/${el.dataset.id}`); loadView(); } },
  sync: async (el) => { el.disabled = true; try { await runSync(); } finally { el.disabled = false; } },
  txf: (el) => { S.txFiltro = el.dataset.v; loadView(); },
  'tx-ok': async (el) => { const row = el.closest('tr'); await api('PUT', `/bancos/transacoes/${el.dataset.id}`, { classe: $('[data-f=classe]', row)?.value }); loadView(); },
  analisar: async (el) => { el.disabled = true; try { const r = await api('POST', '/consultor/financeiro', { mes: $('#cmes').value, pergunta: $('#cperg').value }); $('#resultado').innerHTML = `<div class="card md" style="margin-top:14px">${md(r.texto)}</div>`; } finally { el.disabled = false; } },
  'analisar-div': async (el) => { el.disabled = true; try { const r = await api('POST', '/consultor/dividas', { pergunta: $('#dperg').value }); $('#resultado').innerHTML = `<div class="card md" style="margin-top:14px">${md(r.texto)}</div>`; } finally { el.disabled = false; } },
  excluir: () => formModal({ title: 'Excluir conta e dados', submit: 'Excluir definitivamente', fields: [{ name: 'senha', label: 'Sua senha', type: 'password', required: true, autocomplete: 'current-password' }, { name: 'confirmacao', label: 'Digite EXCLUIR para confirmar', required: true, autocomplete: 'off' }],
    onSave: async (d) => { await api('POST', '/conta/excluir', d); S.user = null; render(); toast('Conta excluída'); } }),
};
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (el && A[el.dataset.act]) guard(A[el.dataset.act])(el);
});
// Mudança de classe/categoria de uma transação bancária: reclassifica e aprende.
document.addEventListener('submit', guard(async (e) => {
  if (e.target.id !== 'fnomes') return;
  e.preventDefault();
  const f = e.target.elements;
  await api('PUT', '/anual/nomes', { Gustavo: f.Gustavo.value, Jessica: f.Jessica.value }); toast('Nomes salvos'); loadView();
}));
document.addEventListener('change', guard(async (e) => {
  const rg = e.target.closest('select[data-regra]');
  if (rg) { await api('PUT', `/ajustes/regras/${rg.dataset.regra}`, { modalidade: rg.value }); toast('Regra atualizada'); return; }
  const ot = e.target.closest('#outTipo, #outAno');
  if (ot) { if (ot.id === 'outTipo') S.outTipo = ot.value; else S.outAno = ot.value; loadView(); return; }
  const oo = e.target.closest('select[data-out]');
  if (oo) { if (!oo.value) return; const r = await api('POST', '/modalidades/definir', { id: Number(oo.dataset.out), tipo: S.outTipo, modalidade: oo.value }); toast(`${r.atualizados} lançamento(s) classificado(s)`); loadView(); return; }
  const rt = e.target.closest('select[data-rec-titular]');
  if (rt) { if (!rt.value) return; const r = await api('POST', '/anual/receitas-titular', { chave: rt.dataset.recTitular, titular: rt.value }); toast(`${r.atualizadas} receita(s) atribuída(s) a ${rt.value}`); loadView(); return; }
  const titI = e.target.closest('select[data-titular-item]');
  if (titI) { const r = await api('PUT', `/bancos/itens/${titI.dataset.titularItem}/titular`, { titular: titI.value }); toast(`Titular aplicado a ${r.contas} conta(s)`); loadView(); return; }
  const tit = e.target.closest('select[data-titular]');
  if (tit) { await api('PUT', `/bancos/contas/${tit.dataset.titular}/titular`, { titular: tit.value }); toast('Titular da conta salvo'); return; }
  const sel = e.target.closest('tr[data-tx] select[data-f]');
  if (!sel) return;
  await api('PUT', `/bancos/transacoes/${sel.closest('tr').dataset.tx}`, { [sel.dataset.f]: sel.value });
  toast('Classificação atualizada — o sistema aprendeu a regra'); loadView();
}));

(async () => {
  try { const s = await api('GET', '/auth/sessao'); S.user = s.autenticado ? s : null; if (S.user) S.cats = await api('GET', '/categorias'); } catch { S.user = null; }
  render();
})();
