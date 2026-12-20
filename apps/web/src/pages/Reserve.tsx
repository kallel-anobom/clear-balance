import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type Account, type AppSettings, type ReserveResponse } from '../api';
import { Badge, Empty, ErrorBox, Loading, MoneyField, Panel } from '../components';
import { brl, monthLabel } from '../format';
import { useLookups, useRefresh } from '../hooks';
import { BalanceChart, useReserve } from '../Reserve';
import { avgOutflow, coverageMonths, GOAL_MONTHS, sentence, simulate } from '../reserveCalc';
import { Light, Section } from '../ui';
import { TrendPanel } from '../Trend';

const KINDS: Record<Account['kind'], string> = { checking: 'Conta corrente', savings: 'Poupança', cash: 'Dinheiro', investment: 'Investimento' };
const TONE_ALERT = { ok: 'good', warn: 'warn', bad: 'bad' } as const;

/** Quantos meses de gasto o dinheiro cobre, numa régua de 0 a 6 meses (a meta de referência). */
function Gauge({ coverage, floorMonths, level }: { coverage: number; floorMonths: number | null; level: 'ok' | 'warn' | 'bad' }) {
  const pct = (m: number) => `${Math.min(100, Math.max(0, (m / GOAL_MONTHS) * 100))}%`;
  return (
    <div className="gauge-wrap">
      <div
        className="gauge" role="progressbar" aria-label="Meses de gasto cobertos pelo dinheiro disponível"
        aria-valuemin={0} aria-valuemax={GOAL_MONTHS} aria-valuenow={Math.min(GOAL_MONTHS, Math.round(coverage * 10) / 10)}
      >
        <div className={`gauge-fill ${level}`} style={{ width: pct(coverage) }} />
        {floorMonths !== null && <div className="gauge-floor" style={{ left: pct(floorMonths) }} title="Piso de segurança" />}
      </div>
      <div className="gauge-labels small muted">
        <span>0</span><span>3 meses</span><span>{GOAL_MONTHS} meses (meta)</span>
      </div>
    </div>
  );
}

function FloorEditor({ saved }: { saved: number | null }) {
  const refresh = useRefresh();
  const [v, setV] = useState<number | null | undefined>(undefined);
  const value = v === undefined ? saved : v;
  const save = useMutation({
    mutationFn: (cents: number | null) => api.put('/settings', { reserve_floor_cents: cents }),
    onSuccess: () => { setV(undefined); refresh(); },
  });
  return (
    <Panel title="Piso de segurança">
      <p className="muted small">
        É o valor mínimo que você não quer deixar o fundo cair abaixo (por exemplo, 3 meses de gasto). Quando a previsão cruza esse valor, o sistema avisa. Não bloqueia nada.
      </p>
      <div className="inline-form">
        <MoneyField label="Piso" value={value} onChange={setV} />
        <button className="btn primary" disabled={v === undefined || v === null || save.isPending} onClick={() => v != null && save.mutate(v)}>Salvar</button>
        {saved !== null && <button className="btn" disabled={save.isPending} onClick={() => save.mutate(null)}>Remover</button>}
      </div>
      <ErrorBox error={save.error} />
    </Panel>
  );
}

/** "E se eu gastar menos?": refaz a projeção na hora, sem gravar nada. */
function WhatIf({ r }: { r: ReserveResponse }) {
  const [cut, setCut] = useState<number | null>(null);
  const [extra, setExtra] = useState<number | null>(null);
  const base = simulate(r);
  const sim = simulate(r, cut ?? 0, extra ?? 0);
  const changed = (cut ?? 0) !== 0 || (extra ?? 0) !== 0;
  const before = sentence(base, r.floor_cents);
  const after = sentence(sim, r.floor_cents);
  return (
    <Panel title="E se eu mudar algo?">
      <p className="muted small">Teste um corte nos gastos ou um dinheiro extra. É só uma simulação: nada é salvo.</p>
      <div className="chips">
        {[50000, 100000, 200000, 300000].map((c) => (
          <button key={c} className={`chip ${cut === c ? 'active' : ''}`} onClick={() => setCut(cut === c ? null : c)}>Gastar {brl(c)} a menos por mês</button>
        ))}
      </div>
      <div className="form-grid whatif-fields">
        <MoneyField label="Gastar a menos por mês" value={cut} onChange={setCut} hint="Vale a partir do mês seguinte." />
        <MoneyField label="Dinheiro extra que vai entrar agora" value={extra} onChange={setExtra} hint="Ex.: reembolso, 13º, venda." />
      </div>
      {changed ? (
        <>
          <div className={`alert ${TONE_ALERT[after.tone]}`}><strong>Com a mudança:</strong> {after.text}</div>
          <p className="muted small">Sem a mudança: {before.text}</p>
          <BalanceChart months={sim.months} floor={r.floor_cents} />
          <button className="btn small" onClick={() => { setCut(null); setExtra(null); }}>Limpar simulação</button>
        </>
      ) : (
        <p className="muted small">Escolha um valor acima para ver como o gráfico muda.</p>
      )}
    </Panel>
  );
}

function AccountsPanel({ r }: { r: ReserveResponse }) {
  const { accounts } = useLookups();
  const rows = accounts.filter((a) => a.balance_cents !== null);
  const noReserve = (r.reserve_cents ?? 0) === 0;
  return (
    <Panel title="De onde vem esse dinheiro" action={<Link to="/configuracoes" className="small">Editar contas</Link>}>
      {noReserve && (
        <div className="alert info">
          Nenhuma conta está marcada como <strong>Poupança</strong> ou <strong>Investimento</strong>, então a reserva aparece zerada e tudo conta como conta corrente.
          Se o seu fundo de emergência está numa conta (por exemplo, a do Mercado Pago), mude o <strong>tipo</strong> dela em Configurações.
        </div>
      )}
      {rows.length === 0 ? <Empty>Nenhuma conta com saldo informado.</Empty> : (
        <ul className="rows">
          {rows.map((a) => (
            <li className="row" key={a.id}>
              <div className="row-main">
                <strong>{a.name}</strong>
                <div className="row-sub">
                  <Badge tone={a.kind === 'savings' || a.kind === 'investment' ? 'good' : 'neutral'}>{KINDS[a.kind]}</Badge>
                  {a.kind === 'savings' || a.kind === 'investment' ? <span>conta como fundo de emergência</span> : <span>conta do dia a dia</span>}
                </div>
              </div>
              <div className="row-amount"><strong className={(a.balance_cents ?? 0) < 0 ? 'neg' : ''}>{brl(a.balance_cents)}</strong>{(a.balance_cents ?? 0) < 0 && <small className="neg">cheque especial</small>}</div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

/** Página própria do fundo de emergência: quanto tenho, até quando dura e o que muda se eu mudar o ritmo. */
export default function ReservePage() {
  const q = useReserve();
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api.get<AppSettings>('/settings') });
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBox error={q.error ?? new Error('Sem dados')} />;
  const r = q.data;

  if (!r.has_balance) {
    return (
      <div className="stack">
        <h1>Fundo de emergência</h1>
        <Panel><Empty>Informe o saldo das contas para ver até quando o dinheiro dura. <Link to="/configuracoes">Informar saldo</Link></Empty></Panel>
      </div>
    );
  }

  const sim = simulate(r);
  const s = sentence(sim, r.floor_cents);
  const avg = avgOutflow(r);
  const cov = coverageMonths(r);
  const floorMonths = r.floor_cents !== null && avg > 0 ? r.floor_cents / avg : null;
  const hasEstimates = r.months.some((m) => m.has_estimates);
  const carried = r.months.some((m) => m.inflow_carried);

  return (
    <div className="stack">
      <h1>Fundo de emergência</h1>
      <p className="muted">
        É o dinheiro guardado para cobrir o mês quando o salário não chega para tudo. Aqui você vê quanto tem, até quando dura e o que muda se você gastar menos.
      </p>

      <section className="card hero">
        <div className={`alert ${TONE_ALERT[s.tone]} hero-sentence`}>
          <Light level={sim.level} /> <strong>{s.text}</strong>
        </div>
        <div className="hero-grid">
          <div>
            <span className="kpi-label">Dinheiro disponível hoje</span>
            <strong className="hero-big">{brl(r.total_cents)}</strong>
            <span className="kpi-sub">
              Reserva {brl(r.reserve_cents)} · Contas correntes <span className={(r.other_cents ?? 0) < 0 ? 'neg' : ''}>{brl(r.other_cents)}</span>
              {(r.other_cents ?? 0) < 0 && ' (negativo = cheque especial em uso)'}
            </span>
          </div>
          <div>
            <span className="kpi-label">Sai da conta por mês, em média</span>
            <strong className="hero-mid">{brl(avg)}</strong>
            <span className="kpi-sub">Contas fixas e faturas dos cartões.</span>
          </div>
          <div>
            <span className="kpi-label">Falta por mês, em média</span>
            <strong className={`hero-mid ${r.avg_gap_cents > 0 ? 'neg' : ''}`}>{r.avg_gap_cents > 0 ? brl(r.avg_gap_cents) : 'nada, sobra'}</strong>
            <span className="kpi-sub">O que sai menos o que entra.</span>
          </div>
        </div>
        {cov !== null && (
          <>
            <p className="gauge-title"><strong>O dinheiro cobre {cov.toFixed(1).replace('.', ',')} meses de gasto.</strong> <span className="muted small">Uma boa meta é ter {GOAL_MONTHS} meses.</span></p>
            <Gauge coverage={cov} floorMonths={floorMonths} level={sim.level} />
          </>
        )}
      </section>

      <Panel title="Como o dinheiro evolui nos próximos 6 meses">
        <BalanceChart months={sim.months} floor={r.floor_cents} />
        <div className="legend small muted">
          <span><i className="dot ok" /> folga</span>
          <span><i className="dot warn" /> abaixo do piso</span>
          <span><i className="dot bad" /> zerou</span>
          {r.floor_cents !== null && <span><i className="dash" /> piso de segurança ({brl(r.floor_cents)})</span>}
        </div>
        <p className="muted small">
          Cada barra é o saldo total (reserva + contas) ao fim do mês, depois de somar o que entra e tirar o que sai.
          {hasEstimates && ' Faturas e contas ainda não lançadas entram como estimativa.'}
          {carried && ' Meses sem salário lançado repetem o último salário.'}
        </p>
      </Panel>

      <TrendPanel />

      <WhatIf r={r} />

      <div className="grid2">
        <AccountsPanel r={r} />
        <FloorEditor saved={settings.data?.reserve_floor_cents ?? r.floor_cents} />
      </div>

      <Section title="Mês a mês, com os números" summary={`${r.months.length} meses`}>
        <ul className="rows">
          {r.months.map((m) => (
            <li className="row" key={m.month}>
              <div className="row-main">
                <strong>{monthLabel(m.month)}{m.is_current && <> <Badge tone="info" title="Só conta o que ainda falta sair e entrar neste mês">mês atual</Badge></>}</strong>
                <div className="row-sub">
                  sai {brl(m.outflow_cents)} · entra {brl(m.inflow_cents)}
                  {m.inflow_carried && <Badge tone="warn" title="Salário ainda não lançado: repeti o último conhecido">salário repetido</Badge>}
                  {m.has_estimates && <Badge tone="warn" title="Inclui valores estimados">estimado</Badge>}
                </div>
              </div>
              <div className="row-amount">
                <strong className={m.balance_cents < 0 ? 'neg' : ''}>{brl(m.balance_cents)}</strong>
                <small className={m.result_cents < 0 ? 'neg' : 'muted'}>{m.result_cents < 0 ? `−${brl(-m.result_cents)}` : `+${brl(m.result_cents)}`} no mês</small>
              </div>
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Como esse cálculo funciona">
        <p className="muted small">
          Parte do saldo informado nas contas e, mês a mês, soma o que entra (salário) e tira o que sai (contas fixas, faturas de cartão e parcelas que vencem no mês).
          Reembolsos a receber e o limite do cheque especial <strong>não entram</strong> na conta. Quanto mais atual o saldo que você informa, mais confiável fica a previsão.
          Para a previsão refletir o que sai da conta, cadastre o valor cheio das contas recorrentes em Configurações.
        </p>
      </Section>
    </div>
  );
}
