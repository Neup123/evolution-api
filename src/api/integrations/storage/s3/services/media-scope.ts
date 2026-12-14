import type { Prisma } from '@prisma/client';

type MediaFilters = { id?: string; type?: string; messageId?: number };

/** The path instance is authenticated before this service runs. Never accept scope or Prisma predicates from request data. */
export function scopedMediaWhere(instanceName: string, query?: MediaFilters): Prisma.MediaWhereInput {
  if (typeof instanceName !== 'string' || !instanceName.trim()) {
    throw new Error('Authenticated instance name is required');
  }

  const where: Prisma.MediaWhereInput = {
    Instance: { is: { name: instanceName } },
    // Legacy or corrupt media rows must not expose a related message from a different instance.
    Message: { is: { Instance: { is: { name: instanceName } } } },
  };

  if (query?.id !== undefined) {
    if (typeof query.id !== 'string' || !query.id.trim()) throw new Error('Invalid media id');
    where.id = query.id;
  }
  if (query?.type !== undefined) {
    if (typeof query.type !== 'string' || !query.type.trim()) throw new Error('Invalid media type');
    where.type = query.type;
  }
  if (query?.messageId !== undefined) {
    if (!Number.isSafeInteger(query.messageId)) throw new Error('Invalid message id');
    // Both supported Prisma providers store messageId as a string.
    where.messageId = String(query.messageId);
  }
  return where;
}
