import { BUILD_FINGERPRINT, MIGRATION } from '../generated/migration-version.js';
import { PrismaClient } from '../generated/prisma/client.js';
import { PrismaPg } from '@prisma/adapter-pg';
import { Redis } from 'ioredis';
import type { Config } from './config.js';
import type { MediaStore } from './media-store.js';

export { MIGRATION };
export function createDb(config: Config) {
  return new PrismaClient({ adapter: new PrismaPg({
    connectionString: config.DATABASE_URL, connectionTimeoutMillis: 3000,
    // Reuse TLS connections across the API and gateway readiness polling intervals.
    max: 10, idleTimeoutMillis: 30_000, statement_timeout: 5000,
  }) });
}
export function resources(config: Config) {
  const db = createDb(config);
  const redis = new Redis(config.REDIS_URL, {
    lazyConnect: true, enableOfflineQueue: false, maxRetriesPerRequest: 1,
    connectTimeout: 1000, commandTimeout: 1500, retryStrategy: () => null,
  });
  // Errors are reported by health checks without leaking connection credentials.
  redis.on('error', () => {});
  return { db, redis };
}
export type Resources = ReturnType<typeof resources>;
const connecting = new WeakMap<Redis,Promise<void>>();
export async function ensureRedis(redis:Redis):Promise<void>{
  if(redis.status==='ready')return;
  const existing=connecting.get(redis);if(existing)return existing;
  const pending=(redis.status==='wait'||redis.status==='end')?redis.connect().then(()=>undefined):new Promise<void>((resolve,reject)=>{
    const cleanup=()=>{clearTimeout(timer);redis.off('ready',ready);redis.off('error',failed);redis.off('end',failed);};
    const ready=()=>{cleanup();resolve();},failed=()=>{cleanup();reject(new Error('Redis unavailable'));};
    const timer=setTimeout(failed,2000);redis.once('ready',ready);redis.once('error',failed);redis.once('end',failed);
  });
  connecting.set(redis,pending);try{await pending;}finally{if(connecting.get(redis)===pending)connecting.delete(redis);}
}

const schemaQueries = new WeakMap<Resources['db'], Promise<boolean>>();

export function databaseMatchesBuild(db: Resources['db']) {
  const running = schemaQueries.get(db);
  if (running) return running;

  // Share an active query without caching the outcome across migration changes.
  const check = checkDatabaseSchema(db).finally(() => { schemaQueries.delete(db); });
  schemaQueries.set(db, check);
  return check;
}

async function checkDatabaseSchema(db: Resources['db']) {
  try {
    const [migration] = await db.$queryRaw<Array<{ migration_name: string | null; unfinished: boolean }>>`
      SELECT (
        SELECT migration_name FROM _prisma_migrations
        WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
        ORDER BY started_at DESC, migration_name DESC LIMIT 1
      ) AS migration_name, EXISTS (
        SELECT 1 FROM _prisma_migrations
        WHERE finished_at IS NULL AND rolled_back_at IS NULL
      ) AS unfinished`;
    return migration?.migration_name === MIGRATION && migration.unfinished === false;
  } catch {
    return false;
  }
}

export async function readiness({ db, redis }: Resources, store?: Pick<MediaStore, 'ready'>) {
  const [postgres, redisOk, storageOk] = await Promise.all([
    databaseMatchesBuild(db),
    ensureRedis(redis).then(() => redis.ping()).then(reply => reply === 'PONG').catch(() => false),
    store?.ready().then(() => true).catch(() => false),
  ]);
  return {
    status: postgres && redisOk && storageOk !== false ? 'ready' as const : 'unavailable' as const,
    dependencies: {
      postgres: postgres ? 'up' : 'down', redis: redisOk ? 'up' : 'down',
      ...(storageOk === undefined ? {} : { storage: storageOk ? 'up' : 'down' }),
    },
    schemaVersion: postgres ? MIGRATION : null,
    buildFingerprint: BUILD_FINGERPRINT,
  };
}
export async function closeResources({ db, redis }: Resources) {
  await Promise.allSettled([db.$disconnect(), redis.quit()]);
  redis.disconnect();
}
