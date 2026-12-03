import { describe, expect, it } from 'vitest';
import { computeOverview, type InvoiceRow, type TxRow } from '../src/services/overview.js';

let seq = 0;
const tx = (p: Partial<TxRow>): TxRow => ({
  id: ++seq, type: 'expense', description: 'x', category_id: null, category_name: 'Mercado', category_slug: 'mercado',
  account_id: 1, card_id: null, invoice_id: null, status: 'paid', month_ref: '2026-11', occurred_on: '2026-11-05',
  due_date: null, paid_on: '2026-11-05', date_confirmed: true, total_cents: 10000, my_share_cents: null,
  gross_cents: null, deductions_cents: null, is_estimate: false, needs_review: false, review_note: null, ...p,
});
const run = (txs: TxRow[], extra: Partial<Parameters<typeof computeOverview>[0]> = {}) =>
  computeOverview({
    month: '2026-11', today: '2026-11-10', txs, invoices: [], accounts: [], reimbursements: [], yearlyWithoutMonth: [], ...extra,
  });

describe('fatura de cartão x pagamento da fatura', () => {
  it('conta as compras como gasto e o pagamento só como saída de caixa — nunca os dois como despesa', () => {
    const purchases = [
      tx({ card_id: 1, account_id: null, paid_on: null, occurred_on: '2026-11-02', total_cents: 30000, invoice_id: 7 }),
      tx({ card_id: 1, account_id: null, paid_on: null, occurred_on: '2026-11-03', total_cents: 20000, invoice_id: 7 }),
    ];
    // Pagamento da fatura de outubro, feito em novembro (compras de outubro não são gasto de novembro).
    const payment = tx({ type: 'invoice_payment', total_cents: 90000, card_id: 1, invoice_id: 6, month_ref: '2026-11' });
    const o = run([...purchases, payment]);
    expect(o.spending.realized_mine_cents).toBe(50000); // só as compras de novembro
    expect(o.cash.paid_cents).toBe(90000); // saída de caixa = pagamento
    expect(o.cash.items.map((i) => i.kind)).toEqual(['fatura']); // compras no cartão não são saída de caixa
  });

  it('fatura aberta vencendo no mês entra como saída pendente; estimada se o total não foi confirmado', () => {
    const inv: InvoiceRow = {
      id: 7, card_id: 1, card_name: 'Cartão A', due_date: '2026-11-20', closing_date: '2026-11-12',
      statement_total_cents: null, paid_on: null, lines_total_cents: 50000, lines_count: 2,
    };
    const o = run([], { invoices: [inv] });
    expect(o.cash.pending_cents).toBe(50000);
    expect(o.cash.items[0]).toMatchObject({ kind: 'fatura', status: 'pending', estimated: true, date: '2026-11-20' });
    expect(o.forecast.has_estimates).toBe(true);
    const confirmed = run([], { invoices: [{ ...inv, statement_total_cents: 51234 }] });
    expect(confirmed.cash.items[0]).toMatchObject({ amount_cents: 51234, estimated: false });
  });

  it('fatura já paga não é contada de novo como pendente', () => {
    const inv: InvoiceRow = {
      id: 7, card_id: 1, card_name: 'Cartão A', due_date: '2026-11-05', closing_date: null,
      statement_total_cents: 40000, paid_on: '2026-11-05', lines_total_cents: 40000, lines_count: 1,
    };
    const pay = tx({ type: 'invoice_payment', total_cents: 40000, card_id: 1, invoice_id: 7 });
    const o = run([pay], { invoices: [inv] });
    expect(o.cash.total_cents).toBe(40000);
    expect(o.cash.items).toHaveLength(1);
  });
});

describe('despesas compartilhadas e reembolsos', () => {
  it('custo pessoal = minha parte; caixa = total pago pela conta', () => {
    const o = run([tx({ total_cents: 200000, my_share_cents: 128000 })]);
    expect(o.spending.realized_mine_cents).toBe(128000);
    expect(o.spending.realized_total_cents).toBe(200000);
    expect(o.cash.paid_cents).toBe(200000);
  });

  it('reembolso recebido é entrada de caixa, não receita, e não altera meu gasto', () => {
    const exp = tx({ id: 500, total_cents: 200000, my_share_cents: 128000 });
    const reimb = tx({ type: 'reimbursement', total_cents: 72000, reimbursement_for_id: 500 } as Partial<TxRow>);
    const o = run([exp, reimb], {
      reimbursements: [{ id: 500, description: 'Escola', month_ref: '2026-11', shared_with: null, others_cents: 72000, received_cents: 72000 }],
    });
    expect(o.income.net_cents).toBe(0);
    expect(o.spending.realized_mine_cents).toBe(128000);
    expect(o.reimbursements.received_in_month_cents).toBe(72000);
    expect(o.reimbursements.pending_all_cents).toBe(0);
    expect(o.forecast.month_result_cents).toBe(72000 - 200000);
  });

  it('reembolso pendente aparece separado e só entra no cenário "se todos reembolsarem"', () => {
    const exp = tx({ id: 501, total_cents: 200000, my_share_cents: 128000 });
    const o = run([exp], {
      reimbursements: [{ id: 501, description: 'Escola', month_ref: '2026-11', shared_with: 'Ana', others_cents: 72000, received_cents: 20000 }],
    });
    expect(o.reimbursements.pending_month_cents).toBe(52000);
    expect(o.forecast.month_result_cents).toBe(-200000);
    expect(o.forecast.month_result_with_reimbursements_cents).toBe(-200000 + 52000);
  });
});

describe('transferências próprias', () => {
  it('não são gasto, receita nem saída de caixa', () => {
    const o = run([tx({ type: 'transfer', total_cents: 500000, account_id: 1 })]);
    expect(o.spending.realized_mine_cents).toBe(0);
    expect(o.income.net_cents).toBe(0);
    expect(o.cash.total_cents).toBe(0);
    expect(o.forecast.month_result_cents).toBe(0);
  });
});

describe('cheque especial', () => {
  const accounts = [{ id: 1, name: 'Conta', balance_cents: -300000, balance_date: '2026-11-09', overdraft_limit_cents: 500000 }];
  it('saldo negativo é dívida; pagar a dívida não é despesa; juros e tarifas são', () => {
    const payment = tx({ type: 'overdraft_payment', total_cents: 100000 });
    const interest = tx({ total_cents: 4500, category_slug: 'juros-tarifas', category_name: 'Juros e tarifas' });
    const o = run([payment, interest], { accounts });
    expect(o.overdraft.debt_cents).toBe(300000);
    expect(o.overdraft.amortized_in_month_cents).toBe(100000);
    expect(o.overdraft.costs_in_month_cents).toBe(4500);
    expect(o.spending.realized_mine_cents).toBe(4500); // só os juros
  });
});

describe('salário', () => {
  it('separa bruto, descontos e líquido e sinaliza estimativa e data a confirmar', () => {
    const s1 = tx({ type: 'income', status: 'scheduled', gross_cents: 800000, deductions_cents: 120000, total_cents: 680000, is_estimate: true, date_confirmed: false, paid_on: null, occurred_on: null, due_date: null });
    const s2 = tx({ type: 'income', status: 'scheduled', gross_cents: 1000000, deductions_cents: 150000, total_cents: 850000, is_estimate: true, date_confirmed: false, paid_on: null, occurred_on: null, due_date: null });
    const o = run([s1, s2]);
    expect(o.income.gross_cents).toBe(1800000);
    expect(o.income.deductions_cents).toBe(270000); // imposto total estimado de R$ 2.700
    expect(o.income.net_cents).toBe(1530000);
    expect(o.forecast.has_estimates).toBe(true);
    expect(o.forecast.has_unconfirmed_dates).toBe(true);
    expect(o.attention.map((a) => a.code)).toEqual(expect.arrayContaining(['estimated', 'dates']));
  });
});

describe('previsão de saldo', () => {
  const accounts = [{ id: 1, name: 'Conta', balance_cents: 100000, balance_date: '2026-11-09', overdraft_limit_cents: null }];
  const pendingRent = tx({ status: 'scheduled', paid_on: null, due_date: '2026-11-15', total_cents: 180000, occurred_on: null });
  const salary = tx({ type: 'income', status: 'scheduled', paid_on: null, due_date: '2026-11-20', total_cents: 850000, occurred_on: null });

  it('saldo previsto = saldo informado + entradas pendentes − saídas pendentes (mês atual)', () => {
    const o = run([pendingRent, salary], { accounts });
    expect(o.forecast.projected_balance_cents).toBe(100000 + 850000 - 180000);
  });
  it('não inventa saldo: sem saldo informado não há previsão de saldo', () => {
    const o = run([pendingRent, salary]);
    expect(o.forecast.projected_balance_cents).toBeNull();
    expect(o.forecast.month_result_cents).toBe(850000 - 180000);
    expect(o.attention.some((a) => a.code === 'no_balance')).toBe(false); // sem contas cadastradas
    const withAcc = run([pendingRent], { accounts: [{ ...accounts[0], balance_cents: null, balance_date: null }] });
    expect(withAcc.forecast.projected_balance_cents).toBeNull();
    expect(withAcc.attention.some((a) => a.code === 'no_balance')).toBe(true);
  });
  it('em outro mês não projeta saldo, apenas o resultado do fluxo', () => {
    const o = run([pendingRent, salary], { accounts, today: '2026-10-10' });
    expect(o.forecast.projected_balance_cents).toBeNull();
  });
  it('itens pendentes sem data aparecem depois dos datados e como "data a confirmar"', () => {
    const undated = tx({ status: 'scheduled', paid_on: null, due_date: null, occurred_on: null, date_confirmed: false, total_cents: 5000 });
    const o = run([undated, pendingRent]);
    expect(o.upcoming.map((u) => u.date)).toEqual(['2026-11-15', null]);
    expect(o.upcoming[1].date_confirmed).toBe(false);
  });
});

describe('custo total do mês', () => {
  const mixed = () => [
    // compra no cartão (já ocorrida) e parcela real + parcela prevista no cartão
    tx({ card_id: 1, account_id: null, paid_on: null, status: 'paid', occurred_on: '2026-11-02', total_cents: 30000, invoice_id: 7 }),
    tx({ card_id: 1, account_id: null, paid_on: null, status: 'paid', occurred_on: '2026-11-03', total_cents: 12000, invoice_id: 7, installment_no: 2, installment_total: 5 }),
    tx({ card_id: 1, account_id: null, paid_on: null, status: 'scheduled', occurred_on: '2026-11-12', total_cents: 8000, invoice_id: 7, installment_no: 3, installment_total: 5, is_projected: true, is_estimate: true }),
    // conta fixa prevista e gasto avulso pago
    tx({ status: 'scheduled', paid_on: null, due_date: '2026-11-15', total_cents: 180000, recurring_id: 9, description: 'Aluguel' }),
    tx({ total_cents: 4500 }),
    // despesa dividida: só a minha parte entra
    tx({ total_cents: 20000, my_share_cents: 12000, shared_with: 'Ana' } as Partial<TxRow>),
    // não são custo
    tx({ type: 'invoice_payment', total_cents: 90000, card_id: 1, invoice_id: 6 }),
    tx({ type: 'transfer', total_cents: 50000 }),
    tx({ type: 'overdraft_payment', total_cents: 10000 }),
    tx({ type: 'reimbursement', total_cents: 8000 }),
  ];

  it('soma realizado + previsto (minha parte) e ignora fatura paga, transferência, cheque especial e reembolso', () => {
    const o = run(mixed());
    expect(o.spending.total_mine_cents).toBe(30000 + 12000 + 8000 + 180000 + 4500 + 12000);
    expect(o.spending.total_mine_cents).toBe(o.spending.realized_mine_cents + o.spending.planned_mine_cents);
  });

  it('o detalhamento por origem fecha exatamente com o total e marca o que é estimado/previsto', () => {
    const o = run(mixed());
    const by = Object.fromEntries(o.spending.breakdown.map((b) => [b.key, b]));
    expect(by.card).toMatchObject({ count: 1, total_cents: 30000 });
    expect(by.installment).toMatchObject({ count: 2, paid_cents: 12000, planned_cents: 8000, projected_count: 1 });
    expect(by.recurring).toMatchObject({ count: 1, planned_cents: 180000 });
    expect(by.account).toMatchObject({ count: 2, total_cents: 4500 + 12000 });
    expect(o.spending.breakdown.reduce((a, b) => a + b.total_cents, 0)).toBe(o.spending.total_mine_cents);
    expect(o.spending.estimated_count).toBe(1);
  });

  it('lista o que ficou de fora, com motivo, sem duplicar o custo', () => {
    const o = run(mixed());
    const ex = Object.fromEntries(o.spending.excluded.map((e) => [e.code, e]));
    expect(ex.invoice_payment).toMatchObject({ count: 1, amount_cents: 90000 });
    expect(ex.transfer).toMatchObject({ count: 1, amount_cents: 50000 });
    expect(ex.overdraft_payment).toMatchObject({ count: 1, amount_cents: 10000 });
    expect(ex.shared_others).toMatchObject({ count: 1, amount_cents: 8000 });
    expect(ex.reimbursement).toMatchObject({ count: 1, amount_cents: 8000 });
    expect(Object.values(ex).every((e) => e.reason.length > 10)).toBe(true);
  });

  it('mês sem despesas: custo zero e listas vazias', () => {
    const o = run([]);
    expect(o.spending.total_mine_cents).toBe(0);
    expect(o.spending.breakdown).toEqual([]);
    expect(o.spending.excluded).toEqual([]);
  });
});

describe('dinheiro do mês: contas x faturas e quanto tirar da reserva', () => {
  const inv = (p: Partial<InvoiceRow>): InvoiceRow => ({
    id: ++seq, card_id: 1, card_name: 'Cartão A', due_date: '2026-11-20', closing_date: '2026-11-13',
    statement_total_cents: null, paid_on: null, lines_total_cents: 0, lines_count: 0, ...p,
  });
  const base = () => [
    // salário líquido estimado e saídas da conta (uma paga, uma prevista)
    tx({ type: 'income', status: 'scheduled', paid_on: null, due_date: '2026-11-16', total_cents: 1000000, gross_cents: 1300000, deductions_cents: 300000, is_estimate: true }),
    tx({ total_cents: 200000, description: 'Aluguel' }),
    tx({ status: 'scheduled', paid_on: null, due_date: '2026-11-25', total_cents: 150000, description: 'Carro' }),
    // pagamento de fatura já feito (saída de caixa, não despesa)
    tx({ type: 'invoice_payment', total_cents: 300000, card_id: 2, invoice_id: 99 }),
  ];

  it('separa contas e faturas, soma as saídas e mostra quanto falta cobrir com a reserva', () => {
    const o = run(base(), { invoices: [inv({ statement_total_cents: 700000 })] });
    const s = o.cash_summary;
    expect(s.accounts).toMatchObject({ total_cents: 350000, paid_cents: 200000, pending_cents: 150000 });
    expect(s.cards).toMatchObject({ total_cents: 1000000, paid_cents: 300000, pending_cents: 700000, count: 2 });
    expect(s.cards.items.map((i) => i.label)).toContain('Fatura Cartão A');
    expect(s.outflows_cents).toBe(1350000);
    expect(s.inflows_cents).toBe(1000000);
    expect(s.result_cents).toBe(-350000);
    expect(s.shortfall_cents).toBe(350000);
    expect(s.inflows_estimated).toBe(true);
  });

  it('reembolso pendente reduz a retirada só no cenário "se todos pagarem"', () => {
    const o = run(base(), {
      invoices: [inv({ statement_total_cents: 700000 })],
      reimbursements: [{ id: 1, description: 'Plano', month_ref: '2026-11', shared_with: 'Ana', others_cents: 100000, received_cents: 0 }],
    });
    expect(o.cash_summary.shortfall_cents).toBe(350000);
    expect(o.cash_summary.reimbursements_pending_cents).toBe(100000);
    expect(o.cash_summary.shortfall_with_reimbursements_cents).toBe(250000);
  });

  it('quando as entradas cobrem as saídas, não há retirada', () => {
    const o = run(base().slice(0, 2));
    expect(o.cash_summary.result_cents).toBe(800000);
    expect(o.cash_summary.shortfall_cents).toBe(0);
    expect(o.cash_summary.shortfall_with_reimbursements_cents).toBe(0);
  });
});
