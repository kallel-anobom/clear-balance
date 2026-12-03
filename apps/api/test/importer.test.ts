import { describe, expect, it } from 'vitest';
import { parseCsv } from '../src/importer/csv.js';
import { isStatementPaymentLine, normalizeUsDecimals, parseStatementText } from '../src/importer/pdf.js';
import { fingerprint, suggest } from '../src/importer/classify.js';

const buf = (s: string) => Buffer.from(s, 'utf8');

describe('CSV', () => {
  it('extrato de conta com ; e valores em formato brasileiro', () => {
    const csv = 'Data;Histórico;Valor\n03/11/2026;PIX ENVIADO MERCADO LIVRE;-1.234,56\n05/11/2026;SALARIO;8.000,00\n06/11/2026;SALDO DO DIA;\n';
    const r = parseCsv(buf(csv), { kind: 'account' });
    expect(r.needs_mapping).toBe(false);
    expect(r.rows).toEqual([
      { date: '2026-11-03', description: 'PIX ENVIADO MERCADO LIVRE', abs_cents: 123456, direction: 'out', uncertain_reason: null },
      { date: '2026-11-05', description: 'SALARIO', abs_cents: 800000, direction: 'in', uncertain_reason: null },
    ]);
    expect(r.skipped).toBe(1);
  });

  it('fatura de cartão: positivo é compra, negativo é crédito', () => {
    const csv = 'date,title,amount\n2026-11-02,Padaria,25.90\n2026-11-04,Pagamento recebido,-500.00\n';
    const r = parseCsv(buf(csv), { kind: 'card' });
    expect(r.rows.map((x) => [x.description, x.direction, x.abs_cents])).toEqual([
      ['Padaria', 'out', 2590],
      ['Pagamento recebido', 'in', 50000],
    ]);
    const inv = parseCsv(buf(csv), { kind: 'card', invertSign: true });
    expect(inv.rows[0].direction).toBe('in');
  });

  it('colunas separadas de crédito e débito e linhas de resumo antes do cabeçalho', () => {
    const csv = 'Extrato da conta\nPeríodo: novembro\nData;Descrição;Crédito;Débito\n01/11/2026;Depósito;100,00;\n02/11/2026;Tarifa;;12,50\n';
    const r = parseCsv(buf(csv), { kind: 'account' });
    expect(r.rows.map((x) => [x.direction, x.abs_cents])).toEqual([['in', 10000], ['out', 1250]]);
  });

  it('pede mapeamento quando não reconhece as colunas', () => {
    const r = parseCsv(buf('a;b;c\nx;y;z\n'), { kind: 'account' });
    expect(r.needs_mapping).toBe(true);
    expect(r.rows).toHaveLength(0);
  });

  it('aceita Latin-1', () => {
    const latin = Buffer.from('Data;Histórico;Valor\n03/11/2026;Farmácia;-10,00\n', 'latin1');
    expect(parseCsv(latin, { kind: 'account' }).rows[0].description).toBe('Farmácia');
  });
});

describe('PDF (texto extraído)', () => {
  const card = `FATURA CARTÃO
Vencimento 05/12/2026
05/11 MERCADO CENTRAL 120,50
10/11 UBER *TRIP 23,40
28/10 PARC LOJA X 02/03 56,10
Total da fatura 200,00
`;
  it('lê compras, ano pelo mês de referência e confere o total', () => {
    const r = parseStatementText(card, { kind: 'card', refMonth: '2026-11' });
    expect(r.rows.map((x) => [x.date, x.abs_cents])).toEqual([
      ['2026-11-05', 12050],
      ['2026-11-10', 2340],
      ['2026-10-28', 5610],
    ]);
    expect(r.detected_total_cents).toBe(20000);
    expect(r.detected_due_date).toBe('2026-12-05');
    expect(r.reconciliation_cents).toBe(0);
    expect(r.confidence).toBe('ok');
  });

  it('compra de dezembro numa fatura de janeiro fica no ano anterior', () => {
    const r = parseStatementText('30/12 LOJA 10,00\n', { kind: 'card', refMonth: '2027-01' });
    expect(r.rows[0].date).toBe('2026-12-30');
  });

  it('baixa confiança quando o total não bate', () => {
    const r = parseStatementText(card.replace('200,00', '999,00'), { kind: 'card', refMonth: '2026-11' });
    expect(r.confidence).toBe('low');
    expect(r.reconciliation_cents).toBe(79900);
  });

  it('extrato sem sinal: direção desconhecida exige revisão manual', () => {
    const r = parseStatementText('05/11/2026 PIX FULANO 50,00\n06/11/2026 SALDO DO DIA 1.000,00\n', { kind: 'account', refMonth: '2026-11' });
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].direction).toBeNull();
    expect(r.rows[0].uncertain_reason).toMatch(/entrada ou saída/);
  });

  it('com sinal explícito (C/D) a direção é conhecida', () => {
    const r = parseStatementText('05/11/2026 PIX 50,00 D\n06/11/2026 DEPOSITO 70,00 C\n', { kind: 'account', refMonth: '2026-11' });
    expect(r.rows.map((x) => x.direction)).toEqual(['out', 'in']);
  });

  it('fatura com sinal de menos tipográfico (−): pagamento e crédito não viram compra e o total fecha', () => {
    const text = [
      'Total a pagar R$ 250,00',
      'Pagamento em 09 OUT −R$ 100,00',
      '02 OUT •••• 1234 Loja Exemplo R$ 200,00',
      '03 OUT IOF de volta de Compra Teste −R$ 4,54',
      '03 OUT •••• 1234 Outra Loja R$ 54,54',
      '09 OUT Pagamento em 09 OUT −R$ 100,00',
    ].join('\n');
    const r = parseStatementText(text, { kind: 'card', refMonth: '2026-11' });
    expect(r.rows.map((x) => [x.direction, x.abs_cents])).toEqual([['out', 20000], ['in', 454], ['out', 5454], ['in', 10000]]);
    expect(r.rows[0].description).toBe('Loja Exemplo'); // sem o "•••• 1234"
    expect(r.detected_total_cents).toBe(25000);
    expect(r.reconciliation_cents).toBe(0);
    expect(r.confidence).toBe('ok');
  });

  it('compra em moeda estrangeira: o valor em reais vem em linha separada', () => {
    const text = ['Total a pagar R$ 129,74', '21 OUT •••• 1234 Loja Internacional', 'Cotação: USD 1 = R$ 5,18', 'R$ 129,74'].join('\n');
    const r = parseStatementText(text, { kind: 'card', refMonth: '2026-11' });
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ abs_cents: 12974, direction: 'out' });
    expect(r.reconciliation_cents).toBe(0);
  });

  it('vários "Total a pagar" (simulação de parcelamento): vale o que fecha com as linhas', () => {
    const text = [
      'Parcele esta fatura com juros',
      'valor Total a Pagar R$ 3.768,52',
      'Total a Pagar',
      'R$ 100,00',
      '3 06/10 LOJA EXEMPLO 01/03 60,00',
      '04/10 OUTRA LOJA 40,00',
    ].join('\n');
    const r = parseStatementText(text, { kind: 'card', refMonth: '2026-10' });
    expect(r.rows.map((x) => x.abs_cents)).toEqual([6000, 4000]); // o "3" é a coluna Compra, "01/03" é a parcela
    expect(r.detected_total_cents).toBe(10000);
    expect(r.reconciliation_cents).toBe(0);
  });

  it('extrato com descrição em várias linhas, saldo do dia e saídas marcadas com "-"', () => {
    const text = [
      'Data Lançamentos Valor (R$) Saldo (R$)',
      '16/11/2026 1.000,00',
      '16/11/2026 PIX RECEBIDO FULANO TESTE 300,00',
      '16/11/2026 PIX ENVIADO BELTRANO',
      'DE TESTE',
      '-50,00',
      '-- 1 of 2 --',
      '13/11/2026 PAGAMENTO DE BOLETO EXEMPLO -20,00',
      '13/11/2026 TRANSFERENCIA SEM PISTA 10,00',
      '12/11/2026 TARIFA EXEMPLO -1,00',
    ].join('\n');
    const r = parseStatementText(text, { kind: 'account', refMonth: '2026-11' });
    expect(r.candidate_lines).toBe(5); // a linha de saldo do dia não conta
    expect(r.rows.map((x) => [x.date, x.direction, x.abs_cents])).toEqual([
      ['2026-11-16', 'in', 30000],
      ['2026-11-16', 'out', 5000],
      ['2026-11-13', 'out', 2000],
      ['2026-11-13', 'in', 1000],
      ['2026-11-12', 'out', 100],
    ]);
    expect(r.rows[0].uncertain_reason).toBeNull(); // "RECEBIDO" confirma a entrada
    expect(r.rows[3].uncertain_reason).toMatch(/sem sinal/); // entrada sem confirmação no texto: pede conferência
    expect(r.rows[1].description).toBe('PIX ENVIADO BELTRANO DE TESTE');
  });

  it('fatura aberta com ponto decimal, parcelamento em coluna, moeda estrangeira e descrição quebrada', () => {
    const text = [
      'Fatura Aberta - Dezembro/2026',
      'Data \tLançamento \tParcelamento \tValor \tTitularidade',
      '09/11/2026 \tPagamento Debito Automatico \tR$ \t-1,000.00 \tTitular',
      '18/11/2026 \tLoja Exemplo \tParcela 1 de 3 \tR$ \t202.78 \tTitular',
      '17/11/2026 \tMercado Teste \tR$ \t90.50 \tTitular',
      '16/11/2026 \tServico Exterior \tR$ \t112.75 \tUSD 18,95',
      '16/11/2026 \tIof Internacional - Servico Exterior \tR$ \t3.95 \tTitular',
      '15/11/2026 \tIof Internacional - Outro Servico',
      '\tExterior \tR$ \t4.10 \tTitular',
      '14/11/2026 \tEstorno Mensalidade \tR$ \t-33.25 \tTitular',
      'Subtotal \tR$ \t380.83',
      'Cartão \tValor (parcial) \tVencimento',
      'Azul Visa - final 0000 \tR$ \t380.83 \t09/12/2026',
    ].join('\n');
    const r = parseStatementText(text, { kind: 'card', refMonth: '2026-12' });
    expect(r.rows.map((x) => [x.abs_cents, x.direction])).toEqual([
      [100000, 'in'],
      [20278, 'out'],
      [9050, 'out'],
      [11275, 'out'],
      [395, 'out'],
      [410, 'out'],
      [3325, 'in'],
    ]);
    expect(r.rows[5].description).toBe('Iof Internacional - Outro Servico Exterior');
    expect(r.rows.every((x) => x.uncertain_reason === null)).toBe(true);
    expect(r.detected_total_cents).toBe(38083);
    expect(r.detected_due_date).toBe('2026-12-09');
    expect(r.reconciliation_cents).toBe(0); // o pagamento do débito automático fica fora da soma
    expect(r.confidence).toBe('ok');
  });

  it('fatura fechada do Itaú: ignora parcelas futuras, soma o repasse de IOF no total e o débito automático', () => {
    const text = [
      'Total da fatura anterior 100,00',
      'Pagamento efetuado em 09/11/2026 -100,00',
      'Lançamentos atuais 300,00',
      'Total desta fatura 300,00',
      'Total a pagar R$ 350,00 -',
      'Vencimento: 09/12/2026',
      'Pagamentos efetuados',
      '09/11 PAGAMENTO DEB AUTOMATIC -100,00',
      'Total dos pagamentos -100,00',
      'Lançamentos: compras e saques',
      'DATA ESTABELECIMENTO VALOR EM R$',
      '18/11 LOJA UM 150,00',
      'alimentacao CIDADE',
      '17/11 LOJA DOIS 02/03 100,00',
      'Lançamentos internacionais',
      '03/11 SERVICO EXTERIOR 40,00',
      '10,00 USD 10,00',
      'Dólar de Conversão R$ 4,00',
      'Total transações inter. em R$ 40,00',
      'Repasse de IOF em R$ 10,00',
      'Total lançamentos inter. em R$ 50,00',
      'Total dos lançamentos atuais 300,00',
      'Compras parceladas - próximas faturas',
      'DATA ESTABELECIMENTO VALOR EM R$',
      '17/01 LOJA DOIS 03/03 100,00',
      'Total para próximas faturas 100,00',
      'Limites de crédito Valor em R$',
    ].join('\n');
    const r = parseStatementText(text, { kind: 'card', refMonth: '2026-12' });
    expect(r.rows.filter((x) => !isStatementPaymentLine(x.description)).map((x) => x.abs_cents)).toEqual([15000, 10000, 4000]);
    expect(r.detected_total_cents).toBe(30000); // vale o "Total desta fatura", não o "Total a pagar" com encargos
    expect(r.detected_due_date).toBe('2026-12-09');
    expect(r.reconciliation_cents).toBe(0);
    expect(r.confidence).toBe('ok');
  });

  it('fatura do Nubank com atraso: crédito de atraso e encerramento de dívida não contam; juros, multa e IOF entram', () => {
    const text = [
      'Data de vencimento: 09 DEZ 2026',
      'Total a pagar R$ 120,00',
      'TRANSAÇÕES DE 02 NOV A 02 DEZ',
      '05 NOV •••• 1234 Loja Teste R$ 100,00',
      'Pagamentos e Financiamentos -R$ 480,00',
      '11 NOV Pagamento em 11 NOV −R$ 500,00',
      '09 NOV Crédito de atraso −R$ 500,00',
      '09 NOV Saldo em atraso',
      '• Saldo em aberto de R$ 500,00.',
      'R$ 500,00',
      '11 NOV IOF de atraso',
      'Referente ao valor em aberto de R$ 500,00 de 11/11/2026 (Valor original:',
      'R$ 510,00)',
      'R$ 5,00',
      '11 NOV Juros de dívida encerrada R$ 30,00',
      '11 NOV Juros de atraso',
      'Referente ao valor em aberto de R$ 500,00 de 11/11/2026',
      'R$ 5,00',
      '11 NOV Encerramento de dívida −R$ 30,00',
      '11 NOV Multa de atraso',
      'Referente ao valor em aberto de R$ 500,00 de 11/11/2026',
      'R$ 10,00',
    ].join('\n');
    const r = parseStatementText(text, { kind: 'card', refMonth: '2026-12' });
    expect(r.detected_due_date).toBe('2026-12-09');
    expect(r.detected_total_cents).toBe(12000);
    expect(r.reconciliation_cents).toBe(0);
    expect(r.rows.find((x) => x.description === 'IOF de atraso')?.abs_cents).toBe(500);
    expect(r.rows.find((x) => x.description === 'Multa de atraso')?.abs_cents).toBe(1000);
    expect(isStatementPaymentLine('Crédito de atraso')).toBe(true);
    expect(isStatementPaymentLine('Encerramento de dívida')).toBe(true);
    expect(isStatementPaymentLine('Juros de atraso')).toBe(false);
  });

  it('extrato do Itaú: lançamentos futuros (débito agendado) ficam de fora', () => {
    const text = [
      'Extrato conta corrente',
      'Lançamentos futuros',
      'Saídas futuras',
      'Data Lançamentos Descrição Valor (R$) Saldo (R$)',
      '09/12/2026 DÉBITO AUTOMÁTICO FATURA TESTE -300,00',
      'Lançamentos',
      'Data Lançamentos Descrição Valor (R$) Saldo (R$)',
      '03/12/2026 PAGAMENTO DE BOLETO EXEMPLO LTDA -50,00',
      '02/12/2026 PIX RECEBIDO FULANO TESTE 20,00',
      '01/12/2026 PAGAMENTO DE IMPOSTO IOF -2,00',
    ].join('\n');
    const r = parseStatementText(text, { kind: 'account', refMonth: '2026-12' });
    expect(r.rows.map((x) => [x.date, x.direction, x.abs_cents])).toEqual([
      ['2026-12-03', 'out', 5000],
      ['2026-12-02', 'in', 2000],
      ['2026-12-01', 'out', 200],
    ]);
    expect(r.warnings.join(' ')).toMatch(/futuro/);
  });

  it('não converte valores quando o PDF já usa vírgula decimal', () => {
    const text = '10/11/2026 LOJA 1.234,56\n11/11/2026 OUTRA 7,50\n12/11/2026 MAIS 3.10\n13/11/2026 X 4.20\n14/11/2026 Y 5.30';
    expect(normalizeUsDecimals(text)).toBe(text);
  });

  it('não inventa nada quando não reconhece lançamentos', () => {
    const r = parseStatementText('Texto sem tabela\nOutra linha\n', { kind: 'account', refMonth: '2026-11' });
    expect(r.rows).toHaveLength(0);
    expect(r.confidence).toBe('none');
  });
});

describe('classificação', () => {
  const own = ['Fulano de Tal'];
  const s = (description: string, direction: 'in' | 'out', kind: 'account' | 'card' = 'account') =>
    suggest({ description, direction, kind, ownNames: own });

  it('PIX para Fulano de Tal é transferência própria', () => {
    expect(s('PIX ENVIADO FULANO DE TAL', 'out').type).toBe('transfer');
    expect(s('Pix recebido - FULANO DE TAL', 'in').type).toBe('transfer');
  });
  it('pagamento de fatura na conta não é despesa', () => {
    expect(s('PAGAMENTO FATURA CARTAO', 'out').type).toBe('invoice_payment');
  });
  it('pagamento recebido dentro da fatura é ignorado por padrão', () => {
    expect(s('Pagamento recebido', 'in', 'card').skip_by_default).toBe(true);
  });
  it('débito automático e saldo da fatura anterior dentro da fatura não entram como compra nem como crédito', () => {
    expect(s('Pagamento Debito Automatico', 'in', 'card').skip_by_default).toBe(true);
    expect(s('Valor pendente do mês anterior', 'out', 'card').skip_by_default).toBe(true);
    expect(s('Saldo da fatura anterior', 'out', 'card').skip_by_default).toBe(true);
    // Compra comum não é afetada.
    expect(s('Supermercado Central', 'out', 'card').skip_by_default).toBe(false);
  });
  it('juros do cheque especial são despesa; pagamento do cheque especial não', () => {
    expect(s('JUROS LIMITE DA CONTA', 'out')).toMatchObject({ type: 'expense', category_slug: 'juros-tarifas' });
    expect(s('PAGAMENTO CHEQUE ESPECIAL', 'out').type).toBe('overdraft_payment');
  });
  it('fingerprint estável e sensível a ocorrência', () => {
    const a = fingerprint('acc:1', '2026-11-03', 1000, 'Café  Central', 0);
    expect(fingerprint('acc:1', '2026-11-03', 1000, 'cafe central', 0)).toBe(a);
    expect(fingerprint('acc:1', '2026-11-03', 1000, 'cafe central', 1)).not.toBe(a);
  });
});
