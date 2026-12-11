import { ConfigService, Database } from '@config/env.config';
import { Logger } from '@config/logger.config';
import { Prisma, PrismaClient } from '@prisma/client';

export class Query<T> {
  where?: T;
  sort?: 'asc' | 'desc';
  page?: number;
  offset?: number;
}

type MessageKeyField = 'id' | 'fromMe' | 'participant' | 'remoteJid' | 'remoteJidAlt';

type MessagePageFilter = {
  id?: string;
  source?: string;
  messageType?: string;
  timestamp?: { gte: number; lte: number };
  key?: { id?: string; fromMe?: boolean; participant?: string; remoteJid?: string; remoteJidAlt?: string };
};

export class PrismaRepository extends PrismaClient {
  constructor(private readonly configService: ConfigService) {
    super();
  }

  private readonly logger = new Logger('PrismaRepository');

  private get mysqlProvider() {
    return this.configService.get<Database>('DATABASE').PROVIDER === 'mysql';
  }

  // The caller supplies only an allowlisted JSON key field; all values are bound.
  private messageKeyPredicate(field: MessageKeyField, value: string | boolean): Prisma.Sql {
    const type = typeof value;
    const text = String(value);
    return this.mysqlProvider
      ? Prisma.sql`JSON_TYPE(JSON_EXTRACT(\`key\`, ${'$.' + field})) = ${type.toUpperCase()}
          AND BINARY JSON_UNQUOTE(JSON_EXTRACT(\`key\`, ${'$.' + field})) = BINARY ${text}`
      : Prisma.sql`jsonb_typeof("key" -> ${field}::text) = ${type}
          AND "key" ->> ${field}::text = ${text}`;
  }

  // Match original JSON keys, including legacy rows without a canonical waMessageId.
  public async messageKeyWhere(
    instanceId: string,
    field: MessageKeyField,
    value: string | boolean,
    options: { first?: boolean; chatwootOnly?: boolean } = {},
  ): Promise<Prisma.MessageWhereInput> {
    if (!instanceId) throw new Error('Message-key lookup requires an instance');
    const predicate = this.messageKeyPredicate(field, value);
    const limit = options.first ? Prisma.sql`LIMIT 1` : Prisma.empty;
    const ids = this.mysqlProvider
      ? await this.$queryRaw<{ id: string }[]>`
          SELECT \`id\` FROM \`Message\` WHERE \`instanceId\` = ${instanceId} AND (${predicate})
          ${options.chatwootOnly ? Prisma.sql`AND \`chatwootMessageId\` IS NOT NULL` : Prisma.empty}
          ORDER BY \`id\` ${limit}
        `
      : await this.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "Message" WHERE "instanceId" = ${instanceId} AND (${predicate})
          ${options.chatwootOnly ? Prisma.sql`AND "chatwootMessageId" IS NOT NULL` : Prisma.empty}
          ORDER BY "id" ${limit}
        `;
    return { instanceId, id: { in: ids.map((row) => row.id) } };
  }

  // Count and page inside the database rather than materializing an entire chat's IDs.
  // Both the JSON key aliases and canonical archive columns participate in chat matching.
  public async messagePageIds(instanceId: string, filter: MessagePageFilter, skip: number, take: number) {
    if (!instanceId) throw new Error('Message page requires an instance');
    if (!Number.isSafeInteger(skip) || skip < 0 || !Number.isSafeInteger(take) || take < 1)
      throw new Error('Invalid message page');
    const mysql = this.mysqlProvider;
    const c = mysql
      ? {
          table: Prisma.sql`\`Message\``,
          id: Prisma.sql`\`id\``,
          instance: Prisma.sql`\`instanceId\``,
          source: Prisma.sql`CAST(\`source\` AS CHAR)`,
          type: Prisma.sql`\`messageType\``,
          timestamp: Prisma.sql`\`messageTimestamp\``,
          jid: Prisma.sql`\`remoteJid\``,
          alt: Prisma.sql`\`remoteJidAlt\``,
        }
      : {
          table: Prisma.sql`"Message"`,
          id: Prisma.sql`"id"`,
          instance: Prisma.sql`"instanceId"`,
          source: Prisma.sql`"source"::text`,
          type: Prisma.sql`"messageType"`,
          timestamp: Prisma.sql`"messageTimestamp"`,
          jid: Prisma.sql`"remoteJid"`,
          alt: Prisma.sql`"remoteJidAlt"`,
        };
    const predicates = [Prisma.sql`${c.instance} = ${instanceId}`];
    if (filter.id !== undefined) predicates.push(Prisma.sql`${c.id} = ${filter.id}`);
    if (filter.source !== undefined) predicates.push(Prisma.sql`${c.source} = ${filter.source}`);
    if (filter.messageType !== undefined) predicates.push(Prisma.sql`${c.type} = ${filter.messageType}`);
    if (filter.timestamp) {
      const { gte, lte } = filter.timestamp;
      if (!Number.isSafeInteger(gte) || !Number.isSafeInteger(lte) || gte > lte)
        throw new Error('Invalid message timestamp range');
      predicates.push(Prisma.sql`${c.timestamp} BETWEEN ${gte} AND ${lte}`);
    }
    const key = filter.key;
    if (key?.id) predicates.push(this.messageKeyPredicate('id', key.id));
    if (key?.fromMe !== undefined) predicates.push(this.messageKeyPredicate('fromMe', key.fromMe));
    if (key?.participant) predicates.push(this.messageKeyPredicate('participant', key.participant));
    const jids = [...new Set([key?.remoteJid, key?.remoteJidAlt].filter((jid): jid is string => !!jid))];
    if (jids.length) {
      const aliases = jids.flatMap((jid) => [
        Prisma.sql`(${this.messageKeyPredicate('remoteJid', jid)})`,
        Prisma.sql`(${this.messageKeyPredicate('remoteJidAlt', jid)})`,
        mysql ? Prisma.sql`BINARY ${c.jid} = BINARY ${jid}` : Prisma.sql`${c.jid} = ${jid}`,
        mysql ? Prisma.sql`BINARY ${c.alt} = BINARY ${jid}` : Prisma.sql`${c.alt} = ${jid}`,
      ]);
      predicates.push(Prisma.sql`(${Prisma.join(aliases, ' OR ')})`);
    }
    const where = Prisma.join(predicates, ' AND ');
    const [counts, rows] = await Promise.all([
      this.$queryRaw<{ count: bigint }[]>`SELECT COUNT(*) AS count FROM ${c.table} WHERE ${where}`,
      this.$queryRaw<{ id: string }[]>`
        SELECT ${c.id} FROM ${c.table} WHERE ${where}
        ORDER BY ${c.timestamp} DESC, ${c.id} DESC LIMIT ${take} OFFSET ${skip}
      `,
    ]);
    return { count: Number(counts[0]?.count ?? 0), ids: rows.map((row) => row.id) };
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
