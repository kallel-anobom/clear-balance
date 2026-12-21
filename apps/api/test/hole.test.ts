import { describe, expect, it } from 'vitest';
import { computeHole } from '../src/services/hole.js';
import type { InvoiceEstimate } from '../src/services/outlook.js';

const inv = (o: Partial<InvoiceEstimate>): InvoiceEstimate => ({
  invoice_id: 1, card_id: 1, card_name: 'Cartão', due_date: '2031-02-09', closing_date: '2031-02-02', statement_total_cents: null,
  fixed_cents: 0, variable_cents: 0, lines_count: 0, last_purchase_on: null, committed_cents: 0, estimated_cents: 0,
  basis: 'estimate', history_count: 2, avg_variable_cents: null, stale_days: 0, is_stale: false, ...o,
});

describe('computeHole', () => {
  const base = {
    month: '2031-02', has_data: true, income_cents: 1_000_000, income_estimated: false,
    account_items: [{ label: 'Aluguel', amount_cents: 300_000 }, { label: 'Carro', amount_cents: 200_000 }, { label: 'Luz', amount_cents: 10_000 }],
    cards_paid_cents: 0,
    invoices: [
      inv({ card_name: 'A', fixed_cents: 100_000, committed_cents: 400_000, estimated_cents: 500_000 }),
      inv({ card_name: 'B', fixed_cents: 20_000, committed_cents: 120_000, estimated_cents: 150_000 }),
    ],
  };

  it('desce a escada: salário − contas − parcelas = sobra; compras saem da sobra', () => {
    const h = computeHole(base);
    expect(h).toMatchObject({
      accounts_cents: 510_000, card_installments_cents: 120_000, card_purchases_cents: 400_000,
      room_cents: 370_000, result_cents: -30_000, extra_expected_cents: 130_000, expected_result_cents: -160_000,
    });
    expect(h.committed_pct).toBe(63);
  });

  it('o resultado é o mesmo do caixa do mês: salário − tudo o que sai', () => {
    const h = computeHole(base);
    const out = h.accounts_cents + h.cards_paid_cents + 400_000 + 120_000; // contas + faturas lançadas
    expect(h.result_cents).toBe(base.income_cents - out);
  });

  it('ordena as contas da maior para a menor e mostra a fatia do salário', () => {
    const h = computeHole(base);
    expect(h.accounts_items.map((i) => [i.label, i.pct_of_income])).toEqual([['Aluguel', 30], ['Carro', 20], ['Luz', 1]]);
  });

  it('faturas já pagas entram como um degrau só; sem salário não há porcentagem', () => {
    const h = computeHole({ ...base, income_cents: 0, cards_paid_cents: 250_000, invoices: [] });
    expect(h).toMatchObject({ room_cents: -760_000, result_cents: -760_000, committed_pct: null });
    expect(h.accounts_items.every((i) => i.pct_of_income === null)).toBe(true);
  });

  it('parcela nunca passa do que já está lançado na fatura (valor parcial menor que o fixo)', () => {
    const h = computeHole({ ...base, invoices: [inv({ fixed_cents: 90_000, committed_cents: 60_000, estimated_cents: 60_000 })] });
    expect(h.card_installments_cents).toBe(60_000);
    expect(h.card_purchases_cents).toBe(0);
  });
});
