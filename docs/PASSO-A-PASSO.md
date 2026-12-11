# Passo a passo: Pluggy + Neon + Netlify

> Nunca cole Client Secret, `DATABASE_URL` ou `APP_SECRET` em chat, e-mail ou commit. Eles só entram nos campos do app e nas variáveis de ambiente da Netlify.

## Parte 1 — Banco de dados (Neon)
1. Crie conta em neon.tech e um **projeto** (Postgres; escolha a região mais próxima do Brasil disponível).
2. Em **Connect / Connection details**, ative **Connection pooling** e copie a connection string (o host contém `-pooler` e termina com `?sslmode=require`). Ela é o seu `DATABASE_URL`.
3. Não precisa criar tabelas: o deploy roda `npm run db:migrate` (e o app também cria o schema na 1ª requisição). É idempotente.

## Parte 2 — Hospedagem (Netlify)
1. Netlify → **Add new site → Import an existing project → GitHub** → escolha `cmaifactory/CFO---Pessoal`.
2. **Branch**: o código está na branch `claude/busy-noether-6dxniq`. Ou faça merge para a `main`, ou defina essa branch como *Production branch* (Site configuration → Build & deploy → Branches).
3. As configurações de build vêm do `netlify.toml` (pasta `public`, funções em `netlify/functions`, redirect `/api/*`). Não altere.
4. **Variáveis de ambiente** (Site configuration → Environment variables), valores para *Builds* e *Functions*:

   | Variável | Valor |
   |---|---|
   | `DATABASE_URL` | string pooled da Neon |
   | `APP_SECRET` | segredo aleatório: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` — **guarde-o**; se trocar, precisa recadastrar as credenciais da Pluggy |
   | `NODE_ENV` | `production` |
   | `AWS_LAMBDA_JS_RUNTIME` | `nodejs22.x` (escopo Functions) |
   | `SITE_URL` | `https://SEU-SITE.netlify.app` (a URL final; preencha após o 1º deploy e faça novo deploy) |
   | `ANTHROPIC_API_KEY` | opcional (consultor de IA) |

5. **Deploy**. Abra `https://SEU-SITE.netlify.app/api/saude`: deve responder `{"ok":true}`.
6. Abra o site, **Criar conta** (você). Em **Conta**, copie o **código de convite** e a Jessica se cadastra com ele (mesmo household).
7. Com as duas contas criadas, defina `SIGNUP_OPEN=false` e faça novo deploy (fecha a criação de novos households; o convite continua válido).
8. Verifique em **Functions**: `api`, `sync-background` e `sync-scheduled` (roda a cada 6 h e sincroniza o que estiver há +24 h sem atualizar).

Pontos de atenção (confira no seu plano da Netlify): *Background Functions* (até 15 min; usadas na sincronização manual) e o **timeout das funções síncronas** (padrão 10 s; o Consultor de IA pode precisar de mais). Se Background Functions não estiverem disponíveis, defina `SYNC_MODE=inline` (a sincronização roda dentro da requisição e pode estourar o tempo na 1ª importação do histórico).

## Parte 3 — Integrar com a Pluggy
Cada titular (Gustavo e Jessica) repete 1–4 com a própria conta.
1. **Meu Pluggy** (meu.pluggy.ai): crie a conta, clique em **Conectar Minha Conta**, escolha o banco e autorize no app/site do banco (Open Finance, somente leitura, revogável). Até 5 conexões por conta, todas no seu CPF.
2. **Pluggy Dashboard** (dashboard.pluggy.ai): crie a conta, crie uma **Aplicação**, ative o conector **MeuPluggy** nela e copie **Client ID** e **Client Secret** (o segredo vale 180 dias).
3. **ID do item**: cada banco conectado é um *item* (UUID). Anote o ID de cada um. *(Não consegui verificar a tela exata em que a Pluggy exibe esse ID; se não encontrar, consulte a documentação da Pluggy ou o suporte deles.)*
4. No CFO Pessoal → **Bancos**:
   1. **+ Adicionar credenciais da Pluggy**: informe seu nome, Client ID e Client Secret. O app testa as credenciais, cifra e guarda (nunca as exibe de volta).
   2. **+ Banco (item)**: cole o ID do item e dê um apelido. A sincronização começa sozinha; o 1º sync traz o histórico desde `HISTORY_START` (padrão 2026-01-01) e roda os bancos **em paralelo**.
5. Revise **Bancos → Para revisar**: marque transferências entre vocês como **interna** (o sistema aprende) e ajuste categorias.
6. (Recomendado) **Conta → Importar planilha** com `dados-cfo-2026.json`: traz as despesas fixas previstas (contas futuras). Os débitos do banco dão baixa nelas sem duplicar.
7. Rotina: sincroniza sozinho a cada 24 h. Renove o consentimento no Meu Pluggy (validade de 1 ano) e o Client Secret (180 dias) quando o app alertar/falhar.

## Serasa
Não há API pública de pessoa física do Serasa para ler suas negativações, e o Open Finance (Pluggy) não inclui esse dado. Caminho prático: exporte/copie o relatório do Serasa para uma planilha (`credor; origem; face; negociacao; vencimento`) e use **Dívidas → Importar CSV**.
