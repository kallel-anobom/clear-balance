import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api, type ReserveResponse } from './api';
import { Badge, Empty, ErrorBox, Loading, Panel } from './components';
import { brl, monthLabel } from './format';

/** Frase de uma linha com a resposta que importa: o dinheiro aguenta? */
function verdict(r: ReserveResponse): { tone: 'good' | 'warn' | 'bad'; text: string } {
  if (r.first_negative) {
    return { tone: 'bad', text: `Pelo ritmo atual o dinheiro acaba em ${monthLabel(r.first_negative)}. Antes disso, reveja os gastos ou reponha a reserva.` };
  }
  if (r.first_below_floor) {
    return { tone: 'warn', text: `A reserva chega ao piso que você definiu em ${monthLabel(r.first_below_floor)}.` };
  }
  if (r.level === 'warn' && r.runway_months !== null) {
    return { tone: 'warn', text: `Nos próximos meses ainda sobra, mas no ritmo médio o dinheiro dura só mais ${r.runway_months} ${r.runway_months === 1 ? 'mês' : 'meses'}${r.runway_ends_in ? ` (até ${monthLabel(r.runway_ends_in)})` : ''}.` };
  }
  if (r.runway_months !== null) {
    return { tone: 'good', text: `No ritmo médio o dinheiro dura cerca de ${r.runway_months} meses${r.runway_ends_in ? ` (até ${monthLabel(r.runway_ends_in)})` : ''}.` };
  }
  return { tone: 'good', text: 'Nos próximos meses as entradas cobrem as saídas: não é preciso tirar da reserva.' };
}

/**
 * Reserva de emergência: quanto tenho, quanto falta por mês e até quando dura.
 * Soma o saldo das contas (poupança e investimento = reserva; o resto, conta corrente, inclui o cheque especial).
 */
export function ReservePanel() {
  const q = useQuery({ queryKey: ['reserve'], queryFn: () => api.get<ReserveResponse>('/overview/reserve') });
  const title = 'Reserva de emergência: quanto tenho e até quando dura';
  if (q.isLoading) return <Panel title={title}><Loading /></Panel>;
  if (q.error || !q.data) return <Panel title={title}><ErrorBox error={q.error ?? new Error('Sem dados')} /></Panel>;
  const r = q.data;

  if (!r.has_balance) {
    return (
      <Panel title={title}>
        <Empty>Informe o saldo das contas para ver até quando o dinheiro dura. <Link to="/configuracoes">Informar saldo</Link></Empty>
      </Panel>
    );
  }

  const v = verdict(r);
  const hasEstimates = r.months.some((m) => m.has_estimates);
  const carried = r.months.some((m) => m.inflow_carried);
  return (
    <Panel title={title} action={<Link to="/configuracoes" className="small">{r.floor_cents === null ? 'Definir piso' : 'Editar piso'}</Link>}>
      <div className={`alert ${v.tone}`}><strong>{v.text}</strong></div>

      <ul className="kv">
        <li>
          <span>Reserva (poupança e investimento)<br /><small className="muted">Contas do tipo poupança ou investimento. Mude o tipo da conta em Configurações.</small></span>
          <strong>{brl(r.reserve_cents ?? 0)}</strong>
        </li>
        <li>
          <span>Contas correntes e dinheiro<br /><small className="muted">Negativo = cheque especial em uso.</small></span>
          <strong className={(r.other_cents ?? 0) < 0 ? 'neg' : ''}>{brl(r.other_cents ?? 0)}</strong>
        </li>
        <li className="total-row"><span><strong>Dinheiro disponível hoje (somando tudo)</strong></span><strong>{brl(r.total_cents ?? 0)}</strong></li>
        <li>
          <span>Piso de segurança<br /><small className="muted">Abaixo dele o painel avisa. Não bloqueia nada.</small></span>
          <strong>{r.floor_cents === null ? 'não definido' : brl(r.floor_cents)}</strong>
        </li>
        <li>
          <span>Quanto falta por mês, em média<br /><small className="muted">Saídas − entradas, nos meses inteiros da previsão.</small></span>
          <strong className={r.avg_gap_cents > 0 ? 'neg' : ''}>{r.avg_gap_cents > 0 ? brl(r.avg_gap_cents) : 'nada, sobra'}</strong>
        </li>
      </ul>

      <h4 className="subhead">Mês a mês: saldo ao fim de cada mês</h4>
      <ul className="rows">
        {r.months.map((m) => (
          <li className="row" key={m.month}>
            <div className="row-main">
              <strong>{monthLabel(m.month)}{m.is_current && <> <Badge tone="info" title="Só conta o que ainda falta sair e entrar neste mês">mês atual</Badge></>}</strong>
              <div className="row-sub">
                sai {brl(m.outflow_cents)} · entra {brl(m.inflow_cents)}
                {m.inflow_carried && <Badge tone="warn" title="Salário ainda não lançado: repeti o último conhecido">salário repetido</Badge>}
                {m.has_estimates && <Badge tone="warn" title="Inclui faturas estimadas pela média">estimado</Badge>}
              </div>
            </div>
            <div className="row-amount">
              <strong className={m.balance_cents < 0 ? 'neg' : ''}>{brl(m.balance_cents)}</strong>
              {m.level === 'bad' && <Badge tone="bad">zerou</Badge>}
              {m.level === 'warn' && <Badge tone="warn">abaixo do piso</Badge>}
              <small className={m.result_cents < 0 ? 'neg' : 'muted'}>{m.result_cents < 0 ? `−${brl(-m.result_cents)}` : `+${brl(m.result_cents)}`} no mês</small>
            </div>
          </li>
        ))}
      </ul>

      <p className="muted small">
        Parte do saldo informado nas contas e soma, mês a mês, o que entra (salário) e o que sai (contas e faturas que vencem no mês, como em “Quanto vou pagar nos próximos meses”).
        {hasEstimates && ' Faturas ainda abertas entram pela média das últimas 3 faturas fechadas, sem adivinhar compras grandes.'}
        {carried && ' Meses sem salário lançado repetem o último salário líquido conhecido.'}
        {' '}Reembolsos a receber não entram na conta (só quando chegarem). Quanto mais atual o saldo informado, mais confiável a projeção.
      </p>
    </Panel>
  );
}
