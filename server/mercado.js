// Dados de mercado (taxas do Banco Central) e notícias de investimentos (RSS). Tudo "melhor esforço":
// falhas de rede nunca derrubam a tela; o resultado fica em cache por alguns minutos.
const cache = new Map();
const memo = async (key, ttlMs, fn) => {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < ttlMs) return hit.v;
  const v = await fn();
  cache.set(key, { t: Date.now(), v });
  return v;
};

async function getJson(fetchImpl, url, ms = 6000) {
  const r = await fetchImpl(url, { signal: AbortSignal.timeout(ms), headers: { accept: 'application/json', 'user-agent': 'cfo-pessoal/1.0' } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
const sgs = async (fetchImpl, serie) => {
  const j = await getJson(fetchImpl, `https://api.bcb.gov.br/dados/serie/bcdata.sgs.${serie}/dados/ultimos/1?formato=json`);
  const x = Array.isArray(j) ? j[j.length - 1] : null;
  return x ? { valor: Number(String(x.valor).replace(',', '.')), data: x.data } : null;
};

export const getTaxas = (fetchImpl = fetch) => memo('taxas', 30 * 60e3, async () => {
  const [cdi, selic, ipca12, ipcaMes] = await Promise.all([4389, 432, 13522, 433].map((s) => sgs(fetchImpl, s).catch(() => null)));
  return { cdi, selic, ipca12, ipcaMes, atualizadoEm: new Date().toISOString() };
});

const IR = 0.175; // renda fixa tributada, prazo de 361 a 720 dias
export function comparativo(taxas, valor = 10000) {
  const cdi = taxas?.cdi?.valor, selic = taxas?.selic?.valor, ipca = taxas?.ipca12?.valor;
  if (!cdi) return [];
  const liq = (a, pct, tributado = true) => { const bruto = a * pct; return tributado ? bruto * (1 - IR) : bruto; };
  const poup = selic != null && selic <= 8.5 ? selic * 0.7 : 6.17;
  const itens = [
    { id: 'cdb110', nome: 'CDB 110% do CDI', aa: liq(cdi, 1.1) }, { id: 'cdb100', nome: 'CDB 100% do CDI', aa: liq(cdi, 1) },
    { id: 'conta100', nome: 'Conta/cofrinho 100% do CDI', aa: liq(cdi, 1) },
    { id: 'lci90', nome: 'LCI/LCA 90% do CDI (isento de IR)', aa: liq(cdi, 0.9, false) },
    { id: 'selic', nome: 'Tesouro Selic', aa: liq(Math.max(0, (selic ?? cdi) - 0.1), 1) },
    { id: 'poup', nome: 'Poupança', aa: poup },
  ];
  return itens.map((i) => ({ ...i, aa: Math.round(i.aa * 100) / 100, ganho12m: Math.round(valor * (i.aa / 100) * 100) / 100, real: ipca != null ? Math.round((((1 + i.aa / 100) / (1 + ipca / 100)) - 1) * 10000) / 100 : null })).sort((a, b) => b.aa - a.aa);
}

// ---- Notícias (RSS) ----
export const FEEDS = [
  ['InfoMoney', 'https://www.infomoney.com.br/feed/'], ['Money Times', 'https://www.moneytimes.com.br/feed/'], ['Seu Dinheiro', 'https://www.seudinheiro.com/feed/'],
  ['E-Investidor', 'https://einvestidor.estadao.com.br/feed/'], ['G1 Economia', 'https://g1.globo.com/rss/g1/economia/'], ['Investing.com', 'https://br.investing.com/rss/news.rss'],
];
const decode = (s) => String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, ' ')
  .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/\s+/g, ' ').trim();
const tag = (block, name) => { const m = block.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i')); return m ? m[1] : ''; };

export function parseRss(xml, fonte) {
  const blocks = String(xml).match(/<item[\s>][\s\S]*?<\/item>|<entry[\s>][\s\S]*?<\/entry>/gi) || [];
  return blocks.slice(0, 15).map((b) => {
    const link = decode(tag(b, 'link')) || (b.match(/<link[^>]*href="([^"]+)"/i) || [])[1] || '';
    const data = new Date(decode(tag(b, 'pubDate')) || decode(tag(b, 'published')) || decode(tag(b, 'updated')) || decode(tag(b, 'dc:date')));
    return { fonte, titulo: decode(tag(b, 'title')), link: link.trim(), resumo: decode(tag(b, 'description') || tag(b, 'summary')).slice(0, 220), data: Number.isNaN(data.getTime()) ? null : data.toISOString() };
  }).filter((n) => n.titulo && /^https?:\/\//.test(n.link));
}

const TAGS = [
  ['investimentos', /(investi|renda fixa|tesouro|cdb|lci|lca|fundo|a[cç][oõ]es|bolsa|ibovespa|dividendo|fii|cdi|selic|juros|rendimento|poupan)/i],
  ['pf', /(imposto de renda|irpf|fgts|inss|aposentad|consignado|cart[aã]o|d[ií]vida|desenrola|infla[cç][aã]o|ipca|sal[aá]rio|pix|poupan|cr[eé]dito|selic|cdi|tesouro)/i],
  ['pj', /(\bmei\b|simples nacional|pequenas empresas|microempreendedor|empreendedor|\bcnpj\b|lucro presumido|nota fiscal|folha de pagamento|empresa|reforma tribut[aá]ria|\bpj\b)/i],
];
export const etiquetar = (n) => TAGS.filter(([, re]) => re.test(`${n.titulo} ${n.resumo}`)).map(([t]) => t);

export const getNoticias = (fetchImpl = fetch) => memo('noticias', 15 * 60e3, async () => {
  const res = await Promise.allSettled(FEEDS.map(async ([fonte, url]) => {
    const r = await fetchImpl(url, { signal: AbortSignal.timeout(6000), headers: { 'user-agent': 'Mozilla/5.0 cfo-pessoal', accept: 'application/rss+xml, application/xml, text/xml' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return parseRss(await r.text(), fonte);
  }));
  const todas = res.filter((x) => x.status === 'fulfilled').flatMap((x) => x.value);
  const seen = new Set();
  const unicas = todas.filter((n) => { const k = n.titulo.toLowerCase().slice(0, 60); if (seen.has(k)) return false; seen.add(k); return true; });
  unicas.sort((a, b) => (b.data || '').localeCompare(a.data || ''));
  return { itens: unicas.slice(0, 40).map((n) => ({ ...n, tags: etiquetar(n) })), fontesOk: res.filter((x) => x.status === 'fulfilled').length, fontes: FEEDS.length, atualizadoEm: new Date().toISOString() };
});
