import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, qs, type HoleResponse } from '../api';
import { Empty, ErrorBox, Loading, MoneyField, Panel } from '../components';
import { brl, monthLabel } from '../format';
import { Light } from '../ui';

interface Step { key: string; label: string; hint?: string; cents: number; kind: 'in' | 'out' | 'left'; remaining?: number }

/** Os degraus do mês, do salário até o que sobra ou falta. Cada barra é a fatia do salário que o degrau toma. */
function buildSteps(h: HoleResponse): Step[] {
  const steps: Step[] = [{ key: 'income', label: h.income_estimated ? 'Salário que entra (estimado)' : 'Salário que entra', cents: h.income_cents, kind: 'in', remaining: h.income_cents }];
  let left = h.income_cents;
  const out = (key: string, label: string, cents: number, hint?: string) => {
    if (cents <= 0) return;
    left -= cents;
    steps.push({ key, label, hint, cents, kind: 'out', remaining: left });
  };
  out('accounts', 'Contas fixas', h.accounts_cents, 'aluguel, carro, escola, plano, condomínio, luz, internet…');
  out('paid', 'Faturas que já foram pagas', h.cards_paid_cents, 'cartões que venceram neste mês');
  out('inst', 'Parcelas nos cartões', h.card_installments_cents, 'compras antigas que continuam caindo todo mês');
  steps.push({ key: 'room', label: 'Sobra para viver o mês', hint: 'mercado, restaurante, gasolina, 99, farmácia, compras…', cents: h.room_cents, kind: 'left' });
  out('purchases', 'Compras no cartão já lançadas', h.card_purchases_cents, 'o que você já passou no cartão neste ciclo');
  return steps;
}

function Stairs({ h }: { h: HoleResponse }) {
  const steps = buildSteps(h);
  const base = Math.max(h.income_cents, 1);
  return (
    <ul className="stairs">
      {steps.map((s) => (
        <li key={s.key} className={`stair ${s.kind} ${s.key === 'room' ? 'room' : ''}`}>
          <div className="stair-head">
            <span className="stair-label">{s.label}</span>
            <strong className={s.kind === 'out' ? 'neg-soft' : s.cents < 0 ? 'neg' : ''}>{s.kind === 'out' ? '− ' : ''}{brl(Math.abs(s.cents))}{s.kind === 'left' && s.cents < 0 && ' (falta)'}</strong>
          </div>
          <div className="stair-track">
            <div className={`stair-bar ${s.kind} ${s.kind === 'left' && s.cents < 0 ? 'bad' : ''}`} style={{ width: `${Math.min(100, (Math.abs(s.cents) / base) * 100)}%` }} />
          </div>
          <div className="stair-sub small muted">
            {s.hint}
            {s.kind === 'out' && s.remaining !== undefined && <> · sobra {s.remaining < 0 ? `−${brl(-s.remaining)}` : brl(s.remaining)}</>}
            {s.kind === 'out' && h.income_cents > 0 && <> · {((s.cents / h.income_cents) * 100).toFixed(0)}% do salário</>}
          </div>
        </li>
      ))}
    </ul>
  );
}

function Headline({ h, month }: { h: HoleResponse; month: string }) {
  const level = h.result_cents < 0 ? 'bad' : h.expected_result_cents < 0 ? 'warn' : 'ok';
  const over = h.card_purchases_cents - Math.max(0, h.room_cents);
  return (
    <section className={`card headline ${level}`}>
      <Light level={level} />
      <div>
        {h.room_cents <= 0 ? (
          <p className="headline-text">
            Em {monthLabel(month)}, só as contas fixas e as parcelas já <strong>passam do salário em {brl(-h.room_cents)}</strong>. Antes de qualquer compra, já falta dinheiro.
          </p>
        ) : (
          <p className="headline-text">
            Em {monthLabel(month)}, depois das contas fixas e das parcelas, sobram <strong>{brl(h.room_cents)}</strong> para o resto do mês.{' '}
            {h.result_cents < 0
              ? <>As compras no cartão já lançadas somam <strong>{brl(h.card_purchases_cents)}</strong>: passam da sobra em <strong className="neg">{brl(over)}</strong>. Esse é o buraco de hoje.</>
              : <>As compras já lançadas somam {brl(h.card_purchases_cents)} e ainda cabem.</>}
          </p>
        )}
        {h.committed_pct !== null && <p className="muted headline-sub">Contas fixas, faturas pagas e parcelas já tomam {h.committed_pct.toFixed(0)}% do salário.</p>}
      </div>
    </section>
  );
}

function WhatIf({ h }: { h: HoleResponse }) {
  const normal = h.card_purchases_cents + h.extra_expected_cents;
  const [spend, setSpend] = useState<number | null>(null);
  const value = spend ?? normal;
  const result = h.room_cents - value;
  return (
    <Panel title="E se eu gastar menos no cartão?">
      <p className="muted small">
        Escreva quanto você acha que vai passar no cartão neste ciclo (fora as parcelas). O valor inicial é o ritmo de sempre: o que já está lançado mais o que a previsão espera até o fechamento.
        É só uma conta: nada é salvo.
      </p>
      <div className="chips">
        {[0.5, 0.75, 1].map((f) => {
          const v = Math.round(normal * f);
          return <button key={f} className={`chip ${value === v ? 'active' : ''}`} onClick={() => setSpend(f === 1 ? null : v)}>{f === 1 ? 'Ritmo de sempre' : `${Math.round(f * 100)}% do ritmo`} ({brl(v)})</button>;
        })}
      </div>
      <div className="form-grid whatif-fields">
        <MoneyField label="Compras no cartão neste ciclo" value={value} onChange={setSpend} hint={`Já lançado: ${brl(h.card_purchases_cents)}.`} />
      </div>
      <div className={`alert ${result < 0 ? 'bad' : 'good'}`}>
        {result < 0
          ? <><strong>Faltam {brl(-result)}</strong> neste mês, que saem da reserva. Para fechar sem a reserva, o salário teria que ser {brl(h.income_cents - result)}, ou as compras no cartão, no máximo {brl(Math.max(0, h.room_cents))}.</>
          : <><strong>Sobram {brl(result)}</strong> neste mês. Nada precisa sair da reserva.</>}
      </div>
    </Panel>
  );
}

/** Onde está o buraco: a escada do salário até o que sobra, para ver de onde vem a falta e onde ela pode ser evitada. */
export default function HolePage({ month }: { month: string }) {
  const q = useQuery({ queryKey: ['hole', month], queryFn: () => api.get<HoleResponse>(`/overview/hole${qs({ month })}`) });
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBox error={q.error ?? new Error('Sem dados')} />;
  const h = q.data;
  return (
    <div className="stack">
      <h1>Onde está o buraco · {monthLabel(month)}</h1>
      <p className="muted">
        O “buraco” é o dinheiro que falta no mês, quando o salário não cobre tudo o que sai da conta. Aqui você vê o salário descendo degrau por degrau, até a parte que sobra para viver.
      </p>
      {!h.has_data ? (
        <Panel><Empty>Esta tela só existe para o mês atual e o seguinte. Troque o mês no topo.</Empty></Panel>
      ) : (
        <>
          <Headline h={h} month={month} />
          <Panel title="A escada do mês">
            <Stairs h={h} />
            <div className={`stair-total ${h.result_cents < 0 ? 'bad' : 'good'}`}>
              <span><strong>{h.result_cents < 0 ? 'Falta com o que já está lançado' : 'Sobra com o que já está lançado'}</strong></span>
              <strong className={`stair-total-value ${h.result_cents < 0 ? 'neg' : 'pos'}`}>{brl(Math.abs(h.result_cents))}</strong>
            </div>
            {h.extra_expected_cents > 0 && (
              <p className="muted small">
                Ainda deve entrar cerca de <strong>{brl(h.extra_expected_cents)}</strong> nos cartões até o fechamento, no ritmo de sempre.
                Com isso, o {h.expected_result_cents < 0 ? 'buraco esperado' : 'resultado esperado'} é de <strong className={h.expected_result_cents < 0 ? 'neg' : 'pos'}>{brl(Math.abs(h.expected_result_cents))}</strong>
                {h.expected_result_cents < 0 && <>, que sai da reserva (veja <Link to={`/?mes=${month}`}>Quanto tirar da reserva</Link>)</>}.
              </p>
            )}
          </Panel>

          <WhatIf key={month} h={h} />

          <Panel title="Contas fixas, da maior para a menor">
            {h.accounts_items.length === 0 ? <Empty>Nenhuma conta fixa neste mês.</Empty> : (
              <ul className="rows">
                {h.accounts_items.map((i, n) => (
                  <li className="row" key={`${i.label}-${n}`}>
                    <div className="row-main"><strong>{i.label}</strong></div>
                    <div className="row-amount">
                      <strong>{brl(i.amount_cents)}</strong>
                      {i.pct_of_income !== null && <small className="muted">{i.pct_of_income.toFixed(0)}% do salário</small>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <p className="muted small">Escola e plano de saúde aparecem só com a sua parte; o resto volta por reembolso. Para ver as parcelas, abra <Link to="/parcelas">Parcelas</Link>.</p>
          </Panel>
        </>
      )}
    </div>
  );
}
