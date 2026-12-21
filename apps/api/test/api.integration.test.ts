import { SignJWT, generateKeyPair } from 'jose';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * Teste de ponta a ponta contra um PostgreSQL real, em um banco separado (clearbalance_test).
 * Se o PostgreSQL local não estiver no ar (npm run db:up), os testes são pulados.
 */
const ADMIN_URL = process.env.DATABASE_URL ?? 'postgres://clearbalance:clearbalance_local@127.0.0.1:5433/clearbalance';
const TEST_DB = 'clearbalance_test';
const TEST_URL = ADMIN_URL.replace(/\/[^/]+$/, `/${TEST_DB}`);

let available = false;
try {
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`drop database if exists ${TEST_DB} with (force)`);
  await admin.query(`create database ${TEST_DB}`);
  await admin.end();
  available = true;
} catch {
  available = false;
}
// No CI o banco precisa existir: falhar é melhor do que "passar" pulando os testes.
if (!available && process.env.REQUIRE_DB_TESTS) {
  throw new Error('REQUIRE_DB_TESTS está ligado, mas o PostgreSQL de teste não está acessível.');
}

describe.skipIf(!available)('API + PostgreSQL', () => {
  let app: Awaited<ReturnType<(typeof import('../src/server.js'))['buildApp']>>;
  let poolEnd: () => Promise<void>;

  beforeAll(async () => {
    // Os dados de teste são de novembro/2026 (ex.: fatura que fecha em 25/11 precisa estar "aberta"): fixa só a data,
    // senão o teste quebra quando o calendário real passa do fechamento.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-20T15:00:00Z'));
    process.env.DATABASE_URL = TEST_URL;
    // O teste não pode depender do .env de quem roda (no CI ele não existe).
    // Só vale fora de produção; o bloco "login" abaixo testa a API com autenticação ligada.
    process.env.AUTH_DISABLED = 'true';
    const { seed } = await import('../src/seed.js');
    const { buildApp } = await import('../src/server.js');
    const { pool } = await import('../src/db.js');
    poolEnd = () => pool.end();
    await seed();
    app = await buildApp();
  });
  afterAll(async () => {
    vi.useRealTimers();
    await app?.close();
    await poolEnd?.();
  });

  const json = async (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) => {
    const res = await app.inject({ method, url: `/api${url}`, payload: payload as never });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
  };

  const upload = async (url: string, file: { name: string; content: string }, fields: Record<string, string>) => {
    const boundary = '----cb' + Math.random().toString(16).slice(2);
    const parts = Object.entries(fields).map(([k, v]) => `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`);
    parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: text/csv\r\n\r\n${file.content}\r\n`);
    parts.push(`--${boundary}--\r\n`);
    const res = await app.inject({
      method: 'POST', url: `/api${url}`, payload: Buffer.from(parts.join('')),
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    });
    return { status: res.statusCode, body: JSON.parse(res.body) };
  };

  it('dados iniciais: só o informado, com pendências visíveis e sem saldos inventados', async () => {
    const { body: o } = await json('GET', '/overview?month=2026-11');
    // Dois salários brutos (8.000 + 10.000), imposto total estimado de 2.700.
    expect(o.income.gross_cents).toBe(1800000);
    expect(o.income.deductions_cents).toBe(270000);
    expect(o.income.net_cents).toBe(1530000);
    expect(o.income.received_net_cents).toBe(0);
    // Itens mensais informados + coparticipação de novembro.
    expect(o.cash.pending_cents).toBe(180000 + 52000 + 45000 + 90000 + 150000 + 30000 + 11000 + 8000);
    expect(o.spending.realized_mine_cents).toBe(0); // nada foi confirmado como pago
    expect(o.forecast.projected_balance_cents).toBeNull(); // sem contas/saldos
    expect(o.forecast.has_estimates).toBe(true);
    expect(o.forecast.has_unconfirmed_dates).toBe(true);
    expect(o.attention.map((a: { code: string }) => a.code)).toEqual(expect.arrayContaining(['review', 'estimated', 'dates', 'yearly']));
    // Matrícula é anual: não entra no mês.
    expect(o.cash.items.some((i: { label: string }) => i.label === 'Matrícula escolar')).toBe(false);
    expect(o.yearly_without_month).toEqual(['Matrícula escolar']);
  });

  it('dezembro: salário líquido estimado, pago no dia 16', async () => {
    expect((await json('POST', '/months/2026-12/ensure')).body.created).toBeGreaterThan(0);
    expect((await json('POST', '/months/2026-12/ensure')).body.created).toBe(0); // idempotente
    const { body: o } = await json('GET', '/overview?month=2026-12');
    expect(o.income.items).toHaveLength(1);
    expect(o.income.items[0]).toMatchObject({ date: '2026-12-16', date_confirmed: true, estimated: true, gross_cents: 1000000, deductions_cents: 150000, net_cents: 850000 });
  });

  it('apagar um lançamento recorrente não o recria', async () => {
    const { body: txs } = await json('GET', '/transactions?month=2026-12&q=Internet');
    expect(txs).toHaveLength(1);
    expect((await json('DELETE', `/transactions/${txs[0].id}`)).status).toBe(204);
    await json('POST', '/months/2026-12/ensure');
    expect((await json('GET', '/transactions?month=2026-12&q=Internet')).body).toHaveLength(0);
  });

  describe('cartão, importação e fatura', () => {
    let accountId: number;
    let cardId: number;

    it('cadastra conta (saldo informado) e cartão (apenas 4 últimos dígitos)', async () => {
      const acc = await json('POST', '/accounts', { name: 'Conta corrente', balance_cents: 150000, balance_date: '2026-11-04' });
      expect(acc.status).toBe(201);
      accountId = acc.body.id;
      expect((await json('POST', '/cards', { name: 'Cartão X', last4: '1234567812345678', closing_day: 25, due_day: 5 })).status).toBe(400);
      const card = await json('POST', '/cards', { name: 'Cartão X', last4: '4321', closing_day: 25, due_day: 5 });
      expect(card.status).toBe(201);
      cardId = card.body.id;
    });

    const cardCsv = 'date,title,amount\n2026-11-02,Mercado Central,300.00\n2026-11-03,Padaria,50.50\n2026-11-04,Pagamento recebido,-900.00\n';

    it('prévia: revisão antes de salvar (nada é gravado) e pagamento da fatura ignorado por padrão', async () => {
      const before = (await json('GET', '/data/summary')).body.transactions;
      const r = await upload('/import/preview', { name: 'fatura.csv', content: cardCsv }, { target_type: 'card', target_id: String(cardId) });
      expect(r.status).toBe(200);
      expect(r.body.rows).toHaveLength(3);
      expect(r.body.rows.map((x: { action: string }) => x.action)).toEqual(['create', 'create', 'skip']);
      expect((await json('GET', '/data/summary')).body.transactions).toBe(before);
    });

    let invoiceId: number;
    it('importa compras: gasto pela data da compra, na fatura correta; reimportar detecta duplicatas', async () => {
      const prev = await upload('/import/preview', { name: 'f.csv', content: cardCsv }, { target_type: 'card', target_id: String(cardId) });
      const rows = prev.body.rows.map((x: Record<string, unknown>) => ({ ...x, category_id: null }));
      const c = await json('POST', '/import/commit', { target_type: 'card', target_id: cardId, source_kind: 'csv', rows });
      expect(c.status).toBe(201);
      expect(c.body).toMatchObject({ created: 2, linked: 0, skipped: 1 });

      const { body } = await json('GET', `/invoices?card_id=${cardId}`);
      expect(body.invoices).toHaveLength(1);
      const inv = body.invoices[0];
      invoiceId = inv.id;
      expect(inv).toMatchObject({ due_date: '2026-12-05', closing_date: '2026-11-25', lines_total_cents: 35050, amount_cents: 35050, amount_estimated: true, status: 'open', paid_on: null });

      const again = await upload('/import/preview', { name: 'f.csv', content: cardCsv }, { target_type: 'card', target_id: String(cardId) });
      expect(again.body.rows.slice(0, 2).map((x: { duplicate: { level: string } }) => x.duplicate.level)).toEqual(['exact', 'exact']);
      expect(again.body.rows.slice(0, 2).map((x: { action: string }) => x.action)).toEqual(['skip', 'skip']);
    });

    it('compras de novembro contam em novembro; a fatura vence em dezembro e não duplica o gasto', async () => {
      const nov = (await json('GET', '/overview?month=2026-11')).body;
      expect(nov.spending.realized_mine_cents).toBe(35050);
      expect(nov.cash.items.some((i: { kind: string }) => i.kind === 'fatura')).toBe(false); // vence em dezembro
      const dec = (await json('GET', '/overview?month=2026-12')).body;
      expect(dec.cash.items.find((i: { kind: string }) => i.kind === 'fatura')).toMatchObject({ amount_cents: 35050, estimated: true, status: 'pending', date: '2026-12-05' });
      expect(dec.spending.realized_mine_cents).toBe(0);
    });

    it('pagar a fatura cria uma saída de caixa e não vira despesa', async () => {
      await json('PATCH', `/invoices/${invoiceId}`, { statement_total_cents: 35050 });
      const pay = await json('POST', `/invoices/${invoiceId}/pay`, { account_id: accountId, paid_on: '2026-12-05' });
      expect(pay.status).toBe(201);
      expect(pay.body).toMatchObject({ type: 'invoice_payment', total_cents: 35050, my_share_cents: null, category_id: null });
      const inv = (await json('GET', `/invoices/${invoiceId}`)).body;
      expect(inv).toMatchObject({ paid_on: '2026-12-05', status: 'paid', mismatch_cents: 0 });
      const dec = (await json('GET', '/overview?month=2026-12')).body;
      expect(dec.cash.items.filter((i: { kind: string }) => i.kind === 'fatura')).toHaveLength(1); // só o pagamento
      expect(dec.spending.realized_mine_cents).toBe(0);
      expect(dec.cash.paid_cents).toBe(35050);
      // Apagar o pagamento reabre a fatura.
      await json('DELETE', `/transactions/${pay.body.id}`);
      expect((await json('GET', `/invoices/${invoiceId}`)).body.paid_on).toBeNull();
    });

    it('corrigir fechamento e vencimento da fatura; vencimento repetido no mesmo cartão dá erro claro', async () => {
      const other = await json('POST', '/invoices', { card_id: cardId, due_date: '2031-03-10' });
      expect(other.status).toBe(201);
      const clash = await json('PATCH', `/invoices/${other.body.id}`, { due_date: '2026-12-05' });
      expect(clash.status).toBe(409);
      const ok = await json('PATCH', `/invoices/${other.body.id}`, { due_date: '2031-03-02', closing_date: '2031-02-26' });
      expect(ok.status).toBe(200);
      expect((await json('GET', `/invoices/${other.body.id}`)).body).toMatchObject({ due_date: '2031-03-02', closing_date: '2031-02-26' });
      expect((await json('DELETE', `/invoices/${other.body.id}`)).status).toBe(204);
    });

    it('extrato: PIX para "Fulano de Tal" é transferência, juros são despesa, aluguel previsto é vinculado', async () => {
      await json('POST', '/months/2026-11/ensure');
      const csv = [
        'Data;Histórico;Valor',
        '06/11/2026;PIX ENVIADO FULANO DE TAL;-500,00',
        '07/11/2026;JUROS LIMITE DA CONTA;-45,00',
        '08/11/2026;PAGAMENTO CHEQUE ESPECIAL;-100,00',
        '09/11/2026;ALUGUEL IMOBILIARIA;-1.800,00',
      ].join('\n');
      const prev = await upload('/import/preview', { name: 'e.csv', content: csv }, { target_type: 'account', target_id: String(accountId) });
      const rows = prev.body.rows;
      expect(rows.map((r: { type: string }) => r.type)).toEqual(['transfer', 'expense', 'overdraft_payment', 'expense']);
      expect(rows[3].duplicate).toMatchObject({ level: 'possible', description: 'Aluguel' });
      expect(rows[3].action).toBe('link');

      const commitRows = rows.map((r: Record<string, unknown>) => ({
        ...r,
        link_to_id: r.action === 'link' ? (r.duplicate as { id: number }).id : null,
      }));
      const c = await json('POST', '/import/commit', { target_type: 'account', target_id: accountId, source_kind: 'csv', rows: commitRows });
      expect(c.body).toMatchObject({ created: 3, linked: 1 });

      const nov = (await json('GET', '/overview?month=2026-11')).body;
      // Gasto realizado: compras do cartão (350,50) + juros (45) + aluguel pago (1.800,00). Transferência e cheque especial não entram.
      expect(nov.spending.realized_mine_cents).toBe(35050 + 4500 + 180000);
      expect(nov.overdraft.costs_in_month_cents).toBe(4500);
      expect(nov.overdraft.amortized_in_month_cents).toBe(10000);
      const aluguel = nov.cash.items.find((i: { label: string }) => i.label === 'Aluguel');
      expect(aluguel).toMatchObject({ status: 'paid', date: '2026-11-09' });
      // Transferência não aparece como saída.
      expect(nov.cash.items.some((i: { label: string }) => i.label.includes('FULANO DE TAL'))).toBe(false);

      // Reimportar o mesmo extrato: tudo duplicado.
      const again = await upload('/import/preview', { name: 'e.csv', content: csv }, { target_type: 'account', target_id: String(accountId) });
      expect(again.body.rows.map((r: { duplicate: { level: string } | null }) => r.duplicate?.level)).toEqual(['exact', 'exact', 'exact', 'exact']);
    });

    it('despesa compartilhada: minha parte, parte dos outros e reembolso recebido', async () => {
      const exp = await json('POST', '/transactions', {
        type: 'expense', description: 'Escola (total)', account_id: accountId, occurred_on: '2026-11-10',
        total_cents: 200000, my_share_cents: 128000, shared_with: 'Ana',
      });
      expect(exp.status).toBe(201);
      let o = (await json('GET', '/overview?month=2026-11')).body;
      expect(o.reimbursements.items.find((i: { id: number }) => i.id === exp.body.id)).toMatchObject({ others_cents: 72000, pending_cents: 72000 });
      const r = await json('POST', '/transactions', {
        type: 'reimbursement', description: 'Reembolso Ana', account_id: accountId, paid_on: '2026-11-15',
        total_cents: 72000, reimbursement_for_id: exp.body.id,
      });
      expect(r.status).toBe(201);
      o = (await json('GET', '/overview?month=2026-11')).body;
      expect(o.reimbursements.items.find((i: { id: number }) => i.id === exp.body.id)).toBeUndefined();
      expect(o.reimbursements.received_in_month_cents).toBe(72000);
      expect((await json('POST', '/transactions', { type: 'expense', description: 'x', occurred_on: '2026-11-10', total_cents: 1000, my_share_cents: 2000 })).status).toBe(400);
    });

    it('apagar uma importação remove só o que ela criou', async () => {
      const { body: batches } = await json('GET', '/data/imports');
      expect(batches.length).toBeGreaterThanOrEqual(2);
      const cardBatch = batches.find((b: { transactions: number }) => b.transactions === 2);
      expect((await json('DELETE', `/data/imports/${cardBatch.id}`)).status).toBe(200);
      // A fatura com total confirmado por mim permanece, mas sem as compras importadas.
      const invs = (await json('GET', `/invoices?card_id=${cardId}`)).body.invoices;
      expect(invs).toHaveLength(1);
      expect(invs[0]).toMatchObject({ lines_count: 0, statement_total_cents: 35050 });
      const nov = (await json('GET', '/overview?month=2026-11')).body;
      expect(nov.spending.realized_mine_cents).toBe(4500 + 180000 + 128000);
    });
  });

  describe('parcelas de cartão', () => {
    let cardId: number;
    const commit = (rows: Record<string, unknown>[], extra: Record<string, unknown> = {}, source = 'csv') =>
      json('POST', '/import/commit', { target_type: 'card', target_id: cardId, source_kind: source, rows, ...extra });
    const cardTxs = async () => (await json('GET', `/transactions?card_id=${cardId}`)).body as Record<string, any>[];

    it('texto lido de imagem (OCR): confiança baixa, linhas desmarcadas e parcela detectada', async () => {
      cardId = (await json('POST', '/cards', { name: 'Cartão Parcelas', closing_day: 25, due_day: 5 })).body.id;
      const text = '04/10 MAGAZINE LUIZA PARC 02/04 150,00\n10/10 PADARIA 30,00\nTotal da fatura 180,00';
      const r = await json('POST', '/import/preview-text', { target_type: 'card', target_id: cardId, ref_month: '2026-10', origin: 'ocr', text });
      expect(r.status).toBe(200);
      expect(r.body.source_kind).toBe('image');
      expect(r.body.pdf.confidence).toBe('low');
      expect(r.body.rows.map((x: { action: string }) => x.action)).toEqual(['skip', 'skip']);
      expect(r.body.rows[0].installment).toMatchObject({ no: 2, total: 4 });
      expect(r.body.rows[1].installment).toBeNull();

      // Ao confirmar, a parcela 2/4 vira compra real e as parcelas 3 e 4 são projetadas nas próximas faturas.
      const rows = r.body.rows.map((x: Record<string, unknown>) => ({ ...x, action: 'create' }));
      const c = await commit(rows, { invoice_due_date: '2026-11-05' }, 'image');
      expect(c.status).toBe(201);
      expect(c.body.created).toBe(2);
      const txs = await cardTxs();
      const real = txs.find((t) => t.installment_no === 2)!;
      expect(real).toMatchObject({ status: 'paid', is_projected: false, total_cents: 15000, installment_total: 4, occurred_on: '2026-10-04' });
      const projected = txs.filter((t) => t.is_projected).sort((a, b) => a.installment_no - b.installment_no);
      expect(projected.map((t) => t.installment_no)).toEqual([3, 4]);
      expect(projected[0]).toMatchObject({ status: 'scheduled', is_estimate: true, total_cents: 15000, occurred_on: '2026-11-25', month_ref: '2026-11' });
      expect(projected[1]).toMatchObject({ occurred_on: '2026-12-25', month_ref: '2026-12' });
      expect(projected[0].description).toBe('MAGAZINE LUIZA - parcela 3/4');

      // Cada parcela cai na fatura certa e entra na previsão do mês (sem contar o gasto duas vezes).
      const invs = (await json('GET', `/invoices?card_id=${cardId}`)).body.invoices.map((i: { due_date: string; lines_total_cents: number }) => [i.due_date, i.lines_total_cents]).sort();
      expect(invs).toEqual([['2026-11-05', 18000], ['2026-12-05', 15000], ['2027-01-05', 15000]]);
      const dec = (await json('GET', '/overview?month=2026-12')).body;
      expect(dec.cash.items.find((i: { kind: string; date: string }) => i.kind === 'fatura' && i.date === '2026-12-05')).toMatchObject({ amount_cents: 15000, estimated: true });
      expect(dec.installments).toMatchObject({ in_month_cents: 15000, in_month_count: 1, remaining_count: 0, remaining_cents: 0, last_month: '2026-12' });
      const nov = (await json('GET', '/overview?month=2026-11')).body;
      expect(nov.installments).toMatchObject({ in_month_cents: 15000, in_month_count: 1, remaining_count: 1, remaining_cents: 15000, last_month: '2026-12' });

      const list = (await json('GET', `/installments?card_id=${cardId}`)).body;
      expect(list.groups).toHaveLength(1);
      expect(list.groups[0]).toMatchObject({ description: 'MAGAZINE LUIZA', total: 4, last_real_no: 2, remaining_count: 2, remaining_mine_cents: 30000, next_month: '2026-11', last_month: '2026-12' });
      expect(list.by_month.map((m: { month: string }) => m.month)).toEqual(['2026-11', '2026-12']);
      // Visão "Parcelas": o valor de cada mês vem separado por cartão e a compra traz o que já foi pago.
      expect(list.by_month[0].cards).toEqual([expect.objectContaining({ card_id: cardId, mine_cents: 15000, count: 1 })]);
      expect(list.groups[0]).toMatchObject({ paid_mine_cents: 15000, end_month: '2026-12' });
      const all = (await json('GET', '/installments?include_done=1')).body;
      expect(all.groups.some((g: { group: string }) => g.group === list.groups[0].group)).toBe(true);
    });

    it('a parcela real da fatura seguinte confirma a prevista, sem duplicar', async () => {
      const csv = 'date,title,amount\n2026-11-04,MAGAZINE LUIZA PARC 03/04,152.00\n';
      const prev = await upload('/import/preview', { name: 'f.csv', content: csv }, { target_type: 'card', target_id: String(cardId) });
      const row = prev.body.rows[0];
      expect(row.installment).toMatchObject({ no: 3, total: 4 });
      expect(row.duplicate).toMatchObject({ level: 'possible', status: 'scheduled' });
      expect(row.action).toBe('link');
      const before = (await cardTxs()).length;
      const c = await commit([{ ...row, link_to_id: row.duplicate.id }], { invoice_due_date: '2026-12-05' });
      expect(c.body).toMatchObject({ created: 0, linked: 1 });
      const txs = await cardTxs();
      expect(txs).toHaveLength(before); // nada novo
      const p3 = txs.find((t) => t.installment_no === 3)!;
      expect(p3).toMatchObject({ is_projected: false, status: 'paid', total_cents: 15200, needs_review: true, description: 'MAGAZINE LUIZA PARC 03/04' });
      expect(p3.review_note).toMatch(/mudou/);
      expect(txs.filter((t) => t.is_projected).map((t) => t.installment_no)).toEqual([4]);

      // Importar de novo a mesma parcela já confirmada: duplicata exata.
      const again = await upload('/import/preview', { name: 'f.csv', content: csv }, { target_type: 'card', target_id: String(cardId) });
      expect(again.body.rows[0].duplicate.level).toBe('exact');
      expect(again.body.rows[0].action).toBe('skip');
    });

    it('parcela de compra antiga: cai na fatura informada, na data de fechamento, com aviso', async () => {
      const csv = 'date,title,amount\n2026-08-12,LOJA ANTIGA PARC 05/07,100.00\n';
      const prev = await upload('/import/preview', { name: 'f.csv', content: csv }, { target_type: 'card', target_id: String(cardId) });
      const c = await commit(prev.body.rows, { invoice_due_date: '2027-01-05' });
      expect(c.body.created).toBe(1);
      const txs = (await cardTxs()).filter((t) => t.installment_total === 7);
      const real = txs.find((t) => !t.is_projected)!;
      expect(real).toMatchObject({ installment_no: 5, occurred_on: '2026-12-25', needs_review: true });
      expect(real.review_note).toMatch(/12\/08\/2026/);
      expect(txs.filter((t) => t.is_projected).map((t) => t.installment_no).sort()).toEqual([6, 7]);
    });

    it('duas compras parceladas na mesma loja com valores diferentes não se confundem', async () => {
      const csv = 'date,title,amount\n2026-09-15,LOJA DUPLA PARC 02/06,100.00\n2026-09-04,LOJA DUPLA PARC 02/06,40.00\n';
      const prev = await upload('/import/preview', { name: 'f.csv', content: csv }, { target_type: 'card', target_id: String(cardId) });
      expect(prev.body.rows.map((r: { action: string }) => r.action)).toEqual(['create', 'create']);
      expect(prev.body.rows[1].note).toMatch(/Outra compra parcelada/);
      const c = await commit(prev.body.rows, { invoice_due_date: '2026-11-05' });
      expect(c.body.created).toBe(2);
      const mine = (await cardTxs()).filter((t) => t.description.startsWith('LOJA DUPLA'));
      const groups = new Set(mine.map((t) => t.installment_group));
      expect(groups.size).toBe(2);
      for (const g of groups) {
        const parts = mine.filter((t) => t.installment_group === g);
        expect(parts.map((t) => t.installment_no).sort()).toEqual([2, 3, 4, 5, 6]);
      }

      // Importar de novo: as duas linhas são duplicatas exatas, nenhuma some por engano.
      const again = await upload('/import/preview', { name: 'f.csv', content: csv }, { target_type: 'card', target_id: String(cardId) });
      expect(again.body.rows.map((r: { duplicate: { level: string } }) => r.duplicate.level)).toEqual(['exact', 'exact']);

      // Na fatura seguinte, a parcela 3 de R$ 40 confirma a prevista da compra de R$ 40 (e não a de R$ 100).
      const next = await upload('/import/preview', { name: 'f.csv', content: 'date,title,amount\n2026-09-04,LOJA DUPLA PARC 03/06,40.00\n' }, { target_type: 'card', target_id: String(cardId) });
      const target = mine.find((t) => t.installment_no === 3 && t.total_cents === 4000)!;
      expect(next.body.rows[0].duplicate).toMatchObject({ level: 'possible', id: target.id });
    });

    it('compra importada antes sem parcelamento volta a ser parcela ao vincular, sem duplicar', async () => {
      // Reproduz o estrago de versões antigas: a segunda compra igual da loja ficou como compra comum.
      const { pool } = await import('../src/db.js');
      const plain = (await cardTxs()).find((t) => t.description.startsWith('LOJA DUPLA') && t.installment_no === 2 && t.total_cents === 4000)!;
      await pool.query('delete from transactions where installment_group = $1 and is_projected', [plain.installment_group]);
      await pool.query('update transactions set installment_no = null, installment_total = null, installment_group = null where id = $1', [plain.id]);
      const before = (await cardTxs()).length;

      const csv = 'date,title,amount\n2026-09-15,LOJA DUPLA PARC 02/06,100.00\n2026-09-04,LOJA DUPLA PARC 02/06,40.00\n';
      const prev = await upload('/import/preview', { name: 'f.csv', content: csv }, { target_type: 'card', target_id: String(cardId) });
      const [first, second] = prev.body.rows;
      expect(first.action).toBe('skip');
      expect(second).toMatchObject({ action: 'link', link_default: true });
      expect(second.duplicate).toMatchObject({ level: 'possible', id: plain.id });
      expect(second.note).toMatch(/sem parcelamento/);

      const c = await commit([{ ...second, link_to_id: second.duplicate.id }], { invoice_due_date: '2026-11-05' });
      expect(c.body).toMatchObject({ created: 0, linked: 1 });
      const mine = (await cardTxs()).filter((t) => t.description.startsWith('LOJA DUPLA'));
      const fixed = mine.find((t) => t.id === plain.id)!;
      expect(fixed).toMatchObject({ installment_no: 2, installment_total: 6, is_projected: false });
      expect(mine.filter((t) => t.installment_group === fixed.installment_group && t.is_projected).map((t) => t.installment_no).sort()).toEqual([3, 4, 5, 6]);
      expect((await cardTxs()).length).toBe(before + 4); // só as 4 parcelas previstas; nada duplicado
      expect(new Set(mine.map((t) => t.installment_group)).size).toBe(2);
    });

    it('compra parcelada digitada à mão; apagar "esta e as próximas"; editar as próximas', async () => {
      const mk = (description: string) => json('POST', '/transactions', {
        type: 'expense', description, card_id: cardId, occurred_on: '2026-11-10', total_cents: 9000, installment_total: 3,
      });
      const a = await mk('Notebook');
      expect(a.status).toBe(201);
      expect(a.body).toMatchObject({ installment_no: 1, installment_total: 3, is_projected: false });
      const group = (await cardTxs()).filter((t) => t.installment_group === a.body.installment_group);
      expect(group.map((t) => t.installment_no).sort()).toEqual([1, 2, 3]);
      expect(group.filter((t) => t.is_projected).every((t) => t.total_cents === 9000)).toBe(true);
      // Mesma compra de novo: bloqueada (parcelas iguais já existem).
      expect((await mk('Notebook')).status).toBe(409);
      // Parcela atual maior que o total é recusada.
      expect((await json('POST', '/transactions', { type: 'expense', description: 'X', card_id: cardId, occurred_on: '2026-11-10', total_cents: 100, installment_total: 3, installment_no: 4 })).status).toBe(400);

      // Corrige o valor da parcela 1 e leva às próximas previstas.
      expect((await json('PATCH', `/transactions/${a.body.id}?scope=following`, { total_cents: 9500, my_share_cents: 9500 })).status).toBe(200);
      const edited = (await cardTxs()).filter((t) => t.installment_group === a.body.installment_group);
      expect(edited.map((t) => t.total_cents)).toEqual([9500, 9500, 9500]);

      // Parcelamento não pode ser trocado por PATCH.
      const patchTotal = await json('PATCH', `/transactions/${a.body.id}`, { installment_total: 10 });
      expect((await json('GET', `/transactions/${a.body.id}`)).body.installment_total).toBe(3);
      expect(patchTotal.status).toBe(200);

      expect((await json('DELETE', `/transactions/${a.body.id}?scope=following`)).status).toBe(204);
      expect((await cardTxs()).filter((t) => t.installment_group === a.body.installment_group)).toHaveLength(0);
    });

    it('apagar a importação também remove as parcelas projetadas dela', async () => {
      const csv = 'date,title,amount\n2026-11-12,CELULAR PARC 01/03,200.00\n';
      const prev = await upload('/import/preview', { name: 'f.csv', content: csv }, { target_type: 'card', target_id: String(cardId) });
      const c = await commit(prev.body.rows);
      const group = (await cardTxs()).filter((t) => t.description.startsWith('CELULAR'));
      expect(group).toHaveLength(3);
      expect((await json('DELETE', `/data/imports/${c.body.batch_id}`)).status).toBe(200);
      expect((await cardTxs()).filter((t) => t.description.startsWith('CELULAR'))).toHaveLength(0);
    });
  });

  describe('recorrência: aplicar mudanças aos meses futuros', () => {
    it('atualiza só o que está previsto e não foi editado à mão; prévia não grava nada', async () => {
      const body = {
        description: 'Academia', type: 'expense', frequency: 'monthly', day_of_month: 10, start_month: '2027-01', total_cents: 10000,
      };
      const rec = await json('POST', '/recurring', body);
      expect(rec.status).toBe(201);
      for (const m of ['2027-01', '2027-02', '2027-03']) await json('POST', `/months/${m}/ensure`);
      const find = async () => (await json('GET', '/transactions?q=Academia')).body as Record<string, any>[];
      expect(await find()).toHaveLength(3);
      const patch = (b: Record<string, unknown>) => json('PATCH', `/recurring/${rec.body.id}`, { ...body, ...b });

      // Sem apply: só a recorrência muda (comportamento antigo).
      await patch({ total_cents: 11000 });
      expect((await find()).map((t) => t.total_cents)).toEqual([10000, 10000, 10000]);

      // Prévia: conta, mas não grava.
      const dry = await patch({ total_cents: 12000, apply: 'future_unpaid', dry_run: true, from_month: '2027-01' });
      expect(dry.body).toMatchObject({ dry_run: true, propagated: { updated: 3, removed: 0 } });
      expect((await json('GET', '/recurring')).body.find((r: { id: number }) => r.id === rec.body.id).total_cents).toBe(11000);
      expect((await find()).map((t) => t.total_cents)).toEqual([10000, 10000, 10000]);

      // Fevereiro editado à mão e março já pago não são tocados.
      const txs = (await find()).sort((a, b) => a.month_ref.localeCompare(b.month_ref));
      await json('PATCH', `/transactions/${txs[1].id}`, { total_cents: 10500, my_share_cents: 10500 });
      await json('PATCH', `/transactions/${txs[2].id}`, { status: 'paid', paid_on: '2027-03-10' });
      const res = await patch({ total_cents: 12000, apply: 'future_unpaid', from_month: '2027-01' });
      expect(res.body.propagated).toEqual({ updated: 1, removed: 0 });
      const after = (await find()).sort((a, b) => a.month_ref.localeCompare(b.month_ref));
      expect(after.map((t) => t.total_cents)).toEqual([12000, 10500, 10000]);
      expect(after[1].manually_edited).toBe(true);

      // Dia e descrição também propagam; pausar remove os previstos que sobram.
      await patch({ total_cents: 12000, day_of_month: 15, description: 'Academia Smart', apply: 'future_unpaid', from_month: '2027-01' });
      const jan = (await json('GET', '/transactions?q=Academia Smart&month=2027-01')).body[0];
      expect(jan).toMatchObject({ due_date: '2027-01-15' });
      const off = await patch({ description: 'Academia Smart', active: false, apply: 'future_unpaid', from_month: '2027-01' });
      expect(off.body.propagated).toEqual({ updated: 0, removed: 1 });
      expect((await json('GET', '/transactions?q=Academia')).body).toHaveLength(2); // editado e pago permanecem
    });
  });

  describe('aprendizado local: regras aprendidas', () => {
    let cardId: number;
    let lazer: number;
    let mercado: number;
    const text = (desc: string, valor: string) => `02/11 ${desc} ${valor}`;
    const preview = async (desc: string, valor = '80,00') => {
      const r = await json('POST', '/import/preview-text', { target_type: 'card', target_id: cardId, ref_month: '2026-11', origin: 'pdf', text: text(desc, valor) });
      expect(r.status).toBe(200);
      return r.body.rows[0] as Record<string, any>;
    };
    const commitRow = (row: Record<string, any>, extra: Record<string, unknown>) =>
      json('POST', '/import/commit', {
        target_type: 'card', target_id: cardId, source_kind: 'pdf',
        rows: [{ date: row.date, description: row.description, abs_cents: row.abs_cents, direction: row.direction, type: 'expense', action: 'create', hash: row.hash, ...extra }],
      });

    it('aprende com a correção, aplica na próxima importação e não guarda valor nem data', async () => {
      cardId = (await json('POST', '/cards', { name: 'Cartão Regras', last4: '1111', closing_day: 25, due_day: 5 })).body.id;
      const cats = (await json('GET', '/categories')).body as { id: number; slug: string }[];
      lazer = cats.find((c) => c.slug === 'lazer')!.id;
      mercado = cats.find((c) => c.slug === 'mercado')!.id;

      const first = await preview('ACADEMIA BOA FORMA 0042');
      expect(first.category_id).toBeNull();
      expect(first.learned).toBeNull();

      // Sem "lembrar", nada é aprendido.
      expect((await commitRow(first, { category_id: lazer })).status).toBe(201);
      expect((await json('GET', '/rules')).body).toHaveLength(0);

      const second = await preview('ACADEMIA BOA FORMA 0042', '81,00');
      expect((await commitRow(second, { category_id: lazer, remember: true })).status).toBe(201);
      const rules = (await json('GET', '/rules')).body as Record<string, any>[];
      expect(rules).toHaveLength(1);
      expect(rules[0]).toMatchObject({ kind: 'card', pattern: 'academia boa forma', category_id: lazer, type: 'expense', use_count: 1 });
      // Privacidade: nada de valor, data ou texto do extrato na regra.
      expect(Object.keys(rules[0]).sort()).toEqual(['category_id', 'category_name', 'created_at', 'id', 'ignore', 'kind', 'last_used_at', 'pattern', 'type', 'use_count']);
      expect(rules[0].pattern).not.toMatch(/\d/); // sem valor, data ou código do extrato

      const next = await preview('Academia Boa Forma 7781', '99,90');
      expect(next.category_id).toBe(lazer);
      expect(next.learned).toMatchObject({ id: rules[0].id, uses: 1 });
      expect(next.note).toContain('aprendida');

      // Corrigir de novo reforça a regra (muda a categoria e conta mais um uso).
      await commitRow(next, { category_id: mercado, remember: true });
      const again = (await json('GET', '/rules')).body[0];
      expect(again).toMatchObject({ category_id: mercado, use_count: 2 });
    });

    it('editar e apagar uma regra muda as próximas sugestões', async () => {
      const [rule] = (await json('GET', '/rules')).body as { id: number }[];
      expect((await json('PATCH', `/rules/${rule.id}`, { category_id: lazer })).status).toBe(200);
      expect((await preview('ACADEMIA BOA FORMA 1')).category_id).toBe(lazer);
      expect((await json('PATCH', `/rules/${rule.id}`, { ignore: true })).status).toBe(200);
      expect((await preview('ACADEMIA BOA FORMA 1')).action).toBe('skip');

      expect((await json('DELETE', `/rules/${rule.id}`)).status).toBe(200);
      expect((await json('DELETE', `/rules/${rule.id}`)).status).toBe(404);
      expect((await json('GET', '/rules')).body).toHaveLength(0);
      const gone = await preview('ACADEMIA BOA FORMA 1');
      expect(gone.category_id).toBeNull();
      expect(gone.learned).toBeNull();
    });

    it('regra criada à mão passa pelo mesmo normalizador; nome sem letras é recusado', async () => {
      expect((await json('POST', '/rules', { kind: 'card', pattern: '12345' })).status).toBe(400);
      const ok = await json('POST', '/rules', { kind: 'card', pattern: 'Loja Do Bairro 99', category_id: mercado });
      expect(ok.status).toBe(201);
      expect(ok.body.pattern).toBe('loja bairro');
    });
  });

  describe('aprendizado: semelhança de nomes e edição em Lançamentos', () => {
    let accountId: number;
    let alimentacao: number;
    let transporte: number;
    type Row = Record<string, any>;
    const rulesOf = async () => (await json('GET', '/rules')).body as Row[];
    const mk = async (description: string, extra: Row = {}) =>
      (await json('POST', '/transactions', { type: 'expense', description, account_id: accountId, occurred_on: '2026-11-12', total_cents: 5000, ...extra })).body as Row;
    const previewAccount = async (desc: string) => {
      const csv = `Data;Histórico;Valor\n12/11/2026;${desc};-12,00`;
      const r = await upload('/import/preview', { name: 'e.csv', content: csv }, { target_type: 'account', target_id: String(accountId) });
      expect(r.status).toBe(200);
      return r.body.rows[0] as Row;
    };

    it('aprende ao editar a categoria só quando você pede (remember)', async () => {
      accountId = (await json('POST', '/accounts', { name: 'Conta Semelhança' })).body.id;
      const cats = (await json('GET', '/categories')).body as { id: number; slug: string }[];
      alimentacao = cats.find((c) => c.slug === 'alimentacao')!.id;
      transporte = cats.find((c) => c.slug === 'transporte')!.id;

      const a = await mk('CONFEITARIA DO ZE 123');
      expect((await json('PATCH', `/transactions/${a.id}`, { category_id: alimentacao })).status).toBe(200);
      expect((await rulesOf()).filter((r) => r.kind === 'account')).toHaveLength(0);

      const b = await json('PATCH', `/transactions/${a.id}`, { category_id: alimentacao, remember: true });
      expect(b.status).toBe(200);
      expect(b.body).not.toHaveProperty('remember');
      const rule = (await rulesOf()).find((r) => r.kind === 'account');
      expect(rule).toMatchObject({ pattern: 'confeitaria ze', category_id: alimentacao, type: 'expense' });
      expect(rule!.pattern).not.toMatch(/\d/);
    });

    it('nome parecido só é sugerido com 2 regras da mesma categoria; importação marca "parecido com"', async () => {
      // Com uma regra só, "Confeitaria Doce Lar" (1 de 2 palavras em comum) não ganha categoria.
      expect((await previewAccount('CONFEITARIA DOCE LAR')).category_id).toBeNull();

      const second = await mk('CONFEITARIA SOL 9');
      await json('PATCH', `/transactions/${second.id}`, { category_id: alimentacao, remember: true });
      const row = await previewAccount('CONFEITARIA DOCE LAR');
      expect(row.category_id).toBe(alimentacao);
      expect(row.similar).toMatchObject({ pattern: 'confeitaria' });
      expect(row.needs_review).toBe(true);
      expect(row.note).toContain('semelhança');

      // Regra exata continua valendo mais que a parecida.
      const x = await mk('CONFEITARIA DOCE LAR 77');
      await json('PATCH', `/transactions/${x.id}`, { category_id: transporte, remember: true });
      const exact = await previewAccount('CONFEITARIA DOCE LAR');
      expect(exact.category_id).toBe(transporte);
      expect(exact.learned).toBeTruthy();
      expect(exact.similar).toBeNull();
    });

    it('aplica as regras aos antigos sem categoria: dry run não grava e nunca mexe em quem já tem categoria', async () => {
      const old1 = await mk('CONFEITARIA DOCE LAR 5');
      const old2 = await mk('CONFEITARIA SOL 88');
      const withCat = await mk('CONFEITARIA SOL 89', { category_id: transporte });
      const other = await mk('OFICINA XYZ');
      const get = async (id: number) => (await json('GET', `/transactions/${id}`)).body as Row;

      const dry = await json('POST', '/rules/apply', { dry_run: true });
      expect(dry.status).toBe(200);
      expect(dry.body.matched).toBe(2);
      expect(dry.body.updated).toBe(0);
      expect((await get(old1.id)).category_id).toBeNull();

      const real = await json('POST', '/rules/apply', { dry_run: false });
      expect(real.body).toMatchObject({ matched: 2, updated: 2 });
      expect((await get(old1.id)).category_id).toBe(transporte); // regra exata "confeitaria doce lar"
      expect((await get(old2.id)).category_id).toBe(alimentacao); // regra exata "confeitaria sol"
      expect((await get(withCat.id)).category_id).toBe(transporte); // já tinha categoria
      expect((await get(other.id)).category_id).toBeNull(); // sem regra
      expect((await get(old1.id)).manually_edited).toBeFalsy();
      expect((await json('POST', '/rules/apply', { dry_run: false })).body.matched).toBe(0);
    });
  });

  describe('previsão dos próximos meses (faturas)', () => {
    type Row = Record<string, any>;
    let cardId: number;
    let months: string[];
    const outlook = async (n = 3) => (await json('GET', `/overview/outlook?months=${n}`)).body as { from: string; months: Row[] };
    const mine = (m: Row) => (m.invoices as Row[]).find((i) => i.card_id === cardId);

    it('valida os parâmetros', async () => {
      expect((await json('GET', '/overview/outlook?months=0')).status).toBe(400);
      expect((await json('GET', '/overview/outlook?months=7')).status).toBe(400);
      expect((await json('GET', '/overview/outlook?from=xx')).status).toBe(400);
    });

    it('estima a fatura pela média das últimas fechadas, separa o que já está lançado e cria a fatura que ainda não existe', async () => {
      const { monthOf, addMonths, todayISO } = await import('../src/lib.js');
      const now = monthOf(todayISO());
      months = [0, 1, 2].map((i) => addMonths(now, i));
      // Fechamento no último dia do mês (31 vira o fim do mês) para o teste não depender do dia em que roda.
      cardId = (await json('POST', '/cards', { name: 'Cartão Previsão', closing_day: 31, due_day: 15 })).body.id;
      const buy = (month: string, day: string, cents: number) =>
        json('POST', '/transactions', { type: 'expense', description: 'COMPRA PREVISAO', card_id: cardId, occurred_on: `${month}-${day}`, total_cents: cents });
      for (const back of [3, 2, 1]) expect((await buy(addMonths(now, -back), '10', 100000)).status).toBe(201);
      expect((await buy(now, '01', 30000)).status).toBe(201); // fatura aberta que vence no mês seguinte

      const r = await outlook();
      expect(r.months.map((m) => m.month)).toEqual(months);
      // Fatura que vence no mês seguinte: lançado 300,00, média das 3 fechadas 1.000,00.
      expect(mine(r.months[1])).toMatchObject({ basis: 'estimate', committed_cents: 30000, estimated_cents: 100000, history_count: 3, avg_variable_cents: 100000 });
      // Mês depois dele: nenhuma compra lançada, estimada só pela média.
      expect(mine(r.months[2])).toMatchObject({ invoice_id: null, basis: 'estimate', committed_cents: 0, estimated_cents: 100000 });
      expect(r.months[1].estimated_cents).toBeGreaterThanOrEqual(100000);
      expect(r.months[1].committed_cents).toBeLessThan(r.months[1].estimated_cents);
      expect(r.months[1].has_estimates).toBe(true);
    });

    it('total confirmado da fatura vira o valor real, sem estimativa', async () => {
      const inv = (await json('GET', `/invoices?card_id=${cardId}`)).body.invoices.find((i: Row) => i.due_date.startsWith(months[1]));
      expect((await json('PATCH', `/invoices/${inv.id}`, { statement_total_cents: 123400 })).status).toBe(200);
      const r = await outlook();
      expect(mine(r.months[1])).toMatchObject({ basis: 'confirmed', committed_cents: 123400, estimated_cents: 123400 });
    });

    it('conferência: valida o mês, aponta total confirmado que não bate e mantém a previsão fechando com a visão do mês', async () => {
      expect((await json('GET', '/overview/checks?month=xx')).status).toBe(400);
      const r = await json('GET', `/overview/checks?month=${months[1]}`);
      expect(r.status).toBe(200);
      const codes = (r.body.checks as Row[]).map((c) => c.code);
      // Total confirmado 1.234,00 contra compras lançadas de 300,00.
      expect(codes).toContain('invoice_sum_mismatch');
      expect((r.body.checks as Row[])[0]).toMatchObject({ level: 'bad' });
      // As duas contas de "ainda vai sair" fecham (sem divergência).
      expect(codes).not.toContain('outlook_mismatch');
      expect(r.body.total).toBeGreaterThan(r.body.passed);
      // Mês vazio e isolado: responde sem erro, só com os avisos esperados.
      const empty = await json('GET', '/overview/checks?month=2031-07');
      expect(empty.status).toBe(200);
      expect((empty.body.checks as Row[]).map((c) => c.code)).toContain('no_income');
    });

    it('pagamento solto da conta recebe sugestão de fatura (mesmo valor, vencimento próximo) e o vínculo marca a fatura como paga', async () => {
      const accountId = (await json('POST', '/accounts', { name: 'Conta Vínculo' })).body.id;
      const list = async () => (await json('GET', `/invoices?card_id=${cardId}`)).body;
      const inv = (await list()).invoices.find((i: Row) => i.due_date.startsWith(months[1]));
      const paidOn = `${months[1]}-14`; // um dia antes do vencimento (dia 15)
      const p = await json('POST', '/transactions', {
        type: 'invoice_payment', description: 'PAGAMENTO CARTAO CREDITO', account_id: accountId, paid_on: paidOn, occurred_on: paidOn, status: 'paid', total_cents: 123400,
      });
      expect(p.status).toBe(201);

      const before = (await list()).unlinked_payments.find((x: Row) => x.id === p.body.id);
      expect(before).toMatchObject({ account_name: 'Conta Vínculo', suspicious: false, suggestion: { invoice_id: inv.id, confidence: 'alta' } });
      expect(before.candidate_invoice_ids).toContain(inv.id);
      // As opções vêm de todos os cartões, mesmo filtrando por um só.
      expect((await list()).linkable_invoices.some((i: Row) => i.id === inv.id)).toBe(true);

      expect((await json('PATCH', `/transactions/${p.body.id}`, { invoice_id: inv.id })).status).toBe(200);
      const after = await list();
      expect(after.unlinked_payments.find((x: Row) => x.id === p.body.id)).toBeUndefined();
      expect(after.invoices.find((i: Row) => i.id === inv.id)).toMatchObject({ status: 'paid' });
    });

    it('valor parcial da fatura aberta: cria a fatura, entra na previsão, é validado e o total confirmado o substitui', async () => {
      const { todayISO } = await import('../src/lib.js');
      const card = (await json('POST', '/cards', { name: 'Cartão Parcial', closing_day: 28, due_day: 5 })).body;
      const put = (partial_cents: number | null, extra: Row = {}) => json('PUT', '/invoices/partial', { card_id: card.id, partial_cents, ...extra });
      const list = async () => (await json('GET', `/invoices?card_id=${card.id}`)).body.invoices as Row[];

      expect((await put(-1)).status).toBe(400);
      const first = await put(250000);
      expect(first.status).toBe(200);
      expect(first.body.partial_on).toBe(todayISO());
      let invoices = await list();
      expect(invoices).toHaveLength(1);
      expect(invoices[0]).toMatchObject({ id: first.body.id, partial_total_cents: 250000, amount_cents: 250000, amount_estimated: true, lines_count: 0 });

      // Entra no que já está lançado da previsão do mês de vencimento, sem aviso de fatura desatualizada.
      const dueMonth = invoices[0].due_date.slice(0, 7);
      const ofCard = async () => ((await json('GET', `/overview/outlook?from=${dueMonth}&months=1`)).body.months[0].invoices as Row[]).find((i) => i.card_name === 'Cartão Parcial')!;
      expect(await ofCard()).toMatchObject({ committed_cents: 250000, estimated_cents: 250000, is_stale: false });

      // Atualizar reaproveita a mesma fatura; remover e informar de novo também.
      expect((await put(300000)).body.id).toBe(first.body.id);
      expect((await put(null)).body.partial_total_cents).toBeNull();
      expect((await list())[0]).toMatchObject({ partial_total_cents: null, amount_cents: 0 });
      expect((await put(300000)).status).toBe(200);
      // Outro cartão não pode mexer na fatura deste.
      expect((await put(1000, { invoice_id: first.body.id, card_id: card.id + 999 })).status).toBe(404);

      // Compra lançada menor que o parcial: vale o parcial. Relatório sem descrições por padrão; com `lines=1` passa por redact.
      const purchase = await json('POST', '/transactions', { type: 'expense', description: 'COMPRA joao@exemplo.com', card_id: card.id, occurred_on: todayISO(), total_cents: 1000 });
      expect(purchase.status).toBe(201);
      expect((await list())[0]).toMatchObject({ id: first.body.id, amount_cents: 300000, lines_count: 1 });
      const plain = (await json('GET', `/overview/report?month=${dueMonth}`)).body;
      const row = (plain.invoices as Row[]).find((i) => i.card === 'Cartão Parcial')!;
      expect(row).toMatchObject({ partial_total_cents: 300000, amount_cents: 300000, lines_count: 1 });
      expect(row.lines).toBeUndefined();
      expect(JSON.stringify(plain)).not.toContain('joao@exemplo.com');
      const full = (await json('GET', `/overview/report?month=${dueMonth}&lines=1`)).body;
      const lines = (full.invoices as Row[]).find((i) => i.card === 'Cartão Parcial')!.lines as Row[];
      expect(lines).toHaveLength(1);
      expect(lines[0].description).toBe('COMPRA [EMAIL]');
      expect((await json('GET', '/overview/report?month=xx')).status).toBe(400);

      // Total confirmado substitui o parcial, e a partir daí o parcial é recusado.
      expect((await json('PATCH', `/invoices/${first.body.id}`, { statement_total_cents: 280000 })).status).toBe(200);
      expect((await list())[0]).toMatchObject({ partial_total_cents: null, partial_on: null, amount_cents: 280000, amount_estimated: false });
      expect((await put(300000)).status).toBe(400);

      // Alerta de limite mensal: vermelho quando o já lançado passa, some ao remover o limite.
      expect((await json('PUT', '/settings', { monthly_limit_cents: 0 })).status).toBe(400);
      expect((await json('PUT', '/settings', { monthly_limit_cents: 100000 })).status).toBe(200);
      expect((await json('GET', '/settings')).body.monthly_limit_cents).toBe(100000);
      const over = ((await json('GET', `/overview/checks?month=${dueMonth}`)).body.checks as Row[]).find((c) => c.code === 'over_limit');
      expect(over).toMatchObject({ level: 'bad' });
      expect((await json('PUT', '/settings', { monthly_limit_cents: null })).status).toBe(200);
      expect((await json('GET', '/settings')).body.monthly_limit_cents).toBeNull();
      expect(((await json('GET', `/overview/checks?month=${dueMonth}`)).body.checks as Row[]).some((c) => c.code === 'over_limit')).toBe(false);

      await json('DELETE', `/transactions/${purchase.body.id}`);
      expect((await json('DELETE', `/cards/${card.id}`)).status).toBe(204);
    });
  });

  describe('previsão: contas recorrentes de meses ainda não abertos', () => {
    type Row = Record<string, any>;
    it('inclui a recorrência como estimada e não duplica quando o mês é aberto', async () => {
      const desc = 'Conta Fixa Previsão Teste';
      const rec = await json('POST', '/recurring', {
        description: desc, type: 'expense', frequency: 'monthly', day_of_month: 12, start_month: '2027-02', end_month: '2027-02', total_cents: 123400,
      });
      expect(rec.status).toBe(201);
      const feb = async () => ((await json('GET', '/overview/outlook?from=2026-12&months=3')).body.months as Row[]).find((m) => m.month === '2027-02')!;
      const find = (m: Row) => (m.other_items as Row[]).filter((i) => i.label === desc);

      const before = await feb();
      expect(find(before)).toEqual([{ key: expect.any(String), label: desc, date: '2027-02-12', amount_cents: 123400, estimated: true }]);
      expect(before.has_estimates).toBe(true);

      // Aberto o mês, o lançamento existe: aparece uma vez só (agora como lançamento real, não estimado).
      expect((await json('POST', '/months/2027-02/ensure')).status).toBe(200);
      const after = await feb();
      expect(find(after)).toHaveLength(1);
      expect(find(after)[0]).toMatchObject({ amount_cents: 123400, estimated: false });

      // Mês pulado de propósito não volta como estimativa.
      for (const t of (await json('GET', '/transactions?month=2027-02')).body as Row[]) {
        if (t.description === desc) await json('DELETE', `/transactions/${t.id}`);
      }
      expect(find(await feb())).toHaveLength(0);
      expect((await json('DELETE', `/recurring/${rec.body.id}`)).status).toBe(204);
    });
  });

  describe('reserva de emergência', () => {
    type Row = Record<string, any>;
    const reserve = async () => (await json('GET', '/overview/reserve')).body as Row;

    it('soma só poupança e investimento como reserva, projeta 6 meses e guarda o piso', async () => {
      const before = await reserve();
      const acc = await json('POST', '/accounts', { name: 'Reserva Teste', kind: 'savings', balance_cents: 500000, balance_date: '2026-11-19' });
      expect(acc.status).toBe(201);

      const r = await reserve();
      expect(r.has_balance).toBe(true);
      expect(r.reserve_cents).toBe((before.reserve_cents ?? 0) + 500000);
      expect(r.total_cents).toBe((before.total_cents ?? 0) + 500000);
      expect(r.months).toHaveLength(6);
      expect(r.months[0]).toMatchObject({ is_current: true, inflow_carried: false });
      expect((r.months as Row[]).slice(1).every((m) => !m.is_current)).toBe(true);
      // Cada mês parte do saldo do anterior: saldo = anterior + entradas − saídas.
      let running = r.total_cents as number;
      for (const m of r.months as Row[]) {
        running += m.inflow_cents - m.outflow_cents;
        expect(m.balance_cents).toBe(running);
      }

      // Piso: valida, guarda, devolve e remove.
      expect((await json('PUT', '/settings', { reserve_floor_cents: 0 })).status).toBe(400);
      expect((await json('PUT', '/settings', { reserve_floor_cents: 300000 })).status).toBe(200);
      expect((await json('GET', '/settings')).body.reserve_floor_cents).toBe(300000);
      expect((await reserve()).floor_cents).toBe(300000);
      expect((await json('PUT', '/settings', { reserve_floor_cents: null })).status).toBe(200);
      expect((await json('GET', '/settings')).body.reserve_floor_cents).toBeNull();
      expect((await reserve()).floor_cents).toBeNull();

      expect((await json('DELETE', `/accounts/${acc.body.id}`)).status).toBe(204);
      expect((await reserve()).reserve_cents).toBe(before.reserve_cents);
    });
  });

  describe('plano de retirada da reserva e tendência entra × sai', () => {
    type Row = Record<string, any>;
    const plan = async (month: string) => await json('GET', `/overview/withdrawal-plan?month=${month}`);

    it('valida o mês e só monta plano para o mês atual e o seguinte', async () => {
      expect((await plan('xx')).status).toBe(400);
      const old = (await plan('2020-01')).body as Row;
      expect(old).toMatchObject({ has_plan: false, certain_cents: 0, extra_normal_cents: 0, cards: [] });
      expect(old.scenarios).toHaveLength(5);
    });

    it('o cenário de 0% é o que já é certo, e o de 100% soma o que ainda deve entrar nas faturas abertas', async () => {
      const p = (await plan('2026-12')).body as Row;
      expect(p.has_plan).toBe(true);
      const by = Object.fromEntries((p.scenarios as Row[]).map((s) => [s.pct, s]));
      expect(by[0]).toMatchObject({ extra_cents: 0, need_cents: p.certain_cents });
      expect(by[100].extra_cents).toBe(p.extra_normal_cents);
      expect(by[100].need_cents).toBe(p.certain_cents + p.extra_normal_cents);
      const needs = (p.scenarios as Row[]).map((s) => s.need_cents as number);
      expect([...needs].sort((a, b) => a - b)).toEqual(needs);
      // O total certo bate com a visão do mês (o que sai menos o que entra).
      const ov = (await json('GET', '/overview?month=2026-12')).body as Row;
      expect(p.certain_cents).toBe(ov.cash_summary.shortfall_cents);
      for (const c of p.cards as Row[]) expect(['confirmed', 'open', 'closed_unconfirmed']).toContain(c.state);
      expect(Array.isArray(p.reminders)).toBe(true);
    });

    it('onde está o buraco: a escada bate com o caixa do mês e só existe para o mês atual e o seguinte', async () => {
      expect((await json('GET', '/overview/hole?month=xx')).status).toBe(400);
      const old = (await json('GET', '/overview/hole?month=2020-01')).body as Row;
      expect(old).toMatchObject({ has_data: false, accounts_cents: 0, result_cents: 0 });
      const h = (await json('GET', '/overview/hole?month=2026-12')).body as Row;
      expect(h.has_data).toBe(true);
      expect(h.room_cents).toBe(h.income_cents - h.accounts_cents - h.cards_paid_cents - h.card_installments_cents);
      expect(h.result_cents).toBe(h.room_cents - h.card_purchases_cents);
      expect(h.expected_result_cents).toBe(h.result_cents - h.extra_expected_cents);
      // O resultado é o mesmo "falta cobrir / sobra" da Visão do mês.
      const ov = (await json('GET', '/overview?month=2026-12')).body as Row;
      expect(h.result_cents).toBe(ov.cash_summary.result_cents);
      const items = (h.accounts_items as Row[]).map((i) => i.amount_cents as number);
      expect([...items].sort((a, b) => b - a)).toEqual(items);
    });

    it('tendência: meses passados (real) e futuros (previsão), com entra − sai = diferença', async () => {
      expect((await json('GET', '/overview/trend?back=9')).status).toBe(400);
      expect((await json('GET', '/overview/trend?back=x')).status).toBe(400);
      // Dados próprios do teste: uma conta com saldo (a previsão só existe com saldo) e um salário no mês atual.
      const acc = await json('POST', '/accounts', { name: 'Tendência Teste', kind: 'savings', balance_cents: 900000, balance_date: '2026-11-19' });
      const pay = await json('POST', '/transactions', {
        type: 'income', description: 'SALARIO TENDENCIA', account_id: acc.body.id, occurred_on: '2026-11-18', total_cents: 700000, status: 'paid',
      });
      expect(pay.status).toBe(201);

      const t = (await json('GET', '/overview/trend?back=2')).body as { from: string; months: Row[] };
      expect(t.months.filter((m) => m.is_current)).toHaveLength(1);
      expect(t.months.filter((m) => m.kind === 'forecast')).toHaveLength(5);
      const cur = t.months.find((m) => m.is_current) as Row;
      expect(cur).toMatchObject({ kind: 'real', month: '2026-11' });
      expect(cur.income_cents).toBeGreaterThanOrEqual(700000);
      const kinds = t.months.map((m) => m.kind);
      expect(kinds.lastIndexOf('real')).toBeLessThan(kinds.indexOf('forecast'));
      for (const m of t.months) {
        expect(m.gap_cents).toBe(m.income_cents - m.outflow_cents);
        expect(m.kind === 'forecast' ? m.cost_mine_cents === null : typeof m.cost_mine_cents === 'number').toBe(true);
      }
      const months = t.months.map((m) => m.month);
      expect([...months].sort()).toEqual(months);

      expect((await json('DELETE', `/transactions/${pay.body.id}`)).status).toBe(204);
      expect((await json('DELETE', `/accounts/${acc.body.id}`)).status).toBe(204);
    });
  });

  describe('orçamento, comparação e assinaturas', () => {
    type Row = Record<string, any>;
    let accountId: number;
    let transporte: number;
    let receita: number;
    const spend = async (description: string, month: string, cents: number, categoryId: number | null) =>
      (await json('POST', '/transactions', {
        type: 'expense', description, account_id: accountId, occurred_on: `${month}-10`, total_cents: cents, category_id: categoryId,
      })).body as Row;

    it('orçamento: só categoria de despesa, teto positivo, e aparece no mês com o status', async () => {
      accountId = (await json('POST', '/accounts', { name: 'Conta Orçamento' })).body.id;
      const cats = (await json('GET', '/categories')).body as { id: number; slug: string; kind: string }[];
      transporte = cats.find((c) => c.slug === 'transporte')!.id;
      receita = cats.find((c) => c.kind === 'income')!.id;

      expect((await json('PUT', `/budgets/${receita}`, { limit_cents: 1000 })).status).toBe(400);
      expect((await json('PUT', `/budgets/${transporte}`, { limit_cents: 0 })).status).toBe(400);
      expect((await json('PUT', '/budgets/999999', { limit_cents: 1000 })).status).toBe(404);
      expect((await json('PUT', `/budgets/${transporte}`, { limit_cents: 20000 })).status).toBe(200);
      expect((await json('PUT', `/budgets/${transporte}`, { limit_cents: 30000 })).body.limit_cents).toBe(30000);
      expect((await json('GET', '/budgets')).body).toMatchObject([{ category_id: transporte, limit_cents: 30000 }]);

      // Mês isolado: sem gasto o teto aparece zerado; com gasto vira "perto" e depois "estourou".
      const cat = async () => (await json('GET', '/overview?month=2031-05')).body.spending.by_category.find((c: Row) => c.category_id === transporte);
      expect(await cat()).toMatchObject({ used_cents: 0, budget_cents: 30000, status: 'ok' });
      await spend('CORRIDAS 1', '2031-05', 25000, transporte);
      expect(await cat()).toMatchObject({ used_cents: 25000, remaining_cents: 5000, status: 'near' });
      await spend('CORRIDAS 2', '2031-05', 6000, transporte);
      expect(await cat()).toMatchObject({ used_cents: 31000, remaining_cents: -1000, status: 'over' });
      expect((await json('GET', '/overview?month=2031-05')).body.spending.budget_summary).toMatchObject({ count: 1, over_count: 1 });
    });

    it('remover o orçamento tira o status da categoria', async () => {
      expect((await json('DELETE', `/budgets/${transporte}`)).status).toBe(200);
      expect((await json('DELETE', `/budgets/${transporte}`)).status).toBe(404);
      const c = (await json('GET', '/overview?month=2031-05')).body.spending.by_category.find((x: Row) => x.category_id === transporte);
      expect(c).toMatchObject({ budget_cents: null, status: null });
      // Deixa um orçamento para o teste de "apagar tudo" provar que ele também é removido.
      expect((await json('PUT', `/budgets/${transporte}`, { limit_cents: 1000 })).status).toBe(200);
      expect((await json('GET', '/data/summary')).body.budgets).toBe(1);
    });

    it('comparação: média dos meses anteriores com gastos e variação por categoria', async () => {
      // 2031-05 já tem 31000 de transporte (acima). Os 3 meses anteriores: 10000, 20000 e 0 (sem gastos).
      await spend('ONIBUS A', '2031-04', 10000, transporte);
      await spend('ONIBUS B', '2031-03', 20000, transporte);
      const r = (await json('GET', '/overview/compare?month=2031-05')).body;
      expect(r).toMatchObject({ month: '2031-05', available: true, partial: true, months_used: ['2031-04', '2031-03'], avg_cents: 15000, current_cents: 31000, diff_cents: 16000 });
      expect(r.categories[0]).toMatchObject({ category_id: transporte, avg_cents: 15000, diff_cents: 16000 });
      expect(r.top_increases[0].category_id).toBe(transporte);
      // Sem nenhum mês anterior com gasto, não há o que comparar.
      expect((await json('GET', '/overview/compare?month=2031-01')).body).toMatchObject({ available: false });
      expect((await json('GET', '/overview/compare?month=xx')).status).toBe(400);
    });

    it('assinaturas: lista o que se repete todo mês e não inclui o que já é recorrência', async () => {
      const { monthOf, addMonths, todayISO } = await import('../src/lib.js');
      const now = monthOf(todayISO());
      for (const back of [2, 1, 0]) await spend('STREAMING TESTE 99', addMonths(now, -back), 3990, transporte);
      const r = (await json('GET', '/subscriptions')).body;
      const sub = r.items.find((i: Row) => i.merchant === 'streaming teste');
      expect(sub).toMatchObject({ months_count: 3, typical_cents: 3990, last_month: now });
      expect(r.total_monthly_cents).toBeGreaterThanOrEqual(3990);
      expect(Object.keys(sub.draft).sort()).toEqual(['account_id', 'category_id', 'day_of_month', 'description', 'total_cents']);

      // Depois de criar a recorrência, o item sai da lista de sugestões.
      const rec = await json('POST', '/recurring', {
        description: 'Streaming Teste', type: 'expense', frequency: 'monthly', day_of_month: 10, total_cents: 3990,
        start_month: addMonths(now, 1), category_id: transporte,
      });
      expect(rec.status).toBe(201);
      expect((await json('GET', '/subscriptions')).body.items.some((i: Row) => i.merchant === 'streaming teste')).toBe(false);
    });
  });

  describe('IA opcional (Anthropic simulada)', () => {
    let cardId: number;
    const text = 'Titular CPF 123.456.789-01 e-mail eu@exemplo.com\n02/11 MERCADO CENTRAL 120,50\n03/11 LOJA NOVA 45,00\nTotal 165,50';
    const call = () => json('POST', '/import/ai-text', { target_type: 'card', target_id: cardId, ref_month: '2026-11', origin: 'ocr', text });
    const aiReply = (lancamentos: unknown[]) => new Response(JSON.stringify({ content: [{ type: 'tool_use', name: 'registrar_lancamentos', input: { lancamentos } }] }), { status: 200 });
    const good = [
      { date: '2026-11-02', description: 'MERCADO CENTRAL', amount_cents: 12050, direction: 'out', category_slug: 'mercado' },
      { date: '2026-11-03', description: 'LOJA NOVA', amount_cents: 4500, direction: 'out', category_slug: 'compras' },
    ];
    let config: Awaited<typeof import('../src/config.js')>['config'];
    const original = {} as Record<string, unknown>;

    beforeAll(async () => {
      ({ config } = await import('../src/config.js'));
      Object.assign(original, { key: config.anthropicApiKey, limit: config.aiMonthlyLimit });
    });
    afterAll(() => {
      vi.unstubAllGlobals();
      config.anthropicApiKey = original.key as string | undefined;
      config.aiMonthlyLimit = original.limit as number;
    });

    it('vem desligada e exige chave no servidor; nunca chama a rede nesses casos', async () => {
      cardId = (await json('POST', '/cards', { name: 'Cartão IA', last4: '2222', closing_day: 25, due_day: 5 })).body.id;
      const net = vi.fn();
      vi.stubGlobal('fetch', net);
      expect((await json('GET', '/settings')).body.ai).toMatchObject({ enabled: false, calls: 0 });
      expect((await call()).status).toBe(403);

      expect((await json('PUT', '/settings', { ai_enabled: true })).status).toBe(200);
      config.anthropicApiKey = undefined;
      expect((await json('GET', '/settings')).body.ai).toMatchObject({ enabled: true, available: false });
      expect((await call()).status).toBe(503);
      expect(net).not.toHaveBeenCalled();
      expect((await json('GET', '/settings')).body.ai.calls).toBe(0);
    });

    it('propõe linhas desmarcadas, anonimiza o texto e conta o uso; a chave nunca aparece', async () => {
      config.anthropicApiKey = 'sk-ant-segredo';
      config.aiMonthlyLimit = 3;
      const net = vi.fn(async () => aiReply(good));
      vi.stubGlobal('fetch', net);

      const r = await call();
      expect(r.status).toBe(200);
      expect(r.body.pdf).toMatchObject({ confidence: 'low', stats: { reader: 'ai' } });
      expect(r.body.pdf.warnings.join(' ')).toContain('IA');
      expect(r.body.rows).toHaveLength(2);
      for (const row of r.body.rows) expect(row).toMatchObject({ ai: true, action: 'skip' }); // nada entra sem revisão
      const cats = (await json('GET', '/categories')).body as { id: number; slug: string }[];
      expect(r.body.rows[0].category_id).toBe(cats.find((c) => c.slug === 'mercado')!.id);

      const sent = ((net.mock.calls[0] as unknown[])[1] as RequestInit).body as string;
      expect(sent).toContain('[CPF]');
      expect(sent).toContain('[EMAIL]');
      expect(sent).not.toMatch(/123\.456\.789|exemplo\.com/);
      expect(JSON.stringify((await json('GET', '/settings')).body)).not.toContain('sk-ant');
      expect((await json('GET', '/settings')).body.ai).toMatchObject({ calls: 1, limit: 3 });

      // Nada foi gravado: só a revisão e o commit do usuário criam lançamentos.
      expect((await json('GET', '/transactions?q=LOJA NOVA')).body).toHaveLength(0);
    });

    it('resposta inválida ou valor inventado não importa nada, e o uso é contado', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ content: [{ type: 'text', text: 'oi' }] }), { status: 200 })));
      expect((await call()).status).toBe(502);
      vi.stubGlobal('fetch', vi.fn(async () => aiReply([{ ...good[0], amount_cents: 99900 }, { ...good[1], amount_cents: 88800 }])));
      expect((await call()).status).toBe(422);
      expect((await json('GET', '/settings')).body.ai.calls).toBe(3);
    });

    it('respeita o limite mensal sem chamar a rede', async () => {
      const net = vi.fn();
      vi.stubGlobal('fetch', net);
      const r = await call();
      expect(r.status).toBe(429);
      expect(r.body.error).toContain('Limite');
      expect(net).not.toHaveBeenCalled();
      expect((await json('PUT', '/settings', { ai_enabled: false })).status).toBe(200);
    });
  });

  describe('resumo do mês com IA (Anthropic simulada)', () => {
    let config: Awaited<typeof import('../src/config.js')>['config'];
    const original = {} as Record<string, unknown>;
    const summary = () => json('POST', '/overview/summary?month=2032-05');
    const reply = (input: unknown) => new Response(JSON.stringify({ content: [{ type: 'tool_use', name: 'registrar_resumo', input }] }), { status: 200 });
    const sentContent = (net: ReturnType<typeof vi.fn>) =>
      JSON.parse(((net.mock.calls[0] as unknown[])[1] as RequestInit).body as string).messages[0].content as string;
    const fact = (content: string, label: string) => content.match(new RegExp(`- ${label}: (.+)`))![1];

    beforeAll(async () => {
      ({ config } = await import('../src/config.js'));
      Object.assign(original, { key: config.anthropicApiKey, limit: config.aiMonthlyLimit });
      const account = (await json('POST', '/accounts', { name: 'Conta Segredo Resumo' })).body.id;
      const cats = (await json('GET', '/categories')).body as { id: number; slug: string }[];
      const mercado = cats.find((c) => c.slug === 'mercado')!.id;
      const post = (description: string, month: string, cents: number) =>
        json('POST', '/transactions', { type: 'expense', description, account_id: account, occurred_on: `${month}-10`, total_cents: cents, category_id: mercado });
      await post('PADARIA SECRETA 77', '2032-05', 30000);
      await post('PADARIA SECRETA 78', '2032-04', 10000);
      await json('PUT', `/budgets/${mercado}`, { limit_cents: 20000 });
    });
    afterAll(() => {
      vi.unstubAllGlobals();
      config.anthropicApiKey = original.key as string | undefined;
      config.aiMonthlyLimit = original.limit as number;
    });

    it('desligada, sem chave ou no limite: recusa sem chamar a rede nem gastar uso', async () => {
      const net = vi.fn();
      vi.stubGlobal('fetch', net);
      config.anthropicApiKey = 'sk-ant-segredo';
      await json('PUT', '/settings', { ai_enabled: false });
      expect((await summary()).status).toBe(403);
      await json('PUT', '/settings', { ai_enabled: true });
      config.anthropicApiKey = undefined;
      expect((await summary()).status).toBe(503);
      config.anthropicApiKey = 'sk-ant-segredo';
      config.aiMonthlyLimit = 0;
      expect((await summary()).status).toBe(429);
      expect((await json('POST', '/overview/summary?month=xx')).status).toBe(400);
      expect(net).not.toHaveBeenCalled();
    });

    it('envia só agregados (nunca descrições nem nome da conta), devolve o texto e os fatos enviados, e conta o uso', async () => {
      config.aiMonthlyLimit = 100;
      const calls = (await json('GET', '/settings')).body.ai.calls as number;
      const net = vi.fn(async (_url: string, init: RequestInit) => {
        const content = JSON.parse(init.body as string).messages[0].content as string;
        const total = fact(content, 'Custo total do mês \\(minha parte\\)');
        const avg = fact(content, 'Média dos meses anteriores');
        return reply({ resumo: `Neste mês você gastou ${total}, acima da média de ${avg}.`, destaques: ['Mercado estourou o orçamento.'], sugestoes: ['Reveja o limite de Mercado.'] });
      });
      vi.stubGlobal('fetch', net);

      const r = await summary();
      expect(r.status).toBe(200);
      expect(r.body.resumo).toContain('R$ 300,00');
      expect(r.body.resumo).toContain('R$ 100,00');
      expect(r.body.facts.length).toBeGreaterThan(5);
      expect(JSON.stringify(r.body)).not.toContain('sk-ant');

      const sent = ((net.mock.calls[0] as unknown[])[1] as RequestInit).body as string;
      expect(sent).toContain('Mercado');
      expect(sent).toContain('R$ 300,00');
      expect(sent).not.toMatch(/PADARIA|SECRETA|Segredo|2032-05-10/); // nada de descrição, conta ou data
      expect(sent).toContain('estourou o limite');
      expect((await json('GET', '/settings')).body.ai.calls).toBe(calls + 1);
    });

    it('número inventado ou resposta fora do formato: descarta o texto, mas o uso é contado', async () => {
      const calls = (await json('GET', '/settings')).body.ai.calls as number;
      vi.stubGlobal('fetch', vi.fn(async () => reply({ resumo: 'Você gastou R$ 999,99 no mês.', destaques: [], sugestoes: [] })));
      const bad = await summary();
      expect(bad.status).toBe(422);
      expect(bad.body.error).toContain('número');
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ content: [{ type: 'text', text: 'oi' }] }), { status: 200 })));
      expect((await summary()).status).toBe(502);
      expect((await json('GET', '/settings')).body.ai.calls).toBe(calls + 2);
      await json('PUT', '/settings', { ai_enabled: false });
    });
  });

  describe('login (API com autenticação ligada)', () => {
    it('exige token válido de e-mail autorizado; /health é público', async () => {
      const { publicKey, privateKey } = await generateKeyPair('ES256');
      const issuer = 'https://proj.supabase.co/auth/v1';
      const { buildApp } = await import('../src/server.js');
      const secured = await buildApp({ auth: { disabled: false, issuer, key: publicKey, algorithms: ['ES256'], allowedEmails: ['eu@exemplo.com'], requireMfa: false } });
      const token = (email: string, exp = '1h') =>
        new SignJWT({ email }).setProtectedHeader({ alg: 'ES256' }).setSubject('u1').setIssuer(issuer).setAudience('authenticated').setIssuedAt().setExpirationTime(exp).sign(privateKey);
      const get = async (url: string, bearer?: string) =>
        secured.inject({ method: 'GET', url, headers: bearer ? { authorization: `Bearer ${bearer}` } : {} });

      expect((await get('/api/health')).statusCode).toBe(200);
      for (const url of ['/api/overview?month=2026-11', '/api/transactions', '/api/accounts', '/api/data/summary']) {
        expect((await get(url)).statusCode).toBe(401);
      }
      expect((await get('/api/accounts', 'lixo')).statusCode).toBe(401);
      expect((await get('/api/accounts', await token('eu@exemplo.com', '-1m'))).statusCode).toBe(401);
      expect((await get('/api/accounts', await token('intruso@exemplo.com'))).statusCode).toBe(403);
      const ok = await get('/api/accounts', await token('EU@exemplo.com'));
      expect(ok.statusCode).toBe(200);
      expect(ok.headers['cache-control']).toBe('no-store');
      // Também protege escrita e importação.
      expect((await secured.inject({ method: 'POST', url: '/api/data/wipe', payload: { confirm: 'APAGAR TUDO' } })).statusCode).toBe(401);
      await secured.close();
    });
  });

  it('apagar tudo exige confirmação explícita', async () => {
    expect((await json('GET', '/data/summary')).body.learned_rules).toBeGreaterThan(0);
    expect((await json('POST', '/data/wipe', {})).status).toBe(400);
    expect((await json('POST', '/data/wipe', { confirm: 'APAGAR TUDO' })).status).toBe(200);
    // A regra criada à mão no bloco de aprendizado também é apagada.
    expect((await json('GET', '/data/summary')).body).toMatchObject({ transactions: 0, accounts: 0, cards: 0, learned_rules: 0, budgets: 0 });
  });

  it('depois de apagar tudo, os dados iniciais podem ser carregados de novo', async () => {
    const { seed } = await import('../src/seed.js');
    expect(await seed()).toBe(true);
    expect((await json('GET', '/data/summary')).body.transactions).toBe(10);
  });
});
