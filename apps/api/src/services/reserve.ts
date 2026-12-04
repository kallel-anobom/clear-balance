import { addMonths } from '../lib.js';

/**
 * Reserva de emergência: responde "até quando o dinheiro que tenho aguenta o ritmo de saída?".
 * Função pura (sem banco), como `computeOverview`. Os dados vêm de `reserveData.ts`.
 *
 * Parte do saldo informado das contas e aplica mês a mês: + entradas − saídas esperadas. As saídas são as da
 * previsão de caixa (faturas que vencem no mês, contas e recorrências), então já incluem estimativas, que ficam
 * marcadas. Nada é inventado: sem saldo informado em nenhuma conta, não existe projeção.
 */

export type AccountKind = 'checking' | 'savings' | 'cash' | 'investment';

export interface ReserveAccount {
  name: string;
  kind: AccountKind;
  balance_cents: number | null;
}

export interface ReserveMonthInput {
  month: string;
  /** O que ainda vai sair da conta no mês (no mês atual, só o que está pendente). */
  outflow_cents: number;
  /** Entradas ainda por vir no mês (salário agendado). No mês atual não conta o que já foi recebido. */
  inflow_cents: number;
  is_current: boolean;
  has_estimates: boolean;
}

export type ReserveLevel = 'ok' | 'warn' | 'bad';

export interface ReserveMonth {
  month: string;
  is_current: boolean;
  outflow_cents: number;
  inflow_cents: number;
  /** A entrada foi repetida do último salário conhecido porque o mês ainda não tem salário lançado. */
  inflow_carried: boolean;
  result_cents: number;
  /** Saldo total ao fim do mês (contas + reserva). */
  balance_cents: number;
  level: ReserveLevel;
  has_estimates: boolean;
}

export interface Reserve {
  has_balance: boolean;
  /** Soma das contas do tipo poupança e investimento (a reserva propriamente dita). */
  reserve_cents: number | null;
  /** Demais contas (conta corrente, dinheiro). Negativo = cheque especial em uso. */
  other_cents: number | null;
  total_cents: number | null;
  floor_cents: number | null;
  months: ReserveMonth[];
  first_below_floor: string | null;
  first_negative: string | null;
  /** Quanto falta por mês em média, olhando os meses inteiros da previsão (0 quando sobra). */
  avg_gap_cents: number;
  /** Meses que o dinheiro dura no ritmo médio até chegar ao piso (ou a zero, sem piso). null = não falta dinheiro. */
  runway_months: number | null;
  level: ReserveLevel | 'unknown';
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const RESERVE_KINDS: AccountKind[] = ['savings', 'investment'];

export function computeReserve(input: {
  accounts: ReserveAccount[];
  floor_cents: number | null;
  months: ReserveMonthInput[];
  /** Último salário líquido conhecido: repetido nos meses futuros que ainda não têm salário lançado. */
  typical_income_cents: number;
}): Reserve {
  const withBalance = input.accounts.filter((a) => a.balance_cents !== null);
  if (withBalance.length === 0) {
    return {
      has_balance: false, reserve_cents: null, other_cents: null, total_cents: null, floor_cents: input.floor_cents,
      months: [], first_below_floor: null, first_negative: null, avg_gap_cents: 0, runway_months: null, level: 'unknown',
    };
  }
  const reserve = sum(withBalance.filter((a) => RESERVE_KINDS.includes(a.kind)).map((a) => a.balance_cents as number));
  const other = sum(withBalance.filter((a) => !RESERVE_KINDS.includes(a.kind)).map((a) => a.balance_cents as number));
  const total = reserve + other;
  const floor = input.floor_cents;

  let running = total;
  const months: ReserveMonth[] = input.months.map((m) => {
    const carried = !m.is_current && m.inflow_cents === 0 && input.typical_income_cents > 0;
    const inflow = carried ? input.typical_income_cents : m.inflow_cents;
    const result = inflow - m.outflow_cents;
    running += result;
    const level: ReserveLevel = running < 0 ? 'bad' : floor !== null && running < floor ? 'warn' : 'ok';
    return {
      month: m.month, is_current: m.is_current, outflow_cents: m.outflow_cents, inflow_cents: inflow, inflow_carried: carried,
      result_cents: result, balance_cents: running, level, has_estimates: m.has_estimates,
    };
  });

  // O mês atual é parcial (só o que falta). Para o ritmo, valem os meses inteiros; se só há um, vale ele.
  const full = months.filter((m) => !m.is_current);
  const base = full.length > 0 ? full : months;
  const avgGap = base.length === 0 ? 0 : Math.max(0, Math.round(-sum(base.map((m) => m.result_cents)) / base.length));
  const usable = total - (floor ?? 0);
  const runway = avgGap > 0 ? Math.max(0, Math.floor(usable / avgGap)) : null;

  const rank: Record<ReserveLevel, number> = { ok: 0, warn: 1, bad: 2 };
  const worst = months.reduce<ReserveLevel>((w, m) => (rank[m.level] > rank[w] ? m.level : w), 'ok');
  // Mesmo que a janela da previsão fique no azul, um ritmo de queda que acaba em menos de 3 meses merece atenção.
  const level: ReserveLevel = worst === 'ok' && runway !== null && runway < 3 ? 'warn' : worst;

  return {
    has_balance: true, reserve_cents: reserve, other_cents: other, total_cents: total, floor_cents: floor, months,
    first_below_floor: months.find((m) => floor !== null && m.balance_cents < floor)?.month ?? null,
    first_negative: months.find((m) => m.balance_cents < 0)?.month ?? null,
    avg_gap_cents: avgGap, runway_months: runway, level,
  };
}

/** Mês em que o dinheiro acaba (ou chega ao piso) extrapolando o ritmo médio, quando passa da janela da previsão. */
export function runwayEndsIn(from: string, runwayMonths: number | null): string | null {
  return runwayMonths === null ? null : addMonths(from, runwayMonths);
}
