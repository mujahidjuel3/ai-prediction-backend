import { Prisma } from '@prisma/client';

const DELIVERY_STATUSES = ['PENDING', 'SENDING', 'SMTP_ACCEPTED', 'FAILED', 'SUPPRESSED_PREFERENCE', 'SKIPPED_DISABLED'] as const;

/** Inbox for the signed-in user only. Never the messages that user sent to other people. */
export function inboxWhere(actorId: string, unread?: string, q?: string): Prisma.NotificationWhereInput {
  const term = q?.trim();
  return {
    recipientId: actorId,
    inAppVisible: true,
    ...(unread === 'true' ? { readAt: null } : {}),
    ...(term
      ? {
          OR: [
            { title: { contains: term, mode: 'insensitive' } },
            { message: { contains: term, mode: 'insensitive' } },
          ],
        }
      : {}),
  };
}

/** Manual sent-email history. Alert-linked deliveries stay excluded. */
export function sentEmailWhere(status?: string, q?: string): Prisma.NotificationEmailDeliveryWhereInput {
  const term = q?.trim();
  const statusFilter = status && (DELIVERY_STATUSES as readonly string[]).includes(status)
    ? { status: status as (typeof DELIVERY_STATUSES)[number] }
    : {};
  return {
    ...statusFilter,
    notification: {
      is: {
        alertId: null,
        ...(term
          ? {
              OR: [
                { title: { contains: term, mode: 'insensitive' } },
                { message: { contains: term, mode: 'insensitive' } },
                { recipient: { is: { name: { contains: term, mode: 'insensitive' } } } },
                { recipient: { is: { email: { contains: term, mode: 'insensitive' } } } },
              ],
            }
          : {}),
      },
    },
  };
}
