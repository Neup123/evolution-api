import { PrismaClient } from '@prisma/client';

import { OutboundSafetyService } from '../../src/api/services/outbound-safety.service';

async function main() {
  const prisma = new PrismaClient();
  try {
    const service = new OutboundSafetyService(prisma as any);
    const decision = await service.begin(process.argv[2], process.argv[3], { conversation: 'Synthetic cold opening' }, {
      enabled: true,
      typing: { enabled: false },
      rateLimit: { minimumIntervalMs: 0 },
      duplicate: { enabled: false },
      outreach: { enabled: true, newOrDormantRecipientsPerDay: 1, dormantAfterDays: 180 },
    });
    console.log(JSON.stringify(decision));
  } finally {
    await prisma.$disconnect();
  }
}
void main();
