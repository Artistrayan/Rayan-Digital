import type { Request } from 'express';
import { db, auditLogs } from '../../../../packages/database/index.ts';

export async function recordAuditLog(params: {
  actorUserId: number | null;
  action: string;
  targetType: string;
  targetId: string | number;
  metadata?: Record<string, unknown>;
  req?: Request;
}): Promise<void> {
  try {
    await db.insert(auditLogs).values({
      actorUserId: params.actorUserId,
      action: params.action,
      targetType: params.targetType,
      targetId: String(params.targetId),
      metadata: params.metadata ?? {},
      ipAddress: params.req?.ip || params.req?.socket.remoteAddress || null,
      userAgent: params.req?.headers['user-agent'] || null,
    });
  } catch (err) {
    console.error('Failed to record audit log:', err);
  }
}
