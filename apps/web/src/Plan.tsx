import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, qs, type ClosingCard, type Reminder, type WithdrawalPlanResponse } from './api';
import { Badge, ErrorBox, Loading, Panel } from './components';
import { brl, dateBR, monthLabel } from './format';

export function useWithdrawalPlan(month: string) {
  return useQuery({ queryKey: ['plan', month], queryFn: () => api.get<WithdrawalPlanResponse>(`/overview/withdrawal-plan${qs({ month })}`) });
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Lembretes de fatura: o sistema não manda mensagem, então o aviso fica aqui, sempre que você abrir a Visão do mês. */
export function ClosingReminders({ reminders }: { reminders: Reminder[] }) {
  if (reminders.length === 0) return null;
  return (
    <div className="stack tight">
      {reminders.map((r) => (
        <div key={`${r.invoice_id}-${r.card_name}`} className={`alert ${r.kind === 'send_now' ? 'warn' : 'info'}`}>
          {r.kind === 'send_now' ? (
            <>
              <strong>Envie a fatura do {r.card_name}.</strong> Ela fechou {r.days_since_closing === 1 ? 'ontem' : `há ${r.days_since_closing} dias`} ({dateBR(r.closing_date)}) e o total ainda não foi confirmado.{' '}
              <Link to="/importar">Importar fatura</Link>
            </>
          ) : (
            <>
              <strong>A fatura do {r.card_name} fecha {r.days_to_closing === 0 ? 'hoje' : r.days_to_closing === 1 ? 'amanhã' : `em ${r.days_to_closing} dias`}</strong> ({dateBR(r.closing_date)}).
              Depois que fechar, envie o PDF para confirmar o valor.
            </>
          )}
        </div>
      ))}
    </div>
  );
}

function CardStatus({ c }: { c: ClosingCard }) {
  if (c.state === 'confirmed') return <Badge tone="good">total confirmado</Badge>;
  if (c.state === 'closed_unconfirmed') return <Badge tone="warn" title="Fechou, mas o total da fatura ainda não foi informado">fechou em {c.closing_date ? dateBR(c.closing_date) : '—'}: envie a fatura</Badge>;
  if (c.days_to_closing === null) return <Badge tone="neutral">sem data de fechamento</Badge>;
  return <Badge tone="info">fecha {c.days_to_closing === 0 ? 'hoje' : c.days_to_closing === 1 ? 'amanhã' : `em ${c.days_to_closing} dias`} ({c.closing_date ? dateBR(c.closing_date) : ''})</Badge>;
}

const OPTIONS: { pct: number; title: string; hint: string }[] = [
  { pct: 0, title: 'Sem gastar mais no cartão', hint: 'só o que já está lançado' },
  { pct: 50, title: 'Só o essencial', hint: 'metade do ritmo de sempre' },
  { pct: 100, title: 'No ritmo de sempre', hint: 'o que a previsão espera' },
];

/**
 * Quanto tirar da reserva: o que já é certo + o que ainda depende do gasto no cartão até a fatura fechar.
 * "Só o essencial" é uma suposição (metade do ritmo de sempre); o valor por dia é o teto para não passar do que escolheu.
 */
export function WithdrawalCard({ month }: { month: string }) {
  const q = useWithdrawalPlan(month);
  const [pct, setPct] = useState(50);
  if (q.isLoading) return <Panel title="Quanto tirar da reserva"><Loading /></Panel>;
  if (q.error || !q.data) return <Panel title="Quanto tirar da reserva"><ErrorBox error={q.error ?? new Error('Sem dados')} /></Panel>;
  const p = q.data;
  const title = `Quanto tirar da reserva em ${monthLabel(month)}`;
  if (!p.has_plan) return null;

  const chosen = p.scenarios.find((s) => s.pct === pct) ?? p.scenarios[0];
  const noExtra = p.extra_normal_cents === 0;
  const anything = p.certain_cents > 0 || p.extra_normal_cents > 0;

  return (
    <Panel title={title}>
      <ClosingReminders reminders={p.reminders} />
      {!anything ? (
        <p>
          {p.surplus_cents > 0
            ? <>Este mês <strong>sobra {brl(p.surplus_cents)}</strong> e não é preciso tirar nada da reserva.</>
            : <>Nada a tirar da reserva neste mês com o que está lançado.</>}
        </p>
      ) : (
        <>
          <div className="plan-options" role="radiogroup" aria-label="Quanto você vai gastar no cartão até o fechamento">
            {OPTIONS.map((o) => {
              const s = p.scenarios.find((x) => x.pct === o.pct);
              if (!s) return null;
              const hidden = noExtra && o.pct !== 0; // sem fatura aberta, os três cenários são iguais
              if (hidden) return null;
              return (
                <button key={o.pct} role="radio" aria-checked={pct === o.pct} className={`plan-option ${pct === o.pct ? 'active' : ''}`} onClick={() => setPct(o.pct)}>
                  <span className="plan-option-title">{o.title}</span>
                  <strong className="plan-option-value">{brl(s.need_cents)}</strong>
                  <span className="plan-option-hint">{o.hint}</span>
                </button>
              );
            })}
          </div>

          <div className="plan-result">
            <span className="kpi-label">Tire da reserva</span>
            <strong className="hero-big">{brl(chosen.need_cents)}</strong>
            <span className="kpi-sub">
              {brl(p.certain_cents)} já são certos (contas do mês + faturas como estão hoje)
              {chosen.extra_cents > 0 && <> e mais {brl(chosen.extra_cents)} do que ainda deve entrar no cartão</>}.
            </span>
          </div>

          {!noExtra && p.last_closing_date && (
            <p className={`alert ${pct === 100 ? 'info' : 'good'} plan-daily`}>
              {pct === 0
                ? <>Para ficar nesse valor, <strong>não passe mais nada no cartão</strong> até {dateBR(p.last_closing_date)}. No ritmo de sempre você gastaria cerca de <strong>{brl(p.scenarios.find((s) => s.pct === 100)?.per_day_cents ?? 0)} por dia</strong>.</>
                : <>Para ficar nesse valor, gaste <strong>no máximo {brl(chosen.per_day_cents)} por dia</strong> no cartão até {dateBR(p.last_closing_date)} ({plural(p.spend_days, 'dia', 'dias')}). No ritmo de sempre seriam {brl(p.scenarios.find((s) => s.pct === 100)?.per_day_cents ?? 0)} por dia.</>}
            </p>
          )}
        </>
      )}

      {p.cards.length > 0 && (
        <>
          <h4 className="subhead">Faturas deste mês</h4>
          <ul className="rows">
            {p.cards.map((c) => (
              <li className="row" key={`${c.card_id}-${c.due_date}`}>
                <div className="row-main">
                  <strong>{c.card_name}</strong>
                  <div className="row-sub"><CardStatus c={c} /><span>vence {dateBR(c.due_date)}</span></div>
                </div>
                <div className="row-amount">
                  <strong>{brl(c.committed_cents)}</strong>
                  {c.state === 'open' && c.estimated_cents > c.committed_cents && <small className="muted">≈ {brl(c.estimated_cents)} ao fechar</small>}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {anything && <p className="small"><Link to={`/buraco?mes=${month}`}>Ver onde está o buraco do mês →</Link></p>}
      <p className="muted small">
        “Só o essencial” é uma suposição: metade do que você costuma gastar no cartão até o fechamento. O valor exato aparece quando as faturas fecharem
        e você enviar cada uma em <Link to="/importar">Importar</Link>. Compras depois do fechamento entram na fatura do mês seguinte; Pix e débito saem da conta na hora.
      </p>
    </Panel>
  );
}
