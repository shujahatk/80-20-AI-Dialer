import type { EmailStore } from './engine';
import type { MemoryEmailStore } from './memory-store';
import type { JobStatus, MessageStatus } from './types';

export interface ResendDeliveryNotice {
  providerEventId: string;
  type:
    | 'email.sent'
    | 'email.delivered'
    | 'email.opened'
    | 'email.clicked'
    | 'email.delivery_delayed'
    | 'email.bounced'
    | 'email.complained'
    | 'email.failed'
    | 'email.received';
  resendId: string;
  recipient: string | null;
  occurredAt: string;
}

type DeliveryStore = EmailStore &
  Pick<MemoryEmailStore, 'findMessageByResendId' | 'recordEvent' | 'addSuppression' | 'recordUnsubscribe'> & {
    syncEnrollmentByResendId?: (
      resendId: string,
      eventType: ResendDeliveryNotice['type'],
      occurredAt: string,
      errorMessage?: string | null
    ) => Promise<void>;
  };

const MESSAGE_STATUS: Partial<Record<ResendDeliveryNotice['type'], MessageStatus>> = {
  'email.sent': 'accepted',
  'email.delivered': 'delivered',
  'email.delivery_delayed': 'delivery_delayed',
  'email.bounced': 'bounced',
  'email.complained': 'complained',
  'email.failed': 'failed',
};

const JOB_STATUS: Partial<Record<ResendDeliveryNotice['type'], JobStatus>> = {
  'email.sent': 'accepted',
  'email.delivered': 'delivered',
  'email.bounced': 'bounced',
  'email.complained': 'complained',
  'email.failed': 'failed',
};

export async function applyResendDelivery(
  store: DeliveryStore,
  notice: ResendDeliveryNotice
): Promise<{ applied: boolean; duplicate: boolean }> {
  const message = await store.findMessageByResendId(notice.resendId);
  if (!message) return { applied: false, duplicate: false };
  const recorded = await store.recordEvent({
    organizationId: message.organizationId,
    messageId: message.id,
    jobId: message.jobId || null,
    eventType: notice.type,
    providerEventId: notice.providerEventId,
    payload: { resendId: notice.resendId, recipient: notice.recipient },
    createdAt: notice.occurredAt,
  });
  if (recorded === 'duplicate') return { applied: false, duplicate: true };
  if (['bounced', 'complained', 'failed'].includes(message.status)) {
    return { applied: true, duplicate: false };
  }
  if (message.status === 'delivered' && (notice.type === 'email.sent' || notice.type === 'email.delivery_delayed')) {
    return { applied: true, duplicate: false };
  }

  if (notice.type === 'email.received') {
    await store.audit({
      organizationId: message.organizationId,
      leadId: message.leadId,
      callId: message.callId,
      jobId: message.jobId,
      action: notice.type,
      detail: { resendId: notice.resendId },
      createdAt: notice.occurredAt,
    });
    return { applied: true, duplicate: false };
  }

  if (notice.type === 'email.opened' || notice.type === 'email.clicked') {
    await store.updateMessage(
      message.id,
      {
        openedAt: notice.type === 'email.opened' ? (message.openedAt || notice.occurredAt) : message.openedAt,
        clickedAt: notice.type === 'email.clicked' ? (message.clickedAt || notice.occurredAt) : message.clickedAt,
        deliveredAt: message.deliveredAt || notice.occurredAt,
      },
      notice.occurredAt
    );
    if (store.syncEnrollmentByResendId) {
      await store.syncEnrollmentByResendId(notice.resendId, notice.type, notice.occurredAt, null);
    }
    await store.audit({
      organizationId: message.organizationId,
      leadId: message.leadId,
      callId: message.callId || null,
      jobId: message.jobId || null,
      action: notice.type === 'email.opened' ? 'email_opened' : 'email_clicked',
      detail: { resendId: notice.resendId, source: 'resend_webhook' },
      createdAt: notice.occurredAt,
    });
    return { applied: true, duplicate: false };
  }

  if (notice.type === 'email.delivery_delayed') {
    await store.updateMessage(
      message.id,
      {
        status: 'delivery_delayed',
        lastError: 'Delivery delayed by recipient mail server',
      },
      notice.occurredAt
    );
    if (store.syncEnrollmentByResendId) {
      await store.syncEnrollmentByResendId(
        notice.resendId,
        notice.type,
        notice.occurredAt,
        'Delivery delayed by recipient mail server'
      );
    }
    await store.audit({
      organizationId: message.organizationId,
      leadId: message.leadId,
      callId: message.callId || null,
      jobId: message.jobId || null,
      action: notice.type,
      detail: { resendId: notice.resendId, source: 'resend_webhook' },
      createdAt: notice.occurredAt,
    });
    return { applied: true, duplicate: false };
  }

  const status = MESSAGE_STATUS[notice.type];
  if (!status) return { applied: false, duplicate: false };
  const errDetail = notice.type === 'email.failed' || notice.type === 'email.bounced' ? notice.type : null;
  await store.updateMessage(
    message.id,
    {
      status,
      deliveredAt: notice.type === 'email.delivered' ? notice.occurredAt : message.deliveredAt,
      complainedAt: notice.type === 'email.complained' ? notice.occurredAt : message.complainedAt,
      lastError: errDetail,
    },
    notice.occurredAt
  );
  if (store.syncEnrollmentByResendId) {
    await store.syncEnrollmentByResendId(notice.resendId, notice.type, notice.occurredAt, errDetail);
  }
  const jobStatus = JOB_STATUS[notice.type];
  if (jobStatus && message.jobId) {
    await store.updateJob(message.jobId, { status: jobStatus, lockedAt: null }, notice.occurredAt);
  }
  if (notice.type === 'email.bounced') {
    await store.addSuppression({ organizationId: message.organizationId, email: message.toEmail, reason: 'bounce' });
  }
  if (notice.type === 'email.complained') {
    await store.addSuppression({ organizationId: message.organizationId, email: message.toEmail, reason: 'complaint' });
    await store.recordUnsubscribe({ organizationId: message.organizationId, leadId: message.leadId, email: message.toEmail });
  }
  await store.audit({
    organizationId: message.organizationId,
    leadId: message.leadId,
    callId: message.callId,
    jobId: message.jobId,
    action: `email_${status}`,
    detail: { resendId: notice.resendId, source: 'resend_webhook' },
    createdAt: notice.occurredAt,
  });
  return { applied: true, duplicate: false };
}
