import { inboxWhere, sentEmailWhere } from './notification-list-query';

describe('notification direction queries', () => {
  it('limits the inbox to the signed-in recipient', () => {
    const where = inboxWhere('admin-1', 'true', '  Grade  ');
    expect(where.recipientId).toBe('admin-1');
    expect(where.inAppVisible).toBe(true);
    expect(where.readAt).toBeNull();
    expect(where.OR).toEqual([
      { title: { contains: 'Grade', mode: 'insensitive' } },
      { message: { contains: 'Grade', mode: 'insensitive' } },
    ]);
    expect(where).not.toHaveProperty('alertId');
  });

  it('keeps sent email history separate from the inbox and from alert mail', () => {
    const where = sentEmailWhere('SMTP_ACCEPTED', 'rohan@example.edu');
    expect(where).not.toHaveProperty('recipientId');
    expect(where.status).toBe('SMTP_ACCEPTED');
    expect(where.notification).toEqual({
      is: {
        alertId: null,
        OR: [
          { title: { contains: 'rohan@example.edu', mode: 'insensitive' } },
          { message: { contains: 'rohan@example.edu', mode: 'insensitive' } },
          { recipient: { is: { name: { contains: 'rohan@example.edu', mode: 'insensitive' } } } },
          { recipient: { is: { email: { contains: 'rohan@example.edu', mode: 'insensitive' } } } },
        ],
      },
    });
  });
});
