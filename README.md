# Clear Balance — controle financeiro pessoal (MVP)

Sistema em português do Brasil, que roda **local** (Docker) ou **hospedado de graça** (Vercel + Supabase, com login), para entender:

- quanto você gastou no mês;
- quanto ainda vai sair da conta e em quais datas;
- quanto deve sobrar depois dos salários e pagamentos;
- quais valores são seus e quais serão reembolsados por outras pessoas.

**Stack:** React + TypeScript (Vite) · Node.js + TypeScript (Fastify, como função da Vercel) · PostgreSQL 16 (Docker local ou Supabase) · Supabase Auth (login).
Funciona no computador e no celular (layout responsivo com barra inferior).

## Como iniciar

Pré-requisitos: **Node.js 20+** e **Docker** (só para o PostgreSQL).

```bash
npm run setup     # instala dependências, sobe o PostgreSQL, cria as tabelas e carrega os dados iniciais
npm run dev       # inicia a API (porta 3001) e a interface (porta 5173)
```

Abra **http://localhost:5173**. Nas próximas vezes basta:

```bash
npm run db:up     # se o Docker/banco não estiver no ar
npm run dev
```

> As portas 5433 (banco), 3001 (API) e 5173 (interface) podem ser mudadas em `.env` / `docker-compose.yml`.

> No uso local o login fica **desligado** (`AUTH_DISABLED=true` no `.env`, só aceito fora de produção). Hospedado, o login é obrigatório — veja [Hospedar de graça](#hospedar-de-graça-vercel--supabase).

### Usar no celular (modo local)

Em modo local não há login. Para abrir no celular, na mesma rede Wi-Fi:

```bash
npm run dev:lan   # no lugar de `npm run dev`; a interface mostra o endereço http://IP-DO-PC:5173
```

Só faça isso em uma rede de confiança (sem login, qualquer pessoa na rede veria seus dados). A API continua escutando apenas em `127.0.0.1`; o celular fala com ela pelo proxy da interface.

## Telas

| Tela | O que mostra |
| --- | --- |
| **Visão do mês** | **Custo total do mês** (minha parte, com o detalhamento de como chegamos nele), gasto já realizado × ainda previsto, quanto ainda vai sair e quando, salários (bruto, descontos, líquido), saldo/sobra prevista, reembolsos a receber, cheque especial, gasto por categoria, **pendências** e, no topo, a **previsão do que vou pagar nos próximos meses** (faturas que vencem mais contas fixas). |
| **Lançamentos** | Receitas, despesas, transferências, reembolsos, pagamentos de fatura e do cheque especial. Filtros por mês, categoria, conta, cartão, tipo, situação e “só para revisar”. Edição de categoria/descrição, marcar para revisar, marcar como pago/recebido, registrar reembolso. |
| **Cartões e faturas** | Cartões, faturas (fechamento, vencimento e pagamento — três datas separadas), compras de cada fatura, total confirmado × estimado, conferência da soma, pagar fatura, vincular pagamentos soltos (o painel mostra a conta de onde saiu o dinheiro, sugere a fatura pelo valor e pela data de vencimento e avisa quando o item não parece pagamento de fatura) e **parcelas futuras** (quanto ainda cai em cada mês). |
| **Parcelas** | Todas as compras parceladas de todos os cartões numa tela só: parcela atual (ex.: 3/10) com barra de progresso, valor da parcela, quanto ainda falta cair (minha parte) e até que mês, agrupadas por cartão. Filtro por cartão, ordenação, opção de mostrar as já quitadas e **quanto cai por mês** (com o valor de cada cartão). As parcelas que faltam são estimativas até aparecerem na fatura real; para corrigir uma, edite o lançamento. Não depende do mês escolhido. |
| **Importação** | CSV, planilha **XLSX**, PDF e **imagens de extratos** (OCR no navegador) com **revisão antes de salvar**, detecção de duplicatas e de parcelas, vínculo a itens já previstos e apagar importações. |
| **Configurações** | Conta e segurança (2FA), contas e saldos (informados por você), recorrências/dados iniciais, nomes de transferências próprias, **regras aprendidas**, privacidade, backup e apagar dados. |

## Regras financeiras implementadas

- **Custo total do mês** (número principal da *Visão do mês*): tudo o que o mês custa **por competência**, na **minha parte**: compras no cartão pela data da compra + contas pagas + contas ainda previstas (incluindo parcelas e itens estimados, sinalizados). Ao abrir *Como chegamos no custo do mês* você vê o total por origem (parcelas, compras no cartão, recorrentes, outras contas) e, separado, o que **não entra** para não contar duas vezes: pagamento de fatura, transferências entre minhas contas, amortização do cheque especial, a parte dos outros em despesas divididas e reembolsos. Já o card *Ainda falta pagar neste mês (inclui faturas)* mostra o que falta pagar, que é outra pergunta. No topo, o painel **Dinheiro do mês: quanto sai e quanto tirar da reserva** soma, em caixa, as contas fixas e da conta + as faturas dos cartões que vencem no mês, desconta o salário líquido e mostra quanto **falta cobrir com a reserva** (e quanto cairia se os reembolsos pendentes chegarem). Não conta saldo que já estava na conta antes do mês. Os dois grupos do custo (contas × cartões) aparecem somados ao lado do total. A *Visão do mês* é uma página limpa, feita para ler em poucos segundos: uma **frase-resumo** em linguagem simples (quanto sai da conta, quanto entra, quanto falta e se a reserva aguenta), **três números** (*quanto gastei no mês*, *quanto sai da conta* e *quanto falta cobrir* ou *quanto sobra*), o gráfico **Entra × sai**, um cartão do **Fundo de emergência** com semáforo e **O que vence agora** (os 5 próximos pagamentos, com *Marcar pago*). Tudo o mais fica recolhido em **Detalhes** (contas e faturas, como chegamos no gasto, categorias, parcelas, salário, reembolsos e cheque especial, previsão dos próximos meses, conferência dos números e análises): cada seção só carrega quando você abre. Logo abaixo dos três números, o cartão **Quanto tirar da reserva** mostra o que já é certo (contas do mês + faturas como estão hoje) e o que ainda depende do quanto você gastar no cartão até o fechamento, em três cenários (*sem gastar mais*, *só o essencial* e *no ritmo de sempre*), com o **máximo por dia** para não passar do valor escolhido, as datas de fechamento de cada fatura e **lembretes** para enviar a fatura depois que ela fechar (o aviso aparece na tela; o sistema não manda mensagem). A pergunta mais comum, *por que “gastei” e “sai da conta” são números diferentes?*, é respondida na própria página (compra no cartão é gasto no dia da compra, mas só sai da conta quando a fatura vence).
- **Fundo de emergência** (página própria, `/reserva`): soma o saldo das contas (contas do tipo *Poupança* ou *Investimento* são a reserva; as demais, conta corrente, entram com o cheque especial como negativo), projeta os próximos 6 meses com o que entra e sai em cada um (mesma conta de *Quanto vou pagar nos próximos meses*) e mostra, em semáforo, gráfico de barras e régua de cobertura (meses de gasto, com meta de referência de 6), até quando o dinheiro dura. Você define um **piso de segurança** (abaixo dele o painel avisa) e pode **simular** um corte mensal nos gastos ou um dinheiro extra (a simulação não grava nada). A página **Onde está o buraco** (`/buraco`) mostra a escada do mês: salário, menos contas fixas, menos parcelas dos cartões = o que sobra para viver, e quanto as compras do cartão já lançadas passam (ou não) dessa sobra, com a lista das contas fixas por fatia do salário e uma conta rápida de “e se eu gastar menos no cartão?”. O gráfico **Entra × sai, mês a mês** mostra a renda contra o que sai da conta nos últimos meses e na previsão, para ver quando a reserva passou a cobrir a diferença. Mês futuro sem salário lançado repete o último salário líquido conhecido (sinalizado); reembolsos a receber e o limite do cheque especial não entram na conta.
- **Gasto ≠ saída de caixa.** Compra no cartão é gasto na **data da compra**. O pagamento da fatura é **saída de caixa** na **data do pagamento** e nunca é somado como despesa (não há contagem dupla).
- **Transferências entre minhas contas** (ex.: PIX para “Fulano de Tal”) não são despesa nem receita. Os nomes que identificam transferências próprias ficam em *Configurações*.
- **Despesa compartilhada:** guarda o valor total, **minha parte** (meu custo pessoal), a parte dos outros e os reembolsos. A visão mostra seu gasto pela *minha parte* e a saída de caixa pelo *total pago*. Reembolso recebido é entrada de caixa (não é receita) e não altera o seu gasto.
- **Salário:** bruto, impostos/descontos e líquido (calculado) ficam separados. O líquido é marcado como **estimado** até você confirmar o valor real (ao marcar como recebido).
- **Cheque especial:** saldo negativo informado na conta = **saldo devedor**. Juros e tarifas são **despesa** (categoria “Juros e tarifas”). Pagar a dívida **não** é despesa e não relança o aluguel/fatura que originaram o saldo negativo.
  *Observação:* registre “Pagamento do cheque especial” apenas se o extrato o mostrar como um lançamento; quando o salário simplesmente cobre o saldo negativo, o saldo informado já reflete isso.
- **Datas separadas:** data da compra, vencimento (da conta/fatura) e data do pagamento são campos distintos. Itens sem data aparecem como **“data a confirmar”**.
- **Nada é inventado:** não há saldos, contas, cartões, datas de pagamento nem pagamentos pré-cadastrados. Sem saldo informado, a visão mostra a **sobra do mês** (entradas − saídas) em vez de um saldo. O saldo previsto só aparece no mês atual e a partir do saldo que *você* informar.
- **Parcelas de cartão:** o sistema reconhece `PARC 02/10`, `PARCELA 2 DE 10` e `03/10` no fim da descrição. Ao salvar a parcela 2 de 10, cria as parcelas 3 a 10 como **previstas e estimadas** (mesmo valor), uma em cada fatura seguinte; cada parcela conta como gasto no mês da sua fatura e o pagamento da fatura continua sendo a única saída de caixa. Quando a fatura real chegar, a parcela correspondente é **confirmada** (valor, data e descrição reais) em vez de duplicada; se o valor mudou, ela fica marcada para revisar. Compras antigas (a parcela traz a data da compra original) são lançadas na data de fechamento da fatura informada, com aviso. Você também pode lançar uma compra parcelada à mão (campos *Total de parcelas* e *Parcela atual*) e, ao editar/apagar, escolher se vale só para a parcela ou também para as próximas previstas.
- **Recorrências:** os lançamentos de cada mês são criados quando o mês é aberto. Ao editar uma recorrência você pode marcar **“Aplicar também aos meses futuros ainda não pagos”** (já vem marcado): o sistema mostra quantos lançamentos serão atualizados e **não mexe** nos pagos nem nos que você editou à mão em *Lançamentos*. Pausar ou encerrar uma recorrência remove os previstos que deixaram de valer.
- Valores **estimados** aparecem com “≈” e a marca *estimado*; itens a revisar têm a marca *revisar* e entram na lista de **Pendências**.

## Dados iniciais (exemplo, todos editáveis)

Carregados por `npm run db:seed` (feito pelo `setup`), em *Configurações → Dados iniciais e recorrências* e nos lançamentos de novembro/2026. **Os valores abaixo são fictícios**, só para o sistema abrir com algo para mexer; troque pelos seus na interface.

| Item | Valor | Observação |
| --- | --- | --- |
| Aluguel | R$ 1.800,00/mês | dia de vencimento não informado |
| Condomínio | R$ 520,00/mês | idem |
| Plano de saúde (minha parte) | R$ 450,00/mês | só a minha parte foi informada → **revisar** |
| Escola (minha parte) | R$ 900,00/mês | restante compartilhado/reembolsado; total pago não informado → **revisar** |
| Carro | R$ 1.500,00/mês | |
| Terapia | R$ 300,00/mês | |
| Internet | R$ 110,00/mês | |
| Coparticipação médica | R$ 80,00 (nov/2026) | pontual |
| Matrícula escolar | R$ 600,00 **anual** | mês do pagamento não informado → pendência; não entra em nenhum mês até você definir |
| Salários nov/2026 | R$ 8.000 + R$ 10.000 brutos; imposto total estimado R$ 2.700 | datas **a confirmar**. O imposto foi rateado proporcionalmente ao bruto (R$ 1.200 + R$ 1.500); é uma estimativa |
| Salário a partir de dez/2026 | R$ 10.000 bruto, imposto estimado R$ 1.500, dia 16 | líquido R$ 8.500 **estimado** |
| Transferências próprias | “Fulano de Tal” | PIX identificados como movimentação entre minhas contas |

Itens mensais gerados ficam como **previstos / pendentes** (não pagos) até você marcá-los como pagos. Recorrências geram os lançamentos do mês ao abrir esse mês; apagar um lançamento gerado não o recria.

**Primeiros passos sugeridos:** cadastre suas contas e o saldo atual (Configurações), cadastre os cartões com dia de fechamento/vencimento (Cartões e faturas), defina os dias de vencimento e corrija os itens marcados para revisar.

## Importação

1. Escolha a conta (extrato) ou o cartão (fatura) e o arquivo **CSV**, **XLSX**, **PDF** ou **imagens** (PNG, JPG, WebP; pode escolher várias do mesmo extrato).
2. Revise a tabela: edite descrição, tipo e categoria; escolha *Importar*, *Ignorar* ou *Vincular* a um item já previsto. Nada é salvo antes de você confirmar.
3. Salve. Cada importação pode ser apagada depois, junto com os lançamentos que criou.

- **CSV:** detecta separador (`;` `,` tab), codificação (UTF-8/Latin-1), cabeçalho e formato brasileiro de datas/valores. Se não reconhecer as colunas, você mapeia manualmente. Em faturas, valor positivo = compra; há opção para inverter sinais.
- **XLSX:** (ex.: fatura do Itaú) lê a primeira aba no servidor, sem dependências, e converte para CSV: datas como número do Excel viram datas, e a coluna *Parcelamento* ("Parcela 1 de 3") vai para a descrição para o sistema reconhecer a parcela. O pagamento do débito automático e o saldo da fatura anterior dentro da fatura vêm marcados para ignorar. A planilha não é guardada.
- **PDF e imagens (lidos no seu navegador):** PDFs com texto são lidos com pdf.js; **imagens e PDFs escaneados** passam por OCR (Tesseract, em português) **no próprio navegador** — o arquivo nunca é enviado a ninguém e o modelo do OCR é servido pelo próprio site (sem CDN de terceiros). Só o **texto** resultante vai para a API, que o interpreta no padrão `DATA  DESCRIÇÃO  VALOR` (datas sem ano usam o mês de referência informado). Texto vindo de OCR **nunca é tratado como confiável**: as linhas chegam desmarcadas, com aviso, e você compara com a imagem (botão “Já conferi: marcar todas” quando terminar). O sistema compara a soma das linhas com o total lido na fatura. **Se não conseguir interpretar com segurança** (nenhuma linha reconhecida, soma não confere, entrada/saída ambígua), ele **não inventa valores**: avisa e permite digitar manualmente. PDFs com senha são recusados (remova a proteção antes; o sistema não pede nem guarda senhas). Dicas para o OCR: use o print inteiro, sem cortes, com boa resolução; prints em modo escuro são invertidos automaticamente.
- **Duplicatas:** reimportar o mesmo arquivo é detectado (hash de data+valor+descrição, sem guardar o texto). Também sinaliza “possível duplicata” de lançamentos já cadastrados (mesmo valor, data próxima) e permite vincular a itens previstos (ex.: o aluguel previsto vira pago em vez de duplicar).
- **Prints de apps de banco:** além do formato `DATA DESCRIÇÃO VALOR`, o leitor reconhece telas em que a data é título de grupo (“05 NOV”, “Hoje”, “Ontem”), com descrição e valor em linhas separadas ou invertidas, e valores como `- R$ 12,30`. Linhas sem data ou sem sinal ficam desmarcadas e pedem que você informe. Quando algo sai errado, a tela mostra o **texto lido** (editável, com *Reprocessar*), permite **colar o texto** do extrato e explica os números lidos (linhas, valores reconhecidos). Erros de rede, sessão expirada e servidor indisponível têm mensagens próprias.
- **Sugestões automáticas** (sempre editáveis): transferências próprias, pagamento de fatura, juros/tarifas e pagamento do cheque especial, categorias por palavras-chave e pelo histórico de descrições iguais, e as **regras aprendidas** (abaixo).

### Aprendizado local (regras aprendidas)

Quando você corrige o tipo ou a categoria de uma linha e deixa marcado **“lembrar esta correção”**, o sistema guarda uma regra e a aplica nas próximas importações (a linha ganha a marca *aprendida*). **Não é uma IA externa:** é um dicionário simples na sua própria base, sem envio de nada para fora.

- **O que é guardado:** só o nome normalizado do estabelecimento (sem acentos, números, códigos, parcelas; até 3 palavras), a categoria, o tipo e quantas vezes foi confirmada. **Nunca** valores, datas ou o texto do extrato.
- **Prioridade:** regra aprendida > categoria do histórico > palavras-chave. A regra é separada por conta e por cartão e só vale se fizer sentido (cartão só tem compras; uma entrada não vira pagamento de fatura).
- **Nomes parecidos:** quando o nome é novo, mas parecido com o que você já classificou, o sistema sugere a categoria e marca a linha com *parecido com “…”* (sempre para conferir). Critérios conservadores: o nome precisa coincidir em pelo menos 2 palavras com uma regra (ou conter o nome inteiro dela), ou a mesma palavra (ex.: “confeitaria”) precisa aparecer em 2 ou mais regras **da mesma categoria**. Erros de digitação de uma letra são tolerados; palavras genéricas (“loja”, “ltda”…) não contam; se a palavra aparece em categorias diferentes, não sugere nada. Prioridade final: regra exata > histórico idêntico > parecido > palavras-chave > IA.
- **Aprende também em Lançamentos:** ao trocar a categoria de um lançamento, aparece *lembrar para este estabelecimento* (marcado). Sem marcar, nada é aprendido.
- **Aplicar aos antigos:** em *Configurações → Regras aprendidas*, o botão *Aplicar aos lançamentos antigos sem categoria* mostra quantos seriam classificados e pede confirmação. Lançamentos que já têm categoria nunca são alterados.
- **Controle:** em *Configurações → Regras aprendidas* você edita categoria/tipo, marca *ignorar sempre*, esquece uma regra ou todas. *Apagar todos os dados* também apaga as regras.

### Orçamento, comparação e assinaturas

- **Orçamento por categoria:** em *Configurações → Orçamento por categoria* você define **um limite mensal fixo** para cada categoria de despesa (vale para todos os meses; só categorias de despesa). Na *Visão do mês*, *Gasto por categoria* mostra a barra do limite: verde até 80%, amarela de 80% a 100% (*quase no limite*) e vermelha acima (*estourou*), com quanto resta ou quanto passou. O uso é a sua parte do gasto (realizado + previsto).
- **Comparado aos últimos meses:** o custo do mês contra a **média dos até 3 meses anteriores que têm gastos** (mês vazio não entra, para não puxar a média para baixo; com menos de 3 meses o painel avisa), com a diferença em valor e % e as categorias que mais subiram. API: `GET /api/overview/compare?month=AAAA-MM`.
- **Assinaturas:** `GET /api/subscriptions` procura nos últimos 12 meses o mesmo estabelecimento (mesmo normalizador das regras), com valor parecido (até 15% da mediana), **3 meses seguidos ou mais** e ainda ativo; ignora parcelas, previstos, lançamentos já gerados por recorrência e estabelecimentos que já têm recorrência cadastrada. Mostra valor típico, última cobrança, reajuste e estimativa anual, e *Criar recorrência* cadastra a mensalidade a partir do mês seguinte. Tudo é calculado no servidor, sem IA.
- **Migração:** o orçamento usa a tabela `budgets` (`007_budgets.sql`, com RLS). Rode `npm run db:migrate` no banco de produção **antes** de publicar esta versão. *Apagar todos os dados* também apaga os orçamentos.

### Conferência dos números

Logo abaixo da previsão, o painel **Conferência dos números** mostra onde o valor do mês pode estar errado. São checagens automáticas, **sem IA**, feitas no servidor com os dados que o sistema já tem (`GET /api/overview/checks?month=AAAA-MM`). Cada alerta diz o que foi visto e leva à tela onde resolver:

- **Corrigir:** total confirmado da fatura diferente da soma das compras; fatura com soma negativa (pagamento ou crédito que entrou como compra).
- **Conferir:** fatura vencida sem pagamento registrado; fatura bem acima do padrão do cartão (1,5× a média e pelo menos R$ 500 a mais, com 2+ faturas de histórico); fatura aberta desatualizada; compras idênticas no mesmo dia no mesmo cartão (possível importação repetida); previsão de caixa que não fecha com o "ainda vai sair da conta"; mês sem receita lançada.
- **Atenção:** estimativa com 1 só fatura de histórico; despesas sem categoria; mês em que menos de 70% da saída prevista já está lançada.
- **Limite do mês (opcional):** em *Configurações → Limite de saída do mês* você define um valor (por exemplo, o salário líquido). A Conferência fica **vermelha** quando o que já está lançado ou pago passa do limite e **amarela** quando só o valor esperado (com estimativas) passa. Não bloqueia nada.

O cabeçalho mostra quantas verificações passaram e quanto da saída prevista já está lançado. Os alertas só apontam onde olhar: quem confirma o valor certo é a fatura do banco.

### Lançar compra rápido (celular)

A tela **Lançar compra** (`/rapido`) registra uma compra no cartão em segundos: cartão (o último usado fica lembrado), valor, onde foi e data (hoje). A compra entra na fatura certa pela data e a previsão já considera. A categoria fica **para revisar** em *Lançamentos* (lá o sistema aprende). Ao importar a fatura depois, compras com mesma data e valor aparecem como possível duplicata para vincular. No celular, use *Adicionar à tela inicial* do navegador: o site tem manifesto (`manifest.webmanifest`) e abre direto nesta tela. Não há modo offline.

### Previsão dos próximos meses (quanto vou pagar)

No topo da *Visão do mês*, o painel **Quanto vou pagar nos próximos meses** responde, para o mês atual e os 2 seguintes, quanto **sai da conta** em cada mês. É visão de **caixa**, diferente do *Custo do mês* (que é por competência, pela data da compra): entram as **faturas que vencem** naquele mês (inclusive compras feitas em meses anteriores) mais as contas e recorrências ainda pendentes. O pagamento da fatura continua sendo só saída de caixa, nunca despesa. Contas recorrentes ativas que ainda não viraram lançamento no mês (o sistema só as cria quando o mês é aberto) entram na previsão como **estimadas**, com o valor e o dia da recorrência; ao abrir o mês, elas passam a ser lançamentos reais, sem duplicar. Para a previsão refletir o que sai da conta, cadastre o valor **cheio** da recorrência (o que você paga) e, se for dividida, a sua parte em *minha parte*.

- **Fatura com total confirmado** (você informou o total do extrato): usa esse total.
- **Fatura já fechada:** usa o que foi lançado.
- **Fatura aberta:** a parte fixa (parcelas e recorrências lançadas) mais o maior valor entre o que já foi lançado e a **média da parte variável das últimas 3 faturas fechadas** do mesmo cartão. A estimativa nunca fica abaixo do que já foi lançado e não adivinha compras grandes ou de época (como as de fim de ano). Sem histórico, mostra só o lançado. Cartão com histórico e sem fatura lançada no mês também ganha uma fatura estimada.
- **Desatualizada:** se a fatura está aberta e a última compra lançada (ou o valor parcial informado) tem mais de 3 dias, o painel avisa e mostra *Atualizar fatura*, que abre a *Importação* já com o cartão escolhido. O sistema lembra o último cartão e o vencimento usados na importação.
- **Valor parcial da fatura aberta:** para cartões que só liberam a fatura depois do fechamento (ex.: Santander, Mercado Livre), em *Cartões e faturas → Faturas abertas — manter atualizadas* use *Informar valor parcial* com o total que o app do banco mostra hoje. A previsão usa o **maior** entre esse valor e as compras lançadas, e a fatura volta a ficar "desatualizada" depois de 3 dias. Quando a fatura fechar, importe-a e confirme o total: o parcial sai de cena sozinho. Atualizar o valor reaproveita o mesmo registro (não precisa lançar compra provisória). **Migração:** `008_invoice_partial.sql` (colunas novas em `invoices`); rode `npm run db:migrate` em produção **antes** de publicar.
- **Baixar conferência:** em *Cartões e faturas*, o botão *Baixar conferência* gera um JSON do mês (`GET /api/overview/report?month=AAAA-MM`) com resumo, alertas, previsão por fatura, faturas e pagamentos soltos, para guardar ou colar numa conversa de análise. Por padrão não leva descrições; marcando *incluir lançamentos* entram as compras de cada fatura, com CPF, e-mail, telefone, cartão e conta mascarados.
- **Importante:** não preencha o *total da fatura* enquanto ela estiver aberta. Esse campo torna o total definitivo e a previsão deixa de estimar. Reimportar o print ou PDF da fatura aberta só acrescenta as compras novas (as repetidas são ignoradas).
- API: `GET /api/overview/outlook?from=AAAA-MM&months=1..6` (padrão: mês atual e 3 meses no total). Sem migração nova.

### IA opcional (leitor de reserva)

Quando o leitor automático não entende um extrato, o botão **Tentar com IA** (na revisão da importação) pede ajuda ao Claude, da Anthropic. É **opcional, desligado por padrão** e só funciona se você ligar em *Configurações → IA (opcional)* e configurar a chave no servidor.

- **O que é enviado:** apenas o **texto** lido do extrato, nunca o arquivo. Antes, o servidor troca CPF/CNPJ, e-mails, telefones, números de cartão, agência/conta e sequências longas de dígitos por marcadores (`[CPF]`, `[TEL]`...). Valores, datas e **nomes de estabelecimentos continuam no texto**, e nomes de pessoas (ex.: PIX para “Fulano”) também, porque não dá para detectá-los com segurança. Se isso for um problema para um extrato específico, não use a IA nele.
- **A IA só propõe:** as linhas chegam **desmarcadas**, com a marca *IA: conferir*, e você revisa tudo antes de salvar. Nada é gravado pela IA.
- **Conferência de valores:** o servidor confere se cada valor devolvido existe no texto enviado (valor inexistente fica marcado) e **descarta a resposta inteira** se a maioria dos valores for inventada. Em faturas, também compara a soma com o total lido.
- **Extratos grandes:** o texto é dividido em trechos de ~35 linhas (no máximo 6), enviados **em paralelo**, porque a IA gera a resposta aos poucos e um extrato inteiro estourava o tempo. Cada trecho leva, só como contexto, a última data de grupo vista antes dele. Se um trecho falhar, nada é importado. Um extrato conta **1 uso** do limite mensal, mesmo com vários trechos.
- **Limites:** teto de chamadas por mês (`AI_MONTHLY_LIMIT`, padrão 60), texto máximo de ~60 mil caracteres e tempo máximo de 25 s por trecho. Defina também um **limite de gasto mensal** no console da Anthropic. Um extrato de ~100 linhas custa centavos com um modelo pequeno.
- **Como ligar (produção):** crie a chave no console da Anthropic (com limite de gasto), adicione `ANTHROPIC_API_KEY` em *Vercel → Settings → Environment Variables* (opcionalmente `ANTHROPIC_MODEL` e `AI_MONTHLY_LIMIT`) e faça redeploy. Nunca coloque a chave no repositório ou no front-end. Localmente, use o `.env`.
- **Testes e CI** nunca chamam a API real (a chamada é simulada). Não há migração de banco: o interruptor e o contador ficam na tabela `settings`.

#### Resumo do mês com IA

Com a IA ligada, a *Visão do mês* ganha o painel **Resumo do mês com IA** (`POST /api/overview/summary?month=AAAA-MM`, só ao clicar).

- **O que é enviado:** só **agregados já calculados no servidor**: custo total, já gasto/previsto, salário líquido, sobra ou falta, as 6 maiores categorias (nome e valor), orçamentos estourados ou quase no limite, comparação com a média dos meses anteriores, os maiores aumentos por categoria, e a **quantidade e o total** das assinaturas detectadas. **Nunca** descrições de lançamentos, datas, nomes de estabelecimentos, contas ou cartões. A tela mostra *O que foi enviado à IA* com a lista exata.
- **Números do servidor:** a IA só escreve o texto, usando os valores já formatados. Todo valor, percentual ou número citado no texto precisa existir na lista enviada; se a IA citar qualquer número que não esteja lá (ou uma data), o resumo é **descartado** e nada é mostrado.
- **Limites:** cada resumo conta 1 uso do mesmo limite mensal (`AI_MONTHLY_LIMIT`), inclusive quando a resposta é descartada. Nada é gravado no banco; o texto fica só na tela.
- **Sugestões** são só de organização (revisar categoria, assinatura ou limite), nunca de investimento ou crédito.

## Privacidade e dados

- **Local:** dados somente no PostgreSQL do seu computador (volume Docker `clear_balance_pgdata`), que só escuta em `127.0.0.1`. **Hospedado:** dados no **seu** projeto Supabase, acessíveis só depois do login e da checagem do seu e-mail na API; nenhum outro serviço recebe seus dados (o OCR roda no navegador), exceto se você ligar a IA opcional.
- **Não são armazenados:** senhas bancárias, tokens, CVV, número completo de cartão (apenas os 4 últimos dígitos, se informados) nem os arquivos importados — só os lançamentos aprovados na revisão.
- A API não registra corpo de requisições nem conteúdo de extratos/PDFs em logs (nível `warn`, erros sem detalhes do banco).
- **IA opcional:** desligada por padrão; se ligada, só o texto anonimizado do extrato (importação) ou totais por categoria (resumo do mês) vão à Anthropic, a seu pedido (veja *IA opcional*).
- **Regras aprendidas** guardam apenas nome de estabelecimento e classificação (veja *Aprendizado local*).
- **Apagar:** *Importação → Apagar importação*, *Configurações → Apagar tudo que foi importado* e *Apagar todos os dados* (exige digitar `APAGAR TUDO`).

### Backup local

```bash
npm run db:backup                              # cria backups/clear-balance-AAAAMMDD-HHMMSS.sql
npm run db:restore -- backups/arquivo.sql      # restaura (pede confirmação; substitui os dados atuais)
```

A pasta `backups/` está no `.gitignore` e contém dados financeiros reais: guarde-a em local seguro (ou criptografado).

## Comandos úteis

| Comando | O que faz |
| --- | --- |
| `npm run setup` | Primeira instalação completa |
| `npm run dev` | API + interface em modo desenvolvimento |
| `npm run db:up` / `db:down` | Liga/desliga o PostgreSQL (os dados permanecem no volume) |
| `npm run db:migrate` / `db:seed` | Aplica migrações / carrega dados iniciais (só uma vez). Com `MIGRATE_DATABASE_URL` definido, migra o banco remoto (Supabase) |
| `npm test` | Testes (regras financeiras, importador, parcelas, login/JWT, recorrências, API + PostgreSQL real em banco `clearbalance_test`) |
| `npm run typecheck` / `npm run build` | Verificação de tipos / build de produção |

## Estrutura

```
apps/api   API Fastify + PostgreSQL
  src/migrations    esquema SQL (valores em centavos)
  src/services      regras: overview (função pura), transações, faturas, recorrências
  src/auth.ts       validação do login (JWT do Supabase) e lista de e-mails autorizados
  src/importer      CSV, XLSX, PDF/OCR (texto), parcelas, classificação, impressão digital anti-duplicata
  src/routes        endpoints REST em /api
  test              unitários + integração
apps/web   interface React (Vite) — páginas em src/pages; src/ocr.ts (leitura de PDF/imagem), src/auth.tsx (login)
api/       função Node.js da Vercel (executa a API compilada)
vercel.json  rotas, cabeçalhos de segurança (CSP, HSTS…) e limites da função
scripts    backup/restauração
```

## Hospedar de graça (Vercel + Supabase)

Resumo: o **site** (Vite) e a **API** (função Node.js em `api/index.mjs`) ficam na Vercel; o **banco** e o **login** ficam no Supabase. Os planos gratuitos bastam para uso pessoal.

### 1. Supabase
1. Crie um projeto em [supabase.com](https://supabase.com) (escolha a região mais próxima; anote a senha do banco).
2. **Authentication → Providers → Email:** mantenha *Email* ligado e **desligue “Allow new users to sign up”** (cadastro público desativado — só quem você criar entra). Em *Password strength*, exija senha forte.
3. **Authentication → Users → Add user:** crie o **seu** usuário (e-mail e senha) e marque como confirmado.
4. **Project Settings → Database → Connection string:** copie a do **Transaction pooler** (porta 6543) para `DATABASE_URL` e a do **Session pooler** (porta 5432) para `MIGRATE_DATABASE_URL`. **Project Settings → API:** copie a *Project URL* e a chave *anon/publishable*.
5. No seu computador, aplique as tabelas **uma vez** (as migrações ligam RLS em todas as tabelas, sem nenhuma policy, para que a chave pública do navegador não leia nada):
   ```bash
   MIGRATE_DATABASE_URL='postgresql://postgres.<ref>:<senha>@aws-0-<regiao>.pooler.supabase.com:5432/postgres' npm run db:migrate
   DATABASE_URL='postgresql://postgres.<ref>:<senha>@aws-0-<regiao>.pooler.supabase.com:6543/postgres' npm run db:seed   # opcional: dados iniciais
   ```
   (Nunca grave essas URLs em arquivos do repositório; use o terminal ou um `.env.local` ignorado pelo git.)

### 2. Vercel
1. Suba o projeto para um repositório Git e **importe-o na Vercel** (Framework: *Other*; o `vercel.json` já define build, saída e rotas).
2. Em **Settings → Environment Variables**, cadastre (Production):

| Variável | Valor |
| --- | --- |
| `DATABASE_URL` | URL do *Transaction pooler* (porta 6543) |
| `SUPABASE_URL` | Project URL (`https://<ref>.supabase.co`) |
| `ALLOWED_EMAILS` | seu e-mail (vários: separados por vírgula) |
| `VITE_SUPABASE_URL` | a mesma Project URL |
| `VITE_SUPABASE_ANON_KEY` | chave anon/publishable (pública por natureza; protegida por RLS e pela API) |
| `REQUIRE_MFA` | `true` para exigir verificação em duas etapas (opcional; ative o 2FA primeiro) |
| `SUPABASE_JWT_SECRET` | só se o seu projeto for antigo (assinatura HS256); em projetos novos deixe vazio |
| `DATABASE_SSL_CA` | opcional: certificado CA do Supabase (PEM) para validar o TLS do banco |

   **Não** defina `AUTH_DISABLED` (a API recusa subir em produção com ele) e **não** use a *service role key* em lugar nenhum.
3. Faça o deploy. Abra o endereço da Vercel, entre com o usuário criado e, em *Configurações → Conta e segurança*, ative a **verificação em duas etapas**.

### Como a segurança funciona
- Toda rota `/api` (exceto `/api/health`) exige um token do Supabase **válido** (assinatura, emissor, expiração) **e** e-mail em `ALLOWED_EMAILS`; com `REQUIRE_MFA`, exige também o segundo fator.
- RLS ligado e sem policies: a Data API do Supabase (chave anon) não acessa nenhuma tabela; só a nossa API, com a connection string do servidor.
- Cabeçalhos: CSP restritiva, HSTS, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`; respostas da API com `Cache-Control: no-store`; limite de requisições por IP.
- Sem recuperação de senha pelo app: se esquecer, redefina o usuário no painel do Supabase.
- Limites do plano gratuito: tempo máximo por função (configurado em 30 s), projeto Supabase pausa após inatividade prolongada (basta reativar no painel) e a primeira requisição após um tempo parado é mais lenta (partida a frio).

## O que ainda depende de integração bancária

Hoje tudo é **manual ou por arquivo**. Para automatizar mais seria necessário (por exemplo, via Open Finance/agregador autorizado):

- **Saldos reais das contas** e do limite do cheque especial (hoje você informa e atualiza).
- **Lançamentos em tempo real** de contas e cartões, sem exportar CSV/PDF.
- **Faturas oficiais**: total, fechamento, vencimento e pagamento exatos (hoje o total é estimado até você confirmar).
- **Confirmação automática de pagamentos** e das datas de crédito de salários.
- **Valores reais de impostos/descontos** do holerite (hoje estimados).
- **Reembolsos**: identificar PIX recebidos de outras pessoas e ligá-los às despesas compartilhadas.

Integrações exigem autorização do banco e credenciais; este projeto deliberadamente **não** guarda senhas nem tokens bancários.

## Limites conhecidos

- **Uma pessoa por instalação:** o login libera só os e-mails de `ALLOWED_EMAILS` e todos veem os mesmos dados (não há separação por usuário). Uma única moeda (BRL).
- **OCR pode errar** dígitos, datas e valores (principalmente em prints pequenos, borrados ou com colunas apertadas). Por isso a revisão é obrigatória e nada de OCR entra sem você marcar. A primeira leitura baixa ~4 MB de motor de OCR do próprio site e leva alguns segundos por imagem.
- **Parcelas projetadas são estimativas** (mesmo valor da parcela anterior, na fatura seguinte); a última parcela costuma ter centavos diferentes e juros de parcelamento não são previstos. Compras diferentes na mesma loja com a mesma quantidade de parcelas (ex.: duas “Parcela 2 de 12”) são separadas pelo valor: se a parcela já lançada tem valor bem diferente (mais de R$ 1,00 ou 2%), a nova linha vira outra compra, com suas próprias parcelas futuras. Se o valor mudar pouco, o sistema entende que é a mesma compra. Se a linha já tinha sido importada como compra comum (sem parcelamento), a importação oferece *Vincular*: o lançamento vira a parcela e as restantes são previstas, sem duplicar.
- Pagamento parcial de fatura/rotativo: registre como pagamento e confira o total da fatura manualmente.
- Na Vercel, a API é uma função serverless: tempo máximo por requisição e partida a frio no plano gratuito.
