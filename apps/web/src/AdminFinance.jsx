import { useCallback, useEffect, useState } from 'react';
import { formatDeadline, withdrawalDeadline } from './withdrawal';

const money = (value) => value == null ? '—' : Number(value).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const date = (value) => value ? new Date(value).toLocaleString('pt-BR') : '—';
const types = { SALE: 'Venda', RENTAL: 'Aluguel', TRADE: 'Troca', DONATION: 'Doação' };
const confirmedReceipt = (deal) => deal.deliveries?.find((item) => (item.receiptImageUrl || item.receiptText) && item.confirmedAt);

// Transforma a lista de negociações nas linhas de cada aba.
export function financeRows(deals) {
  const payments = deals.flatMap((deal) => (deal.participantPayments || []).map((payment) => ({
    id: payment.id, deal, payment,
    // Pagamento sem análise em negociação cancelada é tratado na aba de reembolsos.
    status: deal.status === 'CANCELLED' && payment.status === 'PENDING' ? 'CANCELLED' : payment.status
  })));
  const payouts = deals
    .filter((deal) => ['SALE', 'RENTAL'].includes(deal.listing?.dealType) && deal.payment?.status === 'APPROVED')
    .filter((deal) => deal.payment.payoutAuthorizedAt || deal.status === 'ACCEPTED')
    .map((deal) => ({ id: deal.id, deal, status: deal.payment.payoutAuthorizedAt ? 'RELEASED' : !confirmedReceipt(deal) ? 'WAITING' : withdrawalDeadline(deal) >= new Date() ? 'HOLD' : 'READY' }));
  const withdrawals = deals
    .filter((deal) => deal.status === 'CANCELLED' && [deal.buyerId, deal.sellerId].includes(deal.cancelledById))
    .sort((a, b) => new Date(b.cancelledAt) - new Date(a.cancelledAt))
    .map((deal) => ({ id: deal.id, deal, status: deal.cancelledById === deal.buyerId ? 'BUYER' : 'SELLER' }));
  const refunds = deals
    .filter((deal) => deal.status === 'CANCELLED' && (deal.refundPending || deal.refundedAt))
    .map((deal) => ({ id: deal.id, deal, status: deal.refundPending ? 'PENDING' : 'DONE' }));
  return { payments, payouts, refunds, withdrawals };
}

export const financeTabs = {
  payments: {
    title: 'Pagamentos',
    filters: [['PENDING', 'Aguardando análise'], ['APPROVED', 'Aprovados'], ['DECLINED', 'Recusados'], ['CANCELLED', 'Cancelados'], ['ALL', 'Todos']]
  },
  payouts: {
    title: 'Liberações',
    filters: [['READY', 'Prontas para liberar'], ['HOLD', 'Em prazo de arrependimento'], ['WAITING', 'Aguardando recebimento'], ['RELEASED', 'Liberadas'], ['ALL', 'Todas']]
  },
  refunds: {
    title: 'Reembolsos',
    filters: [['PENDING', 'Pendentes'], ['DONE', 'Resolvidos'], ['ALL', 'Todos']]
  },
  withdrawals: {
    title: 'Desistências',
    filters: [['BUYER', 'Do comprador'], ['SELLER', 'Do vendedor'], ['ALL', 'Todas']]
  }
};

export function useAdminFinance(api, token, enabled, notify) {
  const [deals, setDeals] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(null);

  const request = useCallback(async (path, method = 'GET', body) => {
    const response = await fetch(`${api}/negotiations/admin${path}`, {
      method,
      cache: 'no-store',
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Não foi possível concluir a ação. Saia da conta e entre novamente.');
    return data;
  }, [api, token]);

  const reload = useCallback(async () => {
    try {
      const data = await request('/overview');
      setDeals(data.items || []);
      setLoaded(true);
      setUpdatedAt(new Date());
    } catch (error) { notify(error.message); }
  }, [request, notify]);

  // Carrega ao abrir o painel e atualiza a cada 10 segundos.
  useEffect(() => {
    if (!enabled) { setDeals([]); setLoaded(false); return; }
    reload();
    const timer = setInterval(reload, 10000);
    return () => clearInterval(timer);
  }, [enabled, reload]);

  return { deals, loaded, updatedAt, reload, request };
}

export default function AdminFinance({ tab, finance, imageSrc, notify }) {
  const [filter, setFilter] = useState(financeTabs[tab].filters[0][0]);
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState('');
  const rows = financeRows(finance.deals)[tab];
  const term = search.trim().toLowerCase();
  const visible = rows.filter((row) => (filter === 'ALL' || row.status === filter) && (!term ||
    [row.deal.listing?.title, row.deal.cancelReason, row.deal.buyer?.name, row.deal.buyer?.email, row.deal.seller?.name, row.deal.seller?.email, row.payment?.payer?.name]
      .some((value) => value?.toLowerCase().includes(term))));

  async function act(id, path, body, question) {
    if (question && !window.confirm(question)) return;
    setBusy(id);
    try {
      const data = await finance.request(path, 'PATCH', body);
      notify(data.message);
      setOpen(''); setReason('');
    } catch (error) { notify(error.message); }
    await finance.reload();
    setBusy('');
  }

  const total = (row) => tab === 'payments' ? row.payment.amount
    : tab === 'payouts' ? row.deal.payment.sellerAmount
      : (row.deal.participantPayments || []).filter((item) => item.status !== 'DECLINED').reduce((sum, item) => sum + Number(item.amount), 0);
  const labels = Object.fromEntries(financeTabs[tab].filters);

  return (
    <div className="finance">
      <div className="finance-toolbar">
        <div className="finance-filters">
          {financeTabs[tab].filters.map(([value, label]) => (
            <button type="button" key={value} className={filter === value ? 'active' : ''} onClick={() => { setFilter(value); setOpen(''); }}>
              {label} <span>{value === 'ALL' ? rows.length : rows.filter((row) => row.status === value).length}</span>
            </button>
          ))}
        </div>
        <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar por produto, nome ou e-mail" aria-label="Buscar" />
      </div>

      {!finance.loaded ? <div className="empty-state"><p>Carregando...</p></div>
        : visible.length === 0 ? <div className="empty-state"><p>Nenhum registro nesta lista.</p></div>
          : visible.map((row) => {
            const { deal, payment } = row;
            const receipt = confirmedReceipt(deal) || deal.deliveries?.find((item) => item.receiptImageUrl || item.receiptText);
            const expanded = open === row.id;
            return (
              <article className="finance-card" key={row.id}>
                <button type="button" className="finance-summary" aria-expanded={expanded} onClick={() => { setOpen(expanded ? '' : row.id); setReason(''); }}>
                  <span><strong>{deal.listing?.title}</strong><small>{types[deal.listing?.dealType]} · {tab === 'payments' ? payment.payer?.name : `${deal.buyer?.name} → ${deal.seller?.name}`}{tab === 'withdrawals' && ` · ${date(deal.cancelledAt)} · “${deal.cancelReason}”`}</small></span>
                  <span className={`finance-status status-${row.status}`}>{labels[row.status]}</span>
                  <strong>{money(total(row))}</strong>
                  <span aria-hidden="true">{expanded ? '▲' : '▼'}</span>
                </button>

                {expanded && (
                  <div className="finance-details">
                    <p><strong>Comprador:</strong> {deal.buyer?.name} ({deal.buyer?.email})</p>
                    <p><strong>Vendedor:</strong> {deal.seller?.name} ({deal.seller?.email})</p>
                    {(deal.participantPayments || []).map((item) => (
                      <p key={item.id}><strong>Pagamento de {item.payer?.name}:</strong> {money(item.amount)} via {item.method === 'PIX' ? 'PIX' : 'cartão'} — {{ PENDING: 'aguardando análise', APPROVED: 'aprovado', DECLINED: 'recusado' }[item.status] || item.status}. Informado em {date(item.reportedAt)}.</p>
                    ))}
                    {deal.payment && <p><strong>Total do comprador:</strong> {money(deal.payment.totalAmount)} · <strong>Comissão:</strong> {money(deal.payment.platformFee)} · <strong>Vendedor:</strong> {money(deal.payment.sellerAmount)}</p>}
                    {deal.payment?.payoutAuthorizedAt && <p><strong>Liberado em:</strong> {date(deal.payment.payoutAuthorizedAt)}</p>}
                    {deal.cancelledAt && <p><strong>Cancelado em:</strong> {date(deal.cancelledAt)}. <strong>Motivo:</strong> {deal.cancelReason}</p>}
                    {tab === 'withdrawals' && (
                      <>
                        <p><strong>Desistência de:</strong> {row.status === 'BUYER' ? deal.buyer?.name : deal.seller?.name}</p>
                        <p><strong>Momento:</strong> {confirmedReceipt(deal) ? 'depois de confirmar o recebimento (dentro dos 7 dias). Confira a devolução do produto.' : receipt ? 'depois de enviar o comprovante, sem confirmar o recebimento.' : 'antes da confirmação de recebimento.'}</p>
                        <p><strong>Reembolso:</strong> {deal.refundPending ? 'pendente (veja a aba Reembolsos)' : deal.refundedAt ? 'resolvido' : 'sem pagamento a devolver'}</p>
                      </>
                    )}
                    {row.status === 'HOLD' && <p><strong>Comprador pode desistir até {formatDeadline(withdrawalDeadline(deal))}.</strong> A liberação fica disponível depois disso.</p>}
                    {deal.refundedAt && <p><strong>Reembolso resolvido em:</strong> {date(deal.refundedAt)}</p>}
                    {receipt?.receiptText && <p className="receipt-text"><strong>Texto do comprador:</strong> {receipt.receiptText}</p>}
                    {receipt?.receiptImageUrl && <a href={imageSrc(receipt.receiptImageUrl)} target="_blank" rel="noreferrer"><img src={imageSrc(receipt.receiptImageUrl)} alt="Foto do produto recebido" /></a>}
                    {row.status === 'WAITING' && <p>O comprador ainda precisa enviar foto ou texto e confirmar o recebimento.</p>}

                    <div className="finance-actions">
                      {tab === 'payments' && row.status === 'PENDING' && deal.status === 'ACCEPTED' && (
                        <>
                          <button type="button" className="btn btn-orange" disabled={busy === row.id} onClick={() => act(row.id, `/payments/${payment.id}/decision`, { status: 'APPROVED' }, 'Aprovar este pagamento?')}>Aprovar pagamento</button>
                          <button type="button" className="btn btn-outline" disabled={busy === row.id} onClick={() => act(row.id, `/payments/${payment.id}/decision`, { status: 'DECLINED' }, 'Recusar este pagamento?')}>Recusar pagamento</button>
                        </>
                      )}
                      {tab === 'payouts' && row.status === 'READY' && <button type="button" className="btn btn-orange" disabled={busy === row.id} onClick={() => act(row.id, `/${deal.id}/payout/authorize`, undefined, 'Autorizar a liberação do valor ao vendedor?')}>Autorizar liberação</button>}
                      {tab === 'refunds' && row.status === 'PENDING' && <button type="button" className="btn btn-orange" disabled={busy === row.id} onClick={() => act(row.id, `/${deal.id}/refund`, undefined, 'Confirma que o reembolso foi resolvido?')}>Marcar reembolso como resolvido</button>}
                    </div>

                    {tab === 'payouts' && row.status !== 'RELEASED' && (
                      <form className="inline-form" onSubmit={(event) => { event.preventDefault(); act(row.id, `/${deal.id}/cancel`, { reason }, 'Cancelar esta negociação e enviar para reembolso?'); }}>
                        <label>Cancelar e reembolsar: informe o motivo
                          <textarea value={reason} onChange={(event) => setReason(event.target.value)} minLength="5" maxLength="500" required />
                        </label>
                        <div><button type="submit" className="btn btn-outline" disabled={busy === row.id}>Cancelar e reembolsar</button></div>
                      </form>
                    )}
                  </div>
                )}
              </article>
            );
          })}

      <p className="finance-updated">
        {finance.updatedAt && `Atualizado às ${finance.updatedAt.toLocaleTimeString('pt-BR')}. `}
        <button type="button" onClick={finance.reload}>Atualizar agora</button>
      </p>
    </div>
  );
}
