import { EntityManager } from 'typeorm';

export const BATCH_TICKET_INACTIVE = {
  errorCode: 'TICKET_NOT_ACTIVATED',
  message:
    'التذكرة غير مفعّلة: على العميل تسجيل حساب في التطبيق بنفس رقم الجوال أولًا',
};

/** A free ticket sent from an Excel list works only once its number has an account. */
export async function isBatchTicketInactive(
  manager: EntityManager,
  column: 'ticketId' | 'offerTicketId',
  ticketId: string,
): Promise<boolean> {
  const rows: unknown[] = await manager.query(
    `SELECT 1 FROM ticket_batch_recipients WHERE "${column}" = $1 AND "userId" IS NULL`,
    [ticketId],
  );
  return rows.length > 0;
}
