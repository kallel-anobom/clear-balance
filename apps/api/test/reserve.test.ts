import { describe, expect, it } from 'vitest';
import { computeReserve, runwayEndsIn, type ReserveAccount, type ReserveMonthInput } from '../src/services/reserve.js';

const acc = (kind: ReserveAccount['kind'], balance_cents: number | null, name = 'Conta'): ReserveAccount => ({ name, kind, balance_cents });
const month = (m: string, outflow_cents: number, inflow_cents: number, extra: Partial<ReserveMonthInput> = {}): ReserveMonthInput => ({
  month: m, outflow_cents, inflow_cents, is_current: false, has_estimates: false, ...extra,
});

describe('computeReserve', () => {
  it('sem saldo informado não existe projeção (nada é inventado)', () => {
    const r = computeReserve({ accounts: [acc('checking', null)], floor_cents: null, months: [month('2031-01', 100, 0)], typical_income_cents: 0 });
    expect(r).toMatchObject({ has_balance: false, total_cents: null, level: 'unknown', months: [] });
  });

  it('separa a reserva (poupança/investimento) das demais contas e soma o cheque especial como negativo', () => {
    const r = computeReserve({
      accounts: [acc('checking', -976052), acc('savings', 3100000), acc('investment', 100000), acc('cash', null)],
      floor_cents: null, months: [], typical_income_cents: 0,
    });
    expect(r).toMatchObject({ reserve_cents: 3200000, other_cents: -976052, total_cents: 2223948 });
  });

  it('projeta mês a mês: + entradas − saídas, e marca quando passa do piso e quando zera', () => {
    const r = computeReserve({
      accounts: [acc('savings', 1_000_000)],
      floor_cents: 400_000,
      typical_income_cents: 0,
      months: [month('2031-01', 700_000, 300_000), month('2031-02', 700_000, 300_000), month('2031-03', 700_000, 300_000)],
    });
    expect(r.months.map((m) => m.balance_cents)).toEqual([600_000, 200_000, -200_000]);
    expect(r.months.map((m) => m.level)).toEqual(['ok', 'warn', 'bad']);
    expect(r.first_below_floor).toBe('2031-02');
    expect(r.first_negative).toBe('2031-03');
    expect(r.level).toBe('bad');
  });

  it('repete o último salário nos meses futuros sem salário lançado, mas nunca no mês atual', () => {
    const r = computeReserve({
      accounts: [acc('savings', 1_000_000)], floor_cents: null, typical_income_cents: 1_100_000,
      months: [month('2031-01', 500_000, 0, { is_current: true }), month('2031-02', 1_000_000, 0)],
    });
    expect(r.months[0]).toMatchObject({ inflow_cents: 0, inflow_carried: false, balance_cents: 500_000 });
    expect(r.months[1]).toMatchObject({ inflow_cents: 1_100_000, inflow_carried: true, balance_cents: 600_000 });
  });

  it('o ritmo usa só meses inteiros (o mês atual é parcial) e diz quantos meses o dinheiro dura até o piso', () => {
    const r = computeReserve({
      accounts: [acc('savings', 3_100_000)], floor_cents: 1_000_000, typical_income_cents: 0,
      months: [month('2031-01', 100_000, 0, { is_current: true }), month('2031-02', 1_100_000, 100_000), month('2031-03', 1_100_000, 100_000)],
    });
    expect(r.avg_gap_cents).toBe(1_000_000);
    expect(r.runway_months).toBe(2); // (3.100.000 − 1.000.000) / 1.000.000
    expect(runwayEndsIn('2031-01', r.runway_months)).toBe('2031-03');
  });

  it('sobrando dinheiro no mês não há falta nem prazo', () => {
    const r = computeReserve({
      accounts: [acc('savings', 500_000)], floor_cents: null, typical_income_cents: 0,
      months: [month('2031-01', 100_000, 400_000), month('2031-02', 100_000, 400_000)],
    });
    expect(r).toMatchObject({ avg_gap_cents: 0, runway_months: null, level: 'ok' });
  });

  it('alerta quando o ritmo de queda acaba o dinheiro em menos de 3 meses, mesmo que a janela termine no azul', () => {
    const r = computeReserve({
      accounts: [acc('savings', 2_000_000)], floor_cents: null, typical_income_cents: 0,
      months: [month('2031-02', 1_000_000, 0)],
    });
    expect(r.months[0].level).toBe('ok');
    expect(r.runway_months).toBe(2);
    expect(r.level).toBe('warn');
  });

  it('já abaixo do piso: prazo zero', () => {
    const r = computeReserve({
      accounts: [acc('savings', 300_000)], floor_cents: 500_000, typical_income_cents: 0,
      months: [month('2031-02', 200_000, 0)],
    });
    expect(r.runway_months).toBe(0);
    expect(r.months[0].level).toBe('warn');
  });
});
