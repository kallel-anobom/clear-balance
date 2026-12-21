import type { InvoiceEstimate } from './outlook.js';

/**
 * "Onde está o buraco": a escada do mês, do salário até o que sobra (ou falta), em quatro degraus.
 * Salário − contas fixas − parcelas dos cartões = o que sobra para viver o mês; as compras do cartão saem dessa sobra.
 * Função pura (sem banco). Valores em caixa, como a Visão do mês: faturas que vencem no mês e contas que saem da conta.
 */
export interface HoleItem { label: string; amount_cents: number; pct_of_income: number | null }

export interface Hole {
  has_data: boolean;
  month: string;
  income_cents: number;
  income_estimated: boolean;
  /** Contas fixas e da conta do mês (pagas e pendentes). */
  accounts_cents: number;
  accounts_items: HoleItem[];
  /** Faturas do mês que já foram pagas (sem separar parcelas de compras). */
  cards_paid_cents: number;
  /** Parcelas e lançamentos fixos dentro das faturas ainda abertas ou a pagar. */
  card_installments_cents: number;
  /** Compras do cartão já lançadas nessas faturas (sem parcelas). */
  card_purchases_cents: number;
  /** Salário − contas − faturas pagas − parcelas: o que sobra para as compras do cartão e o resto do mês. */
  room_cents: number;
  /** room − compras já lançadas. Negativo = buraco com o que já está lançado. */
  result_cents: number;
  /** Quanto das faturas abertas ainda deve entrar até o fechamento, no ritmo de sempre. */
  extra_expected_cents: number;
  /** result − extra: o buraco esperado se o ritmo de sempre continuar. */
  expected_result_cents: number;
  /** Parte do salário que contas fixas + parcelas (+ faturas pagas) já tomam. null sem salário. */
  committed_pct: number | null;
}

const pct = (v: number, base: number) => (base > 0 ? Math.round((v / base) * 1000) / 10 : null);

export function computeHole(input: {
  month: string; has_data: boolean; income_cents: number; income_estimated: boolean;
  account_items: { label: string; amount_cents: number }[]; cards_paid_cents: number; invoices: InvoiceEstimate[];
}): Hole {
  const { income_cents: income } = input;
  const items = input.account_items
    .filter((i) => i.amount_cents > 0)
    .sort((a, b) => b.amount_cents - a.amount_cents || a.label.localeCompare(b.label))
    .map((i) => ({ label: i.label, amount_cents: i.amount_cents, pct_of_income: pct(i.amount_cents, income) }));
  const accounts = items.reduce((s, i) => s + i.amount_cents, 0);
  const installments = input.invoices.reduce((s, i) => s + Math.min(i.fixed_cents, i.committed_cents), 0);
  const purchases = input.invoices.reduce((s, i) => s + Math.max(0, i.committed_cents - i.fixed_cents), 0);
  const extra = input.invoices.reduce((s, i) => s + Math.max(0, i.estimated_cents - i.committed_cents), 0);
  const room = income - accounts - input.cards_paid_cents - installments;
  const result = room - purchases;
  return {
    has_data: input.has_data, month: input.month,
    income_cents: income, income_estimated: input.income_estimated,
    accounts_cents: accounts, accounts_items: items,
    cards_paid_cents: input.cards_paid_cents, card_installments_cents: installments, card_purchases_cents: purchases,
    room_cents: room, result_cents: result,
    extra_expected_cents: extra, expected_result_cents: result - extra,
    committed_pct: pct(accounts + input.cards_paid_cents + installments, income),
  };
}
