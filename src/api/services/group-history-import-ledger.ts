import { PrismaRepository } from '@api/repository/repository.service';
import { HistoryImportLedger } from '@utils/group-history-control';

export function groupHistoryImportLedger(repository: PrismaRepository): HistoryImportLedger {
  return {
    async claim(key) {
      const result = await repository.groupHistoryImport.createMany({
        data: [{ ...key, state: 'CLAIMED' }],
        skipDuplicates: true,
      });
      return result.count === 1;
    },
    async read(key) {
      const row = await repository.groupHistoryImport.findFirst({ where: key });
      if (!row) return null;
      const { state, count } = row;
      if (state !== 'CLAIMED' && state !== 'DISPATCHED' && state !== 'UNCERTAIN')
        throw new Error('Invalid group history import ledger state');
      return { state, count };
    },
    async finish(key, state, count) {
      const result = await repository.groupHistoryImport.updateMany({
        where: { ...key, state: 'CLAIMED' },
        data: { state, count },
      });
      if (result.count !== 1) throw new Error('Group history import claim no longer valid');
    },
  };
}
