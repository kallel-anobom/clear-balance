import { addMonths, monthOf, todayISO } from '../lib.js';
import { buildOverview } from './overviewData.js';
import { loadReserve } from './reserveData.js';

/** Quantos meses para trás a série enxerga (além do mês atual). */
export const TREND_MAX_BACK = 6;

export interface TrendMonth {
  month: string;
  /** real = já aconteceu ou está acontecendo; forecast = previsão (salário e faturas estimadas). */
  kind: 'real' | 'forecast';
  is_current: boolean;
  /** Dinheiro que entra na conta no mês (salário líquido e reembolsos recebidos; na previsão, só o salário). */
  income_cents: number;
  /** Dinheiro que sai da conta (contas e faturas que vencem no mês; na previsão, com a estimativa das faturas). */
  outflow_cents: number;
  /** income − outflow: negativo = o mês precisou da reserva. */
  gap_cents: number;
  /** Gasto do mês pela competência (minha parte). null na previsão. */
  cost_mine_cents: number | null;
  has_estimates: boolean;
}

/**
 * Entra × sai mês a mês: os meses passados vêm dos lançamentos; os futuros, da mesma previsão da reserva
 * (salário repetido e faturas estimadas), para os dois lados da conta serem comparáveis.
 */
export async function loadTrend(back = 3, today: string = todayISO()): Promise<{ from: string; months: TrendMonth[] }> {
  const cur = monthOf(today);
  const past = Array.from({ length: back + 1 }, (_, i) => addMonths(cur, i - back));
  const [overviews, reserve] = await Promise.all([Promise.all(past.map((m) => buildOverview(m, today))), loadReserve(today)]);

  const months: TrendMonth[] = [];
  past.forEach((month, i) => {
    const o = overviews[i];
    const c = o.cash_summary;
    // Mês sem nenhum movimento (antes de começar a usar o sistema) não entra no gráfico.
    if (c.inflows_cents === 0 && c.outflows_cents === 0 && o.spending.total_mine_cents === 0) return;
    months.push({
      month, kind: 'real', is_current: month === cur,
      income_cents: c.inflows_cents, outflow_cents: c.outflows_cents, gap_cents: c.inflows_cents - c.outflows_cents,
      cost_mine_cents: o.spending.total_mine_cents, has_estimates: c.inflows_estimated || c.cards.has_estimates || c.accounts.has_estimates,
    });
  });
  for (const m of reserve.months) {
    if (m.is_current) continue;
    months.push({
      month: m.month, kind: 'forecast', is_current: false,
      income_cents: m.inflow_cents, outflow_cents: m.outflow_cents, gap_cents: m.inflow_cents - m.outflow_cents,
      cost_mine_cents: null, has_estimates: true,
    });
  }
  return { from: months[0]?.month ?? cur, months };
}
