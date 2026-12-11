# CFO Pessoal

SaaS de controle financeiro pessoal para um casal (visão consolidada): **entradas, saídas e contas a pagar**, com integração bancária via **Pluggy / Meu Pluggy (Open Finance, somente leitura)**, consultor de IA e plano de quitação de dívidas.

**Stack:** Node 22 + Express 5 · PostgreSQL (**Neon**) · Netlify (CDN + Functions + Background/Scheduled Functions) · frontend sem dependências.

> Deploy e integração: veja **[docs/PASSO-A-PASSO.md](docs/PASSO-A-PASSO.md)**.

## Desenvolvimento local
```bash
npm install
cp .env.example .env   # opcional; sem DATABASE_URL usa PGlite (Postgres local em data/pgdata)
npm start              # http://localhost:3000
npm test               # 21 testes (Postgres real via PGlite + Pluggy simulado)
```
Com `DATABASE_URL` definido (Neon), o mesmo código roda contra a Neon.

## Arquitetura
- `public/` — SPA estática servida pela CDN da Netlify.
- `netlify/functions/api.mjs` — Express inteiro como função (`/api/*` via redirect).
- `netlify/functions/sync-background.mjs` — sincronização manual (até 15 min), disparada pela API com token HMAC; trava por item evita execução dupla.
- `netlify/functions/sync-scheduled.mjs` — a cada 6 h sincroniza o que está há +24 h sem atualizar.
- `server/sync.js` — Pluggy → transações (em lote, deduplicadas) → classificação por regras aprendidas → conciliação (baixa em despesas previstas, receitas, transferências internas, faturas de cartão). Os bancos são buscados **em paralelo**.

## Integração Pluggy (regras)
- Credenciais (Client ID/Secret) por titular: validadas, cifradas (AES-256-GCM, `APP_SECRET`), nunca devolvidas ao navegador nem logadas. A chave de API de 2 h é renovada sozinha.
- Débito casa com despesa prevista (valor + descrição + data) e dá baixa; sem correspondência vira despesa do banco; crédito vira receita. Transferência entre contas do casal (mesmo valor, ±3 dias, contas diferentes) é **movimentação interna**.
- Cartão: compras não viram despesa; a **fatura** é a conta a pagar e o débito do pagamento dá baixa nela.
- Corrigir classe/categoria reaprende a regra. Nenhuma iniciação de pagamento. Boleto avulso não registrado no banco continua manual.
- **Serasa**: não há API pública para pessoa física; use **Dívidas → Importar CSV**.

## Consultor de IA
Com `ANTHROPIC_API_KEY`, recebe só os números agregados (nunca inventa valores nem executa movimentações). Sem chave, gera análise determinística. Histórico salvo.

## Segurança / LGPD
Senhas com scrypt; cookie `HttpOnly`/`SameSite=Lax`/`Secure`; CSP e HSTS; Origin + JSON-only contra CSRF; limite de tentativas de login; isolamento por `household_id` em toda consulta; trilha de auditoria; exportação JSON/CSV; exclusão completa; backups/PITR pela Neon. Dados reais (`data/`) ficam fora do git.

## Limitações conhecidas
- Endpoints da Pluggy implementados conforme a documentação e testados contra um servidor simulado; valide com credenciais reais no primeiro uso. A conexão com a Neon e o deploy na Netlify não puderam ser exercitados neste ambiente (rede restrita): o código de banco foi validado em Postgres real (PGlite) e a função da API foi testada com eventos no formato Netlify.
- Alertas aparecem só no app (sem e-mail/push). Confira no seu plano da Netlify: Background Functions e timeout das funções síncronas.
