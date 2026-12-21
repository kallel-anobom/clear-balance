import { getAccessToken } from './supabase';

export class ApiError extends Error {
  constructor(message: string, public status = 0) {
    super(message);
  }
}

/** Mensagem clara para quem usa; o servidor nunca devolve conteúdo de extratos nos erros. */
function friendly(status: number, serverMessage?: string): string {
  if (status === 401) return 'Sua sessão expirou. Clique em Sair e entre de novo.';
  // Mensagens da IA opcional já vêm claras do servidor (limite do mês, chave ausente, tempo esgotado...).
  if (serverMessage && /\b(IA|Anthropic)\b/.test(serverMessage)) return serverMessage;
  if (status === 403) return serverMessage ?? 'Este usuário não tem permissão (e-mail fora da lista permitida ou verificação em duas etapas pendente).';
  if (status === 413) return serverMessage ?? 'O arquivo ou texto é grande demais. Envie menos imagens por vez.';
  if (status === 429) return 'Muitas requisições em pouco tempo. Aguarde um minuto e tente de novo.';
  if (status === 504 || status === 502 || status === 503) return `O servidor demorou a responder (erro ${status}). Tente de novo com menos imagens ou mais tarde.`;
  if (status >= 500) return serverMessage ?? `O servidor falhou (erro ${status}). Tente de novo; se continuar, veja os logs da função no Vercel.`;
  return serverMessage ?? `Erro ${status}`;
}

async function send(input: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch {
    throw new ApiError('Não consegui falar com o servidor. Verifique sua internet e tente de novo.', 0);
  }
}

async function authHeader(): Promise<Record<string, string>> {
  const token = await getAccessToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await send(`/api${url}`, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(await authHeader()) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(friendly(res.status, data?.error), res.status);
  return data as T;
}

export const api = {
  get: <T>(url: string) => request<T>('GET', url),
  post: <T>(url: string, body?: unknown) => request<T>('POST', url, body ?? {}),
  put: <T>(url: string, body: unknown) => request<T>('PUT', url, body),
  patch: <T>(url: string, body: unknown) => request<T>('PATCH', url, body),
  del: <T = void>(url: string) => request<T>('DELETE', url),
  async upload<T>(url: string, form: FormData): Promise<T> {
    const res = await send(`/api${url}`, { method: 'POST', body: form, headers: await authHeader() });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(friendly(res.status, data?.error), res.status);
    return data as T;
  },
};

export const qs = (params: Record<string, string | number | boolean | undefined | null>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '' && v !== false) p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

// ---------- Tipos ----------
export type TxType = 'income' | 'expense' | 'transfer' | 'reimbursement' | 'invoice_payment' | 'overdraft_payment';

export interface Account {
  id: number; name: string; kind: 'checking' | 'savings' | 'cash' | 'investment';
  balance_cents: number | null; balance_date: string | null; overdraft_limit_cents: number | null;
}
export interface Card {
  id: number; name: string; last4: string | null; closing_day: number; due_day: number; default_account_id: number | null;
}
export interface Category { id: number; slug: string; name: string; kind: 'expense' | 'income' }

export interface Tx {
  id: number; type: TxType; description: string;
  category_id: number | null; category_name: string | null;
  account_id: number | null; account_name: string | null;
  transfer_account_id: number | null; transfer_account_name: string | null;
  card_id: number | null; card_name: string | null; invoice_id: number | null;
  status: 'paid' | 'scheduled'; month_ref: string;
  occurred_on: string | null; due_date: string | null; paid_on: string | null; date_confirmed: boolean;
  total_cents: number; my_share_cents: number | null; gross_cents: number | null; deductions_cents: number | null;
  shared_with: string | null; reimbursement_for_id: number | null;
  is_estimate: boolean; needs_review: boolean; review_note: string | null; notes: string | null;
  recurring_id: number | null; import_batch_id: number | null;
  installment_no: number | null; installment_total: number | null; installment_group: string | null; is_projected: boolean;
  manually_edited: boolean;
  others_cents: number; reimbursed_cents: number;
}

export interface Invoice {
  id: number; card_id: number; card_name: string; card_last4: string | null;
  closing_date: string | null; due_date: string; paid_on: string | null;
  statement_total_cents: number | null; lines_total_cents: number; lines_mine_cents: number; lines_count: number;
  amount_cents: number; amount_estimated: boolean; status: 'open' | 'closed' | 'paid'; overdue: boolean;
  mismatch_cents: number | null;
  /** Total parcial informado (fatura aberta que ainda não dá para importar) e a data em que foi informado. */
  partial_total_cents: number | null; partial_on: string | null;
}
export interface InvoiceDetail extends Invoice { purchases: Tx[]; payments: Tx[] }

/** Pagamento de fatura que saiu da conta e ainda não foi ligado a uma fatura. */
export interface UnlinkedPayment {
  id: number; description: string; total_cents: number; paid_on: string | null;
  card_id: number | null; account_id: number | null; account_name: string | null;
  suggestion: { invoice_id: number; confidence: 'alta' | 'media'; reason: string } | null;
  candidate_invoice_ids: number[];
  suspicious: boolean;
}
export interface LinkableInvoice { id: number; card_id: number; card_name: string; due_date: string; amount_cents: number }
export interface InvoicesResponse { invoices: Invoice[]; unlinked_payments: UnlinkedPayment[]; linkable_invoices: LinkableInvoice[] }

export interface Recurring {
  id: number; description: string; type: 'expense' | 'income'; category_id: number | null; category_name: string | null;
  account_id: number | null; frequency: 'monthly' | 'yearly'; day_of_month: number | null; month_of_year: number | null;
  start_month: string | null; end_month: string | null; total_cents: number; my_share_cents: number | null;
  gross_cents: number | null; deductions_cents: number | null; shared_with: string | null;
  is_estimate: boolean; needs_review: boolean; review_note: string | null; notes: string | null; active: boolean;
}

export interface FlowItem {
  key: string; kind: 'conta' | 'fatura' | 'cheque_especial'; label: string; date: string | null; amount_cents: number;
  status: 'paid' | 'pending'; estimated: boolean; date_confirmed: boolean; overdue: boolean;
  tx_id: number | null; invoice_id: number | null;
}

export type BudgetStatus = 'ok' | 'near' | 'over';
export interface Budget { category_id: number; category_name: string; category_slug: string; limit_cents: number }

export interface CategoryComparison {
  category_id: number | null; name: string; current_cents: number; avg_cents: number; diff_cents: number; diff_pct: number | null;
}
export interface CostComparison {
  month: string; available: boolean; current_cents: number; months_used: string[]; partial: boolean;
  avg_cents: number; diff_cents: number; diff_pct: number | null;
  categories: CategoryComparison[]; top_increases: CategoryComparison[];
}

export interface Subscription {
  merchant: string; description: string; typical_cents: number; last_cents: number; last_month: string; months: string[];
  months_count: number; price_change_cents: number; price_change_pct: number | null; yearly_estimate_cents: number;
  draft: { description: string; total_cents: number; category_id: number | null; account_id: number | null; day_of_month: number | null };
}
export interface SubscriptionsResponse { window_months: number; total_monthly_cents: number; items: Subscription[] }

export interface InvoiceEstimate {
  invoice_id: number | null; card_id: number; card_name: string; due_date: string; closing_date: string | null;
  statement_total_cents: number | null; fixed_cents: number; variable_cents: number; lines_count: number;
  last_purchase_on: string | null; committed_cents: number; estimated_cents: number;
  basis: 'confirmed' | 'closed' | 'estimate' | 'launched_only'; history_count: number; avg_variable_cents: number | null;
  stale_days: number | null; is_stale: boolean;
}
export interface OutlookMonth {
  month: string; is_current: boolean; paid_cents: number; other_cents: number;
  other_items: { key: string; label: string; date: string | null; amount_cents: number; estimated: boolean }[];
  invoices: InvoiceEstimate[]; committed_cents: number; estimated_cents: number; has_estimates: boolean; stale_count: number;
}
export interface OutlookResponse { from: string; months: OutlookMonth[] }

export interface CheckItem {
  code: string;
  level: 'bad' | 'warn' | 'info';
  title: string;
  detail: string;
  action?: { label: string; to: string };
}
export interface ChecksResponse { month: string; checks: CheckItem[]; total: number; passed: number; certain_pct: number | null }

interface CashPart { count: number; total_cents: number; paid_cents: number; pending_cents: number; has_estimates: boolean }

export interface Overview {
  month: string; today: string;
  spending: {
    realized_mine_cents: number; realized_total_cents: number; planned_mine_cents: number; planned_total_cents: number;
    planned_estimated_count: number;
    by_category: {
      category_id: number | null; name: string; realized_cents: number; planned_cents: number; used_cents: number;
      budget_cents: number | null; remaining_cents: number | null; status: BudgetStatus | null;
    }[];
    budget_summary: { count: number; total_limit_cents: number; total_used_cents: number; near_count: number; over_count: number };
    /** Custo total do mês (competência, minha parte): já pago + ainda previsto. */
    total_mine_cents: number; estimated_count: number;
    breakdown: { key: string; label: string; hint: string; count: number; paid_cents: number; planned_cents: number; total_cents: number; projected_count: number }[];
    excluded: { code: string; label: string; count: number; amount_cents: number; reason: string }[];
  };
  income: {
    received_net_cents: number; scheduled_net_cents: number; gross_cents: number; deductions_cents: number; net_cents: number;
    items: { id: number; description: string; date: string | null; date_confirmed: boolean; status: 'paid' | 'scheduled';
      gross_cents: number | null; deductions_cents: number | null; net_cents: number; estimated: boolean }[];
  };
  cash: { paid_cents: number; pending_cents: number; total_cents: number; items: FlowItem[] };
  upcoming: FlowItem[];
  reimbursements: {
    pending_month_cents: number; pending_all_cents: number; received_in_month_cents: number;
    items: { id: number; description: string; month_ref: string; shared_with: string | null; others_cents: number; received_cents: number; pending_cents: number }[];
  };
  overdraft: {
    debt_cents: number; costs_in_month_cents: number; amortized_in_month_cents: number;
    accounts: { id: number; name: string; debt_cents: number; limit_cents: number | null; balance_date: string | null }[];
  };
  forecast: {
    is_current_month: boolean; current_balance_cents: number | null; accounts_without_balance: string[]; balance_date: string | null;
    pending_inflows_cents: number; pending_outflows_cents: number;
    projected_balance_cents: number | null; projected_with_reimbursements_cents: number | null;
    month_result_cents: number; month_result_with_reimbursements_cents: number;
    has_estimates: boolean; has_unconfirmed_dates: boolean;
  };
  /** Dinheiro do mês (caixa): contas x faturas dos cartões e quanto falta cobrir com a reserva. */
  cash_summary: {
    accounts: CashPart;
    cards: CashPart & { items: { label: string; date: string | null; amount_cents: number; status: 'paid' | 'pending'; estimated: boolean }[] };
    outflows_cents: number; inflows_cents: number; inflows_estimated: boolean;
    result_cents: number; shortfall_cents: number;
    reimbursements_pending_cents: number; shortfall_with_reimbursements_cents: number;
  };
  attention: { code: string; text: string; count: number }[];
  yearly_without_month: string[];
  installments: { in_month_cents: number; in_month_count: number; remaining_cents: number; remaining_count: number; last_month: string | null };
}

export interface InstallmentGroup {
  group: string; card_id: number; card_name: string; description: string; total: number; last_real_no: number | null;
  remaining_count: number; remaining_mine_cents: number; remaining_total_cents: number;
  next_month: string | null; last_month: string | null; installment_mine_cents: number;
  /** Quanto da compra já foi pago (parcelas reais, minha parte) e o último mês dela (previsto ou real). */
  paid_mine_cents: number; end_month: string | null;
}
export interface InstallmentMonth {
  month: string; mine_cents: number; count: number;
  cards: { card_id: number; card_name: string; mine_cents: number; count: number }[];
}
export interface InstallmentsResponse {
  groups: InstallmentGroup[]; by_month: InstallmentMonth[]; remaining_mine_cents: number;
}

export interface PreviewRow {
  idx: number; date: string | null; description: string; abs_cents: number; direction: 'in' | 'out' | null;
  type: TxType; category_id: number | null; needs_review: boolean; note: string | null; uncertain_reason: string | null;
  action: 'create' | 'skip' | 'link'; hash: string | null;
  /** true quando vincular ao lançamento existente é o caminho certo (prevista ou já importada sem parcelamento). */
  link_default?: boolean;
  duplicate: null | { level: 'exact' | 'possible'; id: number; description: string; date: string | null; status: string };
  learned?: { id: number; uses: number } | null;
  ai?: boolean;
  similar?: { pattern: string } | null;
  // preenchidos na tela
  transfer_account_id?: number | null; card_id?: number | null;
  installment?: { no: number; total: number; bare: boolean } | null;
}
export interface AiSettings { enabled: boolean; available: boolean; month: string; calls: number; limit: number; model: string }
export interface MonthSummary {
  month: string; model: string; resumo: string; destaques: string[]; sugestoes: string[]; facts: { label: string; value: string }[];
}
export interface AppSettings { own_transfer_names: string[]; monthly_limit_cents: number | null; reserve_floor_cents: number | null; ai: AiSettings }

export interface ApplyResult {
  dry_run: boolean; total_uncategorized: number; matched: number; updated: number;
  sample: { id: number; description: string; category_name: string; via: 'exact' | 'similar'; pattern: string }[];
}

export interface LearnedRule {
  id: number; kind: 'account' | 'card'; pattern: string; category_id: number | null; category_name: string | null;
  type: TxType | null; ignore: boolean; use_count: number; created_at: string; last_used_at: string;
}
export interface PreviewResponse {
  source_kind: 'csv' | 'pdf' | 'image';
  target: { type: 'account' | 'card'; id: number };
  skipped_lines: number;
  csv: null | { headers: string[]; sample: string[][]; mapping: Record<string, number>; needs_mapping: boolean };
  pdf: null | {
    confidence: 'ok' | 'low' | 'none'; candidate_lines: number; parsed_lines: number;
    detected_due_date: string | null; detected_total_cents: number | null; reconciliation_cents: number | null; warnings: string[];
    stats?: { lines: number; lines_with_money: number; date_headers: number; reader: 'classic' | 'app' | 'ai' };
  };
  rows: PreviewRow[];
}

export interface ReserveMonth {
  month: string; is_current: boolean; outflow_cents: number; inflow_cents: number; inflow_carried: boolean;
  result_cents: number; balance_cents: number; level: 'ok' | 'warn' | 'bad'; has_estimates: boolean;
}
export interface ReserveResponse {
  from: string; has_balance: boolean; reserve_cents: number | null; other_cents: number | null; total_cents: number | null;
  floor_cents: number | null; months: ReserveMonth[]; first_below_floor: string | null; first_negative: string | null;
  avg_gap_cents: number; runway_months: number | null; runway_ends_in: string | null; level: 'unknown' | 'ok' | 'warn' | 'bad';
}

export interface ClosingCard {
  invoice_id: number | null; card_id: number; card_name: string; due_date: string; closing_date: string | null;
  days_to_closing: number | null; state: 'confirmed' | 'open' | 'closed_unconfirmed'; committed_cents: number; estimated_cents: number;
}
export interface PlanScenario { pct: number; extra_cents: number; need_cents: number; per_day_cents: number }
export interface Reminder {
  invoice_id: number | null; card_name: string; closing_date: string; due_date: string; kind: 'send_now' | 'soon';
  days_to_closing: number | null; days_since_closing: number | null;
}
export interface WithdrawalPlanResponse {
  has_plan: boolean; month: string; today: string; certain_cents: number; surplus_cents: number; extra_normal_cents: number;
  spend_days: number; last_closing_date: string | null; scenarios: PlanScenario[]; cards: ClosingCard[]; reminders: Reminder[];
}

export interface TrendMonth {
  month: string; kind: 'real' | 'forecast'; is_current: boolean; income_cents: number; outflow_cents: number; gap_cents: number;
  cost_mine_cents: number | null; has_estimates: boolean;
}
export interface TrendResponse { from: string; months: TrendMonth[] }

export interface HoleItem { label: string; amount_cents: number; pct_of_income: number | null }
export interface HoleResponse {
  has_data: boolean; month: string; income_cents: number; income_estimated: boolean;
  accounts_cents: number; accounts_items: HoleItem[]; cards_paid_cents: number;
  card_installments_cents: number; card_purchases_cents: number; room_cents: number; result_cents: number;
  extra_expected_cents: number; expected_result_cents: number; committed_pct: number | null;
}
