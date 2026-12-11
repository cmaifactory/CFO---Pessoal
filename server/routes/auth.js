import { Router } from 'express';
import { hashPassword, verifyPassword, randomToken, sha256, inviteCode } from '../crypto.js';
import { bad, HttpError, str } from '../util.js';

const SESSION_DAYS = 14;
const attempts = new Map(); // limitação simples de tentativas de login

export async function audit(db, req, acao, detalhe = null) {
  await db.run('INSERT INTO audit_log (household_id, user_id, acao, detalhe) VALUES (?,?,?,?)', req.user?.household_id ?? null, req.user?.id ?? null, acao, detalhe);
}

export function authMiddleware(ctx) {
  return async (req, _res, next) => {
    try {
      const sid = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie || '')?.[1];
      if (sid) {
        const row = await ctx.db.get(`SELECT u.id, u.household_id, u.name, u.email, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`, sha256(sid));
        if (row && row.expires_at > new Date().toISOString()) req.user = row;
      }
      next();
    } catch (e) { next(e); }
  };
}

export const requireAuth = (req, _res, next) => (req.user ? next() : next(new HttpError(401, 'Não autenticado')));

function setCookie(res, ctx, token, maxAgeSec) {
  res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}${ctx.config.isProd ? '; Secure' : ''}`);
}

async function startSession(ctx, res, userId) {
  const token = randomToken();
  const exp = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  await ctx.db.run('DELETE FROM sessions WHERE expires_at < ?', new Date().toISOString());
  await ctx.db.run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?,?,?)', sha256(token), userId, exp);
  setCookie(res, ctx, token, SESSION_DAYS * 86400);
}

const publicUser = (u, h) => ({ id: Number(u.id), nome: u.name, email: u.email, household: h && { id: Number(h.id), nome: h.name, codigoConvite: h.invite_code } });

export default function authRoutes(ctx) {
  const r = Router();
  const { db, config } = ctx;

  r.post('/registro', async (req, res) => {
    const nome = str(req.body.nome, { required: true, name: 'nome', max: 80 });
    const email = str(req.body.email, { required: true, name: 'e-mail', max: 160 }).toLowerCase();
    const senha = String(req.body.senha || '');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('e-mail inválido');
    if (senha.length < 10) throw bad('a senha precisa ter ao menos 10 caracteres');
    if (await db.get('SELECT 1 x FROM users WHERE email = ?', email)) throw bad('e-mail já cadastrado');

    const convite = str(req.body.convite, { max: 20 });
    const out = await db.tx(async (t) => {
      let hid;
      if (convite) {
        const h = await t.get('SELECT * FROM households WHERE invite_code = ?', convite.toUpperCase());
        if (!h) throw bad('código de convite inválido');
        if ((await t.get('SELECT COUNT(*) n FROM users WHERE household_id = ?', h.id)).n >= config.maxUsers) throw bad(`este household já tem ${config.maxUsers} usuários`);
        hid = h.id;
      } else {
        if (!config.signupOpen) throw new HttpError(403, 'Cadastro de novos households está fechado. Peça um código de convite.');
        hid = await t.insert('INSERT INTO households (name, invite_code) VALUES (?,?)', str(req.body.household, { max: 80 }) || `Casa de ${nome}`, inviteCode());
      }
      const uid = await t.insert('INSERT INTO users (household_id, name, email, pass_hash) VALUES (?,?,?,?)', hid, nome, email, hashPassword(senha));
      return { uid, hid };
    });
    await startSession(ctx, res, out.uid);
    const u = await db.get('SELECT * FROM users WHERE id = ?', out.uid);
    req.user = u;
    await audit(db, req, 'registro');
    res.status(201).json(publicUser(u, await db.get('SELECT * FROM households WHERE id = ?', out.hid)));
  });

  r.post('/login', async (req, res) => {
    const email = String(req.body.email || '').trim().toLowerCase();
    const k = `${req.ip}|${email}`;
    const a = attempts.get(k);
    if (a && a.n >= 10 && Date.now() - a.t < 15 * 60e3) throw new HttpError(429, 'Muitas tentativas. Aguarde 15 minutos.');
    const u = await db.get('SELECT * FROM users WHERE email = ?', email);
    // Verifica sempre (hash fictício) para não revelar se o e-mail existe pelo tempo de resposta.
    const ok = verifyPassword(String(req.body.senha || ''), u?.pass_hash || 'scrypt$AAAAAAAAAAAAAAAAAAAAAA$AAAA');
    if (!u || !ok) {
      attempts.set(k, { n: (a && Date.now() - a.t < 15 * 60e3 ? a.n : 0) + 1, t: Date.now() });
      throw new HttpError(401, 'E-mail ou senha incorretos');
    }
    attempts.delete(k);
    await startSession(ctx, res, u.id);
    req.user = u;
    await audit(db, req, 'login');
    res.json(publicUser(u, await db.get('SELECT * FROM households WHERE id = ?', u.household_id)));
  });

  r.post('/logout', async (req, res) => {
    const sid = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie || '')?.[1];
    if (sid) await db.run('DELETE FROM sessions WHERE token_hash = ?', sha256(sid));
    setCookie(res, ctx, '', 0);
    res.json({ ok: true });
  });

  r.get('/sessao', async (req, res) => {
    if (!req.user) return res.json({ autenticado: false });
    const h = await db.get('SELECT * FROM households WHERE id = ?', req.user.household_id);
    res.json({ autenticado: true, ...publicUser(req.user, h), iaConfigurada: !!config.anthropicKey });
  });

  r.get('/eu', requireAuth, async (req, res) => {
    const h = await db.get('SELECT * FROM households WHERE id = ?', req.user.household_id);
    const membros = await db.all('SELECT id, name AS nome, email FROM users WHERE household_id = ?', h.id);
    res.json({ ...publicUser(req.user, h), membros, iaConfigurada: !!config.anthropicKey });
  });
  return r;
}
