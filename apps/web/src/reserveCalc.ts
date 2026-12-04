import type { ReserveResponse } from './api';
import { addMonths, brl, monthLabel } from './format';

/** Meta de referência: 6 meses do gasto mensal. É só uma régua para ler o gráfico; o piso de verdade é o que você define. */
export const GOAL_MONTHS = 6;

export type Level = 'ok' | 'warn' | 'bad';

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/** Quanto sai da conta por mês, em média (meses inteiros da previsão; o mês atual é parcial). */
export function avgOutflow(r: ReserveResponse): number {
  const full = r.months.filter((m) => !m.is_current);
  const base = full.length > 0 ? full : r.months;
  return base.length === 0 ? 0 : Math.round(sum(base.map((m) => m.outflow_cents)) / base.length);
}

/** Quantos meses de gasto o dinheiro disponível cobre. */
export function coverageMonths(r: ReserveResponse): number | null {
  const a = avgOutflow(r);
  return r.total_cents !== null && a > 0 ? Math.max(0, r.total_cents / a) : null;
}

export interface SimMonth {
  month: string; is_current: boolean; has_estimates: boolean; result_cents: number; balance_cents: number; level: Level;
}
export interface Sim {
  months: SimMonth[];
  first_below_floor: string | null;
  first_negative: string | null;
  avg_gap_cents: number;
  runway_months: number | null;
  runway_ends_in: string | null;
  level: Level;
}

/**
 * "E se...?": refaz a projeção com um corte mensal nos gastos (vale a partir do mês seguinte) e/ou um dinheiro extra agora.
 * Com corte 0 e extra 0 devolve a mesma projeção do servidor.
 */
export function simulate(r: ReserveResponse, cutPerMonthCents = 0, extraNowCents = 0): Sim {
  const floor = r.floor_cents;
  let running = (r.total_cents ?? 0) + extraNowCents;
  const months: SimMonth[] = r.months.map((m) => {
    const result = m.result_cents + (m.is_current ? 0 : cutPerMonthCents);
    running += result;
    const level: Level = running < 0 ? 'bad' : floor !== null && running < floor ? 'warn' : 'ok';
    return { month: m.month, is_current: m.is_current, has_estimates: m.has_estimates, result_cents: result, balance_cents: running, level };
  });
  const full = months.filter((m) => !m.is_current);
  const base = full.length > 0 ? full : months;
  const gap = base.length === 0 ? 0 : Math.max(0, Math.round(-sum(base.map((m) => m.result_cents)) / base.length));
  const usable = (r.total_cents ?? 0) + extraNowCents - (floor ?? 0);
  const runway = gap > 0 ? Math.max(0, Math.floor(usable / gap)) : null;
  const rank: Record<Level, number> = { ok: 0, warn: 1, bad: 2 };
  const worst = months.reduce<Level>((w, m) => (rank[m.level] > rank[w] ? m.level : w), 'ok');
  return {
    months,
    first_below_floor: months.find((m) => floor !== null && m.balance_cents < floor)?.month ?? null,
    first_negative: months.find((m) => m.balance_cents < 0)?.month ?? null,
    avg_gap_cents: gap,
    runway_months: runway,
    runway_ends_in: runway === null ? null : addMonths(r.from, runway),
    level: worst === 'ok' && runway !== null && runway < 3 ? 'warn' : worst,
  };
}

/** A resposta em uma frase, em português simples. */
export function sentence(s: Sim, floorCents: number | null): { tone: Level; text: string } {
  if (s.first_negative) return { tone: 'bad', text: `Nesse ritmo o dinheiro acaba em ${monthLabel(s.first_negative)}.` };
  if (s.first_below_floor) {
    return { tone: 'warn', text: `Em ${monthLabel(s.first_below_floor)} o dinheiro fica abaixo do piso de segurança (${brl(floorCents)}).` };
  }
  if (s.level === 'warn' && s.runway_months !== null) {
    return { tone: 'warn', text: `Nos próximos meses ainda sobra, mas o dinheiro dura só mais ${s.runway_months} ${s.runway_months === 1 ? 'mês' : 'meses'}.` };
  }
  if (s.runway_months !== null) {
    return { tone: 'ok', text: `O dinheiro dura cerca de ${s.runway_months} meses${s.runway_ends_in ? `, até ${monthLabel(s.runway_ends_in)}` : ''}.` };
  }
  return { tone: 'ok', text: 'Nos próximos meses o que entra cobre o que sai: não precisa mexer na reserva.' };
}
