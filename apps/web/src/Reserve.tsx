import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api, type ReserveResponse } from './api';
import { Empty, ErrorBox, Loading, Panel } from './components';
import { brl, brlShort, monthAbbr } from './format';
import { simulate, sentence, type Level } from './reserveCalc';
import { Light } from './ui';

export function useReserve() {
  return useQuery({ queryKey: ['reserve'], queryFn: () => api.get<ReserveResponse>('/overview/reserve') });
}

interface ChartMonth { month: string; balance_cents: number; level: Level }

/**
 * Saldo ao fim de cada mês, em barras: verde = folga, amarelo = abaixo do piso, vermelho = zerou.
 * A linha tracejada é o piso de segurança; a linha cheia é o zero. SVG puro, sem biblioteca.
 */
export function BalanceChart({ months, floor, compact }: { months: ChartMonth[]; floor: number | null; compact?: boolean }) {
  if (months.length === 0) return null;
  const W = 600;
  const H = compact ? 120 : 240;
  const top = compact ? 8 : 26;
  const bottom = compact ? 20 : 48;
  const plotH = H - top - bottom;
  const vals = [...months.map((m) => m.balance_cents), 0, ...(floor !== null ? [floor] : [])];
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const span = max - min || 1;
  const y = (v: number) => top + ((max - v) / span) * plotH;
  const slot = W / months.length;
  const barW = Math.min(64, slot * 0.58);
  const desc = months.map((m) => `${monthAbbr(m.month)}: ${brl(m.balance_cents)}`).join('; ');
  return (
    <div className="chart-scroll">
      <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Saldo ao fim de cada mês. ${desc}`} style={{ minWidth: compact ? 0 : 480 }}>
        <line x1="0" x2={W} y1={y(0)} y2={y(0)} className="chart-zero" />
        {floor !== null && (
          <>
            <line x1="0" x2={W} y1={y(floor)} y2={y(floor)} className="chart-floor" />
            {!compact && <text x={W - 4} y={y(floor) - 4} textAnchor="end" className="chart-note">piso {brlShort(floor)}</text>}
          </>
        )}
        {months.map((m, i) => {
          const cx = slot * i + slot / 2;
          const yv = y(m.balance_cents);
          const y0 = y(0);
          const barTop = Math.min(yv, y0);
          const h = Math.max(2, Math.abs(yv - y0));
          return (
            <g key={m.month}>
              <rect x={cx - barW / 2} y={barTop} width={barW} height={h} rx="4" className={`chart-bar ${m.level}`} />
              {!compact && (
                <text x={cx} y={m.balance_cents >= 0 ? barTop - 6 : barTop + h + 14} textAnchor="middle" className="chart-val">{brlShort(m.balance_cents)}</text>
              )}
              <text x={cx} y={H - 8} textAnchor="middle" className="chart-label">{monthAbbr(m.month)}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

const TONE_ALERT: Record<Level, string> = { ok: 'good', warn: 'warn', bad: 'bad' };

/** Cartão pequeno da Visão do mês: semáforo, a resposta em uma frase e o gráfico. Os detalhes ficam na página própria. */
export function ReserveCard() {
  const q = useReserve();
  if (q.isLoading) return <Panel title="Fundo de emergência"><Loading /></Panel>;
  if (q.error || !q.data) return <Panel title="Fundo de emergência"><ErrorBox error={q.error ?? new Error('Sem dados')} /></Panel>;
  const r = q.data;
  if (!r.has_balance) {
    return (
      <Panel title="Fundo de emergência">
        <Empty>Informe o saldo das contas para ver até quando o dinheiro dura. <Link to="/configuracoes">Informar saldo</Link></Empty>
      </Panel>
    );
  }
  const sim = simulate(r);
  const s = sentence(sim, r.floor_cents);
  return (
    <Panel title={<><Light level={sim.level} /> Fundo de emergência</>} action={<Link to="/reserva" className="small">Ver detalhes →</Link>}>
      <div className="reserve-mini">
        <div>
          <span className="kpi-label">Dinheiro disponível hoje</span>
          <strong className="kpi-value">{brl(r.total_cents)}</strong>
        </div>
        <p className={`alert ${TONE_ALERT[s.tone]} reserve-sentence`}>{s.text}</p>
      </div>
      <BalanceChart months={sim.months} floor={r.floor_cents} compact />
    </Panel>
  );
}
