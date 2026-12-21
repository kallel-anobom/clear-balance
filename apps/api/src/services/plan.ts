import { diffDays } from '../lib.js';
import type { InvoiceEstimate } from './outlook.js';

/**
 * Plano de retirada da reserva no mês: separa o que já é certo do que ainda depende do quanto você vai gastar no
 * cartão até a fatura fechar. Função pura (sem banco).
 *
 * - `certain_cents`: o que falta cobrir só com o que já está lançado (contas do mês + faturas como estão hoje).
 * - `extra_normal_cents`: o que a previsão espera que ainda entre nas faturas abertas, se o ritmo de sempre continuar.
 * - Cenários: quanto desse ritmo você gasta (0%, 25%, 50%, 75%, 100%) e quanto isso dá por dia até o último fechamento.
 */
export const PLAN_SCENARIOS = [0, 25, 50, 75, 100] as const;
/** Lembrete "fecha em breve": faltam até tantos dias para o fechamento. */
export const REMINDER_SOON_DAYS = 7;
/** Fatura que fechou há mais que isso sem total confirmado já não é lembrete: é histórico antigo. */
export const REMINDER_STALE_DAYS = 30;

export type ClosingState = 'confirmed' | 'open' | 'closed_unconfirmed';

export interface ClosingCard {
  invoice_id: number | null;
  card_id: number;
  card_name: string;
  due_date: string;
  closing_date: string | null;
  /** Dias até fechar (0 = fecha hoje). null quando já fechou ou não há data de fechamento. */
  days_to_closing: number | null;
  state: ClosingState;
  committed_cents: number;
  estimated_cents: number;
}

export interface PlanScenario { pct: number; extra_cents: number; need_cents: number; per_day_cents: number }

export interface WithdrawalPlan {
  has_plan: boolean;
  month: string;
  today: string;
  /** Falta cobrir considerando só o que já é certo. 0 quando o mês fecha no azul. */
  certain_cents: number;
  /** Sobra do mês considerando só o que já é certo (0 quando falta dinheiro). */
  surplus_cents: number;
  /** Quanto ainda deve entrar nas faturas abertas, no ritmo de sempre. */
  extra_normal_cents: number;
  /** Dias para gastar no cartão: de hoje até o último fechamento (inclusive). 0 sem fatura aberta. */
  spend_days: number;
  last_closing_date: string | null;
  scenarios: PlanScenario[];
  cards: ClosingCard[];
}

export interface Reminder {
  invoice_id: number | null;
  card_name: string;
  closing_date: string;
  due_date: string;
  /** send_now: fechou e o total ainda não foi confirmado. soon: fecha em poucos dias. */
  kind: 'send_now' | 'soon';
  days_to_closing: number | null;
  days_since_closing: number | null;
}

function cardOf(i: InvoiceEstimate, today: string): ClosingCard {
  const closing = i.closing_date;
  const state: ClosingState = i.statement_total_cents !== null ? 'confirmed' : closing !== null && closing < today ? 'closed_unconfirmed' : 'open';
  return {
    invoice_id: i.invoice_id, card_id: i.card_id, card_name: i.card_name, due_date: i.due_date, closing_date: closing,
    days_to_closing: closing !== null && closing >= today ? diffDays(closing, today) : null,
    state, committed_cents: i.committed_cents, estimated_cents: i.estimated_cents,
  };
}

export function computeWithdrawalPlan(input: {
  month: string; today: string; has_plan: boolean; result_cents: number; invoices: InvoiceEstimate[];
}): WithdrawalPlan {
  const { month, today, result_cents } = input;
  const cards = input.invoices.map((i) => cardOf(i, today));
  const open = cards.filter((c) => c.state === 'open' && c.closing_date !== null);
  // O que ainda pode entrar: só nas faturas abertas (depois do fechamento nada novo entra).
  const extra = open.reduce((s, c) => s + Math.max(0, c.estimated_cents - c.committed_cents), 0);
  const lastClosing = open.map((c) => c.closing_date as string).sort().pop() ?? null;
  const spendDays = lastClosing ? diffDays(lastClosing, today) + 1 : 0;
  const certain = Math.max(0, -result_cents);
  return {
    has_plan: input.has_plan, month, today,
    certain_cents: certain,
    surplus_cents: Math.max(0, result_cents),
    extra_normal_cents: extra,
    spend_days: spendDays,
    last_closing_date: lastClosing,
    scenarios: PLAN_SCENARIOS.map((pct) => {
      const e = Math.round((extra * pct) / 100);
      return { pct, extra_cents: e, need_cents: certain + e, per_day_cents: spendDays > 0 ? Math.round(e / spendDays) : 0 };
    }),
    cards: cards.sort((a, b) => (a.closing_date ?? a.due_date).localeCompare(b.closing_date ?? b.due_date) || a.card_name.localeCompare(b.card_name)),
  };
}

/** Faturas que pedem uma ação sua: já fecharam e o total não foi confirmado, ou fecham nos próximos dias. */
export function buildReminders(invoices: InvoiceEstimate[], today: string): Reminder[] {
  const out: Reminder[] = [];
  for (const i of invoices) {
    if (i.statement_total_cents !== null || i.closing_date === null) continue;
    const toClose = diffDays(i.closing_date, today);
    if (toClose < -REMINDER_STALE_DAYS) continue;
    if (toClose < 0) {
      out.push({ invoice_id: i.invoice_id, card_name: i.card_name, closing_date: i.closing_date, due_date: i.due_date, kind: 'send_now', days_to_closing: null, days_since_closing: -toClose });
    } else if (toClose <= REMINDER_SOON_DAYS) {
      out.push({ invoice_id: i.invoice_id, card_name: i.card_name, closing_date: i.closing_date, due_date: i.due_date, kind: 'soon', days_to_closing: toClose, days_since_closing: null });
    }
  }
  return out.sort((a, b) => a.closing_date.localeCompare(b.closing_date) || a.card_name.localeCompare(b.card_name));
}
