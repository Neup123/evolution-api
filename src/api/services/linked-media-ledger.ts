import { PrismaRepository } from '@api/repository/repository.service';
import { LinkedMediaLedger } from '@utils/linked-media-ledger';

export function linkedMediaLedger(repository: PrismaRepository): LinkedMediaLedger {
  return {
    async insert(claim) {
      const result = await repository.linkedMediaDispatch.createMany({
        data: [{ ...claim, state: 'CLAIMED' }],
        skipDuplicates: true,
      });
      return result.count === 1;
    },
    async read(key) {
      return repository.linkedMediaDispatch.findFirst({ where: key, select: { state: true, messageId: true } });
    },
    async finish(claim, state, messageId) {
      const result = await repository.linkedMediaDispatch.updateMany({
        where: { ...claim, state: 'CLAIMED' },
        data: { state, messageId },
      });
      if (result.count !== 1) throw new Error('Linked media dispatch claim no longer valid');
    },
  };
}
