import type { ObjectId } from 'mongodb';
import { getMongoCollection, getMongoDb, type MongoCollectionName } from './mongodb.ts';

export function toIsoString(val: unknown): string | null {
  if (val === null || val === undefined || val === '') return null;
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? null : val.toISOString();
  const str = String(val).trim();
  if (!str) return null;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(str)) {
    const iso = str.replace(' ', 'T') + (/[zZ]|[+-]\d{2}:\d{2}$/.test(str) ? '' : 'Z');
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? str : d.toISOString();
  }
  const d = new Date(str);
  return Number.isNaN(d.getTime()) ? str : d.toISOString();
}

export function toDateOnly(val: unknown): string | null {
  const iso = toIsoString(val);
  if (!iso) return null;
  return iso.slice(0, 10);
}

export function parseDateInput(val: unknown): Date {
  if (val instanceof Date && !Number.isNaN(val.getTime())) return val;
  if (typeof val === 'string' && val.trim()) {
    const d = new Date(val.trim());
    if (!Number.isNaN(d.getTime())) return d;
  }
  return new Date();
}

export function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export async function getNextLegacyId(collectionName: MongoCollectionName): Promise<number> {
  const col = await getMongoCollection(collectionName);
  const latest = await col.findOne(
    { legacyId: { $type: 'number' } },
    { sort: { legacyId: -1 }, projection: { legacyId: 1 } }
  );
  const maxId = typeof latest?.legacyId === 'number' ? latest.legacyId : 0;
  return maxId + 1;
}

export async function insertWithAutoLegacyId<T extends Record<string, any>>(
  collectionName: MongoCollectionName,
  buildDoc: (legacyId: number) => T,
  maxRetries = 5
): Promise<{ doc: T & { _id: ObjectId }; legacyId: number }> {
  const col = await getMongoCollection(collectionName);
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const legacyId = await getNextLegacyId(collectionName);
    const doc = buildDoc(legacyId);
    try {
      const res = await col.insertOne(doc as any);
      return { doc: { ...doc, _id: res.insertedId }, legacyId };
    } catch (err: any) {
      // Retry only if duplicate key is on legacyId
      if (err?.code === 11000 && err?.keyPattern?.legacyId && attempt < maxRetries - 1) {
        continue;
      }
      throw err;
    }
  }
  throw new Error(`Failed to allocate unique ID in collection "${collectionName}"`);
}

export async function ensureMongoIndexes(): Promise<void> {
  const db = await getMongoDb();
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
      { key: { assessmentKey: 1 }, options: { name: 'idx_treeImages_assessmentKey' } },
      { key: { gridFsFileId: 1 }, options: { name: 'idx_treeImages_gridFsFileId' } },
    ],
    healthAssessments: [
      { key: { assessmentKey: 1 }, options: { unique: true, name: 'uniq_healthAssessments_key' } },
      { key: { treeLegacyId: 1 }, options: { name: 'idx_healthAssessments_treeLegacyId' } },
      { key: { assessedAt: 1 }, options: { name: 'idx_healthAssessments_assessedAt' } },
      { key: { treeLegacyId: 1, assessmentSource: 1, saved: 1 }, options: { name: 'idx_healthAssessments_tree_ai_saved' } },
    ],
    auditLogs: [
      { key: { legacyId: 1 }, options: { unique: true, name: 'uniq_auditLogs_legacyId' } },
      { key: { entityType: 1, entityId: 1 }, options: { name: 'idx_auditLogs_entity' } },
      { key: { createdAt: -1 }, options: { name: 'idx_auditLogs_createdAt' } },
    ],
  };

  for (const [colName, colSpecs] of Object.entries(specs)) {
    const col = db.collection(colName);
    for (const s of colSpecs) {
      await col.createIndex(s.key, s.options ?? {});
    }
  }
}

export async function logMongoAudit(params: {
  userId?: number | null;
  userName?: string | null;
  action: string;
  entityType: string;
  entityId?: string | number | null;
  details?: string | null;
}): Promise<void> {
  let userObjectId: ObjectId | null = null;
  if (typeof params.userId === 'number' && Number.isFinite(params.userId)) {
    const usersCol = await getMongoCollection('users');
    const u = await usersCol.findOne({ legacyId: params.userId }, { projection: { _id: 1 } });
    userObjectId = (u?._id as ObjectId) ?? null;
  }

  const now = new Date();
  await insertWithAutoLegacyId('auditLogs', (legacyId) => ({
    legacyId,
    userLegacyId: typeof params.userId === 'number' && Number.isFinite(params.userId) ? params.userId : null,
    userObjectId,
    userName: params.userName ? String(params.userName) : 'System',
    action: String(params.action),
    entityType: String(params.entityType),
    entityId: params.entityId !== undefined && params.entityId !== null ? String(params.entityId) : null,
    details: params.details ?? null,
    createdAt: now,
    createdAtRaw: now.toISOString(),
  }));
}

// -------- API Response Formatters (preserve exact existing snake_case contract) --------

export function formatUser(u: any, includeMeta = false) {
  const base: Record<string, any> = {
    id: u.legacyId,
    name: u.name,
    email: u.email,
    role: u.role,
    department: u.department ?? null,
    usn_or_id: u.usnOrId ?? null,
  };
  if (includeMeta) {
    base.is_active = u.isActive ? 1 : 0;
    base.created_at = toIsoString(u.createdAt ?? u.createdAtRaw);
  }
  return base;
}

export function formatSpecies(s: any, approvedTreeCount?: number) {
  const base: Record<string, any> = {
    id: s.legacyId,
    common_name: s.commonName,
    scientific_name: s.scientificName,
    family: s.family ?? null,
    native_status: s.nativeStatus ?? 'Native',
    avg_canopy_m: s.avgCanopyM ?? null,
    description: s.description ?? null,
    created_at: toIsoString(s.createdAt ?? s.createdAtRaw),
    updated_at: toIsoString(s.updatedAt ?? s.updatedAtRaw),
  };
  if (approvedTreeCount !== undefined) {
    base.approved_tree_count = approvedTreeCount;
  }
  return base;
}

export function formatZone(z: any, extras?: Record<string, any>): Record<string, any> {
  return {
    id: z.legacyId,
    code: z.code,
    name: z.name,
    description: z.description ?? null,
    color: z.color ?? '#166534',
    boundary_geojson:
      z.boundaryGeoJsonRaw ??
      (z.boundaryGeoJson ? JSON.stringify(z.boundaryGeoJson) : null),
    assigned_surveyor_id: z.assignedSurveyorLegacyId ?? null,
    created_at: toIsoString(z.createdAt ?? z.createdAtRaw),
    updated_at: toIsoString(z.updatedAt ?? z.updatedAtRaw),
    ...(extras ?? {}),
  };
}

export function formatTree(t: any, extras?: Record<string, any>): Record<string, any> {
  return {
    id: t.legacyId,
    tree_code: t.treeCode,
    physical_tag_no: t.physicalTagNo ?? null,
    species_id: t.speciesLegacyId,
    zone_id: t.zoneLegacyId ?? null,
    latitude: t.latitude,
    longitude: t.longitude,
    gps_accuracy_m: t.gpsAccuracyM ?? null,
    location_address: t.locationAddress ?? null,
    planted_date: t.plantedDate ?? null,
    is_newly_planted: t.isNewlyPlanted ? 1 : 0,
    current_girth_cm: t.currentGirthCm,
    current_diameter_cm: t.currentDiameterCm,
    current_height_m: t.currentHeightM,
    current_canopy_m: t.currentCanopyM ?? 0,
    current_health_score: t.currentHealthScore,
    status: t.status,
    verification_status: t.verificationStatus,
    verified_by: t.verifiedByLegacyId ?? null,
    verified_at: toIsoString(t.verifiedAt ?? t.verifiedAtRaw),
    review_comment: t.reviewComment ?? null,
    created_by: t.createdByLegacyId ?? null,
    last_survey_date: t.lastSurveyDateRaw ?? toIsoString(t.lastSurveyDate) ?? '',
    created_at: toIsoString(t.createdAt ?? t.createdAtRaw) ?? '',
    updated_at: toIsoString(t.updatedAt ?? t.updatedAtRaw) ?? '',
    ...(extras ?? {}),
  };
}

export function formatSurvey(sv: any, extras?: Record<string, any>): Record<string, any> {
  return {
    id: sv.legacyId,
    tree_id: sv.treeLegacyId,
    surveyor_id: sv.surveyorLegacyId ?? null,
    surveyor_name: sv.surveyorName,
    survey_date: sv.surveyDateRaw ?? toIsoString(sv.surveyDate) ?? '',
    previous_girth_cm: sv.previousGirthCm ?? null,
    girth_cm: sv.girthCm,
    diameter_cm: sv.diameterCm,
    height_m: sv.heightM,
    canopy_spread_m: sv.canopySpreadM,
    previous_health_score: sv.previousHealthScore ?? null,
    health_score: sv.healthScore,
    status: sv.status,
    condition_notes: sv.conditionNotes ?? null,
    gps_accuracy_m: sv.gpsAccuracyM ?? null,
    location_address: sv.locationAddress ?? null,
    latitude: sv.latitude,
    longitude: sv.longitude,
    verification_status: sv.verificationStatus,
    reviewed_by: sv.reviewedByLegacyId ?? null,
    review_comment: sv.reviewComment ?? null,
    offline_client_id: sv.offlineClientId ?? null,
    created_at: toIsoString(sv.createdAt ?? sv.createdAtRaw) ?? '',
    updated_at: toIsoString(sv.updatedAt ?? sv.updatedAtRaw) ?? '',
    ...(extras ?? {}),
  };
}

export function formatPhoto(p: any) {
  return {
    id: p.legacyId,
    tree_id: p.treeLegacyId,
    survey_id: p.surveyLegacyId ?? null,
    file_path: p.filePath,
    original_name: p.originalName ?? null,
    mime_type: p.mimeType ?? null,
    file_size: p.fileSize ?? null,
    uploaded_by: p.uploadedByLegacyId ?? null,
    category: p.category ?? null,
    assessment_key: p.assessmentKey ?? null,
    storage_type: p.storageType ?? 'local',
    created_at: toIsoString(p.createdAt ?? p.createdAtRaw) ?? '',
  };
}

export function formatAIAssessment(a: any, images: any[] = []) {
  return {
    id: String(a.assessmentKey),
    assessment_key: String(a.assessmentKey),
    tree_id: Number(a.treeLegacyId),
    tree_code: a.treeCode ?? '',
    species_common_name: a.speciesCommonName ?? '',
    species_scientific_name: a.speciesScientificName ?? '',
    assessed_by_id: a.assessedByLegacyId ?? null,
    assessed_by_name: a.assessedByName ?? 'Unknown',
    assessed_at: toIsoString(a.assessedAt ?? a.assessedAtRaw) ?? '',
    saved: Boolean(a.saved),
    saved_at: toIsoString(a.savedAt) ?? null,
    notes: a.notes ?? null,
    model: a.aiModel ?? 'gemini-3.5-flash-lite',
    image_count: images.length || Number(a.imageCount ?? 0),
    previous_health_score: a.previousHealthScore ?? null,
    health_score: a.healthScore ?? null,
    health_category: a.healthCategory ?? 'Inconclusive',
    health_delta: a.healthDelta ?? null,
    assessment_outcome: a.assessmentOutcome ?? (a.healthScore !== null && a.healthScore !== undefined ? 'assessed' : 'inconclusive'),
    confidence_level: a.confidenceLevel ?? 'Low',
    report: a.aiReport ?? null,
    linked_survey_id: a.linkedSurveyLegacyId ?? null,
    verification_status: a.verificationStatus ?? 'Pending',
    images: images.map(formatPhoto),
    created_at: toIsoString(a.createdAt ?? a.createdAtRaw) ?? '',
  };
}

export function formatAuditLog(a: any) {
  return {
    id: a.legacyId,
    user_id: a.userLegacyId ?? null,
    user_name: a.userName ?? 'System',
    action: a.action,
    entity_type: a.entityType,
    entity_id: a.entityId ?? null,
    details: a.details ?? null,
    created_at: toIsoString(a.createdAt ?? a.createdAtRaw) ?? '',
  };
}
