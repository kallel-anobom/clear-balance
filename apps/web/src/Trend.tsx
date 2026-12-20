import { useQuery } from '@tanstack/react-query';
import { api, type TrendMonth, type TrendResponse } from './api';
import { Empty, ErrorBox, Loading, Panel } from './components';
import { brl, brlShort, monthAbbr, monthLabel } from './format';

export function useTrend(back = 3) {
  return useQuery({ queryKey: ['trend', back], queryFn: () => api.get<TrendResponse>(`/overview/trend?back=${back}`) });
}

/** Barras lado a lado: o que entra (verde) e o que sai (laranja) em cada mês. Meses de previsão ficam mais claros. SVG puro. */
function TrendChart({ months }: { months: TrendMonth[] }) {
  const W = 640;
  const H = 260;
  const top = 38;
  const bottom = 34;
  const plotH = H - top - bottom;
  const max = Math.max(1, ...months.flatMap((m) => [m.income_cents, m.outflow_cents]));
  const y = (v: number) => top + (1 - v / max) * plotH;
  const slot = W / months.length;
  const barW = Math.min(40, slot * 0.4);
  // Rótulo curto (sem “R$”) para as barras não se atropelarem; o valor completo está na lista abaixo.
  const short = (v: number) => brlShort(v).replace('R$ ', '');
  const firstForecast = months.findIndex((m) => m.kind === 'forecast');
  const desc = months.map((m) => `${monthAbbr(m.month)}: entra ${brl(m.income_cents)}, sai ${brl(m.outflow_cents)}`).join('; ');
  return (
    <div className="chart-scroll">
      <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Entra e sai mês a mês. ${desc}`} style={{ minWidth: 480 }}>
        <line x1="0" x2={W} y1={y(0)} y2={y(0)} className="chart-zero" />
        {firstForecast > 0 && (
          <>
            <line x1={slot * firstForecast} x2={slot * firstForecast} y1={4} y2={H - bottom} className="chart-split" />
            <text x={slot * firstForecast + 6} y={12} className="chart-note">previsão →</text>
          </>
        )}
        {months.map((m, i) => {
          const cx = slot * i + slot / 2;
          const fc = m.kind === 'forecast';
          return (
            <g key={m.month} opacity={fc ? 0.55 : 1}>
              <rect x={cx - barW - 2} y={y(m.income_cents)} width={barW} height={Math.max(2, y(0) - y(m.income_cents))} rx="3" className="trend-in" />
              <rect x={cx + 2} y={y(m.outflow_cents)} width={barW} height={Math.max(2, y(0) - y(m.outflow_cents))} rx="3" className="trend-out" />
              {m.income_cents > 0 && <text x={cx - barW / 2 - 2} y={y(m.income_cents) - 5} textAnchor="middle" className="chart-val small">{short(m.income_cents)}</text>}
              {m.outflow_cents > 0 && <text x={cx + barW / 2 + 2} y={y(m.outflow_cents) - 5} textAnchor="middle" className="chart-val small">{short(m.outflow_cents)}</text>}
              <text x={cx} y={H - 12} textAnchor="middle" className={`chart-label ${m.is_current ? 'strong' : ''}`}>{monthAbbr(m.month)}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/** Frase que resume a história: quando a renda caiu e quanto a reserva está cobrindo. */
function headline(months: TrendMonth[]): string | null {
  const real = months.filter((m) => m.kind === 'real' && m.income_cents > 0);
  const cur = real.find((m) => m.is_current) ?? real[real.length - 1];
  if (!cur || real.length < 2) return null;
  const peak = real.reduce((a, b) => (b.income_cents > a.income_cents ? b : a));
  const parts: string[] = [];
  if (peak.month !== cur.month && peak.income_cents > cur.income_cents * 1.15) {
    const drop = Math.round((1 - cur.income_cents / peak.income_cents) * 100);
    parts.push(`Em ${monthLabel(peak.month)} entraram ${brl(peak.income_cents)}; em ${monthLabel(cur.month)}, ${brl(cur.income_cents)} (${drop}% a menos).`);
  }
  const fc = months.filter((m) => m.kind === 'forecast');
  if (fc.length > 0) {
    const avg = Math.round(fc.reduce((s, m) => s + (m.outflow_cents - m.income_cents), 0) / fc.length);
    if (avg > 0) parts.push(`Nos próximos meses a previsão é de faltar cerca de ${brl(avg)} por mês, que sai da reserva.`);
  }
  return parts.length ? parts.join(' ') : null;
}

export function TrendPanel() {
  const q = useTrend(3);
  if (q.isLoading) return <Panel title="Entra × sai, mês a mês"><Loading /></Panel>;
  if (q.error || !q.data) return <Panel title="Entra × sai, mês a mês"><ErrorBox error={q.error ?? new Error('Sem dados')} /></Panel>;
  const months = q.data.months;
  if (months.length === 0) return <Panel title="Entra × sai, mês a mês"><Empty>Ainda não há meses com movimento.</Empty></Panel>;
  const text = headline(months);
  return (
    <Panel title="Entra × sai, mês a mês">
      {text && <p className="trend-headline">{text}</p>}
      <TrendChart months={months} />
      <div className="legend small muted">
        <span><i className="dot in" /> entra na conta</span>
        <span><i className="dot out" /> sai da conta</span>
        <span>barras claras = previsão</span>
      </div>
      <ul className="rows trend-rows">
        {months.map((m) => (
          <li className="row" key={m.month}>
            <div className="row-main">
              <strong>{monthLabel(m.month)}{m.is_current && <span className="muted small"> · mês atual</span>}{m.kind === 'forecast' && <span className="muted small"> · previsão</span>}</strong>
              <div className="row-sub">
                entra {brl(m.income_cents)} · sai {brl(m.outflow_cents)}
                {m.cost_mine_cents !== null && <> · gasto do mês {brl(m.cost_mine_cents)}</>}
              </div>
            </div>
            <div className="row-amount">
              <strong className={m.gap_cents < 0 ? 'neg' : 'pos'}>{m.gap_cents < 0 ? `−${brl(-m.gap_cents)}` : `+${brl(m.gap_cents)}`}</strong>
              <small className="muted">{m.gap_cents < 0 ? 'saiu da reserva' : 'sobrou'}</small>
            </div>
          </li>
        ))}
      </ul>
      <p className="muted small">
        “Sai” é o dinheiro que deixa a conta no mês (contas e faturas que vencem). “Gasto do mês” é o que você consumiu, contando a compra no dia em que foi feita.
        Meses sem todas as faturas importadas aparecem mais baixos do que foram. A previsão repete o último salário e estima as faturas abertas pela média dos meses anteriores.
      </p>
    </Panel>
  );
}
