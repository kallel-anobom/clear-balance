import { describe, expect, it } from 'vitest';
import { buildReminders, computeWithdrawalPlan } from '../src/services/plan.js';
import type { InvoiceEstimate } from '../src/services/outlook.js';

const inv = (o: Partial<InvoiceEstimate> & { card_name: string }): InvoiceEstimate => ({
  invoice_id: 1, card_id: 1, due_date: '2031-02-09', closing_date: '2031-02-02', statement_total_cents: null,
  fixed_cents: 0, variable_cents: 0, lines_count: 0, last_purchase_on: null,
  committed_cents: 100_000, estimated_cents: 100_000, basis: 'estimate', history_count: 2, avg_variable_cents: null,
  stale_days: 0, is_stale: false, ...o,
});

const TODAY = '2031-01-19';

describe('computeWithdrawalPlan', () => {
  it('separa o que é certo do que depende do gasto até o fechamento e divide por dia', () => {
    const p = computeWithdrawalPlan({
      month: '2031-02', today: TODAY, has_plan: true, result_cents: -300_000,
      invoices: [
        inv({ card_name: 'A', closing_date: '2031-02-02', committed_cents: 400_000, estimated_cents: 700_000 }),
        inv({ card_name: 'B', closing_date: '2031-01-26', committed_cents: 100_000, estimated_cents: 140_000 }),
      ],
    });
    expect(p.certain_cents).toBe(300_000);
    expect(p.extra_normal_cents).toBe(340_000);
    expect(p.last_closing_date).toBe('2031-02-02');
    expect(p.spend_days).toBe(15); // 19/01 até 02/02, inclusive
    const by = Object.fromEntries(p.scenarios.map((s) => [s.pct, s]));
    expect(by[0]).toMatchObject({ extra_cents: 0, need_cents: 300_000, per_day_cents: 0 });
    expect(by[50]).toMatchObject({ extra_cents: 170_000, need_cents: 470_000, per_day_cents: 11_333 });
    expect(by[100]).toMatchObject({ extra_cents: 340_000, need_cents: 640_000 });
  });

  it('fatura já fechada ou confirmada não ganha compras novas', () => {
    const p = computeWithdrawalPlan({
      month: '2031-02', today: TODAY, has_plan: true, result_cents: -50_000,
      invoices: [
        inv({ card_name: 'Fechada', closing_date: '2031-01-10', basis: 'closed', committed_cents: 90_000, estimated_cents: 90_000 }),
        inv({ card_name: 'Confirmada', statement_total_cents: 80_000, basis: 'confirmed', committed_cents: 80_000, estimated_cents: 80_000 }),
      ],
    });
    expect(p).toMatchObject({ extra_normal_cents: 0, spend_days: 0, last_closing_date: null, certain_cents: 50_000 });
    expect(p.cards.map((c) => c.state).sort()).toEqual(['closed_unconfirmed', 'confirmed']);
  });

  it('mês no azul: nada a tirar e a sobra aparece', () => {
    const p = computeWithdrawalPlan({ month: '2031-02', today: TODAY, has_plan: true, result_cents: 120_000, invoices: [] });
    expect(p).toMatchObject({ certain_cents: 0, surplus_cents: 120_000, extra_normal_cents: 0 });
    expect(p.scenarios.every((s) => s.need_cents === 0)).toBe(true);
  });

  it('fatura que fecha hoje ainda está aberta e conta o dia de hoje', () => {
    const p = computeWithdrawalPlan({
      month: '2031-02', today: TODAY, has_plan: true, result_cents: 0,
      invoices: [inv({ card_name: 'Hoje', closing_date: TODAY, committed_cents: 10_000, estimated_cents: 30_000 })],
    });
    expect(p.spend_days).toBe(1);
    expect(p.cards[0]).toMatchObject({ state: 'open', days_to_closing: 0 });
  });
});

describe('buildReminders', () => {
  it('avisa das faturas que fecharam sem total e das que fecham em até 7 dias; ignora o resto', () => {
    const r = buildReminders([
      inv({ card_name: 'Fechou', closing_date: '2031-01-17', basis: 'closed' }),
      inv({ card_name: 'Fecha logo', closing_date: '2031-01-26' }),
      inv({ card_name: 'Longe', closing_date: '2031-02-20' }),
      inv({ card_name: 'Confirmada', closing_date: '2031-01-10', statement_total_cents: 5_000, basis: 'confirmed' }),
      inv({ card_name: 'Sem data', closing_date: null }),
      inv({ card_name: 'Antiga', closing_date: '2030-11-01', basis: 'closed' }),
    ], TODAY);
    expect(r.map((x) => [x.card_name, x.kind])).toEqual([['Fechou', 'send_now'], ['Fecha logo', 'soon']]);
    expect(r[0].days_since_closing).toBe(2);
    expect(r[1].days_to_closing).toBe(7);
  });
});
