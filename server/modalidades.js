// Modalidades (tipos de gasto/entrada) reconhecidas automaticamente pela descrição, com ícone e cor.
// Ordem importa: a primeira regra que casar vence. O usuário pode corrigir (regra aprendida em `regras.modalidade`).
import { normKey, descKey } from './util.js';

export const MODALIDADES = [
  { id: 'alimentacao', nome: 'Alimentação', icone: '🍔', cor: '#e8590c', tipo: 'despesa', re: /\b(IFOOD|I FOOD|RAPPI|KEETA|99 ?FOOD|UBER ?EATS|DELIVERY|RESTAURANTE|LANCHONETE|PIZZARIA|PIZZA|HAMBURGUER|BURGER|MC ?DONALD|MCDONALD|BURGUER KING|SUBWAY|OUTBACK|PADARIA|CONFEITARIA|CAFE|CAFETERIA|STARBUCKS|SORVETE|ACAI|SUSHI|CHURRASC|BAR E|BOTECO|COFFEE)\b/ },
  { id: 'supermercado', nome: 'Supermercado', icone: '🛒', cor: '#2f9e44', tipo: 'despesa', re: /\b(SUPERMERCADO|MERCADO|MERCADINHO|MINIMERCADO|HORTIFRUTI|ATACADAO|ASSAI|CARREFOUR|PAO DE ACUCAR|EXTRA|DIA |SAO ?PAULO SUPER|ACOUGUE|SACOLAO|ATACAREJO|NIPPO|BH SUPER|SUPER ?VIZINHO)\b/ },
  { id: 'consumo', nome: 'Contas de consumo', icone: '⚡', cor: '#f08c00', tipo: 'despesa', re: /\b(ENEL|CPFL|CEMIG|LIGHT|ENERGISA|COPEL|ELEKTRO|SABESP|COPASA|SANEPAR|CEDAE|AGUAS|SANEAMENTO|COMGAS|NATURGY|GAS NATURAL|ULTRAGAZ|LIQUIGAS|VIVO|CLARO|TIM |OI |NET ?CLARO|INTERNET|FIBRA|TELEFON|CELULAR|ENERGIA|LUZ|AGUA|CONTA DE (LUZ|AGUA|GAS))\b/ },
  { id: 'moradia', nome: 'Moradia', icone: '🏠', cor: '#7048e8', tipo: 'despesa', re: /\b(ALUGUEL|CONDOMINIO|IPTU|IMOBILIARI|REFORMA|MATERIAL DE CONSTRUCAO|LEROY|TELHANORTE|FINANCIAMENTO HABITACIONAL|FINANC IMOB|MOBILIA|MOVEIS|DIARISTA|FAXINA|ZELADORIA)\b/ },
  { id: 'transporte', nome: 'Transporte', icone: '🚗', cor: '#1971c2', tipo: 'despesa', re: /\b(UBER|99 ?POP|99 ?TAXI|99APP|CABIFY|POSTO|COMBUSTIVEL|GASOLINA|ETANOL|SHELL|IPIRANGA|ESTACIONAMENTO|ZUL|ZONA AZUL|PEDAGIO|SEM PARAR|VELOE|CONECTCAR|IPVA|LICENCIAMENTO|DETRAN|MECANIC|OFICINA|PNEU|METRO|BILHETE UNICO|SPTRANS|PASSAGEM|ONIBUS|CPTM|MOBILIDADE)\b/ },
  { id: 'saude', nome: 'Saúde', icone: '💊', cor: '#e03131', tipo: 'despesa', re: /\b(FARMACIA|DROGARIA|DROGASIL|RAIA|PAGUE MENOS|PACHECO|PANVEL|UNIMED|AMIL|BRADESCO SAUDE|SULAMERICA SAUDE|PLANO DE SAUDE|HOSPITAL|CLINICA|MEDIC|DENTIS|ODONTO|LABORATORIO|EXAME|FISIOTERAP|PSICOLOG|TERAPIA|OTICA)\b/ },
  { id: 'educacao', nome: 'Educação', icone: '🎓', cor: '#0c8599', tipo: 'despesa', re: /\b(FACULDADE|UNIVERSIDADE|ESCOLA|COLEGIO|CURSO|INSTITUTO|EDUCACAO|MENSALIDADE ESCOLAR|UDEMY|ALURA|DUOLINGO|INGLES|LIVRARIA|SARAIVA|PAPELARIA|UNIP|ESTACIO|UNINOVE|ANHANGUERA)\b/ },
  { id: 'assinaturas', nome: 'Assinaturas e streaming', icone: '📺', cor: '#ae3ec9', tipo: 'despesa', re: /\b(NETFLIX|SPOTIFY|DISNEY|HBO|MAX |PRIME ?VIDEO|AMAZON PRIME|YOUTUBE|GLOBOPLAY|DEEZER|APPLE\.?COM|ICLOUD|GOOGLE ONE|GOOGLE STORAGE|MICROSOFT|OFFICE 365|CHATGPT|OPENAI|CLAUDE|ADOBE|CANVA|DROPBOX|PARAMOUNT|CRUNCHYROLL|TWITCH|PLAYSTATION|XBOX|STEAM|NINTENDO|ASSINATURA)\b/ },
  { id: 'lazer', nome: 'Lazer e viagens', icone: '🎬', cor: '#d6336c', tipo: 'despesa', re: /\b(CINEMA|INGRESSO|SYMPLA|TEATRO|SHOW|PARQUE|HOTEL|AIRBNB|BOOKING|DECOLAR|LATAM|GOL LINHAS|AZUL LINHAS|VIAGEM|PASSEIO|BAR |CLUBE|ACADEMIA|SMARTFIT|SMART FIT|BLUEFIT|ESPORTE)\b/ },
  { id: 'compras', nome: 'Compras', icone: '🛍️', cor: '#c2255c', tipo: 'despesa', re: /\b(AMAZON|MERCADO ?LIVRE|MERCADOLIVRE|SHOPEE|ALIEXPRESS|SHEIN|MAGALU|MAGAZINE|AMERICANAS|CASAS BAHIA|PONTO FRIO|KABUM|RENNER|C ?& ?A|RIACHUELO|ZARA|NIKE|ADIDAS|CENTAURO|NATURA|BOTICARIO|LOJA|COMPRA|SHOPPING)\b/ },
  { id: 'cartao', nome: 'Fatura do cartão', icone: '💳', cor: '#495057', tipo: 'despesa', re: /\b(FATURA|CARTAO DE CREDITO|PGTO CARTAO|PAGTO CARTAO)\b/ },
  { id: 'dividas', nome: 'Dívidas e financiamentos', icone: '🏦', cor: '#862e9c', tipo: 'despesa', re: /\b(FINANC|FINANCIAMENTO|EMPRESTIMO|CONSIGNADO|PARCELA|RENEGOCIA|ACORDO|SERASA|NEGATIVA|COBRANCA|CREDITO PESSOAL|CDC|LEASING|CONSORCIO|PROJETO IMOBILIARIO)\b/ },
  { id: 'taxas', nome: 'Tarifas, juros e impostos', icone: '🧾', cor: '#868e96', tipo: 'despesa', re: /\b(TARIFA|ANUIDADE|IOF|JUROS|MULTA|MORA|ENCARGO|IMPOSTO|DARF|DAS |SIMPLES NACIONAL|IRPF|RECEITA FEDERAL|TAXA|CESTA DE SERVICOS|CHEQUE ESPECIAL|SEGURO|PREMIO)\b/ },
  { id: 'doacoes', nome: 'Doações e igreja', icone: '🙏', cor: '#5f3dc4', tipo: 'despesa', re: /\b(IGREJA|DIZIMO|OFERTA|DOACAO|CARIDADE|ONG|APAE|VAQUINHA|KATAWIKI)\b/ },
  { id: 'pix_pessoas', nome: 'Pix e transferências', icone: '👤', cor: '#3b5bdb', tipo: 'despesa', re: /\b(PIX|TED|DOC|TRANSFERENCIA)\b/ },
  { id: 'outros', nome: 'Outros', icone: '📦', cor: '#adb5bd', tipo: 'despesa', re: null },
  // Entradas
  { id: 'salario', nome: 'Salário', icone: '💰', cor: '#2b8a3e', tipo: 'receita', re: /\b(SALARIO|FOLHA|PAGAMENTO DE SALARIO|PRO ?LABORE|VENCIMENTO|13O|FERIAS|REMUNERACAO|ADIANTAMENTO)\b/ },
  { id: 'rendimentos', nome: 'Rendimentos', icone: '📈', cor: '#099268', tipo: 'receita', re: /\b(RENDIMENTO|RENDIMENTOS|JUROS SOBRE|DIVIDENDO|CASHBACK|RESGATE|PROVENTO)\b/ },
  { id: 'reembolso', nome: 'Reembolsos', icone: '↩️', cor: '#1098ad', tipo: 'receita', re: /\b(REEMBOLSO|ESTORNO|DEVOLUCAO|CHARGEBACK)\b/ },
  { id: 'pix_recebido', nome: 'Pix recebido', icone: '👤', cor: '#3b5bdb', tipo: 'receita', re: /\b(PIX|TED|DOC|TRANSFERENCIA)\b/ },
  { id: 'outras_receitas', nome: 'Outras entradas', icone: '💵', cor: '#74b816', tipo: 'receita', re: null },
];

export const MOD_POR_ID = Object.fromEntries(MODALIDADES.map((m) => [m.id, m]));
/** Modalidades do casal: padrão do sistema (com nome/ícone/cor editados) + as criadas por eles. */
export async function modsDoLar(db, hid) {
  const m = new Map(publicMods().map((x) => [x.id, { ...x, custom: false }]));
  for (const r of await db.all('SELECT * FROM modalidades_cfg WHERE household_id = ?', hid)) m.set(r.id, { ...(m.get(r.id) || {}), id: r.id, nome: r.nome, icone: r.icone, cor: r.cor, tipo: r.tipo, custom: !!r.custom, editada: !r.custom });
  return m;
}
export const publicMods = () => MODALIDADES.map(({ re, ...m }) => m);

// Categoria do Pluggy (inglês) como pista quando a descrição não ajuda.
const PLUGGY = [[/grocer|supermarket/i, 'supermercado'], [/eating out|restaurant|food/i, 'alimentacao'], [/health|pharm|doctor/i, 'saude'], [/transport|taxi|ride|fuel|gas station|parking/i, 'transporte'],
  [/educat|school/i, 'educacao'], [/entertain|leisure|travel|hotel|gym|sport/i, 'lazer'], [/shopping|clothing|online/i, 'compras'], [/utilit|telecom|internet|energy|water/i, 'consumo'],
  [/rent|housing|mortgage/i, 'moradia'], [/tax|fee|interest|insurance|bank fee|iof/i, 'taxas'], [/loan|financ|debt/i, 'dividas'], [/subscri|streaming/i, 'assinaturas'], [/donation|charity/i, 'doacoes']];

const PIX_PESSOA = /^\s*(PIX|TED|DOC)\b.*\b(ENVIADO|RECEBIDO|TRANSFERENCIA)\b|^\s*(PIX|TED|DOC)\s+(ENVIADO|RECEBIDO)/;

/** regrasUsuario: Map<descKey, modalidadeId> */
export function classificarModalidade({ descricao, tipo, categoriaPluggy, categoria }, regrasUsuario = null) {
  const key = descKey(descricao);
  if (regrasUsuario) {
    const exact = regrasUsuario.get(key);
    if (exact) return exact;
    if (key.length >= 8) for (const [p, m] of regrasUsuario) if (p.length >= 8 && key.includes(p)) return m;
  }
  const credit = tipo === 'receita' || tipo === 'CREDIT';
  const alvo = MODALIDADES.filter((m) => m.tipo === (credit ? 'receita' : 'despesa') && m.re);
  const k = normKey(descricao);
  // Pix/TED só viram "Pix e transferências" se nada mais específico casar.
  for (const m of alvo) {
    if (m.id === 'pix_pessoas' || m.id === 'pix_recebido') continue;
    if (m.re.test(k.trimEnd() + ' ')) return m.id;
  }
  if (categoriaPluggy && !credit) for (const [re, id] of PLUGGY) if (re.test(categoriaPluggy)) return id;
  const pix = alvo.find((m) => m.id === 'pix_pessoas' || m.id === 'pix_recebido');
  if (pix && pix.re.test(k)) return pix.id;
  if (!credit && categoria === 'Cartão') return 'cartao';
  return credit ? 'outras_receitas' : 'outros';
}

export const INTERNAL_MOVE = /(cofrinho|dinheiro (reservado|retirado)|aplica[cç][aã]o (autom|rdb|cdb|cofrinho|programada)|resgate (autom|rdb|cdb|cofrinho|programado)|investimento autom)/i;

export async function carregarRegrasModalidade(db, hid) {
  const rows = await db.all('SELECT pattern, modalidade FROM regras WHERE household_id = ? AND modalidade IS NOT NULL', hid);
  return new Map(rows.map((r) => [r.pattern, r.modalidade]));
}

export async function aprenderModalidade(db, hid, descricao, modalidade) {
  const key = descKey(descricao);
  if (!key) return;
  const cur = await db.get('SELECT id FROM regras WHERE household_id = ? AND pattern = ?', hid, key);
  if (cur) await db.run('UPDATE regras SET modalidade = ? WHERE id = ?', modalidade, cur.id);
  else await db.run('INSERT INTO regras (household_id, pattern, categoria, classe, modalidade) VALUES (?,?,?,?,?)', hid, key, null, null, modalidade);
}
