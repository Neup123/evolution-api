import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { prepareMysqlMigrationTree } from './prepare-mysql-migration-tree.mjs';

const require = createRequire(import.meta.url);
const providers = new Set(['mysql', 'postgresql', 'psql_bouncer']);

// No SQL writes are issued by the preflight. Prisma remains the migration writer.
export async function readMysqlMigrationMetadata(client) {
  const objects = await client.$queryRaw`SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()`;
  if (!Array.isArray(objects)) throw new Error('Invalid MySQL schema metadata');
  const tables = objects.map((row) => row.name);
  const rows = tables.includes('_prisma_migrations')
    ? await client.$queryRaw`SELECT migration_name, checksum, CAST(finished_at AS CHAR) AS finished_at, CAST(rolled_back_at AS CHAR) AS rolled_back_at FROM _prisma_migrations`
    : [];
  return { tables, rows };
}

export async function deployDatabase({ provider, root, runPrisma, readMetadata, runExistingProvider }) {
  if (!providers.has(provider)) throw new Error('Unsupported database provider');
  if (provider !== 'mysql') return runExistingProvider();
  // The image may contain a PostgreSQL client; generate the actual MySQL client
  // before inspecting metadata, without changing the database.
  await runPrisma(['generate', '--schema', join(root, 'prisma', 'mysql-schema.prisma')]);
  const metadata = await readMetadata();
  const tree = prepareMysqlMigrationTree({ root, ...metadata });
  try {
    await runPrisma(['migrate', 'deploy', '--schema', tree.schema]);
  } finally {
    tree.dispose();
  }
}

async function main() {
  require('dotenv').config();
  const root = process.cwd();
  const provider = process.env.DATABASE_PROVIDER ?? 'postgresql';
  const run = (file, args) => {
    const result = spawnSync(process.execPath, [file, ...args], { cwd: root, stdio: 'inherit' });
    if (result.status !== 0) throw new Error('Database command failed');
  };
  await deployDatabase({
    provider,
    root,
    runPrisma: (args) => run(require.resolve('prisma/build/index.js'), args),
    readMetadata: async () => {
      const { PrismaClient } = require('@prisma/client');
      const client = new PrismaClient();
      try {
        return await readMysqlMigrationMetadata(client);
      } finally {
        await client.$disconnect();
      }
    },
    runExistingProvider: () => run(join(root, 'runWithProvider.js'), [
      process.platform === 'win32'
        ? 'xcopy /E /I prisma\\DATABASE_PROVIDER-migrations prisma\\migrations && npx prisma migrate deploy --schema prisma\\DATABASE_PROVIDER-schema.prisma'
        : 'rm -rf ./prisma/migrations && cp -r ./prisma/DATABASE_PROVIDER-migrations ./prisma/migrations && npx prisma migrate deploy --schema ./prisma/DATABASE_PROVIDER-schema.prisma',
    ]),
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(() => {
    // Do not disclose connection strings or raw database errors from preflight.
    console.error('Database deployment failed; check provider, migration history and database availability.');
    process.exitCode = 1;
  });
}
