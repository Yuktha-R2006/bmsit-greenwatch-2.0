import {
  MongoClient,
  ServerApiVersion,
  type Collection,
  type Db,
  type Document,
} from 'mongodb';

export const MONGODB_DATABASE_NAME = 'BMSIT_Tree_Inventory';

export const REQUIRED_COLLECTIONS = [
  'users',
  'trees',
  'species',
  'zones',
  'surveys',
  'treeImages',
  'healthAssessments',
  'auditLogs',
  'mobileLoginTokens',
] as const;

export type MongoCollectionName = (typeof REQUIRED_COLLECTIONS)[number];

export interface CollectionEnsureResult {
  existing: MongoCollectionName[];
  created: MongoCollectionName[];
  all: string[];
}

export interface MongoPingResult {
  ok: boolean;
  database: string;
  latencyMs: number;
}

export interface MongoConnectionStatus {
  configured: boolean;
  connected: boolean;
  database: string;
  requiredCollections: readonly MongoCollectionName[];
  collectionsReady: boolean;
  lastConnectedAt: string | null;
  lastError: string | null;
}

interface MongoGlobalCache {
  client: MongoClient | null;
  db: Db | null;
  connectingPromise: Promise<Db> | null;
  collectionsReady: boolean;
  lastConnectedAt: string | null;
  lastError: string | null;
}

const globalForMongo = globalThis as typeof globalThis & {
  __bmsitMongoCache?: MongoGlobalCache;
};

const cache: MongoGlobalCache =
  globalForMongo.__bmsitMongoCache ??
  (globalForMongo.__bmsitMongoCache = {
    client: null,
    db: null,
    connectingPromise: null,
    collectionsReady: false,
    lastConnectedAt: null,
    lastError: null,
  });

function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  // Ensure credentials or full connection strings are never written to logs
  return raw.replace(/mongodb(\+srv)?:\/\/[^\s"'`]+/gi, '[REDACTED_MONGODB_URI]');
}

function getValidatedMongoUri(): string {
  const uri = process.env.MONGODB_URI?.trim();
  if (!uri) {
    throw new Error(
      'MONGODB_URI is not configured in server environment variables. Set it in your server secrets before connecting to MongoDB Atlas.'
    );
  }
  if (!/^mongodb(\+srv)?:\/\//i.test(uri)) {
    throw new Error(
      'MONGODB_URI must start with "mongodb://" or "mongodb+srv://".'
    );
  }
  if (/^mongodb(\+srv)?:\/\/(MY_MONGODB_URI|<|username:password)/i.test(uri)) {
    throw new Error(
      'MONGODB_URI appears to contain a placeholder value instead of a real MongoDB Atlas connection string.'
    );
  }
  return uri;
}

export async function ensureMongoCollections(
  database: Db
): Promise<CollectionEnsureResult> {
  const currentCollections = await database
    .listCollections({}, { nameOnly: true })
    .toArray();
  const currentNames = new Set(currentCollections.map((c) => c.name));

  const existing: MongoCollectionName[] = [];
  const created: MongoCollectionName[] = [];

  for (const name of REQUIRED_COLLECTIONS) {
    if (currentNames.has(name)) {
      existing.push(name);
      continue;
    }

    try {
      await database.createCollection(name);
      created.push(name);
      currentNames.add(name);
    } catch (err: any) {
      // MongoServerError code 48 = NamespaceExists (safe race condition guard)
      if (err?.code === 48 || err?.codeName === 'NamespaceExists') {
        existing.push(name);
      } else {
        throw err;
      }
    }
  }

  cache.collectionsReady = REQUIRED_COLLECTIONS.every((name) =>
    currentNames.has(name)
  );

  return {
    existing,
    created,
    all: Array.from(currentNames).sort(),
  };
}

export async function connectToMongoDB(): Promise<Db> {
  if (cache.db && cache.client) {
    return cache.db;
  }

  if (cache.connectingPromise) {
    return cache.connectingPromise;
  }

  cache.connectingPromise = (async () => {
    let client: MongoClient | null = null;
    try {
      const uri = getValidatedMongoUri();

      client = new MongoClient(uri, {
        serverApi: {
          version: ServerApiVersion.v1,
          strict: true,
          deprecationErrors: true,
        },
        maxPoolSize: 10,
        minPoolSize: 1,
        serverSelectionTimeoutMS: 10_000,
        connectTimeoutMS: 10_000,
        socketTimeoutMS: 45_000,
      });

      await client.connect();

      const database = client.db(MONGODB_DATABASE_NAME);

      // Verify live connectivity with a ping command
      const startedAt = Date.now();
      await database.command({ ping: 1 });
      const latencyMs = Date.now() - startedAt;

      console.log(
        `[MongoDB] Connected successfully to MongoDB Atlas database "${MONGODB_DATABASE_NAME}" (ping ${latencyMs}ms).`
      );

      const collectionsResult = await ensureMongoCollections(database);
      console.log(
        `[MongoDB] Collections verified (${collectionsResult.existing.length} existing, ${collectionsResult.created.length} created): ${REQUIRED_COLLECTIONS.join(', ')}`
      );

      cache.client = client;
      cache.db = database;
      cache.lastConnectedAt = new Date().toISOString();
      cache.lastError = null;

      return database;
    } catch (err) {
      const safeMessage = sanitizeErrorMessage(err);
      cache.lastError = safeMessage;
      cache.collectionsReady = false;

      if (client) {
        try {
          await client.close();
        } catch {
          // Ignore close errors after failed connect
        }
      }

      console.error(`[MongoDB] Connection failed: ${safeMessage}`);
      throw new Error(`MongoDB connection failed: ${safeMessage}`);
    } finally {
      cache.connectingPromise = null;
    }
  })();

  return cache.connectingPromise;
}

export async function getMongoDb(): Promise<Db> {
  return connectToMongoDB();
}

export async function getMongoCollection<TSchema extends Document = Document>(
  name: MongoCollectionName
): Promise<Collection<TSchema>> {
  const database = await getMongoDb();
  return database.collection<TSchema>(name);
}

export async function pingMongoDB(): Promise<MongoPingResult> {
  const database = await getMongoDb();
  const startedAt = Date.now();
  const response = await database.command({ ping: 1 });
  return {
    ok: response?.ok === 1,
    database: database.databaseName,
    latencyMs: Date.now() - startedAt,
  };
}

export function getMongoConnectionStatus(): MongoConnectionStatus {
  const configured = Boolean(process.env.MONGODB_URI?.trim());
  return {
    configured,
    connected: Boolean(cache.client && cache.db),
    database: MONGODB_DATABASE_NAME,
    requiredCollections: REQUIRED_COLLECTIONS,
    collectionsReady: cache.collectionsReady,
    lastConnectedAt: cache.lastConnectedAt,
    lastError: cache.lastError,
  };
}

export async function closeMongoConnection(): Promise<void> {
  if (cache.connectingPromise) {
    try {
      await cache.connectingPromise;
    } catch {
      // Ignore pending failure during shutdown
    }
  }
  if (cache.client) {
    await cache.client.close();
    cache.client = null;
    cache.db = null;
    cache.collectionsReady = false;
    console.log('[MongoDB] Connection closed cleanly.');
  }
}
