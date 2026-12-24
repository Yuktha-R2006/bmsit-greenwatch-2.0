import 'dotenv/config';
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import type { ObjectId, Db } from 'mongodb';
import {
  closeMongoConnection,
  connectToMongoDB,
  ensureMongoCollections,
  MONGODB_DATABASE_NAME,
} from './mongodb.ts';

interface MigrationCountSummary {
  sqliteTable: string;
  mongoCollection: string;
  sqliteCount: number;
  mongoCount: number;
  insertedOrMatched: {
    inserted: number;
    updated: number;
    unchanged: number;
  };
  exactMatch: boolean;
}

interface ValidationReport {
  database: string;
  executedAt: string;
  sqlitePath: string;
  counts: MigrationCountSummary[];
  missingRecords: Record<string, number[]>;
  duplicateChecks: Record<string, number>;
  relationshipChecks: Record<string, { checked: number; broken: number }>;
  passwordHashIntegrity: { checked: number; allMatchedExact: boolean };
  imageReferenceChecks: { checked: number; missingFiles: number };
  timestampChecks: { checked: number; allMatchedExact: boolean };
  healthAssessmentsSummary: {
    sourceSurveys: number;
    migratedHealthAssessments: number;
  };
  indexesEnsured: Record<string, string[]>;
  overallValid: boolean;
}

const SQLITE_PATH = path.resolve(process.cwd(), 'data', 'bmsit_trees.db');
const UPLOADS_DIR = path.resolve(process.cwd(), 'uploads');

function parseSqliteUtcDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  // SQLite datetime('now') produces "YYYY-MM-DD HH:MM:SS" in UTC
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(trimmed)) {
    const iso = trimmed.replace(' ', 'T') + (/[zZ]|[+-]\d{2}:\d{2}$/.test(trimmed) ? '' : 'Z');
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(trimmed);
  return Number.isNaN(d.getTime()) ? null : d;
}

function tryParseGeoJson(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

async function ensureIndexes(mongoDb: Db): Promise<Record<string, string[]>> {
  const specs: Record<string, Array<{ key: Record<string, any>; options?: Record<string, any> }>> = {
    users: [
      { key: { legacyId: 1 }, options: { unique: true, name: 'uniq_users_legacyId' } },
      { key: { email: 1 }, options: { unique: true, name: 'uniq_users_email' } },
    ],
    species: [
      { key: { legacyId: 1 }, options: { unique: true, name: 'uniq_species_legacyId' } },
      { key: { scientificName: 1 }, options: { unique: true, name: 'uniq_species_scientificName' } },
    ],
    zones: [
      { key: { legacyId: 1 }, options: { unique: true, name: 'uniq_zones_legacyId' } },
      { key: { code: 1 }, options: { unique: true, name: 'uniq_zones_code' } },
    ],
    trees: [
      { key: { legacyId: 1 }, options: { unique: true, name: 'uniq_trees_legacyId' } },
      { key: { treeCode: 1 }, options: { unique: true, name: 'uniq_trees_treeCode' } },
      { key: { zoneLegacyId: 1 }, options: { name: 'idx_trees_zoneLegacyId' } },
      { key: { speciesLegacyId: 1 }, options: { name: 'idx_trees_speciesLegacyId' } },
      { key: { verificationStatus: 1 }, options: { name: 'idx_trees_verificationStatus' } },
      { key: { currentHealthScore: 1 }, options: { name: 'idx_trees_currentHealthScore' } },
      { key: { status: 1 }, options: { name: 'idx_trees_status' } },
      { key: { location: '2dsphere' }, options: { name: 'idx_trees_location_2dsphere' } },
    ],
    surveys: [
      { key: { legacyId: 1 }, options: { unique: true, name: 'uniq_surveys_legacyId' } },
      { key: { treeLegacyId: 1 }, options: { name: 'idx_surveys_treeLegacyId' } },
      { key: { surveyDate: 1 }, options: { name: 'idx_surveys_surveyDate' } },
      {
        key: { offlineClientId: 1 },
        options: {
          unique: true,
          partialFilterExpression: { offlineClientId: { $type: 'string' } },
          name: 'uniq_surveys_offlineClientId_partial',
        },
      },
    ],
    treeImages: [
      { key: { legacyId: 1 }, options: { unique: true, name: 'uniq_treeImages_legacyId' } },
      { key: { treeLegacyId: 1 }, options: { name: 'idx_treeImages_treeLegacyId' } },
      { key: { surveyLegacyId: 1 }, options: { name: 'idx_treeImages_surveyLegacyId' } },
    ],
    healthAssessments: [
      { key: { assessmentKey: 1 }, options: { unique: true, name: 'uniq_healthAssessments_key' } },
      { key: { treeLegacyId: 1 }, options: { name: 'idx_healthAssessments_treeLegacyId' } },
      { key: { assessedAt: 1 }, options: { name: 'idx_healthAssessments_assessedAt' } },
    ],
    auditLogs: [
      { key: { legacyId: 1 }, options: { unique: true, name: 'uniq_auditLogs_legacyId' } },
      { key: { entityType: 1, entityId: 1 }, options: { name: 'idx_auditLogs_entity' } },
      { key: { createdAt: -1 }, options: { name: 'idx_auditLogs_createdAt' } },
    ],
  };

  const ensured: Record<string, string[]> = {};
  for (const [colName, colSpecs] of Object.entries(specs)) {
    const col = mongoDb.collection(colName);
    const createdNames: string[] = [];
    for (const s of colSpecs) {
      const idxName = await col.createIndex(s.key, s.options ?? {});
      createdNames.push(idxName);
    }
    ensured[colName] = createdNames;
  }
  return ensured;
}

async function upsertByKey(
  mongoDb: Db,
  collectionName: string,
  filterKey: string,
  rows: Record<string, any>[]
): Promise<{ inserted: number; updated: number; unchanged: number }> {
  const col = mongoDb.collection(collectionName);
  let inserted = 0;
  let updated = 0;
  let unchanged = 0;

  for (const doc of rows) {
    const filter = { [filterKey]: doc[filterKey] };
    const result = await col.updateOne(
      filter,
      {
        $set: doc,
        $setOnInsert: { migratedAt: new Date() },
      },
      { upsert: true }
    );
    if (result.upsertedCount > 0) inserted++;
    else if (result.modifiedCount > 0) updated++;
    else unchanged++;
  }

  return { inserted, updated, unchanged };
}

async function buildLegacyToObjectIdMap(
  mongoDb: Db,
  collectionName: string
): Promise<Map<number, ObjectId>> {
  const docs = await mongoDb
    .collection(collectionName)
    .find({}, { projection: { _id: 1, legacyId: 1 } })
    .toArray();
  const map = new Map<number, ObjectId>();
  for (const doc of docs) {
    if (typeof doc.legacyId === 'number' && doc._id) {
      map.set(doc.legacyId, doc._id as ObjectId);
    }
  }
  return map;
}

async function countDuplicatesByField(
  mongoDb: Db,
  collectionName: string,
  field: string,
  excludeNull = false
): Promise<number> {
  const matchStage = excludeNull ? { [field]: { $type: 'string' } } : {};
  const pipeline = [
    { $match: matchStage },
    { $group: { _id: `$${field}`, count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } },
    { $count: 'dupGroups' },
  ];
  const res = await mongoDb.collection(collectionName).aggregate(pipeline).toArray();
  return res[0]?.dupGroups ?? 0;
}

export async function runSqliteToMongoMigration(): Promise<ValidationReport> {
  if (!fs.existsSync(SQLITE_PATH)) {
    throw new Error(`SQLite database not found at ${SQLITE_PATH}`);
  }

  // Strictly read-only access so SQLite is never modified
  const sqlite = new Database(SQLITE_PATH, { readonly: true });
  const mongoDb = await connectToMongoDB();

  try {
    await ensureMongoCollections(mongoDb);
    const indexesEnsured = await ensureIndexes(mongoDb);

    // 1. Read all SQLite source tables
    const sqlUsers = sqlite.prepare('SELECT * FROM users ORDER BY id ASC').all() as any[];
    const sqlSpecies = sqlite.prepare('SELECT * FROM species ORDER BY id ASC').all() as any[];
    const sqlZones = sqlite.prepare('SELECT * FROM zones ORDER BY id ASC').all() as any[];
    const sqlTrees = sqlite.prepare('SELECT * FROM trees ORDER BY id ASC').all() as any[];
    const sqlSurveys = sqlite.prepare('SELECT * FROM surveys ORDER BY id ASC').all() as any[];
    const sqlPhotos = sqlite.prepare('SELECT * FROM photos ORDER BY id ASC').all() as any[];
    const sqlAudit = sqlite.prepare('SELECT * FROM audit_log ORDER BY id ASC').all() as any[];

    // 2. Migrate USERS (preserving exact password_hash securely)
    const userDocs = sqlUsers.map((u) => ({
      legacyId: Number(u.id),
      name: String(u.name),
      email: String(u.email).trim().toLowerCase(),
      passwordHash: String(u.password_hash),
      role: String(u.role),
      department: u.department ?? null,
      usnOrId: u.usn_or_id ?? null,
      isActive: Boolean(u.is_active === 1),
      createdAt: parseSqliteUtcDate(u.created_at),
      updatedAt: parseSqliteUtcDate(u.updated_at),
      createdAtRaw: u.created_at ?? null,
      updatedAtRaw: u.updated_at ?? null,
    }));
    const userUpsert = await upsertByKey(mongoDb, 'users', 'legacyId', userDocs);
    const userIdMap = await buildLegacyToObjectIdMap(mongoDb, 'users');

    // 3. Migrate SPECIES
    const speciesDocs = sqlSpecies.map((s) => ({
      legacyId: Number(s.id),
      commonName: String(s.common_name),
      scientificName: String(s.scientific_name),
      family: s.family ?? null,
      nativeStatus: String(s.native_status ?? 'Native'),
      avgCanopyM: s.avg_canopy_m !== null && s.avg_canopy_m !== undefined ? Number(s.avg_canopy_m) : null,
      description: s.description ?? null,
      createdAt: parseSqliteUtcDate(s.created_at),
      updatedAt: parseSqliteUtcDate(s.updated_at),
      createdAtRaw: s.created_at ?? null,
      updatedAtRaw: s.updated_at ?? null,
    }));
    const speciesUpsert = await upsertByKey(mongoDb, 'species', 'legacyId', speciesDocs);
    const speciesIdMap = await buildLegacyToObjectIdMap(mongoDb, 'species');

    // 4. Migrate ZONES
    const zoneDocs = sqlZones.map((z) => ({
      legacyId: Number(z.id),
      code: String(z.code),
      name: String(z.name),
      description: z.description ?? null,
      color: String(z.color ?? '#166534'),
      boundaryGeoJson: tryParseGeoJson(z.boundary_geojson),
      boundaryGeoJsonRaw: z.boundary_geojson ?? null,
      assignedSurveyorLegacyId: z.assigned_surveyor_id !== null ? Number(z.assigned_surveyor_id) : null,
      assignedSurveyorObjectId: z.assigned_surveyor_id !== null ? (userIdMap.get(Number(z.assigned_surveyor_id)) ?? null) : null,
      createdAt: parseSqliteUtcDate(z.created_at),
      updatedAt: parseSqliteUtcDate(z.updated_at),
      createdAtRaw: z.created_at ?? null,
      updatedAtRaw: z.updated_at ?? null,
    }));
    const zoneUpsert = await upsertByKey(mongoDb, 'zones', 'legacyId', zoneDocs);
    const zoneIdMap = await buildLegacyToObjectIdMap(mongoDb, 'zones');

    // 5. Migrate TREES
    const treeDocs = sqlTrees.map((t) => ({
      legacyId: Number(t.id),
      treeCode: String(t.tree_code),
      physicalTagNo: t.physical_tag_no ?? null,
      speciesLegacyId: Number(t.species_id),
      speciesObjectId: speciesIdMap.get(Number(t.species_id)) ?? null,
      zoneLegacyId: t.zone_id !== null ? Number(t.zone_id) : null,
      zoneObjectId: t.zone_id !== null ? (zoneIdMap.get(Number(t.zone_id)) ?? null) : null,
      latitude: Number(t.latitude),
      longitude: Number(t.longitude),
      location: {
        type: 'Point',
        coordinates: [Number(t.longitude), Number(t.latitude)],
      },
      gpsAccuracyM: t.gps_accuracy_m !== null ? Number(t.gps_accuracy_m) : null,
      plantedDate: t.planted_date ?? null,
      isNewlyPlanted: Boolean(t.is_newly_planted === 1),
      currentGirthCm: Number(t.current_girth_cm),
      currentDiameterCm: Number(t.current_diameter_cm),
      currentHeightM: Number(t.current_height_m),
      currentCanopyM: Number(t.current_canopy_m ?? 0),
      currentHealthScore: Number(t.current_health_score),
      status: String(t.status),
      verificationStatus: String(t.verification_status ?? 'Pending'),
      verifiedByLegacyId: t.verified_by !== null ? Number(t.verified_by) : null,
      verifiedByObjectId: t.verified_by !== null ? (userIdMap.get(Number(t.verified_by)) ?? null) : null,
      verifiedAt: parseSqliteUtcDate(t.verified_at),
      verifiedAtRaw: t.verified_at ?? null,
      reviewComment: t.review_comment ?? null,
      createdByLegacyId: t.created_by !== null ? Number(t.created_by) : null,
      createdByObjectId: t.created_by !== null ? (userIdMap.get(Number(t.created_by)) ?? null) : null,
      lastSurveyDate: parseSqliteUtcDate(t.last_survey_date),
      lastSurveyDateRaw: t.last_survey_date ?? null,
      createdAt: parseSqliteUtcDate(t.created_at),
      updatedAt: parseSqliteUtcDate(t.updated_at),
      createdAtRaw: t.created_at ?? null,
      updatedAtRaw: t.updated_at ?? null,
    }));
    const treeUpsert = await upsertByKey(mongoDb, 'trees', 'legacyId', treeDocs);
    const treeIdMap = await buildLegacyToObjectIdMap(mongoDb, 'trees');

    // 6. Migrate SURVEYS
    const surveyDocs = sqlSurveys.map((sv) => ({
      legacyId: Number(sv.id),
      treeLegacyId: Number(sv.tree_id),
      treeObjectId: treeIdMap.get(Number(sv.tree_id)) ?? null,
      surveyorLegacyId: sv.surveyor_id !== null ? Number(sv.surveyor_id) : null,
      surveyorObjectId: sv.surveyor_id !== null ? (userIdMap.get(Number(sv.surveyor_id)) ?? null) : null,
      surveyorName: String(sv.surveyor_name),
      surveyDate: parseSqliteUtcDate(sv.survey_date),
      surveyDateRaw: sv.survey_date ?? null,
      previousGirthCm: sv.previous_girth_cm !== null ? Number(sv.previous_girth_cm) : null,
      girthCm: Number(sv.girth_cm),
      diameterCm: Number(sv.diameter_cm),
      heightM: Number(sv.height_m),
      canopySpreadM: Number(sv.canopy_spread_m),
      previousHealthScore: sv.previous_health_score !== null ? Number(sv.previous_health_score) : null,
      healthScore: Number(sv.health_score),
      status: String(sv.status),
      conditionNotes: sv.condition_notes ?? null,
      gpsAccuracyM: sv.gps_accuracy_m !== null ? Number(sv.gps_accuracy_m) : null,
      latitude: Number(sv.latitude),
      longitude: Number(sv.longitude),
      location: {
        type: 'Point',
        coordinates: [Number(sv.longitude), Number(sv.latitude)],
      },
      verificationStatus: String(sv.verification_status ?? 'Pending'),
      reviewedByLegacyId: sv.reviewed_by !== null ? Number(sv.reviewed_by) : null,
      reviewedByObjectId: sv.reviewed_by !== null ? (userIdMap.get(Number(sv.reviewed_by)) ?? null) : null,
      reviewComment: sv.review_comment ?? null,
      offlineClientId: sv.offline_client_id ?? null,
      createdAt: parseSqliteUtcDate(sv.created_at),
      updatedAt: parseSqliteUtcDate(sv.updated_at),
      createdAtRaw: sv.created_at ?? null,
      updatedAtRaw: sv.updated_at ?? null,
    }));
    const surveyUpsert = await upsertByKey(mongoDb, 'surveys', 'legacyId', surveyDocs);
    const surveyIdMap = await buildLegacyToObjectIdMap(mongoDb, 'surveys');

    // 7. Migrate PHOTOS -> treeImages
    const photoDocs = sqlPhotos.map((p) => ({
      legacyId: Number(p.id),
      treeLegacyId: Number(p.tree_id),
      treeObjectId: treeIdMap.get(Number(p.tree_id)) ?? null,
      surveyLegacyId: p.survey_id !== null ? Number(p.survey_id) : null,
      surveyObjectId: p.survey_id !== null ? (surveyIdMap.get(Number(p.survey_id)) ?? null) : null,
      filePath: String(p.file_path),
      originalName: p.original_name ?? null,
      mimeType: p.mime_type ?? null,
      fileSize: p.file_size !== null ? Number(p.file_size) : null,
      uploadedByLegacyId: p.uploaded_by !== null ? Number(p.uploaded_by) : null,
      uploadedByObjectId: p.uploaded_by !== null ? (userIdMap.get(Number(p.uploaded_by)) ?? null) : null,
      createdAt: parseSqliteUtcDate(p.created_at),
      createdAtRaw: p.created_at ?? null,
    }));
    const photoUpsert = await upsertByKey(mongoDb, 'treeImages', 'legacyId', photoDocs);

    // 8. Derive historical HEALTH ASSESSMENTS from surveys (idempotent by assessmentKey)
    const healthDocs = sqlSurveys.map((sv) => ({
      assessmentKey: `survey:${sv.id}`,
      sourceSurveyLegacyId: Number(sv.id),
      sourceSurveyObjectId: surveyIdMap.get(Number(sv.id)) ?? null,
      treeLegacyId: Number(sv.tree_id),
      treeObjectId: treeIdMap.get(Number(sv.tree_id)) ?? null,
      assessedByLegacyId: sv.surveyor_id !== null ? Number(sv.surveyor_id) : null,
      assessedByObjectId: sv.surveyor_id !== null ? (userIdMap.get(Number(sv.surveyor_id)) ?? null) : null,
      assessedByName: String(sv.surveyor_name),
      assessedAt: parseSqliteUtcDate(sv.survey_date),
      assessedAtRaw: sv.survey_date ?? null,
      previousHealthScore: sv.previous_health_score !== null ? Number(sv.previous_health_score) : null,
      healthScore: Number(sv.health_score),
      healthDelta:
        sv.previous_health_score !== null
          ? Number(sv.health_score) - Number(sv.previous_health_score)
          : null,
      status: String(sv.status),
      conditionNotes: sv.condition_notes ?? null,
      verificationStatus: String(sv.verification_status ?? 'Pending'),
      createdAt: parseSqliteUtcDate(sv.created_at),
      createdAtRaw: sv.created_at ?? null,
    }));
    const healthUpsert = await upsertByKey(mongoDb, 'healthAssessments', 'assessmentKey', healthDocs);

    // 9. Migrate AUDIT_LOG -> auditLogs
    const auditDocs = sqlAudit.map((a) => ({
      legacyId: Number(a.id),
      userLegacyId: a.user_id !== null ? Number(a.user_id) : null,
      userObjectId: a.user_id !== null ? (userIdMap.get(Number(a.user_id)) ?? null) : null,
      userName: a.user_name ?? 'System',
      action: String(a.action),
      entityType: String(a.entity_type),
      entityId: a.entity_id !== null ? String(a.entity_id) : null,
      details: a.details ?? null,
      createdAt: parseSqliteUtcDate(a.created_at),
      createdAtRaw: a.created_at ?? null,
    }));
    const auditUpsert = await upsertByKey(mongoDb, 'auditLogs', 'legacyId', auditDocs);

    // ---------------- VALIDATION PHASE ----------------
    const countSpecs: Array<{
      sqliteTable: string;
      mongoCollection: string;
      sqliteCount: number;
      upsert: { inserted: number; updated: number; unchanged: number };
      sourceIds: number[];
    }> = [
      { sqliteTable: 'users', mongoCollection: 'users', sqliteCount: sqlUsers.length, upsert: userUpsert, sourceIds: sqlUsers.map((r) => Number(r.id)) },
      { sqliteTable: 'species', mongoCollection: 'species', sqliteCount: sqlSpecies.length, upsert: speciesUpsert, sourceIds: sqlSpecies.map((r) => Number(r.id)) },
      { sqliteTable: 'zones', mongoCollection: 'zones', sqliteCount: sqlZones.length, upsert: zoneUpsert, sourceIds: sqlZones.map((r) => Number(r.id)) },
      { sqliteTable: 'trees', mongoCollection: 'trees', sqliteCount: sqlTrees.length, upsert: treeUpsert, sourceIds: sqlTrees.map((r) => Number(r.id)) },
      { sqliteTable: 'surveys', mongoCollection: 'surveys', sqliteCount: sqlSurveys.length, upsert: surveyUpsert, sourceIds: sqlSurveys.map((r) => Number(r.id)) },
      { sqliteTable: 'photos', mongoCollection: 'treeImages', sqliteCount: sqlPhotos.length, upsert: photoUpsert, sourceIds: sqlPhotos.map((r) => Number(r.id)) },
      { sqliteTable: 'audit_log', mongoCollection: 'auditLogs', sqliteCount: sqlAudit.length, upsert: auditUpsert, sourceIds: sqlAudit.map((r) => Number(r.id)) },
    ];

    const counts: MigrationCountSummary[] = [];
    const missingRecords: Record<string, number[]> = {};

    for (const spec of countSpecs) {
      const mongoCount = await mongoDb.collection(spec.mongoCollection).countDocuments();
      counts.push({
        sqliteTable: spec.sqliteTable,
        mongoCollection: spec.mongoCollection,
        sqliteCount: spec.sqliteCount,
        mongoCount,
        insertedOrMatched: spec.upsert,
        exactMatch: mongoCount === spec.sqliteCount,
      });

      const presentIds = new Set<number>(
        (
          await mongoDb
            .collection(spec.mongoCollection)
            .find({}, { projection: { legacyId: 1 } })
            .toArray()
        ).map((d) => Number(d.legacyId))
      );
      missingRecords[spec.mongoCollection] = spec.sourceIds.filter((id) => !presentIds.has(id));
    }

    const healthMongoCount = await mongoDb.collection('healthAssessments').countDocuments();
    counts.push({
      sqliteTable: 'surveys (derived)',
      mongoCollection: 'healthAssessments',
      sqliteCount: sqlSurveys.length,
      mongoCount: healthMongoCount,
      insertedOrMatched: healthUpsert,
      exactMatch: healthMongoCount === sqlSurveys.length,
    });

    // Duplicate checks
    const duplicateChecks: Record<string, number> = {
      'users.legacyId': await countDuplicatesByField(mongoDb, 'users', 'legacyId'),
      'users.email': await countDuplicatesByField(mongoDb, 'users', 'email'),
      'species.legacyId': await countDuplicatesByField(mongoDb, 'species', 'legacyId'),
      'species.scientificName': await countDuplicatesByField(mongoDb, 'species', 'scientificName'),
      'zones.legacyId': await countDuplicatesByField(mongoDb, 'zones', 'legacyId'),
      'zones.code': await countDuplicatesByField(mongoDb, 'zones', 'code'),
      'trees.legacyId': await countDuplicatesByField(mongoDb, 'trees', 'legacyId'),
      'trees.treeCode': await countDuplicatesByField(mongoDb, 'trees', 'treeCode'),
      'surveys.legacyId': await countDuplicatesByField(mongoDb, 'surveys', 'legacyId'),
      'surveys.offlineClientId': await countDuplicatesByField(mongoDb, 'surveys', 'offlineClientId', true),
      'treeImages.legacyId': await countDuplicatesByField(mongoDb, 'treeImages', 'legacyId'),
      'healthAssessments.assessmentKey': await countDuplicatesByField(mongoDb, 'healthAssessments', 'assessmentKey'),
      'auditLogs.legacyId': await countDuplicatesByField(mongoDb, 'auditLogs', 'legacyId'),
    };

    // Relationship integrity checks in MongoDB
    const mongoZones = await mongoDb.collection('zones').find({}).toArray();
    const mongoTrees = await mongoDb.collection('trees').find({}).toArray();
    const mongoSurveys = await mongoDb.collection('surveys').find({}).toArray();
    const mongoImages = await mongoDb.collection('treeImages').find({}).toArray();
    const mongoAudits = await mongoDb.collection('auditLogs').find({}).toArray();
    const mongoUsers = await mongoDb.collection('users').find({}).toArray();
    const mongoSpecies = await mongoDb.collection('species').find({}).toArray();

    const userObjIds = new Set(mongoUsers.map((u) => String(u._id)));
    const speciesObjIds = new Set(mongoSpecies.map((s) => String(s._id)));
    const zoneObjIds = new Set(mongoZones.map((z) => String(z._id)));
    const treeObjIds = new Set(mongoTrees.map((t) => String(t._id)));
    const surveyObjIds = new Set(mongoSurveys.map((sv) => String(sv._id)));

    const relationshipChecks: Record<string, { checked: number; broken: number }> = {
      'zones.assignedSurveyorObjectId -> users': {
        checked: mongoZones.filter((z) => z.assignedSurveyorLegacyId !== null).length,
        broken: mongoZones.filter(
          (z) => z.assignedSurveyorLegacyId !== null && (!z.assignedSurveyorObjectId || !userObjIds.has(String(z.assignedSurveyorObjectId)))
        ).length,
      },
      'trees.speciesObjectId -> species': {
        checked: mongoTrees.length,
        broken: mongoTrees.filter((t) => !t.speciesObjectId || !speciesObjIds.has(String(t.speciesObjectId))).length,
      },
      'trees.zoneObjectId -> zones': {
        checked: mongoTrees.filter((t) => t.zoneLegacyId !== null).length,
        broken: mongoTrees.filter((t) => t.zoneLegacyId !== null && (!t.zoneObjectId || !zoneObjIds.has(String(t.zoneObjectId)))).length,
      },
      'trees.createdByObjectId -> users': {
        checked: mongoTrees.filter((t) => t.createdByLegacyId !== null).length,
        broken: mongoTrees.filter((t) => t.createdByLegacyId !== null && (!t.createdByObjectId || !userObjIds.has(String(t.createdByObjectId)))).length,
      },
      'surveys.treeObjectId -> trees': {
        checked: mongoSurveys.length,
        broken: mongoSurveys.filter((sv) => !sv.treeObjectId || !treeObjIds.has(String(sv.treeObjectId))).length,
      },
      'surveys.surveyorObjectId -> users': {
        checked: mongoSurveys.filter((sv) => sv.surveyorLegacyId !== null).length,
        broken: mongoSurveys.filter((sv) => sv.surveyorLegacyId !== null && (!sv.surveyorObjectId || !userObjIds.has(String(sv.surveyorObjectId)))).length,
      },
      'treeImages.treeObjectId -> trees': {
        checked: mongoImages.length,
        broken: mongoImages.filter((im) => !im.treeObjectId || !treeObjIds.has(String(im.treeObjectId))).length,
      },
      'treeImages.surveyObjectId -> surveys': {
        checked: mongoImages.filter((im) => im.surveyLegacyId !== null).length,
        broken: mongoImages.filter((im) => im.surveyLegacyId !== null && (!im.surveyObjectId || !surveyObjIds.has(String(im.surveyObjectId)))).length,
      },
      'auditLogs.userObjectId -> users': {
        checked: mongoAudits.filter((a) => a.userLegacyId !== null).length,
        broken: mongoAudits.filter((a) => a.userLegacyId !== null && (!a.userObjectId || !userObjIds.has(String(a.userObjectId)))).length,
      },
    };

    // Password hash integrity check (strictly boolean comparison in memory, never printed!)
    const sqlUserHashMap = new Map<number, string>(sqlUsers.map((u) => [Number(u.id), String(u.password_hash)]));
    let passwordMatches = true;
    for (const mu of mongoUsers) {
      const expected = sqlUserHashMap.get(Number(mu.legacyId));
      if (!expected || expected !== mu.passwordHash) {
        passwordMatches = false;
        break;
      }
    }

    // Image file reference checks (confined strictly within UPLOADS_DIR)
    let missingImageFiles = 0;
    for (const im of mongoImages) {
      const filename = path.basename(String(im.filePath || ''));
      const resolved = path.resolve(UPLOADS_DIR, filename);
      if (!resolved.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(resolved)) {
        missingImageFiles++;
      }
    }

    // Timestamp round-trip verification across migrated collections
    let tsChecked = 0;
    let tsMatched = true;
    const verifyTimestamps = (sqlRows: any[], mongoRows: any[]) => {
      const mMap = new Map<number, any>(mongoRows.map((r) => [Number(r.legacyId), r]));
      for (const s of sqlRows) {
        const m = mMap.get(Number(s.id));
        if (!m) {
          tsMatched = false;
          continue;
        }
        if (s.created_at) {
          tsChecked++;
          const expected = parseSqliteUtcDate(s.created_at)?.getTime();
          const actual = m.createdAt instanceof Date ? m.createdAt.getTime() : NaN;
          if (expected !== actual) tsMatched = false;
        }
        if (s.updated_at) {
          tsChecked++;
          const expected = parseSqliteUtcDate(s.updated_at)?.getTime();
          const actual = m.updatedAt instanceof Date ? m.updatedAt.getTime() : NaN;
          if (expected !== actual) tsMatched = false;
        }
      }
    };
    verifyTimestamps(sqlUsers, mongoUsers);
    verifyTimestamps(sqlSpecies, mongoSpecies);
    verifyTimestamps(sqlZones, mongoZones);
    verifyTimestamps(sqlTrees, mongoTrees);
    verifyTimestamps(sqlSurveys, mongoSurveys);
    verifyTimestamps(sqlPhotos, mongoImages);
    verifyTimestamps(sqlAudit, mongoAudits);

    const allCountsMatch = counts.every((c) => c.exactMatch);
    const noMissing = Object.values(missingRecords).every((arr) => arr.length === 0);
    const noDuplicates = Object.values(duplicateChecks).every((n) => n === 0);
    const noBrokenRels = Object.values(relationshipChecks).every((r) => r.broken === 0);

    return {
      database: MONGODB_DATABASE_NAME,
      executedAt: new Date().toISOString(),
      sqlitePath: SQLITE_PATH,
      counts,
      missingRecords,
      duplicateChecks,
      relationshipChecks,
      passwordHashIntegrity: { checked: mongoUsers.length, allMatchedExact: passwordMatches },
      imageReferenceChecks: { checked: mongoImages.length, missingFiles: missingImageFiles },
      timestampChecks: { checked: tsChecked, allMatchedExact: tsMatched },
      healthAssessmentsSummary: {
        sourceSurveys: sqlSurveys.length,
        migratedHealthAssessments: healthMongoCount,
      },
      indexesEnsured,
      overallValid:
        allCountsMatch &&
        noMissing &&
        noDuplicates &&
        noBrokenRels &&
        passwordMatches &&
        missingImageFiles === 0 &&
        tsMatched,
    };
  } finally {
    sqlite.close();
  }
}

// Allow direct execution via `npx tsx server/migrate-sqlite-to-mongo.ts`
const isDirectRun =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isDirectRun) {
  runSqliteToMongoMigration()
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
      return closeMongoConnection().then(() => {
        if (!report.overallValid) process.exitCode = 1;
      });
    })
    .catch(async (err) => {
      console.error('Migration failed:', err instanceof Error ? err.message : String(err));
      await closeMongoConnection();
      process.exit(1);
    });
}
