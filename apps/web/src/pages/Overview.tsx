import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, qs, type FlowItem, type Overview } from '../api';
import { Badge, Empty, ErrorBox, Loading, Panel } from '../components';
import { brl, dateBR, monthLabel, monthShort } from '../format';
import { ChecksPanel } from '../Checks';
import { ReserveCard, useReserve } from '../Reserve';
import { WithdrawalCard } from '../Plan';
import { TrendPanel } from '../Trend';
import { sentence, simulate } from '../reserveCalc';
import { Light, Section } from '../ui';
import { ComparePanel, OutlookPanel, SubscriptionsPanel, SummaryPanel } from '../Insights';
import { MarkPaid } from '../MarkPaid';

function FlowRow({ item, onPay, month }: { item: FlowItem; onPay: (i: FlowItem) => void; month: string }) {
  return (
    <li className="row">
      <div className="row-main">
        <strong>{item.label}</strong>
        <div className="row-sub">
          {item.date ? dateBR(item.date) : <Badge tone="warn">sem data</Badge>}
          {item.kind === 'fatura' && <Badge tone="info">fatura</Badge>}
          {item.kind === 'cheque_especial' && <Badge tone="info">cheque especial</Badge>}
          {item.estimated && <Badge tone="warn" title="Valor ainda não confirmado">estimado</Badge>}
          {item.status === 'pending' && !item.date_confirmed && item.date && <Badge tone="warn">data a confirmar</Badge>}
          {item.overdue && <Badge tone="bad">vencido</Badge>}
        </div>
      </div>
      <div className="row-amount">
        <strong className={item.estimated ? 'estimated' : ''}>{item.estimated ? '≈ ' : ''}{brl(item.amount_cents)}</strong>
        {item.status === 'pending' && item.tx_id && <button className="btn small" onClick={() => onPay(item)}>Marcar pago</button>}
        {item.status === 'pending' && item.invoice_id && !item.tx_id && <Link className="btn small" to={`/cartoes?mes=${month}`}>Pagar</Link>}
        {item.status === 'paid' && <Badge tone="good">pago</Badge>}
      </div>
    </li>
  );
}

/** Dinheiro que sai e quanto precisa vir da reserva. Visão de caixa: as faturas entram pelo valor delas. */
function CashSummary({ s, month }: { s: Overview['cash_summary']; month: string }) {
  const short = s.shortfall_cents;
  const withReimb = s.shortfall_with_reimbursements_cents;
  return (
    <Panel title={`Dinheiro de ${monthLabel(month)}: quanto sai e quanto tirar da reserva`}>
      <ul className="kv">
        <li>
          <span>Contas fixas e da conta ({s.accounts.count})<br /><small className="muted">já pago {brl(s.accounts.paid_cents)} · falta pagar {brl(s.accounts.pending_cents)}</small></span>
          <strong>{brl(s.accounts.total_cents)}</strong>
        </li>
        <li>
          <span>Faturas dos cartões que vencem no mês ({s.cards.count})<br /><small className="muted">já pago {brl(s.cards.paid_cents)} · falta pagar {brl(s.cards.pending_cents)}</small></span>
          <strong>{brl(s.cards.total_cents)}</strong>
        </li>
        {s.cards.items.map((c, i) => (
          <li key={i} className="muted small">
            <span>↳ {c.label}{c.date ? ` · ${dateBR(c.date)}` : ''}{c.status === 'paid' ? ' · paga' : ''}{c.estimated ? ' · estimada' : ''}</span>
            <span>{c.estimated ? '≈ ' : ''}{brl(c.amount_cents)}</span>
          </li>
        ))}
        <li className="total-row"><span><strong>Total que sai da conta</strong></span><strong>{brl(s.outflows_cents)}</strong></li>
        <li>
          <span>Entra: salário líquido{s.inflows_estimated ? ' (estimado)' : ''}</span>
          <strong>− {brl(s.inflows_cents)}</strong>
        </li>
        <li className="total-row">
          <span><strong>{short > 0 ? 'Falta cobrir com a reserva' : 'Sobra no mês'}</strong></span>
          <strong className={short > 0 ? 'neg' : ''}>{brl(short > 0 ? short : s.result_cents)}</strong>
        </li>
      </ul>
      {short > 0 && s.reimbursements_pending_cents > 0 && (
        <p className="muted small">
          Se os reembolsos pendentes deste mês chegarem ({brl(s.reimbursements_pending_cents)}), a retirada cai para <strong>{brl(withReimb)}</strong>.
        </p>
      )}
      <p className="muted small">
        A conta considera só o que entra e sai neste mês; não conta saldo que já estava na conta antes. Se a conta está no cheque especial,
        o que já saiu a mais está incluído acima. Juros do cheque especial até você repor o dinheiro ficam por fora.
        Isto é diferente do <em>custo do mês</em> abaixo: o custo conta as compras do cartão na data da compra, e aqui contam as faturas que você paga agora.
      </p>
    </Panel>
  );
}

function CostBreakdown({ spending }: { spending: Overview['spending'] }) {
  const { breakdown, excluded } = spending;
  if (breakdown.length === 0 && excluded.length === 0) return null;
  const sum = breakdown.reduce((a, b) => a + b.total_cents, 0);
  // Dois grandes grupos para ler de relance: contas (fixas e da conta) e cartões (compras e parcelas).
  const groupSum = (keys: string[]) => breakdown.filter((b) => keys.includes(b.key)).reduce((a, b) => a + b.total_cents, 0);
  const accountsCost = groupSum(['recurring', 'account']);
  const cardsCost = groupSum(['card', 'installment']);
  return (
    <Panel title="Como chegamos no custo do mês">
      <details className="cost-details" open={spending.total_mine_cents > 0}>
        <summary className="muted small">
          Custo = tudo o que você gastou no mês (compras do cartão contam na data da compra). Clique para ver a conta.
        </summary>
        {breakdown.length === 0 ? <Empty>Sem despesas neste mês.</Empty> : (
          <ul className="rows">
            {breakdown.map((b) => (
              <li className="row" key={b.key}>
                <div className="row-main">
                  <strong>{b.label}</strong>
                  <div className="row-sub">
                    {b.count} {b.count === 1 ? 'lançamento' : 'lançamentos'} · já gasto {brl(b.paid_cents)} · previsto {brl(b.planned_cents)}
                    {b.projected_count > 0 && <Badge tone="warn" title="Parcelas futuras previstas a partir de compras parceladas">{b.projected_count} prevista{b.projected_count > 1 ? 's' : ''}</Badge>}
                  </div>
                  <div className="muted small">{b.hint}</div>
                </div>
                <div className="row-amount"><strong>{brl(b.total_cents)}</strong></div>
              </li>
            ))}
            <li className="row total-row">
              <div className="row-main">
                <strong>Custo total do mês</strong>
                <div className="row-sub">contas {brl(accountsCost)} + cartões (compras e parcelas) {brl(cardsCost)}</div>
              </div>
              <div className="row-amount"><strong>{brl(sum)}</strong></div>
            </li>
          </ul>
        )}
        {excluded.length > 0 && (
          <>
            <h4 className="subhead">Não entra no custo (para não contar duas vezes)</h4>
            <ul className="rows">
              {excluded.map((e) => (
                <li className="row" key={e.code}>
                  <div className="row-main">
                    <strong>{e.label}</strong>
                    <div className="row-sub">{e.count} {e.count === 1 ? 'item' : 'itens'}</div>
                    <div className="muted small">{e.reason}</div>
                  </div>
                  <div className="row-amount"><span className="muted">{brl(e.amount_cents)}</span></div>
                </li>
              ))}
            </ul>
          </>
        )}
      </details>
    </Panel>
  );
}

/** A resposta do mês em linguagem simples: quanto sai, quanto entra, quanto falta e se a reserva aguenta. */
function Headline({ o, isCurrent }: { o: Overview; isCurrent: boolean }) {
  const reserve = useReserve();
  const c = o.cash_summary;
  const short = c.shortfall_cents;
  const empty = c.outflows_cents === 0 && c.inflows_cents === 0;
  const r = reserve.data;
  const rs = r?.has_balance && isCurrent ? sentence(simulate(r), r.floor_cents) : null;
  const level = short > 0 ? (rs?.tone === 'bad' ? 'bad' : 'warn') : 'ok';
  return (
    <section className={`card headline ${level}`}>
      <Light level={level} />
      <div>
        {empty ? (
          <p className="headline-text">Ainda não há movimentação neste mês.</p>
        ) : (
          <p className="headline-text">
            Neste mês saem <strong>{brl(c.outflows_cents)}</strong> da sua conta e entram <strong>{brl(c.inflows_cents)}</strong>.{' '}
            {short > 0 ? <>Faltam <strong className="neg">{brl(short)}</strong>, que precisam vir da reserva.</> : <>Sobram <strong>{brl(c.result_cents)}</strong>.</>}
          </p>
        )}
        {rs && <p className="muted headline-sub">{rs.text}</p>}
      </div>
    </section>
  );
}

/** Os três números que importam, cada um com a sua pergunta. */
function BigThree({ o }: { o: Overview }) {
  const c = o.cash_summary;
  const short = c.shortfall_cents;
  const estimated = o.income.items.some((i) => i.estimated);
  return (
    <div className="kpis">
      <div className="kpi">
        <span className="kpi-label">Quanto gastei no mês</span>
        <strong className="kpi-value">{brl(o.spending.total_mine_cents)}</strong>
        <span className="kpi-sub">Tudo o que você consumiu: compras do cartão, contas e parcelas (só a sua parte).</span>
      </div>
      <div className="kpi">
        <span className="kpi-label">Quanto sai da conta</span>
        <strong className="kpi-value">{brl(c.outflows_cents)}</strong>
        <span className="kpi-sub">Contas fixas {brl(c.accounts.total_cents)} + faturas dos cartões que vencem {brl(c.cards.total_cents)}.</span>
      </div>
      <div className={`kpi ${short > 0 ? 'negative' : 'positive'}`}>
        <span className="kpi-label">{short > 0 ? 'Quanto falta cobrir' : 'Quanto sobra'}</span>
        <strong className="kpi-value">{brl(short > 0 ? short : c.result_cents)}</strong>
        <span className="kpi-sub">
          O que sai da conta menos o salário que entra ({brl(c.inflows_cents)}{estimated ? ', estimado' : ''}).
          {short > 0 && c.reimbursements_pending_cents > 0 && ` Se os reembolsos (${brl(c.reimbursements_pending_cents)}) chegarem: ${brl(c.shortfall_with_reimbursements_cents)}.`}
        </span>
      </div>
    </div>
  );
}

/** Por que "gastei" e "sai da conta" são números diferentes: a dúvida mais comum, respondida no lugar. */
function WhyDifferent() {
  return (
    <details className="why">
      <summary className="small">Por que “gastei” e “sai da conta” são números diferentes?</summary>
      <p className="muted small">
        Uma compra no cartão conta como <strong>gasto</strong> no dia em que você a faz, mas só <strong>sai da conta</strong> quando a fatura vence, às vezes no mês seguinte.
        Por isso o gasto do mês mostra o que você consumiu, e o “sai da conta” mostra o dinheiro que precisa estar disponível. As parcelas e os pagamentos entre as suas contas não contam duas vezes.
      </p>
    </details>
  );
}

/** Entra × sai em barras: dá para ver na hora se o mês fecha ou não. */
function FlowBars({ o }: { o: Overview }) {
  const c = o.cash_summary;
  const max = Math.max(c.outflows_cents, c.inflows_cents, 1);
  const pct = (v: number) => `${(Math.max(0, v) / max) * 100}%`;
  const paid = c.accounts.paid_cents + c.cards.paid_cents;
  const pend = c.accounts.pending_cents + c.cards.pending_cents;
  return (
    <Panel title="Entra × sai neste mês">
      <div className="flow">
        <div className="flow-row">
          <span className="flow-label">Entra</span>
          <div className="flow-track"><div className="flow-bar in" style={{ width: pct(c.inflows_cents) }} /></div>
          <strong className="flow-val">{brl(c.inflows_cents)}</strong>
        </div>
        <div className="flow-row">
          <span className="flow-label">Sai</span>
          <div className="flow-track">
            <div className="flow-bar acc" style={{ width: pct(c.accounts.total_cents) }} title="Contas fixas" />
            <div className="flow-bar inv" style={{ width: pct(c.cards.total_cents) }} title="Faturas dos cartões" />
          </div>
          <strong className="flow-val">{brl(c.outflows_cents)}</strong>
        </div>
      </div>
      <div className="legend small muted">
        <span><i className="dot acc" /> contas fixas {brl(c.accounts.total_cents)}</span>
        <span><i className="dot inv" /> faturas dos cartões {brl(c.cards.total_cents)}</span>
        <span>já saiu {brl(paid)} · falta sair {brl(pend)}</span>
      </div>
    </Panel>
  );
}

/** Linha única com o que merece olhar, em vez de um painel inteiro. */
function AttentionLine({ o, month }: { o: Overview; month: string }) {
  if (o.attention.length === 0) return null;
  return (
    <div className="alert warn attention-line">
      <strong>Para olhar:</strong>{' '}
      {o.attention.map((a, i) => (
        <span key={a.code}>
          {i > 0 && ' · '}
          {a.count} {a.text}
          {a.code === 'review' && <> (<Link to={`/lancamentos?mes=${month}&revisar=1`}>ver</Link>)</>}
          {a.code === 'no_balance' && <> (<Link to="/configuracoes">informar saldo</Link>)</>}
          {a.code === 'yearly' && <> (<Link to="/configuracoes">definir mês: {o.yearly_without_month.join(', ')}</Link>)</>}
          {a.code === 'unlinked_payment' && <> (<Link to={`/cartoes?mes=${month}`}>vincular</Link>)</>}
        </span>
      ))}
    </div>
  );
}

type PayTarget = { id: number; label: string; amount: number; income?: boolean };

function IncomePanel({ o, onPay }: { o: Overview; onPay: (p: PayTarget) => void }) {
  return (
    <Panel title="Salários e receitas">
      {o.income.items.length === 0 ? <Empty>Nenhuma receita prevista neste mês.</Empty> : (
        <ul className="rows">
          {o.income.items.map((i) => (
            <li className="row" key={i.id}>
              <div className="row-main">
                <strong>{i.description}</strong>
                <div className="row-sub">
                  {i.date ? dateBR(i.date) : <Badge tone="warn">sem data</Badge>}
                  {!i.date_confirmed && <Badge tone="warn">data a confirmar</Badge>}
                  {i.estimated && <Badge tone="warn">líquido estimado</Badge>}
                </div>
                {i.gross_cents !== null && <div className="row-sub muted">Bruto {brl(i.gross_cents)} − impostos/descontos {brl(i.deductions_cents)}</div>}
              </div>
              <div className="row-amount">
                <strong className={i.estimated ? 'estimated' : ''}>{i.estimated ? '≈ ' : ''}{brl(i.net_cents)}</strong>
                {i.status === 'scheduled'
                  ? <button className="btn small" onClick={() => onPay({ id: i.id, label: i.description, amount: i.net_cents, income: true })}>Marcar recebido</button>
                  : <Badge tone="good">recebido</Badge>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function CategoriesPanel({ o }: { o: Overview }) {
  const maxCat = Math.max(1, ...o.spending.by_category.map((c) => c.used_cents));
  const b = o.spending.budget_summary;
  return (
    <Panel title="Gasto por categoria (minha parte)" action={b.count > 0 ? <span className="muted small">{b.over_count > 0 ? `${b.over_count} estourada${b.over_count > 1 ? 's' : ''}` : b.near_count > 0 ? `${b.near_count} perto do limite` : 'dentro do orçamento'}</span> : undefined}>
      {o.spending.by_category.length === 0 ? <Empty>Sem despesas neste mês.</Empty> : (
        <ul className="bars">
          {o.spending.by_category.map((c) => (
            <li key={c.name}>
              <div className="bar-head">
                <span>{c.name}{c.status === 'over' && <> <Badge tone="bad">estourou</Badge></>}{c.status === 'near' && <> <Badge tone="warn">quase no limite</Badge></>}</span>
                <strong>{brl(c.used_cents)}{c.budget_cents !== null && <span className="muted"> de {brl(c.budget_cents)}</span>}</strong>
              </div>
              {c.budget_cents !== null ? (
                <div className="bar" role="progressbar" aria-label={`Orçamento de ${c.name}`} aria-valuemin={0} aria-valuemax={c.budget_cents} aria-valuenow={Math.min(c.used_cents, c.budget_cents)}>
                  <div className={`bar-budget ${c.status ?? ''}`} style={{ width: `${Math.min(100, (c.used_cents / c.budget_cents) * 100)}%` }} />
                </div>
              ) : (
                <div className="bar"><div className="bar-real" style={{ width: `${(c.realized_cents / maxCat) * 100}%` }} /><div className="bar-plan" style={{ width: `${(c.planned_cents / maxCat) * 100}%` }} /></div>
              )}
              {c.budget_cents !== null && c.remaining_cents !== null && (
                <div className={`small ${c.remaining_cents < 0 ? 'neg' : 'muted'}`}>{c.remaining_cents < 0 ? `passou ${brl(-c.remaining_cents)} do limite` : `restam ${brl(c.remaining_cents)}`}</div>
              )}
              {c.planned_cents > 0 && <div className="muted small">realizado {brl(c.realized_cents)} · previsto {brl(c.planned_cents)}</div>}
            </li>
          ))}
        </ul>
      )}
      <p className="muted small">Realizado: {brl(o.spending.realized_mine_cents)} · ainda previsto: {brl(o.spending.planned_mine_cents)}{o.spending.planned_estimated_count > 0 && ` (${o.spending.planned_estimated_count} estimado${o.spending.planned_estimated_count > 1 ? 's' : ''})`}</p>
    </Panel>
  );
}

function ReimbursementsPanels({ o }: { o: Overview }) {
  return (
    <>
      <Panel title="Reembolsos a receber">
        {o.reimbursements.items.length === 0 ? <Empty>Nada pendente de reembolso.</Empty> : (<>
          <ul className="rows">
            {o.reimbursements.items.map((r) => (
              <li className="row" key={r.id}>
                <div className="row-main"><strong>{r.description}</strong><div className="row-sub">{r.shared_with ?? 'quem reembolsa não informado'} · gasto de {r.month_ref.split('-').reverse().join('/')}</div></div>
                <div className="row-amount"><strong>{brl(r.pending_cents)}</strong></div>
              </li>
            ))}
          </ul>
          <p className="muted small">Total a receber: {brl(o.reimbursements.pending_all_cents)}. Reembolsos não são receita e não alteram o seu gasto.</p>
        </>)}
      </Panel>
      {(o.overdraft.debt_cents > 0 || o.overdraft.costs_in_month_cents > 0 || o.overdraft.amortized_in_month_cents > 0) && (
        <Panel title="Cheque especial">
          <ul className="kv">
            <li><span>Saldo devedor (pelo saldo informado)</span><strong className="neg">{brl(o.overdraft.debt_cents)}</strong></li>
            <li><span>Juros e tarifas no mês (despesa)</span><strong>{brl(o.overdraft.costs_in_month_cents)}</strong></li>
            <li><span>Pago para reduzir a dívida (não é despesa)</span><strong>{brl(o.overdraft.amortized_in_month_cents)}</strong></li>
          </ul>
        </Panel>
      )}
    </>
  );
}

export default function OverviewPage({ month }: { month: string }) {
  const q = useQuery({ queryKey: ['overview', month], queryFn: () => api.get<Overview>(`/overview${qs({ month })}`) });
  const [paying, setPaying] = useState<PayTarget | null>(null);
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBox error={q.error ?? new Error('Sem dados')} />;
  const o = q.data;
  const f = o.forecast;
  const pending = o.cash.items.filter((i) => i.status === 'pending');
  const paid = o.cash.items.filter((i) => i.status === 'paid');
  const pay = (x: FlowItem) => x.tx_id && setPaying({ id: x.tx_id, label: x.label, amount: x.amount_cents });
  const upcoming = o.upcoming.slice(0, 5);
  const c = o.cash_summary;

  return (
    <div className="stack">
      <h1>Visão de {monthLabel(month)}</h1>

      {(f.has_estimates || f.has_unconfirmed_dates) && (
        <div className="alert warn">
          Alguns valores deste mês são <b>estimados</b> ou têm <b>data a confirmar</b>. Eles aparecem com a marca <Badge tone="warn">estimado</Badge> ou <Badge tone="warn">data a confirmar</Badge>.
        </div>
      )}

      <Headline o={o} isCurrent={f.is_current_month} />
      <BigThree o={o} />
      <WhyDifferent />

      <WithdrawalCard month={month} />

      <div className="grid2">
        <FlowBars o={o} />
        <ReserveCard />
      </div>

      <Panel title="O que vence agora" action={o.upcoming.length > upcoming.length ? <span className="muted small">mais {o.upcoming.length - upcoming.length} em “Contas e faturas”</span> : undefined}>
        {upcoming.length === 0 ? <Empty>Nada pendente neste mês. 🎉</Empty> : (
          <ul className="rows">{upcoming.map((i) => <FlowRow month={month} key={i.key} item={i} onPay={pay} />)}</ul>
        )}
      </Panel>

      <AttentionLine o={o} month={month} />

      <h2 className="section-head">Detalhes</h2>
      <div className="sections">
        <Section title="Contas e faturas do mês" summary={`${pending.length} a pagar · ${paid.length} pagas`}>
          <CashSummary s={c} month={month} />
          <Panel title="Pagamentos do mês" action={<span className="muted small">pagas {brl(o.cash.paid_cents)} · pendentes {brl(o.cash.pending_cents)}</span>}>
            {o.cash.items.length === 0 ? <Empty>Sem saídas neste mês.</Empty> : (<>
              {pending.length > 0 && <><h4>Pendentes</h4><ul className="rows">{pending.map((i) => <FlowRow month={month} key={i.key} item={i} onPay={pay} />)}</ul></>}
              {paid.length > 0 && <><h4>Pagas</h4><ul className="rows">{paid.map((i) => <FlowRow month={month} key={i.key} item={i} onPay={() => undefined} />)}</ul></>}
            </>)}
            <p className="muted small">Compras no cartão não aparecem aqui: o que sai da conta é o pagamento da fatura.</p>
          </Panel>
        </Section>

        <Section title="Como chegamos no gasto do mês" summary={brl(o.spending.total_mine_cents)}>
          <CostBreakdown spending={o.spending} />
        </Section>

        <Section title="Gasto por categoria" summary={`${o.spending.by_category.length} ${o.spending.by_category.length === 1 ? 'categoria' : 'categorias'}`}>
          <CategoriesPanel o={o} />
        </Section>

        <Section title="Compras parceladas" summary={`${o.installments.in_month_count} neste mês · ${brl(o.installments.in_month_cents)}`}>
          <Panel title="Parcelas" action={<Link to="/parcelas" className="small">Ver todas as parcelas</Link>}>
            <ul className="kv">
              <li><span>Parcelas deste mês ({o.installments.in_month_count}), minha parte</span><strong>{brl(o.installments.in_month_cents)}</strong></li>
              <li><span>Ainda a cair nos meses seguintes ({o.installments.remaining_count} parcela{o.installments.remaining_count === 1 ? '' : 's'}{o.installments.last_month ? `, até ${monthShort(o.installments.last_month)}` : ''})</span><strong>{brl(o.installments.remaining_cents)}</strong></li>
            </ul>
            <p className="muted small">Parcelas futuras são estimativas (mesmo valor da anterior) até aparecerem na fatura.</p>
          </Panel>
        </Section>

        <Section title="Salário e receitas" summary={brl(o.income.net_cents)}>
          <IncomePanel o={o} onPay={setPaying} />
        </Section>

        <Section title="Reembolsos e cheque especial" summary={`${brl(o.reimbursements.pending_all_cents)} a receber`}>
          <ReimbursementsPanels o={o} />
        </Section>

        <Section title="Entra × sai mês a mês" summary="renda contra o que sai da conta">
          <TrendPanel />
        </Section>

        <Section title="Quanto vou pagar nos próximos meses" summary="previsão de saídas">
          <OutlookPanel />
        </Section>

        <Section title="Conferir os números" summary="checagens automáticas">
          <ChecksPanel month={month} />
        </Section>

        <Section title="Análises" summary="resumo, comparação e assinaturas">
          <SummaryPanel key={month} month={month} />
          <ComparePanel month={month} />
          <SubscriptionsPanel month={month} />
        </Section>
      </div>

      {paying && <MarkPaid txId={paying.id} label={paying.label} amount={paying.amount} income={paying.income} onClose={() => setPaying(null)} />}
    </div>
  );
}
