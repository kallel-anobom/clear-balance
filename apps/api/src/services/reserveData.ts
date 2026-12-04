import { pool } from '../db.js';
import { monthOf, todayISO } from '../lib.js';
import { computeOutlook } from './outlookData.js';
import { computeReserve, runwayEndsIn, type AccountKind, type Reserve } from './reserve.js';

/** Quantos meses à frente a projeção enxerga (o limite da previsão de caixa). */
export const RESERVE_MONTHS = 6;

export async function loadReserve(today: string = todayISO()): Promise<Reserve & { from: string; runway_ends_in: string | null }> {
  const from = monthOf(today);
  const [accounts, floor, outlook] = await Promise.all([
    pool.query('select name, kind, balance_cents from accounts order by name'),
    pool.query(`select value from settings where key = 'reserve_floor_cents'`),
    computeOutlook(from, RESERVE_MONTHS, today),
  ]);
  const floorCents = typeof floor.rows[0]?.value === 'number' ? (floor.rows[0].value as number) : null;

  // Último salário líquido conhecido: o do mês atual, ou o mais recente que a previsão enxerga.
  const typical = outlook.overviews.map((o) => o.income.net_cents).find((n) => n > 0) ?? 0;

  const r = computeReserve({
    accounts: accounts.rows as { name: string; kind: AccountKind; balance_cents: number | null }[],
    floor_cents: floorCents,
    typical_income_cents: typical,
    months: outlook.months.map((m, i) => ({
      month: m.month,
      is_current: m.is_current,
      // Só o que ainda vai sair: no mês atual o que já saiu já está no saldo informado.
      outflow_cents: m.estimated_cents,
      inflow_cents: outlook.overviews[i].income.scheduled_net_cents,
      has_estimates: m.has_estimates,
    })),
  });
  return { ...r, from, runway_ends_in: runwayEndsIn(from, r.runway_months) };
}
