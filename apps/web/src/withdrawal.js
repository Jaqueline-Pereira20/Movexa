// Mesma regra de apps/api/src/withdrawal.js: vendas têm 7 dias corridos, contados
// da confirmação de recebimento, até 23h59 (horário de Brasília) do sétimo dia.
export const WITHDRAWAL_DAYS = 7;
const OFFSET = 3 * 60 * 60 * 1000;

export function withdrawalDeadline(deal) {
  if (deal?.listing?.dealType !== 'SALE') return null;
  const confirmed = deal.deliveries?.find((item) => item.confirmedAt)?.confirmedAt;
  if (!confirmed) return null;
  const day = new Date(new Date(confirmed).getTime() - OFFSET);
  return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + WITHDRAWAL_DAYS, 23, 59, 59, 999) + OFFSET);
}

export const formatDeadline = (value) => value.toLocaleString('pt-BR', { timeZone: 'America/Fortaleza', dateStyle: 'short', timeStyle: 'short' });
