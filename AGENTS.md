# AGENTS.md — Clear Balance

Guia para agentes de IA (Cursor, Claude Code, Codex etc.) que trabalham neste repositório. Leia inteiro antes de mexer em código. Detalhes de produto estão no `README.md`; aqui ficam as regras e armadilhas que não são óbvias pelo código.

Arquivos relacionados: `apps/api/AGENTS.md` (API) e `apps/web/AGENTS.md` (interface).

## O que é

Sistema de **finanças pessoais em português do Brasil** para uma única pessoa. Controla contas, cartões, faturas, parcelas, recorrências, orçamento e importação de extratos (CSV, PDF, imagem com OCR no navegador).

- Monorepo npm workspaces: `apps/api` (Fastify 5 + TypeScript, `pg`, `zod`, vitest) e `apps/web` (React 19 + Vite + react-query).
- Banco PostgreSQL. Hospedagem gratuita: **Vercel** (site e API como uma função em `api/index.mjs`) e **Supabase** (Postgres e Auth).
- Produção: `clear-balance-tau.vercel.app`. Repositório público no GitHub: `kallel-anobom/clear-balance`.
- Um único usuário (lista `ALLOWED_EMAILS`), 2FA opcional (`REQUIRE_MFA`).

## Comandos

```bash
npm run setup          # primeira instalação (instala, sobe o Postgres local, migra e carrega dados de exemplo)
npm run dev            # API + web em desenvolvimento
npm run typecheck      # tipos da API e da web
npm test               # vitest da API (inclui integração com Postgres real)
npm run build          # build de produção da API e da web
npm run db:up          # Postgres local (Docker, 127.0.0.1:5433)
npm run db:migrate     # aplica migrações pendentes
```

**Antes de entregar qualquer mudança, rode `npm run typecheck`, `npm test` e `npm run build`.** O CI roda os três (job "Typecheck, testes e build", obrigatório para mergear), mais varredura de segredos (gitleaks) e `npm audit`.

## Regras do domínio financeiro (não quebre)

- **Dinheiro sempre em centavos inteiros.** Nunca use ponto flutuante para valores. Formate só na borda (`brl` na web, `formatBRL` em `services/summary.ts`).
- **Custo do mês é por competência e pela "minha parte"**: compra no cartão conta na data da compra; despesa dividida usa `my_share_cents`.
- **Gasto ≠ saída de caixa.** O pagamento da fatura é saída de caixa e **nunca** soma como despesa. Transferências entre contas próprias, amortização de cheque especial, reembolsos e a parte dos outros ficam fora do custo (aparecem em "Não entra no custo").
- **Nada é inventado:** sem saldo informado não existe "saldo"; sem data, o item fica "data a confirmar". Valores estimados ficam marcados (`is_estimate`).
- `computeOverview` (`apps/api/src/services/overview.ts`) é uma **função pura**: não faz consulta ao banco. Os dados chegam por `services/overviewData.ts`. Mantenha assim para testar sem banco.
- Mês no formato `AAAA-MM` (`month_ref`). Datas `AAAA-MM-DD`.
- No driver `pg`, `int8` e `numeric` são convertidos para `Number` em `db.ts`.

## Privacidade e segurança (inegociável)

- **O repositório é público.** Nunca coloque dados reais (extratos, nomes, valores pessoais), chaves, senhas, URLs de banco ou tokens em código, testes, README, commits ou exemplos. Testes usam dados fictícios.
- **Não leia nem imprima valores do `.env`.** Se precisar saber se uma variável existe, pergunte ao usuário. Nunca peça segredos no chat; se o usuário colar um, avise para revogá-lo.
- `.env` está no `.gitignore`. A linha `MIGRATE_DATABASE_URL` fica **comentada** depois de usada (senão migra o banco de produção sem querer).
- `AUTH_DISABLED=true` é só para uso local; o servidor recusa subir em produção com isso.
- Logs não registram corpo de requisição nem conteúdo de extratos.
- **IA (Anthropic) é opcional e desligada por padrão**; a chave existe só no servidor.
  - Leitor de extratos: só o texto, antes passado por `importer/redact.ts` (CPF, e-mail, telefone, cartão, conta).
  - Resumo do mês: **só agregados** calculados no servidor (nunca descrições, datas, nomes de estabelecimentos, contas ou cartões). Todo número do texto da IA é conferido contra os dados enviados; se algum não existir, o texto é descartado.
  - Toda saída de IA é **proposta**: o usuário revisa antes de salvar. A IA nunca grava no banco.
  - Cada chamada conta no limite mensal (`AI_MONTHLY_LIMIT`), mesmo quando a resposta é descartada.
- CSP em `vercel.json`: o navegador só fala com o próprio site e com o Supabase (`connect-src`). Chamar outro domínio a partir da web exige mudar o CSP de propósito; prefira chamar pelo servidor.
- **Regras aprendidas** (`learned_rules`) guardam só o nome normalizado do estabelecimento (`merchantKey`: até 3 palavras, sem dígitos) e a classificação. Nunca valores, datas ou texto do extrato.

## Banco de dados e migrações

- Migrações em `apps/api/src/migrations/NNN_nome.sql`, numeradas em sequência, **nunca edite uma migração já aplicada** (crie a próxima).
- **Toda tabela nova ativa RLS** (`alter table ... enable row level security;`, sem políticas): a API acessa pelo servidor, o acesso direto pelo Supabase fica negado.
- Tabela nova com dados do usuário precisa entrar em **"Apagar todos os dados"** (`truncate` em `routes/data.ts`) e no `/data/summary`, com teste.
- **Produção:** a migração deve rodar **antes** de mergear código que depende dela. Duas formas:
  1. No computador: descomentar `MIGRATE_DATABASE_URL` no `.env` (URL do **Session pooler, porta 5432**), `npm run db:migrate`, comentar de novo. Se a variável estiver comentada, o comando migra o Docker local sem avisar: confira a saída.
  2. No GitHub: Actions > "Migrar banco (produção)" (manual, usa o secret `MIGRATE_DATABASE_URL` do ambiente `production`).
- O runtime em produção usa `DATABASE_URL` com o **pooler de transação (porta 6543)**.
- Quem roda migrações em produção é o **usuário**, não o agente.

## Fluxo de git e entrega

- `main` é protegida: só entra por **pull request**, com o check "Typecheck, testes e build" verde, em **squash merge**.
- Branches: `feat/...`, `fix/...`, `docs/...`. Commits semânticos em português (`feat(api): ...`, `fix(web): ...`), sem acentos nos prefixos curtos se preferir, mensagem curta.
- Mudanças grandes viram PRs pequenos e empilhados, mergeados em ordem. Depois de um squash, rebaseie o próximo PR (`git rebase --onto`) para evitar conflito.
- **O agente faz commits, mas não faz push.** O push pede passphrase de SSH e é feito pelo usuário. O `git fetch` por SSH também falha no ambiente do agente.
- Conflito de merge resolvido à mão já quebrou o build (um componente ficou duplicado): depois de resolver, sempre rode typecheck, testes e build.
- Antes de dizer que terminou: informe ao usuário o que ele precisa fazer (migração, variável de ambiente na Vercel, merge, ordem dos PRs).

## Testes

- `apps/api/test`: unitários (vitest) e `api.integration.test.ts`, que cria o banco `clearbalance_test` no Postgres local e testa a API de ponta a ponta. Sem Postgres, os testes de integração são pulados; no CI (`REQUIRE_DB_TESTS=1`) eles falham se o banco não existir.
- O teste de integração define `AUTH_DISABLED='true'` sozinho (não depende do `.env`).
- **Testes nunca chamam a rede.** A IA é simulada com `vi.stubGlobal('fetch', ...)` e `config.anthropicApiKey` é alterado em memória.
- Dados de teste em meses isolados (ex.: `2031-05`) para não colidir com outros blocos do mesmo arquivo. Os blocos rodam em ordem e compartilham o banco; no fim há o teste de "apagar tudo".
- Não há testes de interface (web). Mudança visual é conferida à mão: diga ao usuário o que olhar.

## Convenções

- **Textos da interface, mensagens de erro e documentação em português do Brasil**, tom simples e direto. Código e nomes de variáveis em inglês, comentários em português explicando o *porquê*.
- TypeScript estrito, `zod` para validar entrada, sem `any` solto.
- Prefira mudar o que existe a criar arquivos novos. Não crie documentação além do que for pedido; atualize o `README.md` quando mudar comportamento visível.
- Não adicione dependências sem necessidade (o projeto roda em plano gratuito e o `npm audit` é checado no CI).

## Armadilhas conhecidas

- No macOS, `sed -i` (BSD) se comporta diferente do GNU: para editar arquivos prefira as ferramentas de edição ou `python3`.
- `merchantKey` descarta palavras de uma letra e ruídos de PIX/TED (`pix`, `enviado`...). Nomes como "Clube Z" viram só "clube".
- A função da Vercel tem `maxDuration` de 30 s (`vercel.json`). A chamada à IA tem timeout de 25 s **por trecho**; extratos grandes são divididos em trechos paralelos (`splitForAi`). Não aumente o timeout acima do limite da função.
- "Apagar importação" apaga **todos** os lançamentos daquele lote, inclusive os editados à mão. Avise o usuário antes de sugerir reimportar.
- Parcelas: `installment_group` é cartão + descrição base + total; o valor desempata compras iguais na mesma loja (`pickInstallmentGroup`, grupos variantes `<grupo>~2`). Qualquer consulta por grupo deve considerar as variantes (`split_part(installment_group, '~', 1)`).
- PDF de fatura: o total vem de "Total a pagar" (forte); "Total da fatura" genérico só vale sem total forte e fora de "fatura de <mês>"; linhas de pagamento da fatura anterior ficam fora da soma que confere o total.
- Leitor de PDF (`importer/pdf.ts`): troca o sinal de menos tipográfico (U+2212) por "-" antes de ler; quando há vários "Total a pagar" (ex.: simulação de parcelamento), vale o que fecha com a soma das linhas; extrato com descrição quebrada em várias linhas junta até a linha que traz o valor; saldo do dia (linha só com valor) não conta como lançamento; em extrato que marca saídas com "-", valor sem sinal é entrada (pede conferência se o texto não confirma); fatura aberta do Itaú exportada com ponto decimal ("-6,436.50") é convertida por `normalizeUsDecimals` (só quando há vários valores assim e quase nenhum com vírgula); "Subtotal" vale como total fraco (só para conferir, nunca confirma a fatura aberta); "USD 18,95" depois do valor em reais não conta como segundo valor; compra de cartão com a descrição quebrada em duas linhas junta a seguinte quando ela traz o valor. Fatura fechada do Itaú: a seção "Compras parceladas - próximas faturas" fica de fora, "Repasse de IOF" soma na conta que confere o total (não vira lançamento: o IOF de cada compra já vem no CSV) e "PAGAMENTO DEB AUTOMATIC" é pagamento da fatura anterior. Fatura do Nubank com atraso: "Crédito de atraso" e o par "Juros de dívida encerrada" / "Encerramento de dívida" se anulam e são ignorados; juros, multa e IOF de atraso (valor na 3ª linha) entram como custo; vencimento vem de "Data de vencimento: 09 DEZ 2026". Extrato do Itaú: "Lançamentos futuros" (débito agendado) não entra, só o que já aconteceu. O teste de integração fixa a data (`vi.setSystemTime`) em nov/2026 porque os dados de teste dependem do calendário.
- Fatura: fechamento e vencimento são editáveis em "Editar total e datas" (o banco pode mudar o dia de fechamento de um mês para o outro); duas faturas do mesmo cartão não podem ter o mesmo vencimento.
- Importar de novo sem apagar marca as linhas como duplicadas (impressão digital) e as pula.
- Prioridade da categoria sugerida: regra exata > histórico idêntico > nome parecido > palavras-chave > categoria da IA.

## Estado atual (nov/2026)

Entregue: custo do mês por competência, importação (CSV, PDF, imagem), parcelas projetadas, recorrências, regras aprendidas com similaridade, aprender ao editar em Lançamentos, orçamento fixo por categoria, comparação com a média dos 3 meses anteriores, assinaturas detectadas, leitor de reserva com IA (em trechos paralelos), resumo do mês com IA e previsão de caixa dos próximos meses (`GET /overview/outlook`, funções puras em `services/outlook.ts`, dados em `services/outlookData.ts`): fatura que vence no mês estimada pela média da parte variável das últimas 3 faturas fechadas; o total confirmado da fatura desliga a estimativa, por isso não se preenche com a fatura aberta. A importação lembra cartão e vencimento, lê XLSX (`importer/xlsx.ts`, sem dependência) e ignora débito automático e "saldo da fatura anterior" dentro da fatura. Painel Conferência (`GET /overview/checks`, regras puras em `services/checks.ts`, dados em `services/checksData.ts`): checagens determinísticas sem IA; ao criar uma checagem nova, acrescente o código em `CODES` e um teste em `test/checks.test.ts`. Pagamentos de fatura que saíram da conta corrente e ainda não têm fatura: `GET /invoices` devolve `unlinked_payments` com sugestão de vínculo (função pura `services/paymentLinks.ts`: cartão pelo nome, valor e vencimento próximos; nunca vincula sozinho) e `linkable_invoices`. Valor parcial da fatura aberta (`invoices.partial_total_cents` + `partial_on`, `PUT /invoices/partial`): vale como "já lançado" quando maior que as compras (`invoiceAmount` e `estimateInvoice`), envelhece como lançamento (3 dias) e some quando o total confirmado é gravado (PATCH ou importação com total); nunca é total confirmado. Painel "Dinheiro do mês" (`cash_summary` em `computeOverview`, caixa: contas + faturas que vencem − salário líquido = quanto falta cobrir com a reserva; não considera saldo anterior da conta). Limite mensal opcional (`settings.monthly_limit_cents`, alerta `over_limit` na Conferência). Reserva de emergência (`GET /overview/reserve`, função pura `services/reserve.ts`, dados em `services/reserveData.ts`, cartão `Reserve.tsx` e página `pages/Reserve.tsx` em `/reserva`, com a simulação "E se...?" em `reserveCalc.ts`, que deve continuar igual à projeção do servidor quando nada muda): saldo das contas (poupança e investimento = reserva) + projeção mês a mês dos próximos 6 meses com a previsão de caixa (`computeOutlook` em `outlookData.ts` devolve também a visão de cada mês); `pendingRecurring` soma à previsão as recorrências ativas ainda não geradas do mês atual em diante (mesmo critério de `ensureMonth`, marcadas como estimadas), senão meses não abertos ficariam sem contas fixas; piso opcional em `settings.reserve_floor_cents` (`PUT /settings`). Sem saldo informado não há projeção; mês futuro sem salário repete o último líquido conhecido (marcado); reembolsos não entram. Plano de retirada (`GET /overview/withdrawal-plan?month=`, função pura `services/plan.ts`, cartão `Plan.tsx` na Visão do mês): separa o que já é certo (contas do mês + faturas como estão) do que ainda deve entrar nas faturas abertas até o fechamento (`estimated − committed`), em cenários de 0, 25, 50, 75 e 100% do ritmo de sempre, com o teto por dia até o último fechamento. "Só o essencial" é suposição (metade do ritmo) e a tela diz isso; só vale para o mês atual e o seguinte (a previsão de faturas não vai além). Os `reminders` da mesma resposta (fatura que fechou sem total confirmado, ou que fecha em até 7 dias) são o lembrete de enviar a fatura: o sistema não envia mensagem, o aviso aparece na tela. Onde está o buraco (`GET /overview/hole?month=`, função pura `services/hole.ts`, página `pages/Hole.tsx` em `/buraco`): a escada do mês em caixa (salário − contas fixas − faturas já pagas − parcelas dos cartões = sobra para viver; as compras do cartão saem dessa sobra). O `result_cents` tem de ser igual ao `cash_summary.result_cents` da Visão do mês (há teste); mesma janela do plano de retirada (mês atual e seguinte). Parcelas = `fixed_cents` das faturas abertas (parcelas e recorrências), compras = o resto do que já está lançado. Tendência entra × sai (`GET /overview/trend`, `services/trend.ts`, `Trend.tsx` na Visão do mês e em `/reserva`): meses passados vêm dos lançamentos (entra = `cash_summary.inflows_cents`, sai = `outflows_cents`) e os futuros da mesma previsão da reserva, para os dois lados serem comparáveis; mês sem faturas importadas aparece mais baixo, e a tela avisa. A Visão do mês (`pages/Overview.tsx`) é uma página limpa: frase-resumo, três números (`BigThree`), entra × sai, cartão da reserva e "O que vence agora"; todo o resto fica em `Section` (`ui.tsx`), recolhido e carregado só ao abrir. Ela separa gasto (competência) de caixa (o que sai da conta): não misture os dois no mesmo número. Ao acrescentar um painel novo, ponha-o dentro de uma `Section`, não no topo. `GET /overview/report` (`services/reportData.ts`) gera o JSON de conferência para download; descrições só com `lines=1` e sempre passam por `redact`. Tela `/rapido` (`pages/QuickAdd.tsx`) lança compra no cartão pelo celular (sem categoria, marcada para revisar) e o site tem `manifest.webmanifest` para instalar na tela inicial.

Ideias em aberto (só fazer se o usuário pedir): alertas de orçamento, metas de economia, orçamento por mês, exportar CSV, backup automático, testes de interface.
