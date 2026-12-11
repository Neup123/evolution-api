import { ConfigService, Database } from '@config/env.config';
import { Logger } from '@config/logger.config';
import { Prisma, PrismaClient } from '@prisma/client';

export class Query<T> {
  where?: T;
  sort?: 'asc' | 'desc';
  page?: number;
  offset?: number;
}

export class PrismaRepository extends PrismaClient {
  constructor(private readonly configService: ConfigService) {
    super();
  }

  private readonly logger = new Logger('PrismaRepository');

  // Match original JSON keys, including legacy rows without a canonical waMessageId.
  // Both SQL dialects use fixed identifiers and parameterized paths and values.
  public async messageKeyWhere(
    instanceId: string,
    field: 'id' | 'fromMe',
    value: string | boolean,
    options: { first?: boolean; chatwootOnly?: boolean } = {},
  ): Promise<Prisma.MessageWhereInput> {
    if (!instanceId) throw new Error('Message-key lookup requires an instance');
    const mysql = this.configService.get<Database>('DATABASE').PROVIDER === 'mysql';
    const type = typeof value;
    const text = String(value);
    const limit = options.first ? Prisma.sql`LIMIT 1` : Prisma.empty;
    const ids = mysql
      ? await this.$queryRaw<{ id: string }[]>`
          SELECT \`id\` FROM \`Message\`
          WHERE \`instanceId\` = ${instanceId}
            AND JSON_TYPE(JSON_EXTRACT(\`key\`, ${'$.' + field})) = ${type.toUpperCase()}
            AND BINARY JSON_UNQUOTE(JSON_EXTRACT(\`key\`, ${'$.' + field})) = BINARY ${text}
            ${options.chatwootOnly ? Prisma.sql`AND \`chatwootMessageId\` IS NOT NULL` : Prisma.empty}
          ORDER BY \`id\`
          ${limit}
        `
      : await this.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "Message"
          WHERE "instanceId" = ${instanceId}
            AND jsonb_typeof("key" -> ${field}::text) = ${type}
            AND "key" ->> ${field}::text = ${text}
            ${options.chatwootOnly ? Prisma.sql`AND "chatwootMessageId" IS NOT NULL` : Prisma.empty}
          ORDER BY "id"
          ${limit}
        `;
    return { instanceId, id: { in: ids.map((row) => row.id) } };
  }

  public async onModuleInit() {
    await this.$connect();
    this.logger.info('Repository:Prisma - ON');
  }

  public async onModuleDestroy() {
    await this.$disconnect();
    this.logger.warn('Repository:Prisma - OFF');
  }
}
