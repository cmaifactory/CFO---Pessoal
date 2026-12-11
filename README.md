# CFO Pessoal

SaaS de controle financeiro pessoal para um casal (visão consolidada): **entradas, saídas e contas a pagar**, com integração bancária automática via **Pluggy / Meu Pluggy (Open Finance, somente leitura)** e consultor de IA.

## Rodando

```bash
npm install
cp .env.example .env      # defina APP_SECRET em produção
npm start                 # http://localhost:3000
npm test                  # 14 testes (inclui Pluggy simulado)
```

Requer Node ≥ 22.13 (usa `node:sqlite`). Variáveis em `.env.example` (carregue-as no seu ambiente/host; o app lê `process.env`).

1. Crie a conta em **Criar conta**. O segundo titular se cadastra com o **código de convite** (aba Conta): mesmo household, dados consolidados, permissões iguais.
2. **Conta → Importar planilha**: envie `dados-cfo-2026.json` (372 lançamentos; importação única, só com a tabela vazia). Datas de pagamento inválidas são corrigidas (ex.: `5026-07-16`, `31/09/2026`) e a linha `SPOTIFY` de R$ 0,00 é mantida. Os totais mensais conferem com a especificação (jan–dez/2026 = R$ 113.162,61).
3. **Dívidas**: cadastre as dívidas (o relatório do Serasa não veio no pacote, então nada foi inventado).

## Integração Pluggy

Cada titular: conta em meu.pluggy.ai → conecta os bancos (até 5) → no Dashboard cria a aplicação, ativa o conector **MeuPluggy** e copia **Client ID / Client Secret** → em **Bancos** cadastra o par e o **ID de cada item** (banco).

- O par é validado (`POST /auth`), cifrado com AES-256-GCM (`APP_SECRET`) e **nunca volta ao navegador nem aos logs**. A chave de API de 2 h é renovada automaticamente.
- Sincronização a cada 24 h (e sob demanda): contas/saldos, transações (deduplicadas pelo ID da Pluggy; janela incremental com 30 dias de sobreposição), faturas de cartão, investimentos e empréstimos.
- **Conciliação**: débito casa com despesa prevista (valor + descrição + data) e dá baixa; sem correspondência vira despesa do banco; crédito vira receita (ou casa com receita manual). **Transferência entre contas do casal** (mesmo valor, ±3 dias, contas diferentes) é *movimentação interna*, fora de receita/despesa. Transferências sem par ficam em **Para revisar**.
- **Cartão**: compras não viram despesa; a **fatura** é a conta a pagar e o débito do pagamento dá baixa nela.
- Corrigir classe/categoria de uma transação refaz a conciliação e **aprende a regra** para as próximas.
- Consentimento expirando (≤30 dias), banco pedindo reautorização e erros aparecem como alertas. Segredo da aplicação vale 180 dias: renove no Dashboard.
- Nenhuma iniciação de pagamento. Boleto avulso ainda não registrado no banco continua manual.

## Consultor de IA
Define `ANTHROPIC_API_KEY` para usar IA (só recebe os números agregados do mês; regra: nunca inventar valores nem executar movimentações). Sem chave, gera análise determinística. Tudo fica salvo no histórico.

## Segurança / LGPD
Senhas com scrypt; sessão em cookie `HttpOnly`/`SameSite=Lax` (`Secure` em produção); CSP; checagem de Origin e JSON-only contra CSRF; limite de tentativas de login; isolamento por `household_id` em todas as consultas; trilha de auditoria; backup diário automático (`data/backups`, 14 dias); exportação JSON/CSV; exclusão completa a pedido. **Em produção use HTTPS e defina `APP_SECRET`.** Os dados reais (`data/`) ficam fora do git.

## Limitações conhecidas
Usa SQLite em um único processo (adequado a um household/uso pessoal; para multi-instância migre para Postgres). Os endpoints reais da Pluggy foram implementados conforme a documentação e testados contra um servidor simulado; valide com suas credenciais reais no primeiro uso. Alertas são exibidos no app (sem e-mail/push).
