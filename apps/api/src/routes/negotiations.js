const express = require('express');
const { z } = require('zod');
const prisma = require('../db');
const { requireAuth, requireAdmin } = require('../auth');
const { upload } = require('../upload');

const router = express.Router();
const { withdrawalDeadline, formatDeadline } = require('../withdrawal');
const isPaidDeal = (type) => type === 'SALE' || type === 'RENTAL';
const hasReceipt = (delivery) => Boolean(delivery.receiptImageUrl || delivery.receiptText);
const reasonSchema = z.object({ reason: z.string().trim().min(5).max(500) });

// Cancela uma negociação aberta ou aceita. Participantes só podem desistir
// antes de qualquer comprovante; depois disso, apenas a administração.
async function cancelDeal(req, res, next, asAdmin) {
  try {
    const parsed = reasonSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Informe o motivo do cancelamento (pelo menos 5 caracteres).' });

    const result = await prisma.$transaction(async (tx) => {
      const deal = await tx.negotiation.findUnique({
        where: { id: req.params.id },
        include: { listing: true, participantPayments: true, deliveries: true }
      });

      if (!deal) return { error: 'Negociação não encontrada.', code: 404 };
      if (!asAdmin && ![deal.buyerId, deal.sellerId].includes(req.user.sub)) {
        return { error: 'Esta negociação não pertence à sua conta.', code: 403 };
      }
      if (!['OPEN', 'ACCEPTED'].includes(deal.status)) {
        return { error: 'Esta negociação já foi encerrada.', code: 400 };
      }
      // Comprador de uma venda: pode desistir até 7 dias corridos após confirmar o recebimento.
      const buyerOfSale = deal.listing.dealType === 'SALE' && deal.buyerId === req.user.sub;
      if (!asAdmin && buyerOfSale) {
        const deadline = withdrawalDeadline(deal);
        if (deadline && new Date() > deadline) {
          return { error: `O prazo de 7 dias para desistir terminou em ${formatDeadline(deadline)}.`, code: 400 };
        }
      } else if (!asAdmin && deal.deliveries.some((item) => hasReceipt(item) || item.proofImageUrl || item.confirmedAt)) {
        return { error: 'A entrega já foi registrada. Fale com a administração para cancelar.', code: 400 };
      }

      // Pagamento informado ou aprovado precisa ser conferido e devolvido pelo admin.
      const refundPending = deal.participantPayments.some((item) => item.status !== 'DECLINED');
      const updated = await tx.negotiation.updateMany({
        where: { id: deal.id, status: deal.status },
        data: {
          status: 'CANCELLED',
          cancelledAt: new Date(),
          cancelledById: req.user.sub,
          cancelReason: parsed.data.reason,
          refundPending
        }
      });

      if (updated.count !== 1) return { error: 'A negociação foi alterada. Atualize a página.', code: 409 };
      return { refundPending };
    }, { isolationLevel: 'Serializable' });

    if (result.error) return res.status(result.code).json({ error: result.error });

    const negotiation = await prisma.negotiation.findUnique({
      where: { id: req.params.id },
      select: { id: true, status: true, cancelledAt: true, cancelledById: true, cancelReason: true, refundPending: true, refundedAt: true }
    });
    res.json({
      negotiation,
      message: result.refundPending
        ? 'Negociação cancelada. A administração vai analisar o reembolso.'
        : 'Negociação cancelada.'
    });
  } catch (error) { next(error); }
}

router.post('/:id/cancel', requireAuth, (req, res, next) => cancelDeal(req, res, next, false));
router.patch('/admin/:id/cancel', requireAuth, requireAdmin, (req, res, next) => cancelDeal(req, res, next, true));

// Negociações com pagamento ou canceladas, para as abas do painel.
router.get('/admin/overview', requireAuth, requireAdmin, async (_req, res, next) => {
  try {
    const person = { select: { id: true, name: true, email: true } };
    const items = await prisma.negotiation.findMany({
      where: { OR: [{ participantPayments: { some: {} } }, { payment: { isNot: null } }, { status: 'CANCELLED' }] },
      include: {
        listing: { select: { id: true, title: true, dealType: true, price: true } },
        buyer: person,
        seller: person,
        payment: true,
        participantPayments: { include: { payer: person } },
        deliveries: true
      },
      orderBy: { updatedAt: 'desc' }
    });
    res.json({ items });
  } catch (error) { next(error); }
});

router.get('/admin/refunds', requireAuth, requireAdmin, async (_req, res, next) => {
  try {
    const items = await prisma.negotiation.findMany({
      where: { status: 'CANCELLED', refundPending: true },
      include: {
        listing: { select: { id: true, title: true, dealType: true } },
        buyer: { select: { id: true, name: true, email: true } },
        seller: { select: { id: true, name: true, email: true } },
        participantPayments: { include: { payer: { select: { id: true, name: true, email: true } } } }
      },
      orderBy: { cancelledAt: 'asc' }
    });
    res.json({ items });
  } catch (error) { next(error); }
});

router.patch('/admin/:id/refund', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const updated = await prisma.negotiation.updateMany({
      where: { id: req.params.id, status: 'CANCELLED', refundPending: true },
      data: { refundPending: false, refundedAt: new Date() }
    });
    if (updated.count !== 1) return res.status(409).json({ error: 'Não há reembolso pendente para esta negociação.' });
    res.json({ message: 'Reembolso marcado como resolvido.' });
  } catch (error) { next(error); }
});
router.get('/admin/payments', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const items = await prisma.participantPayment.findMany({
      where: {
        status: 'PENDING',
        negotiation: {
          status: 'ACCEPTED'
        }
      },
      include: {
        payer: {
          select: { id: true, name: true, email: true }
        },
        negotiation: {
          include: {
            listing: {
              select: { id: true, title: true, dealType: true, price: true }
            },
            buyer: {
              select: { id: true, name: true }
            },
            seller: {
              select: { id: true, name: true }
            }
          }
        }
      },
      orderBy: { reportedAt: 'asc' }
    });

    res.json({ items });
  } catch (error) {
    next(error);
  }
});
router.patch('/admin/payments/:participantPaymentId/decision', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const { status } = z.object({
      status: z.enum(['APPROVED', 'DECLINED'])
    }).parse(req.body);

    const result = await prisma.$transaction(async (tx) => {
      const participantPayment = await tx.participantPayment.findUnique({
        where: { id: req.params.participantPaymentId },
        include: {
          negotiation: {
            include: {
              listing: true,
              participantPayments: true
            }
          }
        }
      });

      if (!participantPayment) {
        return { error: 'Pagamento não encontrado.', code: 404 };
      }

      const deal = participantPayment.negotiation;

      if (deal.status !== 'ACCEPTED') {
        return { error: 'Esta negociação não está mais aguardando pagamento.', code: 400 };
      }

      if (participantPayment.status !== 'PENDING') {
        return { error: 'Este pagamento já foi analisado.', code: 409 };
      }

      const now = new Date();

      const updatedPayment = await tx.participantPayment.update({
        where: { id: participantPayment.id },
        data: {
          status,
          reviewedAt: now,
          reviewedById: req.user.sub
        }
      });

      if (deal.listing.dealType === 'SALE' || deal.listing.dealType === 'RENTAL') {
        await tx.payment.updateMany({
          where: { negotiationId: deal.id },
          data: { status }
        });
      }

      const requiredPayerIds = deal.listing.dealType === 'TRADE'
        ? [deal.buyerId, deal.sellerId]
        : [deal.buyerId];

      const allPayments = await tx.participantPayment.findMany({
        where: { negotiationId: deal.id }
      });

      const allApproved = requiredPayerIds.every((payerId) =>
        allPayments.some((payment) =>
          payment.payerId === payerId && payment.status === 'APPROVED'
        )
      );

      let deliveryStageStarted = false;

      if (allApproved) {
        const deliveryDirections = deal.listing.dealType === 'TRADE'
          ? [
              { senderId: deal.sellerId, receiverId: deal.buyerId },
              { senderId: deal.buyerId, receiverId: deal.sellerId }
            ]
          : [
              { senderId: deal.sellerId, receiverId: deal.buyerId }
            ];

        const existingDeliveries = await tx.delivery.findMany({
          where: { negotiationId: deal.id },
          select: { senderId: true }
        });

        const existingSenderIds = new Set(
          existingDeliveries.map((delivery) => delivery.senderId)
        );

        const missingDeliveries = deliveryDirections.filter(
          (direction) => !existingSenderIds.has(direction.senderId)
        );

        if (missingDeliveries.length > 0) {
          await tx.delivery.createMany({
            data: missingDeliveries.map((direction) => ({
              negotiationId: deal.id,
              senderId: direction.senderId,
              receiverId: direction.receiverId
            }))
          });
        }

        const deadline = new Date(now);
        deadline.setDate(deadline.getDate() + 5);

        await tx.negotiation.updateMany({
          where: {
            id: deal.id,
            deliveryDeadline: null
          },
          data: { deliveryDeadline: deadline }
        });

        deliveryStageStarted = true;
      }

      return {
        participantPayment: updatedPayment,
        deliveryStageStarted
      };
    });

    if (result.error) {
      return res.status(result.code).json({ error: result.error });
    }

    res.json({
      ...result,
      message: status === 'APPROVED'
        ? 'Pagamento aprovado pela administração.'
        : 'Pagamento recusado pela administração.'
    });
  } catch (error) {
    next(error);
  }
});
router.get('/admin/payouts', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const items = await prisma.negotiation.findMany({
      where: {
        status: 'ACCEPTED',
        listing: { dealType: { in: ['SALE', 'RENTAL'] } },
        payment: {
          is: {
            status: 'APPROVED',
            payoutAuthorizedAt: null
          }
        },
        deliveries: {
          some: {
            OR: [{ receiptImageUrl: { not: null } }, { receiptText: { not: null } }],
            confirmedAt: { not: null }
          }
        }
      },
      include: {
        listing: true,
        buyer: { select: { id: true, name: true, email: true } },
        seller: { select: { id: true, name: true, email: true } },
        payment: true,
        deliveries: true
      },
      orderBy: { updatedAt: 'asc' }
    });

    res.json({ items });
  } catch (error) {
    next(error);
  }
});

router.patch('/admin/:id/payout/authorize', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const result = await prisma.$transaction(async (tx) => {
      const deal = await tx.negotiation.findUnique({
        where: { id: req.params.id },
        include: {
          listing: true,
          payment: true,
          deliveries: true
        }
      });

      if (!deal) return { error: 'Negociação não encontrada.', code: 404 };
      if (!isPaidDeal(deal.listing.dealType)) {
        return { error: 'Esta autorização é exclusiva para vendas e aluguéis.', code: 400 };
      }
      if (deal.status !== 'ACCEPTED') {
        return { error: 'Esta negociação não está aguardando liberação.', code: 400 };
      }
      if (!deal.payment || deal.payment.status !== 'APPROVED') {
        return { error: 'O pagamento precisa estar aprovado.', code: 400 };
      }
      if (deal.payment.payoutAuthorizedAt) {
        return { error: 'A liberação já foi autorizada.', code: 409 };
      }

      const receiptConfirmed = deal.deliveries.some((delivery) =>
        Boolean(hasReceipt(delivery) && delivery.confirmedAt)
      );

      if (!receiptConfirmed) {
        return { error: 'O comprador precisa enviar uma foto ou um texto e confirmar o recebimento antes da liberação.', code: 400 };
      }

      const deadline = withdrawalDeadline(deal);
      if (deadline && new Date() <= deadline) {
        return { error: `O comprador pode desistir até ${formatDeadline(deadline)}. A liberação só é possível depois desse prazo.`, code: 400 };
      }

      const now = new Date();

      const paymentUpdate = await tx.payment.updateMany({
        where: {
          id: deal.payment.id,
          status: 'APPROVED',
          payoutAuthorizedAt: null
        },
        data: {
          payoutAuthorizedAt: now,
          payoutAuthorizedById: req.user.sub
        }
      });

      if (paymentUpdate.count !== 1) {
        return { error: 'Não foi possível autorizar a liberação. Atualize os dados e tente novamente.', code: 409 };
      }

      const negotiationUpdate = await tx.negotiation.updateMany({
        where: { id: deal.id, status: 'ACCEPTED' },
        data: { status: 'COMPLETED' }
      });

      if (negotiationUpdate.count !== 1) {
        throw new Error('Não foi possível concluir a negociação.');
      }

      if (deal.listing.dealType === 'SALE') {
        await tx.listing.updateMany({
          where: { id: deal.listingId, status: 'ACTIVE' },
          data: { status: 'SOLD' }
        });
      }

      return { authorizedAt: now };
    });

    if (result.error) {
      return res.status(result.code).json({ error: result.error });
    }

    res.json({
      ...result,
      message: 'Liberação autorizada pela administração. Negociação concluída.'
    });
  } catch (error) {
    next(error);
  }
});
router.post('/', requireAuth, async (req, res, next) => {
  try {
    const { listingId, content } = z.object({ listingId: z.string(), content: z.string().trim().min(1).max(2000) }).parse(req.body);
    const listing = await prisma.listing.findUnique({ where: { id: listingId } });
    if (!listing || listing.status !== 'ACTIVE') return res.status(404).json({ error: 'Anúncio não encontrado.' });
    if (listing.ownerId === req.user.sub) return res.status(400).json({ error: 'Você não pode iniciar uma negociação no próprio anúncio.' });
    const negotiation = await prisma.negotiation.create({
      data: { listingId, buyerId: req.user.sub, sellerId: listing.ownerId, messages: { create: { content, senderId: req.user.sub } } },
      include: { messages: true, listing: { select: { id: true, title: true, dealType: true } } }
    });
    res.status(201).json({ negotiation });
  } catch (error) { next(error); }
});

router.get('/mine', requireAuth, async (req, res, next) => {
  try {
    const items = await prisma.negotiation.findMany({
      where: { OR: [{ buyerId: req.user.sub }, { sellerId: req.user.sub }] },
      include: { listing: { select: { id: true, title: true, imageUrl: true, dealType: true, price: true } }, buyer: { select: { id: true, name: true } }, seller: { select: { id: true, name: true } }, messages: { orderBy: { createdAt: 'asc' } }, payment: true, participantPayments: { include: { payer: { select: { id: true, name: true } } } }, deliveries: { include: { sender: { select: { id: true, name: true } }, receiver: { select: { id: true, name: true } } } } },
      orderBy: { updatedAt: 'desc' }
    });
    res.json({ items });
  } catch (error) { next(error); }
});

router.patch('/:id/accept', requireAuth, async (req, res, next) => {
  try {
    const result = await prisma.$transaction(async (tx) => {
      const deal = await tx.negotiation.findUnique({
        where: { id: req.params.id },
        include: { listing: true }
      });

      if (!deal) return { error: 'Negociação não encontrada.', code: 404 };
      if (deal.sellerId !== req.user.sub) return { error: 'Somente o vendedor pode aceitar esta negociação.', code: 403 };
      if (deal.status !== 'OPEN') return { error: 'Esta negociação não está mais aberta.', code: 400 };
      if (deal.listing.status !== 'ACTIVE') return { error: 'Este anúncio não está mais disponível.', code: 400 };

      const isDonation = deal.listing.dealType === 'DONATION';
      const now = new Date();
      const deadline = new Date(now);
      deadline.setDate(deadline.getDate() + 5);

      const updated = await tx.negotiation.updateMany({
        where: { id: deal.id, sellerId: req.user.sub, status: 'OPEN' },
        data: {
          status: 'ACCEPTED',
          deliveryDeadline: isDonation ? deadline : null
        }
      });

      if (updated.count === 0) {
        return { error: 'A negociação já foi alterada. Atualize a página.', code: 409 };
      }

      if (isDonation) {
        await tx.delivery.create({
          data: {
            negotiationId: deal.id,
            senderId: deal.sellerId,
            receiverId: deal.buyerId
          }
        });
      }

      return { negotiationId: deal.id };
    });

    if (result.error) return res.status(result.code).json({ error: result.error });

    const negotiation = await prisma.negotiation.findUnique({
      where: { id: result.negotiationId },
      include: {
        listing: { select: { id: true, title: true, imageUrl: true, dealType: true, price: true } },
        buyer: { select: { id: true, name: true } },
        seller: { select: { id: true, name: true } },
        messages: { orderBy: { createdAt: 'asc' } },
        payment: true,
        participantPayments: { include: { payer: { select: { id: true, name: true } } } },
        deliveries: {
          include: {
            sender: { select: { id: true, name: true } },
            receiver: { select: { id: true, name: true } }
          }
        }
      }
    });

    res.json({
      negotiation,
      message: 'Negociação aceita. Acompanhe as próximas etapas na aba Pagamento e entrega.'
    });
  } catch (error) {
    next(error);
  }
});

router.post('/:id/payment/simulate', requireAuth, async (req, res, next) => {
  try {
    const { method } = z.object({
      method: z.enum(['PIX', 'CARD'])
    }).parse(req.body);

    const result = await prisma.$transaction(async (tx) => {
      const deal = await tx.negotiation.findUnique({
        where: { id: req.params.id },
        include: { listing: true }
      });

      if (!deal) return { error: 'Negociação não encontrada.', code: 404 };

      if (![deal.buyerId, deal.sellerId].includes(req.user.sub)) {
        return { error: 'Esta negociação não pertence à sua conta.', code: 403 };
      }

      if (deal.status !== 'ACCEPTED') {
        return { error: 'A negociação precisa estar aceita para informar o pagamento.', code: 400 };
      }

      const type = deal.listing.dealType;
      let amountCents;

      if (type === 'TRADE') {
        amountCents = 390;
      } else if (['SALE', 'RENTAL'].includes(type)) {
        if (deal.buyerId !== req.user.sub) {
          return { error: 'Somente o comprador ou locatário realiza este pagamento.', code: 403 };
        }

        if (deal.listing.price === null || Number(deal.listing.price) <= 0) {
          return { error: 'O anúncio não possui um preço válido para pagamento.', code: 400 };
        }

        const baseCents = Math.round(Number(deal.listing.price) * 100);
        amountCents = baseCents + Math.round(baseCents * 0.12);
      } else {
        return { error: 'Doações não possuem cobrança.', code: 400 };
      }

      const existing = await tx.participantPayment.findUnique({
        where: {
          negotiationId_payerId: {
            negotiationId: deal.id,
            payerId: req.user.sub
          }
        }
      });

      if (existing?.status === 'APPROVED') {
        return { error: 'Seu pagamento já foi aprovado.', code: 409 };
      }

      if (existing?.status === 'PENDING') {
        return { error: 'Seu pagamento já foi informado e aguarda análise administrativa.', code: 409 };
      }

      const money = (cents) => (cents / 100).toFixed(2);
      const now = new Date();

      const participantPayment = await tx.participantPayment.upsert({
        where: {
          negotiationId_payerId: {
            negotiationId: deal.id,
            payerId: req.user.sub
          }
        },
        create: {
          negotiationId: deal.id,
          payerId: req.user.sub,
          amount: money(amountCents),
          method,
          status: 'PENDING',
          simulated: true,
          paidAt: null,
          reportedAt: now,
          reviewedAt: null,
          reviewedById: null
        },
        update: {
          amount: money(amountCents),
          method,
          status: 'PENDING',
          simulated: true,
          paidAt: null,
          reportedAt: now,
          reviewedAt: null,
          reviewedById: null
        }
      });

      let payment = null;

      if (['SALE', 'RENTAL'].includes(type)) {
        const baseCents = Math.round(Number(deal.listing.price) * 100);
        const feeCents = amountCents - baseCents;

        payment = await tx.payment.upsert({
          where: { negotiationId: deal.id },
          create: {
            negotiationId: deal.id,
            dealType: type,
            baseAmount: money(baseCents),
            commissionRate: '12.00',
            platformFee: money(feeCents),
            totalAmount: money(amountCents),
            sellerAmount: money(baseCents),
            status: 'PENDING',
            simulated: true,
            paidAt: null
          },
          update: {
            baseAmount: money(baseCents),
            commissionRate: '12.00',
            platformFee: money(feeCents),
            totalAmount: money(amountCents),
            sellerAmount: money(baseCents),
            status: 'PENDING',
            simulated: true,
            paidAt: null
          }
        });
      }

      const deliveries = await tx.delivery.findMany({
        where: { negotiationId: deal.id },
        include: {
          sender: { select: { id: true, name: true } },
          receiver: { select: { id: true, name: true } }
        }
      });

      return {
        participantPayment,
        payment,
        deliveryDeadline: deal.deliveryDeadline,
        deliveries,
        deliveryStageStarted: false
      };
    });

    if (result.error) {
      return res.status(result.code).json({ error: result.error });
    }

    res.json({
      participantPayment: result.participantPayment,
      payment: result.payment,
      negotiationStatus: 'ACCEPTED',
      deliveryDeadline: result.deliveryDeadline,
      deliveries: result.deliveries,
      deliveryStageStarted: false,
      message: 'Pagamento informado. Aguarde a análise da administração.'
    });
  } catch (error) {
    next(error);
  }
});
router.post('/:id/messages', requireAuth, async (req, res, next) => {
  try {
    const { content } = z.object({ content: z.string().trim().min(1).max(2000) }).parse(req.body);
    const deal = await prisma.negotiation.findUnique({ where: { id: req.params.id } });
    if (!deal) return res.status(404).json({ error: 'Negociação não encontrada.' });
    if (![deal.buyerId, deal.sellerId].includes(req.user.sub)) return res.status(403).json({ error: 'Esta conversa não pertence à sua conta.' });
    if (deal.status === 'CANCELLED' || deal.status === 'COMPLETED') return res.status(400).json({ error: 'Esta negociação foi encerrada.' });
    const message = await prisma.message.create({ data: { content, negotiationId: deal.id, senderId: req.user.sub } });
    await prisma.negotiation.update({ where: { id: deal.id }, data: { updatedAt: new Date() } });
    res.status(201).json({ message });
  } catch (error) { next(error); }
});

router.post('/:id/deliveries/:deliveryId/proof', requireAuth, upload.single('image'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Envie uma foto para comprovar a entrega.' });

    const result = await prisma.$transaction(async (tx) => {
      const deal = await tx.negotiation.findUnique({
        where: { id: req.params.id },
        include: { listing: true, participantPayments: true }
      });

      if (!deal) return { error: 'Negociação não encontrada.', code: 404 };
      if (deal.status !== 'ACCEPTED') return { error: 'Esta negociação não está em andamento.', code: 400 };

      const delivery = await tx.delivery.findFirst({
        where: { id: req.params.deliveryId, negotiationId: deal.id }
      });

      if (!delivery) return { error: 'Entrega não encontrada.', code: 404 };
      if (isPaidDeal(deal.listing.dealType)) {
        return { error: 'Em vendas e aluguéis, o comprovante deve ser enviado por quem recebeu o produto.', code: 403 };
      }
      if (delivery.senderId !== req.user.sub) return { error: 'Somente o responsável por esta entrega pode enviar a foto.', code: 403 };
      if (delivery.confirmedAt) return { error: 'Esta entrega já foi confirmada.', code: 400 };

      const type = deal.listing.dealType;
      const requiredPayers = type === 'TRADE'
        ? [deal.buyerId, deal.sellerId]
        : ['SALE', 'RENTAL'].includes(type)
          ? [deal.buyerId]
          : [];

      const paymentsApproved = requiredPayers.every((payerId) =>
        deal.participantPayments.some((payment) =>
          payment.payerId === payerId && payment.status === 'APPROVED'
        )
      );

      if (!paymentsApproved) {
        return { error: 'Os pagamentos obrigatórios precisam ser aprovados antes do envio da comprovação.', code: 400 };
      }

      const updated = await tx.delivery.updateMany({
        where: { id: delivery.id, senderId: req.user.sub, confirmedAt: null },
        data: {
          proofImageUrl: `/uploads/${req.file.filename}`,
          sentAt: new Date()
        }
      });

      if (updated.count === 0) return { error: 'A comprovação já foi alterada. Atualize a página.', code: 409 };

      return { deliveryId: delivery.id };
    });

    if (result.error) return res.status(result.code).json({ error: result.error });

    const delivery = await prisma.delivery.findUnique({
      where: { id: result.deliveryId },
      include: {
        sender: { select: { id: true, name: true } },
        receiver: { select: { id: true, name: true } }
      }
    });

    res.json({ delivery, message: 'Foto de comprovação enviada com sucesso.' });
  } catch (error) {
    next(error);
  }
});

router.post('/:id/deliveries/:deliveryId/receipt', requireAuth, upload.single('image'), async (req, res, next) => {
  try {
    const receiptText = String(req.body?.text || '').trim();
    if (!req.file && !receiptText) {
      return res.status(400).json({ error: 'Envie uma foto ou escreva um texto confirmando que recebeu o produto.' });
    }
    if (receiptText && (receiptText.length < 10 || receiptText.length > 1000)) {
      return res.status(400).json({ error: 'O texto deve ter entre 10 e 1000 caracteres.' });
    }

    const result = await prisma.$transaction(async (tx) => {
      const deal = await tx.negotiation.findUnique({
        where: { id: req.params.id },
        include: { listing: true, participantPayments: true }
      });

      if (!deal) return { error: 'Negociação não encontrada.', code: 404 };
      if (deal.status !== 'ACCEPTED') return { error: 'Esta negociação não está em andamento.', code: 400 };
      if (!isPaidDeal(deal.listing.dealType)) {
        return { error: 'Este comprovante é exclusivo para vendas e aluguéis.', code: 400 };
      }

      const delivery = await tx.delivery.findFirst({
        where: { id: req.params.deliveryId, negotiationId: deal.id }
      });

      if (!delivery) return { error: 'Entrega não encontrada.', code: 404 };
      if (delivery.receiverId !== req.user.sub || req.user.sub !== deal.buyerId) {
        return { error: 'Somente o comprador pode enviar o comprovante de recebimento.', code: 403 };
      }
      if (hasReceipt(delivery) || delivery.confirmedAt) {
        return { error: 'O comprovante de recebimento já foi enviado.', code: 409 };
      }

      const buyerPaymentApproved = deal.participantPayments.some((payment) =>
        payment.payerId === deal.buyerId && payment.status === 'APPROVED'
      );

      if (!buyerPaymentApproved) {
        return { error: 'O pagamento precisa ser aprovado antes da confirmação do recebimento.', code: 400 };
      }

      const updated = await tx.delivery.updateMany({
        where: {
          id: delivery.id,
          receiverId: req.user.sub,
          receiptImageUrl: null,
          receiptText: null,
          confirmedAt: null
        },
        data: {
          receiptImageUrl: req.file ? `/uploads/${req.file.filename}` : null,
          receiptText: receiptText || null,
          receiptSentAt: new Date()
        }
      });

      if (updated.count !== 1) {
        return { error: 'O comprovante já foi enviado. Atualize a página.', code: 409 };
      }

      return { deliveryId: delivery.id };
    });

    if (result.error) {
      return res.status(result.code).json({ error: result.error });
    }

    const delivery = await prisma.delivery.findUnique({
      where: { id: result.deliveryId },
      include: {
        sender: { select: { id: true, name: true } },
        receiver: { select: { id: true, name: true } }
      }
    });

    res.json({
      delivery,
      message: 'Comprovante enviado. Confirme o recebimento para continuar.'
    });
  } catch (error) {
    next(error);
  }
});
router.post('/:id/deliveries/:deliveryId/confirm', requireAuth, async (req, res, next) => {
  try {
    const result = await prisma.$transaction(async (tx) => {
      const deal = await tx.negotiation.findUnique({
        where: { id: req.params.id },
        include: { listing: true, participantPayments: true }
      });

      if (!deal) return { error: 'Negociação não encontrada.', code: 404 };
      if (deal.status !== 'ACCEPTED') return { error: 'Esta negociação não está em andamento.', code: 400 };

      const delivery = await tx.delivery.findFirst({
        where: { id: req.params.deliveryId, negotiationId: deal.id }
      });

      if (!delivery) return { error: 'Entrega não encontrada.', code: 404 };
      if (delivery.receiverId !== req.user.sub) return { error: 'Somente quem recebe pode confirmar esta entrega.', code: 403 };
      if (isPaidDeal(deal.listing.dealType) ? !hasReceipt(delivery) : !delivery.proofImageUrl) return { error: 'Envie o comprovante necessário antes de confirmar o recebimento.', code: 400 };
      if (delivery.confirmedAt) return { error: 'Esta entrega já foi confirmada.', code: 409 };

      await tx.delivery.update({
        where: { id: delivery.id },
        data: { confirmedAt: new Date() }
      });

      const deliveries = await tx.delivery.findMany({
        where: { negotiationId: deal.id }
      });

      const allDeliveriesConfirmed = deliveries.length > 0 &&
        deliveries.every((item) => item.confirmedAt !== null || item.id === delivery.id);

      const type = deal.listing.dealType;
      const requiredPayers = type === 'TRADE'
        ? [deal.buyerId, deal.sellerId]
        : ['SALE', 'RENTAL'].includes(type)
          ? [deal.buyerId]
          : [];

      const allPaymentsApproved = requiredPayers.every((payerId) =>
        deal.participantPayments.some((payment) =>
          payment.payerId === payerId && payment.status === 'APPROVED'
        )
      );

      let completed = false;

      if (!isPaidDeal(type) && allDeliveriesConfirmed && allPaymentsApproved) {
        const updatedDeal = await tx.negotiation.updateMany({
          where: { id: deal.id, status: 'ACCEPTED' },
          data: { status: 'COMPLETED' }
        });

        if (updatedDeal.count === 1) {
          completed = true;

          if (type === 'SALE' || type === 'TRADE') {
            await tx.listing.updateMany({
              where: { id: deal.listingId, status: 'ACTIVE' },
              data: { status: 'SOLD' }
            });
          }
        }
      }

      return { completed, deliveryId: delivery.id, dealType: type };
    });

    if (result.error) return res.status(result.code).json({ error: result.error });

    const delivery = await prisma.delivery.findUnique({
      where: { id: result.deliveryId },
      include: {
        sender: { select: { id: true, name: true } },
        receiver: { select: { id: true, name: true } }
      }
    });

    res.json({
      delivery,
      negotiationStatus: result.completed ? 'COMPLETED' : 'ACCEPTED',
      message: result.completed
        ? 'Todas as etapas foram concluídas. Negociação finalizada com sucesso!'
        : isPaidDeal(result.dealType) ? 'Recebimento confirmado. Aguardando autorização da administração para liberação do valor.' : 'Recebimento confirmado. Aguardando as demais etapas da negociação.'
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;






