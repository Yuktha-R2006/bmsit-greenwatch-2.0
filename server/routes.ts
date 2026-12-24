import crypto from 'crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import { ObjectId } from 'mongodb';
import multer from 'multer';
import path from 'path';
import {
  attachOptionalUser,
  createSessionToken,
  hashPassword,
  requireAuth,
  requireRole,
  verifyPassword,
  type AuthenticatedRequest,
  type UserRole,
} from './auth.ts';
import { analyzeTreeImagesWithGemini } from './geminiVision.ts';
import {
  ensureDefaultBuildingsAndRoadsExist,
  haversineDistanceMeters,
  isInsideCampusBoundary,
  readGeoJsonFile,
  reverseGeocodeCoords,
  writeGeoJsonFile,
} from './geo.ts';
import {
  ALLOWED_IMAGE_MIMES,
  deleteGridFsFile,
  detectImageMimeFromBytes,
  findGridFsFile,
  MAX_AI_ASSESSMENT_IMAGES,
  MAX_IMAGE_SIZE_BYTES,
  openGridFsDownloadStream,
  uploadImageToGridFS,
  VALID_IMAGE_CATEGORIES,
} from './gridfs.ts';
import { getMongoCollection } from './mongodb.ts';
import {
  escapeRegex,
  formatAIAssessment,
  formatAuditLog,
  formatPhoto,
  formatSpecies,
  formatSurvey,
  formatTree,
  formatUser,
  formatZone,
  insertWithAutoLegacyId,
  logMongoAudit,
  parseDateInput,
  toDateOnly,
} from './mongoRepository.ts';
import { UPLOADS_DIR } from './paths.ts';
import { broadcastEvent } from './realtime.ts';

ensureDefaultBuildingsAndRoadsExist();

const ALLOWED_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const VALID_ROLES: UserRole[] = ['admin', 'faculty', 'student', 'public'];
const VALID_STATUSES = ['Alive', 'Dead', 'Felled', 'Missing', 'Newly Planted'];
const DEAD_STATUSES = new Set(['Dead', 'Felled', 'Missing']);

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename: (_req, file, cb) => {
    const ext = file.mimetype === 'image/png' ? '.png' : file.mimetype === 'image/webp' ? '.webp' : '.jpg';
    const safeName = `tree_${Date.now()}_${Math.random().toString(36).slice(2, 10)}${ext}`;
    cb(null, safeName);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024, files: 3 },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_MIMES.has(file.mimetype)) {
      cb(new Error('Only JPEG, PNG, and WebP images are allowed'));
      return;
    }
    cb(null, true);
  },
});

const aiUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_SIZE_BYTES, files: MAX_AI_ASSESSMENT_IMAGES },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_IMAGE_MIMES.has(file.mimetype)) {
      cb(new Error('Only JPEG, PNG, and WebP images are allowed'));
      return;
    }
    cb(null, true);
  },
});

function asyncHandler(
  fn: (req: AuthenticatedRequest, res: Response, next: NextFunction) => Promise<void>
) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req as AuthenticatedRequest, res, next)).catch(next);
  };
}

function isDeadStatus(status: string, healthScore: number): boolean {
  return DEAD_STATUSES.has(status) || healthScore === 0;
}

function canViewUnapproved(req: AuthenticatedRequest): boolean {
  return req.user?.role === 'admin' || req.user?.role === 'faculty';
}

function timingSafeMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function generateNextTreeCode(): Promise<string> {
  const treesCol = await getMongoCollection('trees');
  const docs = await treesCol
    .find({ treeCode: { $regex: '^BMS-\\d+$' } }, { projection: { treeCode: 1 } })
    .toArray();
  let maxNum = 0;
  for (const r of docs) {
    const m = /^BMS-(\d+)$/.exec(String(r.treeCode));
    if (m) {
      const n = parseInt(m[1], 10);
      if (n > maxNum) maxNum = n;
    }
  }
  return `BMS-${String(maxNum + 1).padStart(4, '0')}`;
}

async function getZoneForCoords(
  lat: number,
  lng: number
): Promise<{ legacyId: number; objectId: ObjectId } | null> {
  const zonesCol = await getMongoCollection('zones');
  const zones = await zonesCol
    .find({}, { projection: { _id: 1, legacyId: 1, boundaryGeoJson: 1, boundaryGeoJsonRaw: 1 } })
    .toArray();

  for (const z of zones) {
    let geom: any = z.boundaryGeoJson;
    if (!geom && z.boundaryGeoJsonRaw) {
      try {
        geom = JSON.parse(String(z.boundaryGeoJsonRaw));
      } catch {
        geom = null;
      }
    }
    if (!geom) continue;
    const ring = geom?.type === 'Polygon' ? geom.coordinates?.[0] : geom?.geometry?.coordinates?.[0];
    if (!Array.isArray(ring)) continue;
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0];
      const yi = ring[i][1];
      const xj = ring[j][0];
      const yj = ring[j][1];
      if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-15) + xi) {
        inside = !inside;
      }
    }
    if (inside) {
      return { legacyId: Number(z.legacyId), objectId: z._id as ObjectId };
    }
  }
  return null;
}

async function loadLookupMaps() {
  const [speciesCol, zonesCol, usersCol] = await Promise.all([
    getMongoCollection('species'),
    getMongoCollection('zones'),
    getMongoCollection('users'),
  ]);
  const [speciesDocs, zoneDocs, userDocs] = await Promise.all([
    speciesCol.find({}).toArray(),
    zonesCol.find({}).toArray(),
    usersCol.find({}, { projection: { _id: 1, legacyId: 1, name: 1, usnOrId: 1 } }).toArray(),
  ]);
  const speciesMap = new Map<number, any>(speciesDocs.map((s) => [Number(s.legacyId), s]));
  const zoneMap = new Map<number, any>(zoneDocs.map((z) => [Number(z.legacyId), z]));
  const userMap = new Map<number, any>(userDocs.map((u) => [Number(u.legacyId), u]));
  return { speciesMap, zoneMap, userMap };
}

export function createApiRouter() {
  const router = express.Router();
  router.use(attachOptionalUser);

  // ---------------- AUTHENTICATION ----------------
  router.get(
    '/auth/status',
    asyncHandler(async (req, res) => {
      const usersCol = await getMongoCollection('users');
      const adminCount = await usersCol.countDocuments({ role: 'admin' });
      const envPasscodeConfigured = Boolean(
        process.env.ADMIN_BOOTSTRAP_PASSCODE && process.env.ADMIN_BOOTSTRAP_PASSCODE.trim().length > 0
      );
      res.json({
        hasAdmin: adminCount > 0,
        envPasscodeConfigured,
        user: req.user ?? null,
      });
    })
  );

  router.post(
    '/auth/claim-admin',
    asyncHandler(async (req, res) => {
      const usersCol = await getMongoCollection('users');
      const adminCount = await usersCol.countDocuments({ role: 'admin' });
      if (adminCount > 0) {
        res.status(409).json({ error: 'Administrator account has already been claimed' });
        return;
      }
      const { name, email, password, department, passcode } = req.body ?? {};
      const expectedPasscode = (process.env.ADMIN_BOOTSTRAP_PASSCODE || '').trim();
      if (expectedPasscode && !timingSafeMatch(String(passcode || ''), expectedPasscode)) {
        res.status(403).json({ error: 'Invalid administrator bootstrap passcode' });
        return;
      }
      if (!name || !email || !password || String(password).length < 6) {
        res.status(400).json({ error: 'Name, valid email, and password (min 6 characters) are required' });
        return;
      }
      const cleanEmail = String(email).trim().toLowerCase();
      if (await usersCol.findOne({ email: cleanEmail }, { projection: { _id: 1 } })) {
        res.status(409).json({ error: 'Email is already registered' });
        return;
      }
      const now = new Date();
      const { doc } = await insertWithAutoLegacyId('users', (legacyId) => ({
        legacyId,
        name: String(name).trim(),
        email: cleanEmail,
        passwordHash: hashPassword(String(password)),
        role: 'admin',
        department: department ? String(department).trim() : 'Environmental Science',
        usnOrId: 'ADMIN-01',
        isActive: true,
        createdAt: now,
        updatedAt: now,
        createdAtRaw: now.toISOString(),
        updatedAtRaw: now.toISOString(),
      }));
      const user = formatUser(doc);
      const token = createSessionToken(user as any);
      await logMongoAudit({
        userId: user.id,
        userName: user.name,
        action: 'CLAIM_ADMIN',
        entityType: 'user',
        entityId: user.id,
      });
      res.status(201).json({ token, user });
    })
  );

  router.post(
    '/auth/register-admin',
    asyncHandler(async (req, res) => {
      const { name, email, password, department, passcode } = req.body ?? {};
      const expectedPasscode = (process.env.ADMIN_BOOTSTRAP_PASSCODE || '').trim();
      if (expectedPasscode && !timingSafeMatch(String(passcode || ''), expectedPasscode)) {
        res.status(403).json({ error: 'Invalid administrator passcode' });
        return;
      }
      if (!name || !email || !password || String(password).length < 6) {
        res.status(400).json({ error: 'Name, valid email, and password (min 6 characters) are required' });
        return;
      }
      const usersCol = await getMongoCollection('users');
      const cleanEmail = String(email).trim().toLowerCase();
      if (await usersCol.findOne({ email: cleanEmail }, { projection: { _id: 1 } })) {
        res.status(409).json({ error: 'An account with this email already exists' });
        return;
      }
      const now = new Date();
      const { doc } = await insertWithAutoLegacyId('users', (legacyId) => ({
        legacyId,
        name: String(name).trim(),
        email: cleanEmail,
        passwordHash: hashPassword(String(password)),
        role: 'admin',
        department: department ? String(department).trim() : 'Environmental Science',
        usnOrId: 'ADMIN',
        isActive: true,
        createdAt: now,
        updatedAt: now,
        createdAtRaw: now.toISOString(),
        updatedAtRaw: now.toISOString(),
      }));
      const user = formatUser(doc);
      const token = createSessionToken(user as any);
      await logMongoAudit({
        userId: user.id,
        userName: user.name,
        action: 'ADMIN_SIGNUP',
        entityType: 'user',
        entityId: user.id,
      });
      res.status(201).json({ token, user });
    })
  );

  router.post(
    '/auth/register',
    asyncHandler(async (req, res) => {
      const { name, email, password, department, usn_or_id } = req.body ?? {};
      if (!name || !email || !password || String(password).length < 6) {
        res.status(400).json({ error: 'Name, email, and password (min 6 chars) are required' });
        return;
      }
      const usersCol = await getMongoCollection('users');
      const cleanEmail = String(email).trim().toLowerCase();
      if (await usersCol.findOne({ email: cleanEmail }, { projection: { _id: 1 } })) {
        res.status(409).json({ error: 'An account with this email already exists' });
        return;
      }
      const now = new Date();
      const { doc } = await insertWithAutoLegacyId('users', (legacyId) => ({
        legacyId,
        name: String(name).trim(),
        email: cleanEmail,
        passwordHash: hashPassword(String(password)),
        role: 'student',
        department: department ? String(department).trim() : 'B.E. / Environmental Science',
        usnOrId: usn_or_id ? String(usn_or_id).trim() : null,
        isActive: true,
        createdAt: now,
        updatedAt: now,
        createdAtRaw: now.toISOString(),
        updatedAtRaw: now.toISOString(),
      }));
      const user = formatUser(doc);
      const token = createSessionToken(user as any);
      await logMongoAudit({
        userId: user.id,
        userName: user.name,
        action: 'REGISTER',
        entityType: 'user',
        entityId: user.id,
      });
      res.status(201).json({ token, user });
    })
  );

  router.post(
    '/auth/login',
    asyncHandler(async (req, res) => {
      const { email, password, portal } = req.body ?? {};
      if (!email || !password) {
        res.status(400).json({ error: 'Email and password are required' });
        return;
      }
      const cleanEmail = String(email).trim().toLowerCase();
      const usersCol = await getMongoCollection('users');
      const row = await usersCol.findOne({ email: cleanEmail });
      if (!row || !verifyPassword(String(password), String(row.passwordHash || ''))) {
        res.status(401).json({ error: 'Invalid email or password' });
        return;
      }
      if (!row.isActive) {
        res.status(403).json({ error: 'Account is deactivated. Contact an administrator.' });
        return;
      }
      if (portal === 'admin' && !['admin', 'faculty'].includes(String(row.role))) {
        res.status(403).json({ error: 'This is a Student account. Switch to Student Sign In.' });
        return;
      }
      if (portal === 'student' && row.role !== 'student') {
        res.status(403).json({ error: 'This is an Admin account. Switch to Admin Sign In.' });
        return;
      }
      const user = {
        id: Number(row.legacyId),
        name: String(row.name),
        email: String(row.email),
        role: row.role as UserRole,
        department: row.department ?? null,
        usn_or_id: row.usnOrId ?? null,
      };
      const token = createSessionToken(user);
      res.json({ token, user });
    })
  );

  router.get('/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ user: req.user });
  });

  // ---------------- MOBILE QR SIGN-IN (SINGLE-USE, 5-MIN TTL) ----------------
  let mobileQrIndexesReady = false;
  async function ensureMobileQrIndexes() {
    if (mobileQrIndexesReady) return;
    const col = await getMongoCollection('mobileLoginTokens');
    await Promise.all([
      col.createIndex({ tokenHash: 1 }, { unique: true }),
      col.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    ]);
    mobileQrIndexesReady = true;
  }

  function resolveSafeMobileOrigin(req: AuthenticatedRequest, requestedOrigin?: unknown): string {
    const reqProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
    const reqHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    const fallbackOrigin = reqHost ? `${reqProto}://${reqHost}` : '';

    if (typeof requestedOrigin === 'string' && requestedOrigin.trim()) {
      try {
        const parsed = new URL(requestedOrigin.trim());
        const isAllowedProto = parsed.protocol === 'https:' || parsed.protocol === 'http:';
        const isSameHost = Boolean(reqHost && parsed.host.toLowerCase() === reqHost.toLowerCase());
        const isRunApp = parsed.hostname.endsWith('.run.app');
        const isVercel = parsed.hostname.endsWith('.vercel.app');
        const isRender = parsed.hostname.endsWith('.onrender.com');
        const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
        if (isAllowedProto && (isSameHost || isRunApp || isVercel || isRender || isLocal)) {
          return parsed.origin;
        }
      } catch {
        // Ignore invalid origin and fall back to request origin
      }
    }
    return fallbackOrigin;
  }

  router.post(
    '/auth/mobile-qr',
    requireAuth,
    asyncHandler(async (req, res) => {
      await ensureMobileQrIndexes();

      let validatedTreeId: number | null = null;
      if (req.body?.tree_id !== undefined && req.body?.tree_id !== null && req.body?.tree_id !== '') {
        const candidate = Number(req.body.tree_id);
        if (!Number.isFinite(candidate)) {
          res.status(400).json({ error: 'Invalid tree ID for mobile QR code' });
          return;
        }
        const treesCol = await getMongoCollection('trees');
        const tree = await treesCol.findOne(
          { legacyId: candidate },
          { projection: { legacyId: 1, verificationStatus: 1, createdByLegacyId: 1 } }
        );
        if (!tree) {
          res.status(404).json({ error: 'Tree not found' });
          return;
        }
        const isOwner = tree.createdByLegacyId === req.user!.id;
        if (tree.verificationStatus !== 'Approved' && !canViewUnapproved(req) && !isOwner) {
          res.status(403).json({ error: 'You do not have permission to share this pending tree record' });
          return;
        }
        validatedTreeId = Number(tree.legacyId);
      }

      const rawTargetTab = typeof req.body?.target_tab === 'string' ? req.body.target_tab.trim().toLowerCase() : '';
      let validatedTargetTab: 'map' | 'register' | 'dashboard' | null = null;
      if (validatedTreeId === null) {
        if (rawTargetTab === 'register' && req.user!.role === 'student') {
          validatedTargetTab = 'register';
        } else if (rawTargetTab === 'dashboard' && (req.user!.role === 'admin' || req.user!.role === 'faculty')) {
          validatedTargetTab = 'dashboard';
        } else if (rawTargetTab === 'map') {
          validatedTargetTab = 'map';
        } else {
          validatedTargetTab = req.user!.role === 'admin' || req.user!.role === 'faculty' ? 'dashboard' : 'map';
        }
      }

      const rawToken = crypto.randomBytes(32).toString('base64url');
      const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
      const now = new Date();
      const expiresAt = new Date(now.getTime() + 5 * 60 * 1000); // 5 minutes

      const qrCol = await getMongoCollection('mobileLoginTokens');
      await qrCol.insertOne({
        tokenHash,
        userLegacyId: req.user!.id,
        treeLegacyId: validatedTreeId,
        targetTab: validatedTargetTab,
        used: false,
        usedAt: null,
        createdAt: now,
        expiresAt,
      });

      const origin = resolveSafeMobileOrigin(req, req.body?.origin);
      const params = new URLSearchParams({ mobileLogin: rawToken });
      if (validatedTreeId !== null) {
        params.set('tree', String(validatedTreeId));
        params.set('mode', 'ai');
      } else if (validatedTargetTab) {
        params.set('tab', validatedTargetTab);
      }
      const url = `${origin}/?${params.toString()}`;

      await logMongoAudit({
        userId: req.user!.id,
        userName: req.user!.name,
        action: 'CREATE_MOBILE_QR',
        entityType: 'user',
        entityId: req.user!.id,
        details:
          validatedTreeId !== null
            ? `Paired for tree ID ${validatedTreeId}`
            : `General mobile login QR (tab: ${validatedTargetTab})`,
      });

      res.status(201).json({
        token: rawToken,
        url,
        expiresAt: expiresAt.toISOString(),
        treeId: validatedTreeId,
        targetTab: validatedTargetTab,
      });
    })
  );

  router.post(
    '/auth/mobile-qr/exchange',
    asyncHandler(async (req, res) => {
      await ensureMobileQrIndexes();

      const rawToken = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
      if (rawToken.length < 20 || rawToken.length > 128) {
        res.status(400).json({ error: 'Invalid mobile sign-in token' });
        return;
      }

      const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
      const now = new Date();
      const qrCol = await getMongoCollection('mobileLoginTokens');

      // Atomically consume single-use token only if unused and unexpired
      const consumed = await qrCol.findOneAndUpdate(
        { tokenHash, used: false, expiresAt: { $gt: now } },
        { $set: { used: true, usedAt: now } },
        { returnDocument: 'after' }
      );

      if (!consumed) {
        res.status(401).json({ error: 'This QR sign-in link has expired or was already used. Generate a new QR code.' });
        return;
      }

      const usersCol = await getMongoCollection('users');
      const row = await usersCol.findOne({ legacyId: Number(consumed.userLegacyId) });
      if (!row || !row.isActive) {
        res.status(403).json({ error: 'Associated account is inactive or unavailable.' });
        return;
      }

      const user = {
        id: Number(row.legacyId),
        name: String(row.name),
        email: String(row.email),
        role: row.role as UserRole,
        department: row.department ?? null,
        usn_or_id: row.usnOrId ?? null,
      };
      const sessionToken = createSessionToken(user);

      await logMongoAudit({
        userId: user.id,
        userName: user.name,
        action: 'MOBILE_QR_SIGNIN',
        entityType: 'user',
        entityId: user.id,
        details: consumed.treeLegacyId ? `Opened tree ID ${consumed.treeLegacyId}` : 'Signed in via mobile QR',
      });

      const storedTab =
        consumed.targetTab === 'register' || consumed.targetTab === 'dashboard' || consumed.targetTab === 'map'
          ? (consumed.targetTab as 'map' | 'register' | 'dashboard')
          : null;

      res.json({
        token: sessionToken,
        user,
        treeId: typeof consumed.treeLegacyId === 'number' ? consumed.treeLegacyId : null,
        targetTab: storedTab,
      });
    })
  );

  // ---------------- USERS (ADMIN) ----------------
  router.get(
    '/users',
    requireRole('admin'),
    asyncHandler(async (_req, res) => {
      const usersCol = await getMongoCollection('users');
      const docs = await usersCol.find({}, { projection: { passwordHash: 0 } }).sort({ createdAt: -1 }).toArray();
      res.json({ users: docs.map((u) => formatUser(u, true)) });
    })
  );

  router.post(
    '/users',
    requireRole('admin'),
    asyncHandler(async (req, res) => {
      const { name, email, password, role, department, usn_or_id } = req.body ?? {};
      if (!name || !email || !password || String(password).length < 6 || !VALID_ROLES.includes(role)) {
        res.status(400).json({ error: 'Valid name, email, password (min 6 chars), and role are required' });
        return;
      }
      const usersCol = await getMongoCollection('users');
      const cleanEmail = String(email).trim().toLowerCase();
      if (await usersCol.findOne({ email: cleanEmail }, { projection: { _id: 1 } })) {
        res.status(409).json({ error: 'Email already exists' });
        return;
      }
      const now = new Date();
      const { doc, legacyId } = await insertWithAutoLegacyId('users', (id) => ({
        legacyId: id,
        name: String(name).trim(),
        email: cleanEmail,
        passwordHash: hashPassword(String(password)),
        role: String(role),
        department: department ? String(department).trim() : null,
        usnOrId: usn_or_id ? String(usn_or_id).trim() : null,
        isActive: true,
        createdAt: now,
        updatedAt: now,
        createdAtRaw: now.toISOString(),
        updatedAtRaw: now.toISOString(),
      }));
      await logMongoAudit({
        userId: req.user?.id,
        userName: req.user?.name,
        action: 'CREATE_USER',
        entityType: 'user',
        entityId: legacyId,
        details: `Role: ${role}`,
      });
      res.status(201).json({ user: formatUser(doc, true) });
    })
  );

  router.patch(
    '/users/:id',
    requireRole('admin'),
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isFinite(id)) {
        res.status(400).json({ error: 'Invalid user ID' });
        return;
      }
      const usersCol = await getMongoCollection('users');
      const existing = await usersCol.findOne({ legacyId: id });
      if (!existing) {
        res.status(404).json({ error: 'User not found' });
        return;
      }
      const { role, department, is_active, name } = req.body ?? {};
      const nextRole = role && VALID_ROLES.includes(role) ? String(role) : String(existing.role);
      const nextActive =
        typeof is_active === 'boolean'
          ? is_active
          : typeof is_active === 'number'
            ? is_active === 1
            : Boolean(existing.isActive);
      const now = new Date();
      await usersCol.updateOne(
        { legacyId: id },
        {
          $set: {
            name: name ? String(name).trim() : existing.name,
            role: nextRole,
            department: department !== undefined ? (department ? String(department).trim() : null) : existing.department,
            isActive: nextActive,
            updatedAt: now,
            updatedAtRaw: now.toISOString(),
          },
        }
      );
      const updated = await usersCol.findOne({ legacyId: id }, { projection: { passwordHash: 0 } });
      await logMongoAudit({
        userId: req.user?.id,
        userName: req.user?.name,
        action: 'UPDATE_USER',
        entityType: 'user',
        entityId: id,
        details: `Role: ${nextRole}, Active: ${nextActive ? 1 : 0}`,
      });
      res.json({ user: formatUser(updated, true) });
    })
  );

  // ---------------- SPECIES ----------------
  router.get(
    '/species',
    asyncHandler(async (_req, res) => {
      const [speciesCol, treesCol] = await Promise.all([
        getMongoCollection('species'),
        getMongoCollection('trees'),
      ]);
      const [speciesDocs, approvedCounts] = await Promise.all([
        speciesCol.find({}).sort({ commonName: 1 }).toArray(),
        treesCol
          .aggregate([
            { $match: { verificationStatus: 'Approved' } },
            { $group: { _id: '$speciesLegacyId', count: { $sum: 1 } } },
          ])
          .toArray(),
      ]);
      const countMap = new Map<number, number>(
        approvedCounts.map((r) => [Number(r._id), Number(r.count)])
      );
      res.json({
        species: speciesDocs.map((s) => formatSpecies(s, countMap.get(Number(s.legacyId)) ?? 0)),
      });
    })
  );

  router.post(
    '/species',
    requireRole('admin', 'faculty'),
    asyncHandler(async (req, res) => {
      const { common_name, scientific_name, family, native_status, avg_canopy_m, description } = req.body ?? {};
      if (!common_name || !scientific_name) {
        res.status(400).json({ error: 'Common name and scientific name are required' });
        return;
      }
      const now = new Date();
      try {
        const { doc, legacyId } = await insertWithAutoLegacyId('species', (id) => ({
          legacyId: id,
          commonName: String(common_name).trim(),
          scientificName: String(scientific_name).trim(),
          family: family ? String(family).trim() : null,
          nativeStatus: native_status ? String(native_status).trim() : 'Native',
          avgCanopyM: avg_canopy_m !== undefined && avg_canopy_m !== '' && avg_canopy_m !== null ? Number(avg_canopy_m) : null,
          description: description ? String(description).trim() : null,
          createdAt: now,
          updatedAt: now,
          createdAtRaw: now.toISOString(),
          updatedAtRaw: now.toISOString(),
        }));
        await logMongoAudit({
          userId: req.user?.id,
          userName: req.user?.name,
          action: 'CREATE_SPECIES',
          entityType: 'species',
          entityId: legacyId,
        });
        broadcastEvent({
          type: 'catalog:updated',
          actorName: req.user?.name,
          summary: `Added species ${String(common_name).trim()}`,
        });
        res.status(201).json({ species: formatSpecies(doc) });
      } catch (err: any) {
        if (err?.code === 11000) {
          res.status(409).json({ error: 'Scientific name already exists' });
          return;
        }
        throw err;
      }
    })
  );

  router.patch(
    '/species/:id',
    requireRole('admin', 'faculty'),
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isFinite(id)) {
        res.status(400).json({ error: 'Invalid species ID' });
        return;
      }
      const speciesCol = await getMongoCollection('species');
      const existing = await speciesCol.findOne({ legacyId: id });
      if (!existing) {
        res.status(404).json({ error: 'Species not found' });
        return;
      }
      const { common_name, scientific_name, family, native_status, avg_canopy_m, description } = req.body ?? {};
      const now = new Date();
      try {
        await speciesCol.updateOne(
          { legacyId: id },
          {
            $set: {
              commonName: common_name ? String(common_name).trim() : existing.commonName,
              scientificName: scientific_name ? String(scientific_name).trim() : existing.scientificName,
              family: family !== undefined ? (family ? String(family).trim() : null) : existing.family,
              nativeStatus: native_status ? String(native_status).trim() : existing.nativeStatus,
              avgCanopyM:
                avg_canopy_m !== undefined
                  ? avg_canopy_m !== '' && avg_canopy_m !== null
                    ? Number(avg_canopy_m)
                    : null
                  : existing.avgCanopyM,
              description: description !== undefined ? (description ? String(description).trim() : null) : existing.description,
              updatedAt: now,
              updatedAtRaw: now.toISOString(),
            },
          }
        );
      } catch (err: any) {
        if (err?.code === 11000) {
          res.status(409).json({ error: 'Scientific name already exists' });
          return;
        }
        throw err;
      }
      const updated = await speciesCol.findOne({ legacyId: id });
      await logMongoAudit({
        userId: req.user?.id,
        userName: req.user?.name,
        action: 'UPDATE_SPECIES',
        entityType: 'species',
        entityId: id,
      });
      broadcastEvent({ type: 'catalog:updated', actorName: req.user?.name, summary: `Updated species #${id}` });
      res.json({ species: formatSpecies(updated) });
    })
  );

  router.delete(
    '/species/:id',
    requireRole('admin'),
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isFinite(id)) {
        res.status(400).json({ error: 'Invalid species ID' });
        return;
      }
      const [treesCol, speciesCol] = await Promise.all([
        getMongoCollection('trees'),
        getMongoCollection('species'),
      ]);
      const inUse = await treesCol.countDocuments({ speciesLegacyId: id });
      if (inUse > 0) {
        res.status(409).json({ error: `Cannot delete species referenced by ${inUse} tree record(s)` });
        return;
      }
      const deleted = await speciesCol.deleteOne({ legacyId: id });
      if (deleted.deletedCount === 0) {
        res.status(404).json({ error: 'Species not found' });
        return;
      }
      await logMongoAudit({
        userId: req.user?.id,
        userName: req.user?.name,
        action: 'DELETE_SPECIES',
        entityType: 'species',
        entityId: id,
      });
      broadcastEvent({ type: 'catalog:updated', actorName: req.user?.name, summary: `Removed species #${id}` });
      res.json({ deleted: true });
    })
  );

  // ---------------- ZONES ----------------
  router.get(
    '/zones',
    asyncHandler(async (_req, res) => {
      const [zonesCol, usersCol, treesCol] = await Promise.all([
        getMongoCollection('zones'),
        getMongoCollection('users'),
        getMongoCollection('trees'),
      ]);
      const [zones, users, treeAgg] = await Promise.all([
        zonesCol.find({}).sort({ code: 1 }).toArray(),
        usersCol.find({}, { projection: { legacyId: 1, name: 1 } }).toArray(),
        treesCol
          .aggregate([
            {
              $group: {
                _id: '$zoneLegacyId',
                total_trees: { $sum: 1 },
                approved_trees: {
                  $sum: { $cond: [{ $eq: ['$verificationStatus', 'Approved'] }, 1, 0] },
                },
                pending_trees: {
                  $sum: { $cond: [{ $eq: ['$verificationStatus', 'Pending'] }, 1, 0] },
                },
                healthy_trees: {
                  $sum: {
                    $cond: [
                      {
                        $and: [
                          { $eq: ['$verificationStatus', 'Approved'] },
                          { $gte: ['$currentHealthScore', 4] },
                        ],
                      },
                      1,
                      0,
                    ],
                  },
                },
              },
            },
          ])
          .toArray(),
      ]);

      const userMap = new Map<number, string>(users.map((u) => [Number(u.legacyId), String(u.name)]));
      const statMap = new Map<number, any>(
        treeAgg.filter((r) => typeof r._id === 'number').map((r) => [Number(r._id), r])
      );

      res.json({
        zones: zones.map((z) => {
          const st = statMap.get(Number(z.legacyId));
          return formatZone(z, {
            assigned_surveyor_name:
              typeof z.assignedSurveyorLegacyId === 'number'
                ? (userMap.get(z.assignedSurveyorLegacyId) ?? null)
                : null,
            total_trees: st?.total_trees ?? 0,
            approved_trees: st?.approved_trees ?? 0,
            pending_trees: st?.pending_trees ?? 0,
            healthy_trees: st?.healthy_trees ?? 0,
          });
        }),
      });
    })
  );

  router.post(
    '/zones',
    requireRole('admin'),
    asyncHandler(async (req, res) => {
      const { code, name, description, color, boundary_geojson, assigned_surveyor_id } = req.body ?? {};
      if (!code || !name) {
        res.status(400).json({ error: 'Zone code and name are required' });
        return;
      }
      let geoObj: Record<string, unknown> | null = null;
      let geoStr: string | null = null;
      if (boundary_geojson) {
        try {
          const parsed = typeof boundary_geojson === 'string' ? JSON.parse(boundary_geojson) : boundary_geojson;
          if (!parsed || typeof parsed !== 'object') throw new Error('Invalid GeoJSON');
          geoObj = parsed;
          geoStr = JSON.stringify(parsed);
        } catch {
          res.status(400).json({ error: 'Invalid GeoJSON geometry for zone boundary' });
          return;
        }
      }

      let assignedLegacyId: number | null = null;
      let assignedObjectId: ObjectId | null = null;
      if (assigned_surveyor_id !== undefined && assigned_surveyor_id !== null && assigned_surveyor_id !== '') {
        assignedLegacyId = Number(assigned_surveyor_id);
        if (Number.isFinite(assignedLegacyId)) {
          const usersCol = await getMongoCollection('users');
          const u = await usersCol.findOne({ legacyId: assignedLegacyId }, { projection: { _id: 1 } });
          assignedObjectId = (u?._id as ObjectId) ?? null;
        } else {
          assignedLegacyId = null;
        }
      }

      const now = new Date();
      try {
        const cleanCode = String(code).trim().toUpperCase();
        const { doc, legacyId } = await insertWithAutoLegacyId('zones', (id) => ({
          legacyId: id,
          code: cleanCode,
          name: String(name).trim(),
          description: description ? String(description).trim() : null,
          color: color ? String(color) : '#166534',
          boundaryGeoJson: geoObj,
          boundaryGeoJsonRaw: geoStr,
          assignedSurveyorLegacyId: assignedLegacyId,
          assignedSurveyorObjectId: assignedObjectId,
          createdAt: now,
          updatedAt: now,
          createdAtRaw: now.toISOString(),
          updatedAtRaw: now.toISOString(),
        }));
        await logMongoAudit({
          userId: req.user?.id,
          userName: req.user?.name,
          action: 'CREATE_ZONE',
          entityType: 'zone',
          entityId: legacyId,
        });
        broadcastEvent({ type: 'catalog:updated', actorName: req.user?.name, summary: `Created zone ${cleanCode}` });
        res.status(201).json({ zone: formatZone(doc) });
      } catch (err: any) {
        if (err?.code === 11000) {
          res.status(409).json({ error: 'Zone code already exists' });
          return;
        }
        throw err;
      }
    })
  );

  router.patch(
    '/zones/:id',
    requireRole('admin'),
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isFinite(id)) {
        res.status(400).json({ error: 'Invalid zone ID' });
        return;
      }
      const zonesCol = await getMongoCollection('zones');
      const existing = await zonesCol.findOne({ legacyId: id });
      if (!existing) {
        res.status(404).json({ error: 'Zone not found' });
        return;
      }
      const { name, description, color, boundary_geojson, assigned_surveyor_id } = req.body ?? {};
      let nextGeoObj = existing.boundaryGeoJson ?? null;
      let nextGeoStr = existing.boundaryGeoJsonRaw ?? null;
      if (boundary_geojson !== undefined) {
        if (boundary_geojson === null || boundary_geojson === '') {
          nextGeoObj = null;
          nextGeoStr = null;
        } else {
          try {
            const parsed = typeof boundary_geojson === 'string' ? JSON.parse(boundary_geojson) : boundary_geojson;
            nextGeoObj = parsed;
            nextGeoStr = JSON.stringify(parsed);
          } catch {
            res.status(400).json({ error: 'Invalid GeoJSON for zone boundary' });
            return;
          }
        }
      }

      let nextAssignedLegacy = existing.assignedSurveyorLegacyId ?? null;
      let nextAssignedObj = existing.assignedSurveyorObjectId ?? null;
      if (assigned_surveyor_id !== undefined) {
        if (!assigned_surveyor_id) {
          nextAssignedLegacy = null;
          nextAssignedObj = null;
        } else {
          const parsedId = Number(assigned_surveyor_id);
          if (Number.isFinite(parsedId)) {
            nextAssignedLegacy = parsedId;
            const usersCol = await getMongoCollection('users');
            const u = await usersCol.findOne({ legacyId: parsedId }, { projection: { _id: 1 } });
            nextAssignedObj = (u?._id as ObjectId) ?? null;
          }
        }
      }

      const now = new Date();
      await zonesCol.updateOne(
        { legacyId: id },
        {
          $set: {
            name: name ? String(name).trim() : existing.name,
            description: description !== undefined ? (description ? String(description).trim() : null) : existing.description,
            color: color ? String(color) : existing.color,
            boundaryGeoJson: nextGeoObj,
            boundaryGeoJsonRaw: nextGeoStr,
            assignedSurveyorLegacyId: nextAssignedLegacy,
            assignedSurveyorObjectId: nextAssignedObj,
            updatedAt: now,
            updatedAtRaw: now.toISOString(),
          },
        }
      );
      const updated = await zonesCol.findOne({ legacyId: id });
      await logMongoAudit({
        userId: req.user?.id,
        userName: req.user?.name,
        action: 'UPDATE_ZONE',
        entityType: 'zone',
        entityId: id,
      });
      broadcastEvent({ type: 'catalog:updated', actorName: req.user?.name, summary: `Updated zone ${existing.code}` });
      res.json({ zone: formatZone(updated) });
    })
  );

  router.delete(
    '/zones/:id',
    requireRole('admin'),
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isFinite(id)) {
        res.status(400).json({ error: 'Invalid zone ID' });
        return;
      }
      const [zonesCol, treesCol] = await Promise.all([
        getMongoCollection('zones'),
        getMongoCollection('trees'),
      ]);
      const deleted = await zonesCol.deleteOne({ legacyId: id });
      if (deleted.deletedCount === 0) {
        res.status(404).json({ error: 'Zone not found' });
        return;
      }
      await treesCol.updateMany(
        { zoneLegacyId: id },
        { $set: { zoneLegacyId: null, zoneObjectId: null } }
      );
      await logMongoAudit({
        userId: req.user?.id,
        userName: req.user?.name,
        action: 'DELETE_ZONE',
        entityType: 'zone',
        entityId: id,
      });
      broadcastEvent({ type: 'catalog:updated', actorName: req.user?.name, summary: `Deleted zone #${id}` });
      res.json({ deleted: true });
    })
  );

  // ---------------- CAMPUS GEOJSON LAYERS ----------------
  router.get('/geojson/:layer', (req, res) => {
    const layer = req.params.layer;
    if (layer === 'boundary') {
      res.json(readGeoJsonFile('campus_boundary.geojson'));
      return;
    }
    if (layer === 'buildings') {
      res.json(readGeoJsonFile('campus_buildings.geojson'));
      return;
    }
    if (layer === 'roads') {
      res.json(readGeoJsonFile('campus_roads.geojson'));
      return;
    }
    res.status(404).json({ error: 'Unknown GeoJSON layer' });
  });

  router.put(
    '/geojson/:layer',
    requireRole('admin', 'faculty'),
    asyncHandler(async (req, res) => {
      const layer = req.params.layer;
      const mapFile =
        layer === 'boundary'
          ? 'campus_boundary.geojson'
          : layer === 'buildings'
            ? 'campus_buildings.geojson'
            : layer === 'roads'
              ? 'campus_roads.geojson'
              : null;
      if (!mapFile) {
        res.status(404).json({ error: 'Unknown GeoJSON layer' });
        return;
      }
      const payload = req.body;
      if (!payload || payload.type !== 'FeatureCollection' || !Array.isArray(payload.features)) {
        res.status(400).json({ error: 'Payload must be a valid GeoJSON FeatureCollection' });
        return;
      }
      writeGeoJsonFile(mapFile, payload);
      await logMongoAudit({
        userId: req.user?.id,
        userName: req.user?.name,
        action: 'UPDATE_GEOJSON',
        entityType: 'geojson',
        entityId: layer,
        details: `Updated ${payload.features.length} features`,
      });
      broadcastEvent({
        type: 'geojson:updated',
        actorName: req.user?.name,
        summary: `Updated campus ${layer} map layer`,
      });
      res.json({ updated: true, count: payload.features.length });
    })
  );

  // ---------------- TREE LOCATION VALIDATION & NEXT CODE ----------------
  router.get(
    '/trees/next-code',
    requireAuth,
    asyncHandler(async (_req, res) => {
      res.json({ next_code: await generateNextTreeCode() });
    })
  );

  const parseCoordinate = (raw: unknown, min: number, max: number): number | null => {
    if (raw === undefined || raw === null) return null;
    const str = String(raw).trim();
    if (!str) return null;
    const n = Number(str);
    if (!Number.isFinite(n) || n < min || n > max) return null;
    return n;
  };

  const sanitizeLocationAddress = (raw: unknown): string | null => {
    if (raw === undefined || raw === null) return null;
    const str = String(raw).trim();
    return str ? str.slice(0, 400) : null;
  };

  router.get(
    '/geo/reverse-geocode',
    asyncHandler(async (req, res) => {
      const lat = parseCoordinate(req.query.lat, -90, 90);
      const lng = parseCoordinate(req.query.lng, -180, 180);
      if (lat === null || lng === null) {
        res.status(400).json({ error: 'Valid latitude (-90 to 90) and longitude (-180 to 180) are required' });
        return;
      }
      const result = await reverseGeocodeCoords(lat, lng);
      res.json(result);
    })
  );

  router.post(
    '/trees/validate-location',
    asyncHandler(async (req, res) => {
      const lat = parseCoordinate(req.body?.latitude, -90, 90);
      const lng = parseCoordinate(req.body?.longitude, -180, 180);
      if (lat === null || lng === null) {
        res.status(400).json({ error: 'Valid latitude and longitude required' });
        return;
      }
      const insideCampus = isInsideCampusBoundary(lat, lng);
      const suggestedZone = await getZoneForCoords(lat, lng);
      const treesCol = await getMongoCollection('trees');
      const allTrees = await treesCol
        .find({}, { projection: { legacyId: 1, treeCode: 1, latitude: 1, longitude: 1 } })
        .toArray();
      const nearbyDuplicates = allTrees
        .map((t) => ({
          id: Number(t.legacyId),
          tree_code: String(t.treeCode),
          distance_m: haversineDistanceMeters({ lat, lng }, { lat: Number(t.latitude), lng: Number(t.longitude) }),
        }))
        .filter((d) => d.distance_m <= 1.0);

      res.json({
        insideCampus,
        suggestedZoneId: suggestedZone?.legacyId ?? null,
        nearbyDuplicates,
      });
    })
  );

  // ---------------- TREES CRUD & SURVEYS ----------------
  router.get(
    '/trees',
    asyncHandler(async (req, res) => {
      const {
        zone_id,
        species_id,
        health_score,
        status,
        verification_status,
        search,
        date,
        bbox,
        mine,
        min_girth,
        max_girth,
      } = req.query as Record<string, string | undefined>;

      const filter: Record<string, any> = {};

      if (!canViewUnapproved(req)) {
        if (mine === '1' && req.user) {
          filter.$or = [{ verificationStatus: 'Approved' }, { createdByLegacyId: req.user.id }];
        } else if (req.user?.role === 'student' && verification_status === 'Pending') {
          filter.createdByLegacyId = req.user.id;
          filter.verificationStatus = 'Pending';
        } else {
          filter.verificationStatus = 'Approved';
        }
      } else if (verification_status && verification_status !== 'All') {
        filter.verificationStatus = String(verification_status);
      }

      if (zone_id && zone_id !== 'All' && Number.isFinite(Number(zone_id))) {
        filter.zoneLegacyId = Number(zone_id);
      }
      if (species_id && species_id !== 'All' && Number.isFinite(Number(species_id))) {
        filter.speciesLegacyId = Number(species_id);
      }
      if (status && status !== 'All') {
        filter.status = String(status);
      }
      if (health_score && health_score !== 'All') {
        if (health_score === 'healthy') {
          filter.currentHealthScore = { $gte: 4 };
        } else if (health_score === 'attention') {
          filter.currentHealthScore = { $in: [1, 2, 3] };
        } else if (Number.isFinite(Number(health_score))) {
          filter.currentHealthScore = Number(health_score);
        }
      }

      const girthCond: Record<string, number> = {};
      if (min_girth && Number.isFinite(Number(min_girth))) girthCond.$gte = Number(min_girth);
      if (max_girth && Number.isFinite(Number(max_girth))) girthCond.$lte = Number(max_girth);
      if (Object.keys(girthCond).length > 0) filter.currentGirthCm = girthCond;

      if (bbox) {
        const parts = bbox.split(',').map(Number);
        if (parts.length === 4 && parts.every(Number.isFinite)) {
          const [minLng, minLat, maxLng, maxLat] = parts;
          filter.longitude = { $gte: minLng, $lte: maxLng };
          filter.latitude = { $gte: minLat, $lte: maxLat };
        }
      }

      const [treesCol, photosCol, surveysCol, lookups] = await Promise.all([
        getMongoCollection('trees'),
        getMongoCollection('treeImages'),
        getMongoCollection('surveys'),
        loadLookupMaps(),
      ]);

      let treeDocs = await treesCol.find(filter).sort({ legacyId: -1 }).toArray();

      // Join metadata
      const treeIds = treeDocs.map((t) => Number(t.legacyId));
      const [photoDocs, surveyCountAgg] =
        treeIds.length > 0
          ? await Promise.all([
              photosCol
                .find({ treeLegacyId: { $in: treeIds } }, { projection: { treeLegacyId: 1, filePath: 1, legacyId: 1 } })
                .sort({ legacyId: 1 })
                .toArray(),
              surveysCol
                .aggregate([
                  { $match: { treeLegacyId: { $in: treeIds } } },
                  { $group: { _id: '$treeLegacyId', count: { $sum: 1 } } },
                ])
                .toArray(),
            ])
          : [[], []];

      const primaryPhotoMap = new Map<number, string>();
      for (const p of photoDocs) {
        const tid = Number(p.treeLegacyId);
        if (!primaryPhotoMap.has(tid)) primaryPhotoMap.set(tid, String(p.filePath));
      }
      const surveyCountMap = new Map<number, number>(
        surveyCountAgg.map((r) => [Number(r._id), Number(r.count)])
      );

      let results = treeDocs.map((t) => {
        const sp = lookups.speciesMap.get(Number(t.speciesLegacyId));
        const z = typeof t.zoneLegacyId === 'number' ? lookups.zoneMap.get(t.zoneLegacyId) : null;
        const u = typeof t.createdByLegacyId === 'number' ? lookups.userMap.get(t.createdByLegacyId) : null;
        return formatTree(t, {
          common_name: sp?.commonName ?? '',
          scientific_name: sp?.scientificName ?? '',
          family: sp?.family ?? null,
          native_status: sp?.nativeStatus ?? null,
          zone_name: z?.name ?? null,
          zone_code: z?.code ?? null,
          zone_color: z?.color ?? null,
          creator_name: u?.name ?? null,
          primary_photo: primaryPhotoMap.get(Number(t.legacyId)) ?? null,
          survey_count: surveyCountMap.get(Number(t.legacyId)) ?? 0,
        });
      });

      if (search && search.trim()) {
        const needle = search.trim().toLowerCase();
        results = results.filter((t) =>
          [
            t.tree_code,
            t.physical_tag_no,
            t.common_name,
            t.scientific_name,
            t.zone_name,
            t.creator_name,
          ]
            .filter(Boolean)
            .some((v) => String(v).toLowerCase().includes(needle))
        );
      }

      if (date && date.trim()) {
        const targetEnd = new Date(`${date.trim()}T23:59:59.999Z`);
        const snapshotTrees: any[] = [];
        for (const tree of results) {
          const sv = await surveysCol.findOne(
            { treeLegacyId: tree.id, surveyDate: { $lte: targetEnd } },
            { sort: { surveyDate: -1, legacyId: -1 } }
          );
          if (sv) {
            snapshotTrees.push({
              ...tree,
              current_girth_cm: sv.girthCm,
              current_diameter_cm: sv.diameterCm,
              current_height_m: sv.heightM,
              current_canopy_m: sv.canopySpreadM,
              current_health_score: sv.healthScore,
              status: sv.status,
              last_survey_date: sv.surveyDateRaw ?? (sv.surveyDate instanceof Date ? sv.surveyDate.toISOString() : ''),
            });
          }
        }
        res.json({ trees: snapshotTrees, snapshotDate: date });
        return;
      }

      res.json({ trees: results });
    })
  );

  router.post(
    '/trees',
    requireRole('admin', 'faculty', 'student'),
    upload.array('photos', 3),
    asyncHandler(async (req, res) => {
      const body = req.body ?? {};
      const offlineClientId = body.offline_client_id ? String(body.offline_client_id).trim() : null;

      const [treesCol, surveysCol, speciesCol, zonesCol, usersCol] = await Promise.all([
        getMongoCollection('trees'),
        getMongoCollection('surveys'),
        getMongoCollection('species'),
        getMongoCollection('zones'),
        getMongoCollection('users'),
      ]);

      if (offlineClientId) {
        const existingSurvey = await surveysCol.findOne({ offlineClientId });
        if (existingSurvey) {
          const existingTree = await treesCol.findOne({ legacyId: Number(existingSurvey.treeLegacyId) });
          res.status(200).json({ tree: existingTree ? formatTree(existingTree) : null, deduplicated: true });
          return;
        }
      }

      const parseOptionalPositive = (v: unknown): number | null => {
        if (v === undefined || v === null || String(v).trim() === '') return 0;
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0) return null;
        return n;
      };

      const rawSpeciesId =
        body.species_id !== undefined && body.species_id !== null ? String(body.species_id).trim() : '';
      const parsedSpeciesId = rawSpeciesId !== '' && rawSpeciesId !== '__custom__' ? Number(rawSpeciesId) : null;
      const customCommonName =
        typeof body.custom_common_name === 'string' ? body.custom_common_name.trim().slice(0, 120) : '';
      const customScientificRaw =
        typeof body.custom_scientific_name === 'string' ? body.custom_scientific_name.trim().slice(0, 140) : '';
      const lat = parseCoordinate(body.latitude, -90, 90);
      const lng = parseCoordinate(body.longitude, -180, 180);
      const girthCmOpt = parseOptionalPositive(body.girth_cm);
      const heightMOpt = parseOptionalPositive(body.height_m);
      const canopyMOpt = parseOptionalPositive(body.canopy_spread_m);
      const physicalTagNo = body.physical_tag_no ? String(body.physical_tag_no).trim() : null;
      const healthScore = Number(body.health_score);
      const rawGpsAcc = body.gps_accuracy_m !== undefined && body.gps_accuracy_m !== null ? String(body.gps_accuracy_m).trim() : '';
      const gpsAccuracyNum = rawGpsAcc !== '' ? Number(rawGpsAcc) : null;
      const gpsAccuracy = gpsAccuracyNum !== null && Number.isFinite(gpsAccuracyNum) && gpsAccuracyNum >= 0 ? gpsAccuracyNum : null;
      const locationAddress = sanitizeLocationAddress(body.location_address);
      const surveyDateRaw = body.survey_date ? String(body.survey_date) : new Date().toISOString();
      const surveyDate = parseDateInput(surveyDateRaw);
      const conditionNotes = body.condition_notes ? String(body.condition_notes).trim() : null;
      const isNewlyPlanted =
        body.is_newly_planted === '1' || body.is_newly_planted === true || body.status === 'Newly Planted';

      let status = body.status && VALID_STATUSES.includes(String(body.status)) ? String(body.status) : 'Alive';
      if (healthScore === 0 && !DEAD_STATUSES.has(status)) {
        status = 'Dead';
      } else if (isNewlyPlanted && status === 'Alive') {
        status = 'Newly Planted';
      }

      const hasValidSpeciesId = parsedSpeciesId !== null && Number.isFinite(parsedSpeciesId) && parsedSpeciesId > 0;
      if ((!hasValidSpeciesId && !customCommonName) || lat === null || lng === null) {
        res.status(400).json({ error: 'Species (selected or identified name) and valid GPS coordinates (latitude -90..90, longitude -180..180) are required' });
        return;
      }
      if (girthCmOpt === null || heightMOpt === null || canopyMOpt === null) {
        res.status(400).json({ error: 'Dendrometry measurements must be non-negative numbers' });
        return;
      }
      const girthCm = girthCmOpt;
      const heightM = heightMOpt;
      const canopyM = canopyMOpt;
      if (!Number.isInteger(healthScore) || healthScore < 0 || healthScore > 5) {
        res.status(400).json({ error: 'Health score must be an integer between 0 and 5' });
        return;
      }

      // Optional AI dendrometry & identification metadata maintained in record & audit logs
      const rawMeasSrc = typeof body.measurement_source === 'string' ? body.measurement_source.trim() : '';
      const measurementSource =
        rawMeasSrc === 'ai_estimated' || rawMeasSrc === 'mixed' || rawMeasSrc === 'manual'
          ? rawMeasSrc
          : girthCm > 0 || heightM > 0 || canopyM > 0
            ? 'manual'
            : 'not_recorded';

      let aiEstimatedDendrometry: {
        girthCm: number | null;
        diameterCm: number | null;
        heightM: number | null;
        canopySpreadM: number | null;
        confidenceLevel: 'Low' | 'Moderate' | 'High';
        estimationBasis: string;
        limitations: string;
      } | null = null;
      if (typeof body.ai_dendrometry_json === 'string' && body.ai_dendrometry_json.trim()) {
        try {
          const parsed = JSON.parse(body.ai_dendrometry_json);
          if (parsed && typeof parsed === 'object') {
            const safeNum = (x: unknown, max: number) =>
              typeof x === 'number' && Number.isFinite(x) && x > 0 && x <= max ? x : null;
            const confRaw = String(parsed.confidenceLevel || 'Low');
            aiEstimatedDendrometry = {
              girthCm: safeNum(parsed.girthCm, 1200),
              diameterCm: safeNum(parsed.diameterCm, 400),
              heightM: safeNum(parsed.heightM, 100),
              canopySpreadM: safeNum(parsed.canopySpreadM, 80),
              confidenceLevel: confRaw === 'High' || confRaw === 'Moderate' ? confRaw : 'Low',
              estimationBasis: String(parsed.estimationBasis || '').trim().slice(0, 300),
              limitations: String(parsed.limitations || '').trim().slice(0, 300),
            };
          }
        } catch {
          // Ignore malformed optional AI metadata JSON
        }
      }
      const aiSpeciesDetected =
        typeof body.ai_species_detected === 'string' && body.ai_species_detected.trim()
          ? body.ai_species_detected.trim().slice(0, 180)
          : null;
      const aiHealthCategory =
        typeof body.ai_health_category === 'string' && body.ai_health_category.trim()
          ? body.ai_health_category.trim().slice(0, 40)
          : null;

      let speciesId = hasValidSpeciesId ? parsedSpeciesId! : 0;
      let spDoc: any = null;
      if (hasValidSpeciesId) {
        spDoc = await speciesCol.findOne({ legacyId: speciesId }, { projection: { _id: 1, legacyId: 1 } });
        if (!spDoc) {
          res.status(400).json({ error: 'Selected species does not exist' });
          return;
        }
      } else {
        const cleanSci =
          customScientificRaw &&
          !/^(unknown|not clearly identifiable|unidentified|n\/a)$/i.test(customScientificRaw)
            ? customScientificRaw
            : customCommonName;
        const escRx = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        spDoc = await speciesCol.findOne(
          {
            $or: [
              { scientificName: { $regex: `^${escRx(cleanSci)}$`, $options: 'i' } },
              { commonName: { $regex: `^${escRx(customCommonName)}$`, $options: 'i' } },
            ],
          },
          { projection: { _id: 1, legacyId: 1 } }
        );
        if (!spDoc) {
          const spNow = new Date();
          try {
            const createdSp = await insertWithAutoLegacyId('species', (id) => ({
              legacyId: id,
              commonName: customCommonName,
              scientificName: cleanSci,
              family: null,
              nativeStatus: 'Unknown',
              avgCanopyM: canopyM > 0 ? canopyM : null,
              description: aiSpeciesDetected
                ? `Auto-added from AI tree identification (${aiSpeciesDetected}).`
                : 'Added during tree registration.',
              createdAt: spNow,
              updatedAt: spNow,
              createdAtRaw: spNow.toISOString(),
              updatedAtRaw: spNow.toISOString(),
            }));
            spDoc = { _id: createdSp.doc._id, legacyId: createdSp.legacyId };
            await logMongoAudit({
              userId: req.user!.id,
              userName: req.user!.name,
              action: 'CREATE_SPECIES',
              entityType: 'species',
              entityId: createdSp.legacyId,
              details: `Auto-registered species: ${customCommonName} (${cleanSci})`,
            });
            broadcastEvent({
              type: 'catalog:updated',
              actorName: req.user!.name,
              summary: `Added species ${customCommonName}`,
            });
          } catch (spErr: any) {
            if (spErr?.code === 11000) {
              spDoc = await speciesCol.findOne(
                { scientificName: { $regex: `^${escRx(cleanSci)}$`, $options: 'i' } },
                { projection: { _id: 1, legacyId: 1 } }
              );
            }
            if (!spDoc) throw spErr;
          }
        }
        speciesId = Number(spDoc.legacyId);
      }

      let zoneLegacyId: number | null = null;
      let zoneObjectId: ObjectId | null = null;
      if (body.zone_id && Number.isFinite(Number(body.zone_id))) {
        const zDoc = await zonesCol.findOne({ legacyId: Number(body.zone_id) }, { projection: { _id: 1, legacyId: 1 } });
        if (zDoc) {
          zoneLegacyId = Number(zDoc.legacyId);
          zoneObjectId = zDoc._id as ObjectId;
        }
      } else {
        const matched = await getZoneForCoords(lat, lng);
        if (matched) {
          zoneLegacyId = matched.legacyId;
          zoneObjectId = matched.objectId;
        }
      }

      const creatorDoc = await usersCol.findOne({ legacyId: req.user!.id }, { projection: { _id: 1 } });
      const creatorObjectId = (creatorDoc?._id as ObjectId) ?? null;

      const diameterCm = girthCm > 0 ? Number((girthCm / Math.PI).toFixed(2)) : 0;
      const treeCode = await generateNextTreeCode();
      const verificationStatus = 'Pending';
      const surveyorName = body.surveyor_name ? String(body.surveyor_name).trim() : req.user!.name;
      const now = new Date();

      const { doc: createdTreeDoc, legacyId: newTreeId } = await insertWithAutoLegacyId('trees', (legacyId) => ({
        legacyId,
        treeCode,
        physicalTagNo,
        speciesLegacyId: speciesId,
        speciesObjectId: spDoc._id as ObjectId,
        zoneLegacyId,
        zoneObjectId,
        latitude: lat,
        longitude: lng,
        location: { type: 'Point', coordinates: [lng, lat] },
        gpsAccuracyM: gpsAccuracy,
        locationAddress,
        plantedDate: isNewlyPlanted ? surveyDateRaw.slice(0, 10) : null,
        isNewlyPlanted,
        currentGirthCm: girthCm,
        currentDiameterCm: diameterCm,
        currentHeightM: heightM,
        currentCanopyM: canopyM,
        measurementSource,
        aiEstimatedDendrometry,
        aiSpeciesDetected,
        currentHealthScore: healthScore,
        status,
        verificationStatus,
        verifiedByLegacyId: null,
        verifiedByObjectId: null,
        verifiedAt: null,
        verifiedAtRaw: null,
        reviewComment: null,
        createdByLegacyId: req.user!.id,
        createdByObjectId: creatorObjectId,
        lastSurveyDate: surveyDate,
        lastSurveyDateRaw: surveyDateRaw,
        createdAt: now,
        updatedAt: now,
        createdAtRaw: now.toISOString(),
        updatedAtRaw: now.toISOString(),
      }));

      const { doc: createdSurveyDoc, legacyId: newSurveyId } = await insertWithAutoLegacyId('surveys', (legacyId) => ({
        legacyId,
        treeLegacyId: newTreeId,
        treeObjectId: createdTreeDoc._id,
        surveyorLegacyId: req.user!.id,
        surveyorObjectId: creatorObjectId,
        surveyorName,
        surveyDate,
        surveyDateRaw,
        previousGirthCm: null,
        girthCm,
        diameterCm,
        heightM,
        canopySpreadM: canopyM,
        measurementSource,
        aiEstimatedDendrometry,
        previousHealthScore: null,
        healthScore,
        status,
        conditionNotes,
        gpsAccuracyM: gpsAccuracy,
        locationAddress,
        latitude: lat,
        longitude: lng,
        location: { type: 'Point', coordinates: [lng, lat] },
        verificationStatus,
        reviewedByLegacyId: null,
        reviewedByObjectId: null,
        reviewComment: null,
        offlineClientId,
        createdAt: now,
        updatedAt: now,
        createdAtRaw: now.toISOString(),
        updatedAtRaw: now.toISOString(),
      }));

      const healthCol = await getMongoCollection('healthAssessments');
      await healthCol.updateOne(
        { assessmentKey: `survey:${newSurveyId}` },
        {
          $set: {
            assessmentKey: `survey:${newSurveyId}`,
            sourceSurveyLegacyId: newSurveyId,
            sourceSurveyObjectId: createdSurveyDoc._id,
            treeLegacyId: newTreeId,
            treeObjectId: createdTreeDoc._id,
            assessedByLegacyId: req.user!.id,
            assessedByObjectId: creatorObjectId,
            assessedByName: surveyorName,
            assessedAt: surveyDate,
            assessedAtRaw: surveyDateRaw,
            previousHealthScore: null,
            healthScore,
            healthDelta: null,
            status,
            conditionNotes,
            measurementSource,
            aiEstimatedDendrometry,
            aiSpeciesDetected,
            aiHealthCategory,
            verificationStatus,
            createdAt: now,
            createdAtRaw: now.toISOString(),
          },
        },
        { upsert: true }
      );

      const files = (req.files as Express.Multer.File[]) || [];
      for (const f of files) {
        await insertWithAutoLegacyId('treeImages', (legacyId) => ({
          legacyId,
          treeLegacyId: newTreeId,
          treeObjectId: createdTreeDoc._id,
          surveyLegacyId: newSurveyId,
          surveyObjectId: createdSurveyDoc._id,
          filePath: `/uploads/${f.filename}`,
          originalName: f.originalname,
          mimeType: f.mimetype,
          fileSize: f.size,
          uploadedByLegacyId: req.user!.id,
          uploadedByObjectId: creatorObjectId,
          createdAt: now,
          createdAtRaw: now.toISOString(),
        }));
      }

      const dendSummaryParts = [
        girthCm > 0 ? `Girth: ${girthCm} cm` : null,
        diameterCm > 0 ? `DBH: ${diameterCm} cm` : null,
        heightM > 0 ? `Height: ${heightM} m` : null,
        canopyM > 0 ? `Canopy: ${canopyM} m` : null,
      ].filter(Boolean);
      const dendSummary = dendSummaryParts.length > 0 ? dendSummaryParts.join(', ') : 'Not recorded';

      await logMongoAudit({
        userId: req.user!.id,
        userName: req.user!.name,
        action: 'CREATE_TREE',
        entityType: 'tree',
        entityId: treeCode,
        details: [
          `Species #${speciesId}${aiSpeciesDetected ? ` (AI: ${aiSpeciesDetected})` : ''}`,
          `Health ${healthScore}/5${aiHealthCategory ? ` (${aiHealthCategory})` : ''}`,
          `Dendrometry [${measurementSource}]: ${dendSummary}`,
        ].join(' | '),
      });
      broadcastEvent({
        type: 'tree:created',
        treeId: newTreeId,
        treeCode,
        status: verificationStatus,
        actorName: surveyorName,
        summary: `New tree ${treeCode} logged by ${surveyorName}`,
      });
      res.status(201).json({ tree: formatTree(createdTreeDoc) });
    })
  );

  router.get(
    '/trees/:id',
    asyncHandler(async (req, res) => {
      const idParam = String(req.params.id);
      const numericId = Number(idParam);
      const treesCol = await getMongoCollection('trees');
      const query = Number.isInteger(numericId) && numericId > 0
        ? { $or: [{ legacyId: numericId }, { treeCode: idParam }] }
        : { treeCode: idParam };
      const treeDoc = await treesCol.findOne(query);

      if (!treeDoc) {
        res.status(404).json({ error: 'Tree not found' });
        return;
      }

      const isOwner = req.user && treeDoc.createdByLegacyId === req.user.id;
      if (treeDoc.verificationStatus !== 'Approved' && !canViewUnapproved(req) && !isOwner) {
        res.status(403).json({ error: 'This tree entry is pending faculty verification' });
        return;
      }

      const [surveysCol, photosCol, auditCol, lookups] = await Promise.all([
        getMongoCollection('surveys'),
        getMongoCollection('treeImages'),
        getMongoCollection('auditLogs'),
        loadLookupMaps(),
      ]);

      const treeId = Number(treeDoc.legacyId);
      const treeCode = String(treeDoc.treeCode);

      const [surveyDocs, photoDocs, auditDocs] = await Promise.all([
        surveysCol.find({ treeLegacyId: treeId }).sort({ surveyDate: 1, legacyId: 1 }).toArray(),
        photosCol.find({ treeLegacyId: treeId }).sort({ createdAt: -1 }).toArray(),
        auditCol
          .find({ entityType: 'tree', entityId: { $in: [String(treeId), treeCode] } })
          .sort({ createdAt: -1 })
          .limit(25)
          .toArray(),
      ]);

      const sp = lookups.speciesMap.get(Number(treeDoc.speciesLegacyId));
      const z = typeof treeDoc.zoneLegacyId === 'number' ? lookups.zoneMap.get(treeDoc.zoneLegacyId) : null;
      const creator = typeof treeDoc.createdByLegacyId === 'number' ? lookups.userMap.get(treeDoc.createdByLegacyId) : null;
      const verifier = typeof treeDoc.verifiedByLegacyId === 'number' ? lookups.userMap.get(treeDoc.verifiedByLegacyId) : null;

      res.json({
        tree: formatTree(treeDoc, {
          common_name: sp?.commonName ?? '',
          scientific_name: sp?.scientificName ?? '',
          family: sp?.family ?? null,
          native_status: sp?.nativeStatus ?? null,
          species_description: sp?.description ?? null,
          zone_name: z?.name ?? null,
          zone_code: z?.code ?? null,
          zone_color: z?.color ?? null,
          creator_name: creator?.name ?? null,
          verifier_name: verifier?.name ?? null,
        }),
        surveys: surveyDocs.map((sv) =>
          formatSurvey(sv, {
            reviewer_name:
              typeof sv.reviewedByLegacyId === 'number'
                ? (lookups.userMap.get(sv.reviewedByLegacyId)?.name ?? null)
                : null,
          })
        ),
        photos: photoDocs.map(formatPhoto),
        audit: auditDocs.map(formatAuditLog),
      });
    })
  );

  router.patch(
    '/trees/:id',
    requireRole('admin', 'faculty', 'student'),
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isFinite(id)) {
        res.status(400).json({ error: 'Invalid tree ID' });
        return;
      }
      const [treesCol, speciesCol, zonesCol] = await Promise.all([
        getMongoCollection('trees'),
        getMongoCollection('species'),
        getMongoCollection('zones'),
      ]);
      const tree = await treesCol.findOne({ legacyId: id });
      if (!tree) {
        res.status(404).json({ error: 'Tree not found' });
        return;
      }
      if (req.user!.role === 'student' && tree.createdByLegacyId !== req.user!.id) {
        res.status(403).json({ error: 'Students can only edit their own entries' });
        return;
      }

      const b = req.body ?? {};
      const nextSpeciesLegacy = b.species_id !== undefined ? Number(b.species_id) : Number(tree.speciesLegacyId);
      let nextSpeciesObjectId = tree.speciesObjectId ?? null;
      if (b.species_id !== undefined && Number.isFinite(nextSpeciesLegacy)) {
        const sp = await speciesCol.findOne({ legacyId: nextSpeciesLegacy }, { projection: { _id: 1 } });
        if (!sp) {
          res.status(400).json({ error: 'Selected species does not exist' });
          return;
        }
        nextSpeciesObjectId = sp._id as ObjectId;
      }

      let nextZoneLegacy = tree.zoneLegacyId ?? null;
      let nextZoneObjectId = tree.zoneObjectId ?? null;
      if (b.zone_id !== undefined) {
        if (!b.zone_id) {
          nextZoneLegacy = null;
          nextZoneObjectId = null;
        } else {
          const parsedZ = Number(b.zone_id);
          if (Number.isFinite(parsedZ)) {
            nextZoneLegacy = parsedZ;
            const zDoc = await zonesCol.findOne({ legacyId: parsedZ }, { projection: { _id: 1 } });
            nextZoneObjectId = (zDoc?._id as ObjectId) ?? null;
          }
        }
      }

      const nextLat = b.latitude !== undefined ? parseCoordinate(b.latitude, -90, 90) : Number(tree.latitude);
      const nextLng = b.longitude !== undefined ? parseCoordinate(b.longitude, -180, 180) : Number(tree.longitude);
      if (nextLat === null || nextLng === null) {
        res.status(400).json({ error: 'Valid GPS coordinates (latitude -90..90, longitude -180..180) are required' });
        return;
      }
      let nextGpsAccuracy = tree.gpsAccuracyM ?? null;
      if (b.gps_accuracy_m !== undefined) {
        const rawAcc = b.gps_accuracy_m === null ? '' : String(b.gps_accuracy_m).trim();
        if (rawAcc === '') {
          nextGpsAccuracy = null;
        } else {
          const parsedAcc = Number(rawAcc);
          if (!Number.isFinite(parsedAcc) || parsedAcc < 0) {
            res.status(400).json({ error: 'GPS accuracy must be a non-negative number' });
            return;
          }
          nextGpsAccuracy = parsedAcc;
        }
      }
      const nextLocationAddress =
        b.location_address !== undefined ? sanitizeLocationAddress(b.location_address) : (tree.locationAddress ?? null);
      const nextGirth = b.current_girth_cm !== undefined ? Number(b.current_girth_cm) : Number(tree.currentGirthCm);
      const nextDiameter = Number((nextGirth / Math.PI).toFixed(2));
      const now = new Date();

      await treesCol.updateOne(
        { legacyId: id },
        {
          $set: {
            physicalTagNo:
              b.physical_tag_no !== undefined
                ? b.physical_tag_no
                  ? String(b.physical_tag_no).trim()
                  : null
                : tree.physicalTagNo,
            speciesLegacyId: nextSpeciesLegacy,
            speciesObjectId: nextSpeciesObjectId,
            zoneLegacyId: nextZoneLegacy,
            zoneObjectId: nextZoneObjectId,
            latitude: nextLat,
            longitude: nextLng,
            location: { type: 'Point', coordinates: [nextLng, nextLat] },
            gpsAccuracyM: nextGpsAccuracy,
            locationAddress: nextLocationAddress,
            currentGirthCm: nextGirth,
            currentDiameterCm: nextDiameter,
            currentHeightM: b.current_height_m !== undefined ? Number(b.current_height_m) : Number(tree.currentHeightM),
            currentCanopyM: b.current_canopy_m !== undefined ? Number(b.current_canopy_m) : Number(tree.currentCanopyM),
            currentHealthScore:
              b.current_health_score !== undefined ? Number(b.current_health_score) : Number(tree.currentHealthScore),
            status: b.status && VALID_STATUSES.includes(String(b.status)) ? String(b.status) : tree.status,
            updatedAt: now,
            updatedAtRaw: now.toISOString(),
          },
        }
      );

      const updated = await treesCol.findOne({ legacyId: id });
      await logMongoAudit({
        userId: req.user!.id,
        userName: req.user!.name,
        action: 'EDIT_TREE',
        entityType: 'tree',
        entityId: tree.treeCode,
      });
      broadcastEvent({
        type: 'tree:updated',
        treeId: id,
        treeCode: String(tree.treeCode),
        actorName: req.user!.name,
        summary: `Tree ${tree.treeCode} updated`,
      });
      res.json({ tree: formatTree(updated) });
    })
  );

  router.delete(
    '/trees/:id',
    requireRole('admin'),
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isFinite(id)) {
        res.status(400).json({ error: 'Invalid tree ID' });
        return;
      }
      const [treesCol, surveysCol, photosCol, healthCol] = await Promise.all([
        getMongoCollection('trees'),
        getMongoCollection('surveys'),
        getMongoCollection('treeImages'),
        getMongoCollection('healthAssessments'),
      ]);
      const tree = await treesCol.findOne({ legacyId: id });
      if (!tree) {
        res.status(404).json({ error: 'Tree not found' });
        return;
      }
      const photos = await photosCol
        .find({ treeLegacyId: id }, { projection: { filePath: 1, gridFsFileId: 1, storageType: 1 } })
        .toArray();
      await Promise.all([
        treesCol.deleteOne({ legacyId: id }),
        surveysCol.deleteMany({ treeLegacyId: id }),
        photosCol.deleteMany({ treeLegacyId: id }),
        healthCol.deleteMany({ treeLegacyId: id }),
      ]);
      for (const p of photos) {
        if (p.gridFsFileId) {
          await deleteGridFsFile(p.gridFsFileId);
        } else if (p.filePath && !String(p.filePath).startsWith('/api/media/')) {
          const filename = path.basename(String(p.filePath || ''));
          const resolved = path.resolve(UPLOADS_DIR, filename);
          if (resolved.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(resolved)) {
            fs.unlinkSync(resolved);
          }
        }
      }
      await logMongoAudit({
        userId: req.user!.id,
        userName: req.user!.name,
        action: 'DELETE_TREE',
        entityType: 'tree',
        entityId: tree.treeCode,
      });
      broadcastEvent({
        type: 'tree:deleted',
        treeId: id,
        treeCode: String(tree.treeCode),
        actorName: req.user!.name,
        summary: `Tree ${tree.treeCode} deleted`,
      });
      res.json({ deleted: true });
    })
  );

  // ---------------- REPEAT SURVEYS ----------------
  router.post(
    '/trees/:id/surveys',
    requireRole('admin', 'faculty', 'student'),
    upload.array('photos', 3),
    asyncHandler(async (req, res) => {
      const treeId = Number(req.params.id);
      if (!Number.isFinite(treeId)) {
        res.status(400).json({ error: 'Invalid tree ID' });
        return;
      }
      const [treesCol, surveysCol, usersCol, healthCol] = await Promise.all([
        getMongoCollection('trees'),
        getMongoCollection('surveys'),
        getMongoCollection('users'),
        getMongoCollection('healthAssessments'),
      ]);
      const tree = await treesCol.findOne({ legacyId: treeId });
      if (!tree) {
        res.status(404).json({ error: 'Tree not found' });
        return;
      }
      const b = req.body ?? {};
      const offlineClientId = b.offline_client_id ? String(b.offline_client_id).trim() : null;
      if (offlineClientId) {
        const existing = await surveysCol.findOne({ offlineClientId });
        if (existing) {
          res.status(200).json({ survey: formatSurvey(existing), deduplicated: true });
          return;
        }
      }

      const girthCm = Number(b.girth_cm);
      const heightM = Number(b.height_m);
      const canopyM = Number(b.canopy_spread_m);
      const healthScore = Number(b.health_score);
      const surveyDateRaw = b.survey_date ? String(b.survey_date) : new Date().toISOString();
      const surveyDate = parseDateInput(surveyDateRaw);
      const rawSurveyAcc = b.gps_accuracy_m !== undefined && b.gps_accuracy_m !== null ? String(b.gps_accuracy_m).trim() : '';
      const gpsAccuracy =
        rawSurveyAcc !== '' && Number.isFinite(Number(rawSurveyAcc)) && Number(rawSurveyAcc) >= 0
          ? Number(rawSurveyAcc)
          : (tree.gpsAccuracyM ?? null);
      const lat =
        b.latitude !== undefined && String(b.latitude).trim() !== ''
          ? parseCoordinate(b.latitude, -90, 90)
          : Number(tree.latitude);
      const lng =
        b.longitude !== undefined && String(b.longitude).trim() !== ''
          ? parseCoordinate(b.longitude, -180, 180)
          : Number(tree.longitude);
      const locationAddress =
        b.location_address !== undefined ? sanitizeLocationAddress(b.location_address) : (tree.locationAddress ?? null);
      if (lat === null || lng === null) {
        res.status(400).json({ error: 'Valid GPS coordinates (latitude -90..90, longitude -180..180) are required' });
        return;
      }
      let status = b.status && VALID_STATUSES.includes(String(b.status)) ? String(b.status) : 'Alive';
      if (healthScore === 0 && !DEAD_STATUSES.has(status)) status = 'Dead';

      if (!Number.isFinite(girthCm) || girthCm <= 0 || !Number.isFinite(heightM) || heightM <= 0 || !Number.isFinite(canopyM)) {
        res.status(400).json({ error: 'Valid girth, height, and canopy spread are required' });
        return;
      }
      if (!Number.isInteger(healthScore) || healthScore < 0 || healthScore > 5) {
        res.status(400).json({ error: 'Health score must be 0–5' });
        return;
      }

      const diameterCm = Number((girthCm / Math.PI).toFixed(2));
      const verificationStatus = req.user!.role === 'student' ? 'Pending' : 'Approved';
      const surveyorDoc = await usersCol.findOne({ legacyId: req.user!.id }, { projection: { _id: 1 } });
      const surveyorObjId = (surveyorDoc?._id as ObjectId) ?? null;
      const surveyorName = b.surveyor_name ? String(b.surveyor_name).trim() : req.user!.name;
      const conditionNotes = b.condition_notes ? String(b.condition_notes).trim() : null;
      const now = new Date();

      const { doc: createdSurveyDoc, legacyId: surveyId } = await insertWithAutoLegacyId('surveys', (legacyId) => ({
        legacyId,
        treeLegacyId: treeId,
        treeObjectId: tree._id,
        surveyorLegacyId: req.user!.id,
        surveyorObjectId: surveyorObjId,
        surveyorName,
        surveyDate,
        surveyDateRaw,
        previousGirthCm: Number(tree.currentGirthCm),
        girthCm,
        diameterCm,
        heightM,
        canopySpreadM: canopyM,
        previousHealthScore: Number(tree.currentHealthScore),
        healthScore,
        status,
        conditionNotes,
        gpsAccuracyM: gpsAccuracy,
        locationAddress,
        latitude: lat,
        longitude: lng,
        location: { type: 'Point', coordinates: [lng, lat] },
        verificationStatus,
        reviewedByLegacyId: verificationStatus === 'Approved' ? req.user!.id : null,
        reviewedByObjectId: verificationStatus === 'Approved' ? surveyorObjId : null,
        reviewComment: null,
        offlineClientId,
        createdAt: now,
        updatedAt: now,
        createdAtRaw: now.toISOString(),
        updatedAtRaw: now.toISOString(),
      }));

      await healthCol.updateOne(
        { assessmentKey: `survey:${surveyId}` },
        {
          $set: {
            assessmentKey: `survey:${surveyId}`,
            sourceSurveyLegacyId: surveyId,
            sourceSurveyObjectId: createdSurveyDoc._id,
            treeLegacyId: treeId,
            treeObjectId: tree._id,
            assessedByLegacyId: req.user!.id,
            assessedByObjectId: surveyorObjId,
            assessedByName: surveyorName,
            assessedAt: surveyDate,
            assessedAtRaw: surveyDateRaw,
            previousHealthScore: Number(tree.currentHealthScore),
            healthScore,
            healthDelta: healthScore - Number(tree.currentHealthScore),
            status,
            conditionNotes,
            verificationStatus,
            createdAt: now,
            createdAtRaw: now.toISOString(),
          },
        },
        { upsert: true }
      );

      const files = (req.files as Express.Multer.File[]) || [];
      for (const f of files) {
        await insertWithAutoLegacyId('treeImages', (legacyId) => ({
          legacyId,
          treeLegacyId: treeId,
          treeObjectId: tree._id,
          surveyLegacyId: surveyId,
          surveyObjectId: createdSurveyDoc._id,
          filePath: `/uploads/${f.filename}`,
          originalName: f.originalname,
          mimeType: f.mimetype,
          fileSize: f.size,
          uploadedByLegacyId: req.user!.id,
          uploadedByObjectId: surveyorObjId,
          createdAt: now,
          createdAtRaw: now.toISOString(),
        }));
      }

      if (verificationStatus === 'Approved') {
        await treesCol.updateOne(
          { legacyId: treeId },
          {
            $set: {
              currentGirthCm: girthCm,
              currentDiameterCm: diameterCm,
              currentHeightM: heightM,
              currentCanopyM: canopyM,
              currentHealthScore: healthScore,
              status,
              lastSurveyDate: surveyDate,
              lastSurveyDateRaw: surveyDateRaw,
              updatedAt: now,
              updatedAtRaw: now.toISOString(),
            },
          }
        );
      }

      await logMongoAudit({
        userId: req.user!.id,
        userName: req.user!.name,
        action: 'ADD_SURVEY',
        entityType: 'tree',
        entityId: tree.treeCode,
        details: `Survey #${surveyId}, Health ${tree.currentHealthScore} -> ${healthScore}`,
      });
      broadcastEvent({
        type: 'survey:created',
        treeId,
        treeCode: String(tree.treeCode),
        status: verificationStatus,
        actorName: req.user!.name,
        summary: `Repeat survey logged for ${tree.treeCode}`,
      });
      res.status(201).json({ survey: formatSurvey(createdSurveyDoc) });
    })
  );

  // ---------------- FACULTY VERIFICATION ----------------
  router.get(
    '/verification/pending',
    requireRole('admin', 'faculty'),
    asyncHandler(async (_req, res) => {
      const [treesCol, surveysCol, photosCol, lookups] = await Promise.all([
        getMongoCollection('trees'),
        getMongoCollection('surveys'),
        getMongoCollection('treeImages'),
        loadLookupMaps(),
      ]);

      const [pendingTreeDocs, approvedTreeDocs, pendingSurveyDocs] = await Promise.all([
        treesCol.find({ verificationStatus: 'Pending' }).sort({ createdAt: 1 }).toArray(),
        treesCol
          .find({ verificationStatus: 'Approved' }, { projection: { legacyId: 1, treeCode: 1, latitude: 1, longitude: 1, speciesLegacyId: 1, zoneLegacyId: 1 } })
          .toArray(),
        surveysCol.find({ verificationStatus: 'Pending' }).sort({ createdAt: 1 }).toArray(),
      ]);

      const pendingTreeIds = pendingTreeDocs.map((t) => Number(t.legacyId));
      const photos =
        pendingTreeIds.length > 0
          ? await photosCol
              .find({ treeLegacyId: { $in: pendingTreeIds } }, { projection: { treeLegacyId: 1, filePath: 1, legacyId: 1 } })
              .sort({ legacyId: 1 })
              .toArray()
          : [];
      const primaryPhotoMap = new Map<number, string>();
      for (const p of photos) {
        const tid = Number(p.treeLegacyId);
        if (!primaryPhotoMap.has(tid)) primaryPhotoMap.set(tid, String(p.filePath));
      }

      const pendingTrees = pendingTreeDocs.map((t) => {
        const sp = lookups.speciesMap.get(Number(t.speciesLegacyId));
        const z = typeof t.zoneLegacyId === 'number' ? lookups.zoneMap.get(t.zoneLegacyId) : null;
        const u = typeof t.createdByLegacyId === 'number' ? lookups.userMap.get(t.createdByLegacyId) : null;
        return formatTree(t, {
          common_name: sp?.commonName ?? '',
          scientific_name: sp?.scientificName ?? '',
          zone_name: z?.name ?? null,
          creator_name: u?.name ?? null,
          usn_or_id: u?.usnOrId ?? null,
          primary_photo: primaryPhotoMap.get(Number(t.legacyId)) ?? null,
        });
      });

      const approvedTreeMap = new Map<number, any>(approvedTreeDocs.map((t) => [Number(t.legacyId), t]));
      const pendingSurveys = pendingSurveyDocs
        .filter((sv) => approvedTreeMap.has(Number(sv.treeLegacyId)))
        .map((sv) => {
          const t = approvedTreeMap.get(Number(sv.treeLegacyId));
          const sp = lookups.speciesMap.get(Number(t.speciesLegacyId));
          const z = typeof t.zoneLegacyId === 'number' ? lookups.zoneMap.get(t.zoneLegacyId) : null;
          return formatSurvey(sv, {
            tree_code: t.treeCode,
            tree_lat: t.latitude,
            tree_lng: t.longitude,
            common_name: sp?.commonName ?? '',
            zone_name: z?.name ?? null,
          });
        });

      res.json({ pendingTrees, pendingSurveys });
    })
  );

  router.post(
    '/trees/:id/verify',
    requireRole('admin', 'faculty'),
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      const { decision, comment } = req.body ?? {};
      if (!['Approved', 'Rejected'].includes(decision)) {
        res.status(400).json({ error: 'Decision must be Approved or Rejected' });
        return;
      }
      const [treesCol, surveysCol, usersCol, healthCol] = await Promise.all([
        getMongoCollection('trees'),
        getMongoCollection('surveys'),
        getMongoCollection('users'),
        getMongoCollection('healthAssessments'),
      ]);
      const tree = await treesCol.findOne({ legacyId: id });
      if (!tree) {
        res.status(404).json({ error: 'Tree not found' });
        return;
      }
      const reviewerDoc = await usersCol.findOne({ legacyId: req.user!.id }, { projection: { _id: 1 } });
      const reviewerObjId = (reviewerDoc?._id as ObjectId) ?? null;
      const cleanComment = comment ? String(comment).trim() : null;
      const now = new Date();

      await Promise.all([
        treesCol.updateOne(
          { legacyId: id },
          {
            $set: {
              verificationStatus: decision,
              verifiedByLegacyId: req.user!.id,
              verifiedByObjectId: reviewerObjId,
              verifiedAt: now,
              verifiedAtRaw: now.toISOString(),
              reviewComment: cleanComment,
              updatedAt: now,
              updatedAtRaw: now.toISOString(),
            },
          }
        ),
        surveysCol.updateMany(
          { treeLegacyId: id, verificationStatus: 'Pending' },
          {
            $set: {
              verificationStatus: decision,
              reviewedByLegacyId: req.user!.id,
              reviewedByObjectId: reviewerObjId,
              reviewComment: cleanComment,
              updatedAt: now,
              updatedAtRaw: now.toISOString(),
            },
          }
        ),
        healthCol.updateMany(
          { treeLegacyId: id, verificationStatus: 'Pending' },
          { $set: { verificationStatus: decision } }
        ),
      ]);

      await logMongoAudit({
        userId: req.user!.id,
        userName: req.user!.name,
        action: decision === 'Approved' ? 'APPROVE_TREE' : 'REJECT_TREE',
        entityType: 'tree',
        entityId: tree.treeCode,
        details: cleanComment,
      });
      broadcastEvent({
        type: 'tree:verified',
        treeId: id,
        treeCode: String(tree.treeCode),
        status: decision,
        actorName: req.user!.name,
        summary: `Tree ${tree.treeCode} ${String(decision).toLowerCase()}`,
      });
      res.json({ verified: true, decision });
    })
  );

  router.post(
    '/surveys/:id/verify',
    requireRole('admin', 'faculty'),
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      const { decision, comment } = req.body ?? {};
      if (!['Approved', 'Rejected'].includes(decision)) {
        res.status(400).json({ error: 'Decision must be Approved or Rejected' });
        return;
      }
      const [surveysCol, treesCol, usersCol, healthCol] = await Promise.all([
        getMongoCollection('surveys'),
        getMongoCollection('trees'),
        getMongoCollection('users'),
        getMongoCollection('healthAssessments'),
      ]);
      const sv = await surveysCol.findOne({ legacyId: id });
      if (!sv) {
        res.status(404).json({ error: 'Survey not found' });
        return;
      }
      const reviewerDoc = await usersCol.findOne({ legacyId: req.user!.id }, { projection: { _id: 1 } });
      const reviewerObjId = (reviewerDoc?._id as ObjectId) ?? null;
      const cleanComment = comment ? String(comment).trim() : null;
      const now = new Date();

      await Promise.all([
        surveysCol.updateOne(
          { legacyId: id },
          {
            $set: {
              verificationStatus: decision,
              reviewedByLegacyId: req.user!.id,
              reviewedByObjectId: reviewerObjId,
              reviewComment: cleanComment,
              updatedAt: now,
              updatedAtRaw: now.toISOString(),
            },
          }
        ),
        healthCol.updateOne(
          { assessmentKey: `survey:${id}` },
          { $set: { verificationStatus: decision } }
        ),
      ]);

      if (decision === 'Approved') {
        await treesCol.updateOne(
          { legacyId: Number(sv.treeLegacyId) },
          {
            $set: {
              currentGirthCm: Number(sv.girthCm),
              currentDiameterCm: Number(sv.diameterCm),
              currentHeightM: Number(sv.heightM),
              currentCanopyM: Number(sv.canopySpreadM),
              currentHealthScore: Number(sv.healthScore),
              status: String(sv.status),
              lastSurveyDate: sv.surveyDate,
              lastSurveyDateRaw: sv.surveyDateRaw,
              updatedAt: now,
              updatedAtRaw: now.toISOString(),
            },
          }
        );
      }

      await logMongoAudit({
        userId: req.user!.id,
        userName: req.user!.name,
        action: decision === 'Approved' ? 'APPROVE_SURVEY' : 'REJECT_SURVEY',
        entityType: 'survey',
        entityId: id,
        details: cleanComment,
      });
      broadcastEvent({
        type: 'survey:verified',
        treeId: Number(sv.treeLegacyId),
        status: decision,
        actorName: req.user!.name,
        summary: `Repeat survey #${id} ${String(decision).toLowerCase()}`,
      });
      res.json({ verified: true, decision });
    })
  );

  // ---------------- BULK IMPORT (CSV/JSON) ----------------
  router.post(
    '/trees/import',
    requireRole('admin', 'faculty'),
    asyncHandler(async (req, res) => {
      const records = Array.isArray(req.body?.records) ? req.body.records : [];
      if (records.length === 0) {
        res.status(400).json({ error: 'Provide an array of tree records to import' });
        return;
      }

      const [speciesCol, zonesCol, treesCol, usersCol, healthCol] = await Promise.all([
        getMongoCollection('species'),
        getMongoCollection('zones'),
        getMongoCollection('trees'),
        getMongoCollection('users'),
        getMongoCollection('healthAssessments'),
      ]);

      const defaultSpecies = await speciesCol.findOne({}, { sort: { legacyId: 1 } });
      const userDoc = await usersCol.findOne({ legacyId: req.user!.id }, { projection: { _id: 1 } });
      const userObjId = (userDoc?._id as ObjectId) ?? null;

      let importedCount = 0;
      const errors: string[] = [];

      for (let i = 0; i < records.length; i++) {
        const r = records[i];
        const lat = Number(r?.latitude ?? r?.lat);
        const lng = Number(r?.longitude ?? r?.lng ?? r?.lon);
        const girth = Number(r?.girth_cm ?? r?.girth ?? 30);
        const height = Number(r?.height_m ?? r?.height ?? 5);
        const canopy = Number(r?.canopy_spread_m ?? r?.canopy ?? 4);
        const health = Number(r?.health_score ?? 4);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
          errors.push(`Row ${i + 1}: invalid coordinates`);
          continue;
        }

        let spDoc: any = null;
        if (r?.species_id && Number.isFinite(Number(r.species_id))) {
          spDoc = await speciesCol.findOne({ legacyId: Number(r.species_id) });
        }
        if (!spDoc && (r?.scientific_name || r?.common_name)) {
          const orConds: any[] = [];
          if (r.scientific_name) {
            orConds.push({ scientificName: { $regex: `^${escapeRegex(String(r.scientific_name).trim())}$`, $options: 'i' } });
          }
          if (r.common_name) {
            orConds.push({ commonName: { $regex: `^${escapeRegex(String(r.common_name).trim())}$`, $options: 'i' } });
          }
          if (orConds.length > 0) spDoc = await speciesCol.findOne({ $or: orConds });
        }
        if (!spDoc) spDoc = defaultSpecies;
        if (!spDoc) {
          errors.push(`Row ${i + 1}: no species catalog available`);
          continue;
        }

        let zoneLegacyId: number | null = null;
        let zoneObjectId: ObjectId | null = null;
        if (r?.zone_id && Number.isFinite(Number(r.zone_id))) {
          const z = await zonesCol.findOne({ legacyId: Number(r.zone_id) }, { projection: { _id: 1, legacyId: 1 } });
          if (z) {
            zoneLegacyId = Number(z.legacyId);
            zoneObjectId = z._id as ObjectId;
          }
        } else {
          const matched = await getZoneForCoords(lat, lng);
          if (matched) {
            zoneLegacyId = matched.legacyId;
            zoneObjectId = matched.objectId;
          }
        }

        const code =
          r?.tree_code && /^BMS-\d+$/.test(String(r.tree_code))
            ? String(r.tree_code)
            : await generateNextTreeCode();
        if (await treesCol.findOne({ treeCode: code }, { projection: { _id: 1 } })) {
          continue;
        }

        const diameter = Number((girth / Math.PI).toFixed(2));
        const surveyDateRaw = r?.survey_date ? String(r.survey_date) : new Date().toISOString();
        const surveyDate = parseDateInput(surveyDateRaw);
        const status = r?.status && VALID_STATUSES.includes(String(r.status)) ? String(r.status) : health === 0 ? 'Dead' : 'Alive';
        const now = new Date();

        const { doc: treeDoc, legacyId: treeId } = await insertWithAutoLegacyId('trees', (legacyId) => ({
          legacyId,
          treeCode: code,
          physicalTagNo: null,
          speciesLegacyId: Number(spDoc.legacyId),
          speciesObjectId: spDoc._id,
          zoneLegacyId,
          zoneObjectId,
          latitude: lat,
          longitude: lng,
          location: { type: 'Point', coordinates: [lng, lat] },
          gpsAccuracyM: r?.gps_accuracy_m ? Number(r.gps_accuracy_m) : 5,
          plantedDate: status === 'Newly Planted' ? surveyDateRaw.slice(0, 10) : null,
          isNewlyPlanted: status === 'Newly Planted',
          currentGirthCm: girth,
          currentDiameterCm: diameter,
          currentHeightM: height,
          currentCanopyM: canopy,
          currentHealthScore: health,
          status,
          verificationStatus: 'Approved',
          verifiedByLegacyId: req.user!.id,
          verifiedByObjectId: userObjId,
          verifiedAt: now,
          verifiedAtRaw: now.toISOString(),
          reviewComment: null,
          createdByLegacyId: req.user!.id,
          createdByObjectId: userObjId,
          lastSurveyDate: surveyDate,
          lastSurveyDateRaw: surveyDateRaw,
          createdAt: now,
          updatedAt: now,
          createdAtRaw: now.toISOString(),
          updatedAtRaw: now.toISOString(),
        }));

        const { doc: svDoc, legacyId: surveyId } = await insertWithAutoLegacyId('surveys', (legacyId) => ({
          legacyId,
          treeLegacyId: treeId,
          treeObjectId: treeDoc._id,
          surveyorLegacyId: req.user!.id,
          surveyorObjectId: userObjId,
          surveyorName: req.user!.name,
          surveyDate,
          surveyDateRaw,
          previousGirthCm: null,
          girthCm: girth,
          diameterCm: diameter,
          heightM: height,
          canopySpreadM: canopy,
          previousHealthScore: null,
          healthScore: health,
          status,
          conditionNotes: r?.condition_notes ? String(r.condition_notes) : 'Imported field survey record',
          gpsAccuracyM: r?.gps_accuracy_m ? Number(r.gps_accuracy_m) : 5,
          latitude: lat,
          longitude: lng,
          location: { type: 'Point', coordinates: [lng, lat] },
          verificationStatus: 'Approved',
          reviewedByLegacyId: req.user!.id,
          reviewedByObjectId: userObjId,
          reviewComment: null,
          offlineClientId: null,
          createdAt: now,
          updatedAt: now,
          createdAtRaw: now.toISOString(),
          updatedAtRaw: now.toISOString(),
        }));

        await healthCol.updateOne(
          { assessmentKey: `survey:${surveyId}` },
          {
            $set: {
              assessmentKey: `survey:${surveyId}`,
              sourceSurveyLegacyId: surveyId,
              sourceSurveyObjectId: svDoc._id,
              treeLegacyId: treeId,
              treeObjectId: treeDoc._id,
              assessedByLegacyId: req.user!.id,
              assessedByObjectId: userObjId,
              assessedByName: req.user!.name,
              assessedAt: surveyDate,
              assessedAtRaw: surveyDateRaw,
              previousHealthScore: null,
              healthScore: health,
              healthDelta: null,
              status,
              conditionNotes: r?.condition_notes ? String(r.condition_notes) : 'Imported field survey record',
              verificationStatus: 'Approved',
              createdAt: now,
              createdAtRaw: now.toISOString(),
            },
          },
          { upsert: true }
        );

        importedCount++;
      }

      await logMongoAudit({
        userId: req.user!.id,
        userName: req.user!.name,
        action: 'IMPORT_TREES',
        entityType: 'tree',
        details: `Imported ${importedCount} record(s)`,
      });
      broadcastEvent({
        type: 'trees:imported',
        actorName: req.user!.name,
        summary: `Imported ${importedCount} tree record(s)`,
      });
      res.json({ imported: importedCount, errors });
    })
  );

  // ---------------- DASHBOARD & TEMPORAL STATS ----------------
  router.get(
    '/stats/dashboard',
    asyncHandler(async (_req, res) => {
      const [treesCol, surveysCol, speciesCol, zonesCol, lookups] = await Promise.all([
        getMongoCollection('trees'),
        getMongoCollection('surveys'),
        getMongoCollection('species'),
        getMongoCollection('zones'),
        loadLookupMaps(),
      ]);

      const [allTrees, approvedSurveys, catalogSpeciesCount, zonesDocs] = await Promise.all([
        treesCol.find({}).sort({ createdAt: -1 }).toArray(),
        surveysCol.find({ verificationStatus: 'Approved' }).toArray(),
        speciesCol.countDocuments(),
        zonesCol.find({}).sort({ code: 1 }).toArray(),
      ]);

      const approvedTrees = allTrees.filter((t) => t.verificationStatus === 'Approved');
      const approvedTreeIdSet = new Set(approvedTrees.map((t) => Number(t.legacyId)));

      let healthyTrees = 0;
      let attentionTrees = 0;
      let lostTrees = 0;
      let newlyPlantedTrees = 0;
      let totalCanopyAreaM2 = 0;

      const healthMap = new Map<number, number>();
      const speciesAgg = new Map<number, number>();
      const zoneAgg = new Map<number, { approved_count: number; pending_count: number; healthy_count: number }>();

      for (const z of zonesDocs) {
        zoneAgg.set(Number(z.legacyId), { approved_count: 0, pending_count: 0, healthy_count: 0 });
      }

      for (const t of allTrees) {
        const zId = typeof t.zoneLegacyId === 'number' ? t.zoneLegacyId : null;
        if (zId !== null && zoneAgg.has(zId)) {
          const entry = zoneAgg.get(zId)!;
          if (t.verificationStatus === 'Approved') {
            entry.approved_count++;
            if (Number(t.currentHealthScore) >= 4) entry.healthy_count++;
          } else if (t.verificationStatus === 'Pending') {
            entry.pending_count++;
          }
        }
      }

      for (const t of approvedTrees) {
        const score = Number(t.currentHealthScore);
        const status = String(t.status);
        const dead = isDeadStatus(status, score);
        if (!DEAD_STATUSES.has(status) && score >= 4) healthyTrees++;
        if (!DEAD_STATUSES.has(status) && [1, 2, 3].includes(score)) attentionTrees++;
        if (dead) lostTrees++;
        if (t.isNewlyPlanted || status === 'Newly Planted') newlyPlantedTrees++;
        if (!DEAD_STATUSES.has(status)) {
          const r = Number(t.currentCanopyM ?? 0) / 2.0;
          totalCanopyAreaM2 += 3.14159 * r * r;
        }
        healthMap.set(score, (healthMap.get(score) ?? 0) + 1);
        const spId = Number(t.speciesLegacyId);
        speciesAgg.set(spId, (speciesAgg.get(spId) ?? 0) + 1);
      }

      const pendingTreeCount = allTrees.filter((t) => t.verificationStatus === 'Pending').length;
      const pendingSurveyCount = await surveysCol.countDocuments({
        verificationStatus: 'Pending',
        treeLegacyId: { $in: Array.from(approvedTreeIdSet) },
      });

      const healthDistribution = Array.from(healthMap.entries())
        .sort((a, b) => b[0] - a[0])
        .map(([score, count]) => ({ score, count }));

      const speciesDistribution = Array.from(speciesAgg.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 12)
        .map(([spId, count]) => {
          const sp = lookups.speciesMap.get(spId);
          return {
            id: spId,
            common_name: sp?.commonName ?? '',
            scientific_name: sp?.scientificName ?? '',
            native_status: sp?.nativeStatus ?? 'Native',
            count,
          };
        });

      const zoneDistribution = zonesDocs.map((z) => {
        const entry = zoneAgg.get(Number(z.legacyId)) ?? { approved_count: 0, pending_count: 0, healthy_count: 0 };
        return {
          id: Number(z.legacyId),
          code: String(z.code),
          name: String(z.name),
          color: String(z.color ?? '#166534'),
          ...entry,
        };
      });

      const recentRegistrations = allTrees.slice(0, 8).map((t) => {
        const sp = lookups.speciesMap.get(Number(t.speciesLegacyId));
        const z = typeof t.zoneLegacyId === 'number' ? lookups.zoneMap.get(t.zoneLegacyId) : null;
        const u = typeof t.createdByLegacyId === 'number' ? lookups.userMap.get(t.createdByLegacyId) : null;
        return {
          id: Number(t.legacyId),
          tree_code: String(t.treeCode),
          current_health_score: Number(t.currentHealthScore),
          status: String(t.status),
          verification_status: String(t.verificationStatus),
          last_survey_date: t.lastSurveyDateRaw ?? (t.lastSurveyDate instanceof Date ? t.lastSurveyDate.toISOString() : ''),
          created_at: t.createdAt instanceof Date ? t.createdAt.toISOString() : String(t.createdAtRaw ?? ''),
          common_name: sp?.commonName ?? '',
          scientific_name: sp?.scientificName ?? '',
          zone_name: z?.name ?? null,
          creator_name: u?.name ?? null,
        };
      });

      const timelineMap = new Map<string, { survey_count: number; lost_count: number; planted_count: number }>();
      for (const sv of approvedSurveys) {
        const d = toDateOnly(sv.surveyDate ?? sv.surveyDateRaw);
        if (!d) continue;
        if (!timelineMap.has(d)) timelineMap.set(d, { survey_count: 0, lost_count: 0, planted_count: 0 });
        const row = timelineMap.get(d)!;
        row.survey_count++;
        if (isDeadStatus(String(sv.status), Number(sv.healthScore))) row.lost_count++;
        if (String(sv.status) === 'Newly Planted') row.planted_count++;
      }
      const surveyTimeline = Array.from(timelineMap.entries())
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([date, vals]) => ({ date, ...vals }));

      res.json({
        summary: {
          total_trees: approvedTrees.length,
          healthy_trees: healthyTrees,
          attention_trees: attentionTrees,
          lost_trees: lostTrees,
          newly_planted_trees: newlyPlantedTrees,
          total_canopy_area_m2: totalCanopyAreaM2,
          pending_verification: pendingTreeCount + pendingSurveyCount,
          active_species_count: speciesAgg.size,
          catalog_species_count: catalogSpeciesCount,
          zones_count: zonesDocs.length,
        },
        healthDistribution,
        speciesDistribution,
        zoneDistribution,
        recentRegistrations,
        surveyTimeline,
      });
    })
  );

  router.get(
    '/stats/loss',
    asyncHandler(async (req, res) => {
      const { from_date, to_date } = req.query as { from_date?: string; to_date?: string };
      const [treesCol, surveysCol, lookups] = await Promise.all([
        getMongoCollection('trees'),
        getMongoCollection('surveys'),
        loadLookupMaps(),
      ]);

      const approvedTrees = await treesCol.find({ verificationStatus: 'Approved' }).toArray();
      const approvedTreeIds = approvedTrees.map((t) => Number(t.legacyId));
      const approvedSurveys =
        approvedTreeIds.length > 0
          ? await surveysCol
              .find({ verificationStatus: 'Approved', treeLegacyId: { $in: approvedTreeIds } })
              .sort({ surveyDate: 1, legacyId: 1 })
              .toArray()
          : [];

      const dateSet = new Set<string>();
      const surveysByTree = new Map<number, any[]>();
      for (const sv of approvedSurveys) {
        const d = toDateOnly(sv.surveyDate ?? sv.surveyDateRaw);
        if (d) dateSet.add(d);
        const tid = Number(sv.treeLegacyId);
        if (!surveysByTree.has(tid)) surveysByTree.set(tid, []);
        surveysByTree.get(tid)!.push({ ...sv, _dateOnly: d });
      }
      const dates = Array.from(dateSet).sort();

      if (dates.length === 0) {
        res.json({
          dates: [],
          fromDate: from_date || null,
          toDate: to_date || null,
          metrics: {
            totalLost: 0,
            newlyPlanted: 0,
            netChange: 0,
            canopyAreaChangeM2: 0,
            healthImprovements: 0,
            healthDeclines: 0,
            fromCount: 0,
            toCount: 0,
          },
          changes: [],
          zoneBreakdown: [],
        });
        return;
      }

      const startDate = from_date || dates[0];
      const endDate = to_date || dates[dates.length - 1];

      const latestOnOrBefore = (treeId: number, targetDate: string) => {
        const list = surveysByTree.get(treeId) ?? [];
        let found: any = null;
        for (const sv of list) {
          if (sv._dateOnly && sv._dateOnly <= targetDate) found = sv;
        }
        return found;
      };

      let fromCount = 0;
      let toCount = 0;
      let totalLost = 0;
      let newlyPlanted = 0;
      let canopyFrom = 0;
      let canopyTo = 0;
      let healthImprovements = 0;
      let healthDeclines = 0;
      const changes: any[] = [];
      const zoneLossMap = new Map<
        string,
        { zone_name: string; baseline_count: number; lost_count: number; newly_planted: number }
      >();

      const ensureZoneEntry = (zName: string | null) => {
        const key = zName || 'Unassigned';
        if (!zoneLossMap.has(key)) {
          zoneLossMap.set(key, { zone_name: key, baseline_count: 0, lost_count: 0, newly_planted: 0 });
        }
        return zoneLossMap.get(key)!;
      };
      const canopyArea = (d: number) => Math.PI * (d / 2) * (d / 2);

      for (const treeDoc of approvedTrees) {
        const treeId = Number(treeDoc.legacyId);
        const sp = lookups.speciesMap.get(Number(treeDoc.speciesLegacyId));
        const z = typeof treeDoc.zoneLegacyId === 'number' ? lookups.zoneMap.get(treeDoc.zoneLegacyId) : null;
        const treeInfo = {
          id: treeId,
          tree_code: String(treeDoc.treeCode),
          latitude: Number(treeDoc.latitude),
          longitude: Number(treeDoc.longitude),
          is_newly_planted: treeDoc.isNewlyPlanted ? 1 : 0,
          common_name: sp?.commonName ?? '',
          scientific_name: sp?.scientificName ?? '',
          zone_name: z?.name ?? null,
        };

        const svFrom = latestOnOrBefore(treeId, startDate);
        const svTo = latestOnOrBefore(treeId, endDate);
        const zEntry = ensureZoneEntry(treeInfo.zone_name);

        if (svFrom && !isDeadStatus(String(svFrom.status), Number(svFrom.healthScore))) {
          fromCount++;
          zEntry.baseline_count++;
          canopyFrom += canopyArea(Number(svFrom.canopySpreadM || 0));
        }
        if (svTo && !isDeadStatus(String(svTo.status), Number(svTo.healthScore))) {
          toCount++;
          canopyTo += canopyArea(Number(svTo.canopySpreadM || 0));
        }

        const svFromFmt = svFrom ? formatSurvey(svFrom) : null;
        const svToFmt = svTo ? formatSurvey(svTo) : null;

        if (!svFrom && svTo) {
          if (svTo.status === 'Newly Planted' || treeDoc.isNewlyPlanted) {
            newlyPlanted++;
            zEntry.newly_planted++;
            changes.push({ ...treeInfo, changeType: 'newly_planted', fromSurvey: null, toSurvey: svToFmt });
          } else if (isDeadStatus(String(svTo.status), Number(svTo.healthScore))) {
            totalLost++;
            zEntry.lost_count++;
            changes.push({ ...treeInfo, changeType: 'lost', fromSurvey: null, toSurvey: svToFmt });
          }
        } else if (svFrom && svTo) {
          const wasDead = isDeadStatus(String(svFrom.status), Number(svFrom.healthScore));
          const nowDead = isDeadStatus(String(svTo.status), Number(svTo.healthScore));
          if (!wasDead && nowDead) {
            totalLost++;
            zEntry.lost_count++;
            changes.push({ ...treeInfo, changeType: 'lost', fromSurvey: svFromFmt, toSurvey: svToFmt });
          } else if (!wasDead && !nowDead) {
            if (Number(svTo.healthScore) > Number(svFrom.healthScore)) {
              healthImprovements++;
              changes.push({ ...treeInfo, changeType: 'improved', fromSurvey: svFromFmt, toSurvey: svToFmt });
            } else if (Number(svTo.healthScore) < Number(svFrom.healthScore)) {
              healthDeclines++;
              changes.push({ ...treeInfo, changeType: 'declined', fromSurvey: svFromFmt, toSurvey: svToFmt });
            }
          }
        }
      }

      const zoneBreakdown = Array.from(zoneLossMap.values()).map((z) => ({
        ...z,
        loss_pct: z.baseline_count > 0 ? Number(((z.lost_count / z.baseline_count) * 100).toFixed(1)) : 0,
      }));

      res.json({
        dates,
        fromDate: startDate,
        toDate: endDate,
        metrics: {
          totalLost,
          newlyPlanted,
          netChange: toCount - fromCount,
          canopyAreaChangeM2: Number((canopyTo - canopyFrom).toFixed(2)),
          healthImprovements,
          healthDeclines,
          fromCount,
          toCount,
        },
        zoneBreakdown,
        changes,
      });
    })
  );

  // ---------------- EXPORTS (CSV & GEOJSON) ----------------
  router.get(
    '/export',
    asyncHandler(async (req, res) => {
      const format = String(req.query.format || 'csv').toLowerCase();
      const includePending = canViewUnapproved(req) && req.query.include_pending === '1';
      const filter = includePending ? {} : { verificationStatus: 'Approved' };

      const [treesCol, lookups] = await Promise.all([
        getMongoCollection('trees'),
        loadLookupMaps(),
      ]);
      const docs = await treesCol.find(filter).sort({ treeCode: 1 }).toArray();
      const rows = docs.map((t) => {
        const sp = lookups.speciesMap.get(Number(t.speciesLegacyId));
        const z = typeof t.zoneLegacyId === 'number' ? lookups.zoneMap.get(t.zoneLegacyId) : null;
        return {
          tree_code: t.treeCode,
          common_name: sp?.commonName ?? '',
          scientific_name: sp?.scientificName ?? '',
          native_status: sp?.nativeStatus ?? '',
          zone_code: z?.code ?? null,
          zone_name: z?.name ?? null,
          latitude: t.latitude,
          longitude: t.longitude,
          gps_accuracy_m: t.gpsAccuracyM ?? null,
          current_girth_cm: t.currentGirthCm,
          current_diameter_cm: t.currentDiameterCm,
          current_height_m: t.currentHeightM,
          current_canopy_m: t.currentCanopyM ?? 0,
          current_health_score: t.currentHealthScore,
          status: t.status,
          verification_status: t.verificationStatus,
          last_survey_date: t.lastSurveyDateRaw ?? (t.lastSurveyDate instanceof Date ? t.lastSurveyDate.toISOString() : ''),
        };
      });

      if (format === 'geojson') {
        const fc = {
          type: 'FeatureCollection',
          name: 'BMSIT_Campus_Tree_Inventory',
          exportedAt: new Date().toISOString(),
          features: rows.map((r) => ({
            type: 'Feature',
            properties: {
              tree_code: r.tree_code,
              common_name: r.common_name,
              scientific_name: r.scientific_name,
              native_status: r.native_status,
              zone_code: r.zone_code,
              zone_name: r.zone_name,
              girth_cm: r.current_girth_cm,
              diameter_cm: r.current_diameter_cm,
              height_m: r.current_height_m,
              canopy_spread_m: r.current_canopy_m,
              health_score: r.current_health_score,
              status: r.status,
              verification_status: r.verification_status,
              last_survey_date: r.last_survey_date,
            },
            geometry: {
              type: 'Point',
              coordinates: [r.longitude, r.latitude],
            },
          })),
        };
        res.setHeader('Content-Type', 'application/geo+json');
        res.setHeader('Content-Disposition', 'attachment; filename="bmsit_trees.geojson"');
        res.send(JSON.stringify(fc, null, 2));
        return;
      }

      const headers = [
        'tree_code',
        'common_name',
        'scientific_name',
        'native_status',
        'zone_code',
        'zone_name',
        'latitude',
        'longitude',
        'gps_accuracy_m',
        'girth_cm',
        'diameter_cm',
        'height_m',
        'canopy_spread_m',
        'health_score',
        'status',
        'verification_status',
        'last_survey_date',
      ];
      const escapeCsv = (v: any) => {
        if (v === null || v === undefined) return '';
        const s = String(v);
        return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const csvLines = [headers.join(',')];
      for (const r of rows) {
        csvLines.push(
          [
            r.tree_code,
            r.common_name,
            r.scientific_name,
            r.native_status,
            r.zone_code,
            r.zone_name,
            r.latitude,
            r.longitude,
            r.gps_accuracy_m,
            r.current_girth_cm,
            r.current_diameter_cm,
            r.current_height_m,
            r.current_canopy_m,
            r.current_health_score,
            r.status,
            r.verification_status,
            r.last_survey_date,
          ]
            .map(escapeCsv)
            .join(',')
        );
      }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="bmsit_trees.csv"');
      res.send(csvLines.join('\n'));
    })
  );

  router.get(
    '/audit',
    requireRole('admin', 'faculty'),
    asyncHandler(async (_req, res) => {
      const auditCol = await getMongoCollection('auditLogs');
      const docs = await auditCol.find({}).sort({ createdAt: -1 }).limit(60).toArray();
      res.json({ logs: docs.map(formatAuditLog) });
    })
  );

  // ---------------- GRIDFS MEDIA STREAMING ----------------
  router.get(
    '/media/:fileId',
    asyncHandler(async (req, res) => {
      const fileId = String(req.params.fileId || '').trim();
      if (!ObjectId.isValid(fileId)) {
        res.status(400).json({ error: 'Invalid media identifier' });
        return;
      }

      const fileDoc = await findGridFsFile(fileId);
      if (!fileDoc) {
        res.status(404).json({ error: 'Image not found' });
        return;
      }

      // Enforce parent tree visibility permissions
      const photosCol = await getMongoCollection('treeImages');
      const imgMeta = await photosCol.findOne(
        { gridFsFileId: new ObjectId(fileId) },
        { projection: { treeLegacyId: 1, uploadedByLegacyId: 1, mimeType: 1 } }
      );
      if (imgMeta) {
        const treesCol = await getMongoCollection('trees');
        const tree = await treesCol.findOne(
          { legacyId: Number(imgMeta.treeLegacyId) },
          { projection: { verificationStatus: 1, createdByLegacyId: 1 } }
        );
        if (tree && tree.verificationStatus !== 'Approved') {
          if (!req.user) {
            res.status(401).json({ error: 'Authentication required to view this photograph' });
            return;
          }
          const isOwner = tree.createdByLegacyId === req.user.id || imgMeta.uploadedByLegacyId === req.user.id;
          if (!canViewUnapproved(req) && !isOwner) {
            res.status(403).json({ error: 'You do not have permission to view this photograph' });
            return;
          }
        }
      }

      const contentType =
        (imgMeta?.mimeType as string | undefined) ||
        (fileDoc.metadata?.contentType as string | undefined) ||
        'application/octet-stream';
      res.setHeader('Content-Type', ALLOWED_IMAGE_MIMES.has(contentType) ? contentType : 'application/octet-stream');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, max-age=86400');

      const stream = await openGridFsDownloadStream(fileId);
      stream.on('error', () => {
        if (!res.headersSent) res.status(404).json({ error: 'Image stream unavailable' });
        else res.end();
      });
      stream.pipe(res);
    })
  );

  // ---------------- GEMINI VISION AI HEALTH ANALYSIS ----------------
  router.get(
    '/trees/:id/ai-assessments',
    asyncHandler(async (req, res) => {
      const treeId = Number(req.params.id);
      if (!Number.isFinite(treeId)) {
        res.status(400).json({ error: 'Invalid tree ID' });
        return;
      }
      const treesCol = await getMongoCollection('trees');
      const tree = await treesCol.findOne({ legacyId: treeId });
      if (!tree) {
        res.status(404).json({ error: 'Tree not found' });
        return;
      }
      const isOwner = req.user && tree.createdByLegacyId === req.user.id;
      if (tree.verificationStatus !== 'Approved' && !canViewUnapproved(req) && !isOwner) {
        res.status(403).json({ error: 'This tree entry is pending faculty verification' });
        return;
      }

      const [healthCol, photosCol] = await Promise.all([
        getMongoCollection('healthAssessments'),
        getMongoCollection('treeImages'),
      ]);
      const assessments = await healthCol
        .find({
          treeLegacyId: treeId,
          assessmentSource: 'gemini_vision',
          saved: true,
        })
        .sort({ assessedAt: -1, createdAt: -1 })
        .toArray();

      const keys = assessments.map((a) => String(a.assessmentKey));
      const allImages =
        keys.length > 0
          ? await photosCol
              .find({ treeLegacyId: treeId, assessmentKey: { $in: keys } })
              .sort({ legacyId: 1 })
              .toArray()
          : [];
      const imagesByKey = new Map<string, any[]>();
      for (const img of allImages) {
        const k = String(img.assessmentKey);
        if (!imagesByKey.has(k)) imagesByKey.set(k, []);
        imagesByKey.get(k)!.push(img);
      }

      res.json({
        assessments: assessments.map((a) => formatAIAssessment(a, imagesByKey.get(String(a.assessmentKey)) ?? [])),
      });
    })
  );

  // Standalone Gemini Vision preview for new trees being logged in "Add / Log Field Tree"
  // Does not create any database record or orphan GridFS blob.
  router.post(
    '/ai/analyze-tree-preview',
    requireRole('admin', 'faculty', 'student'),
    aiUpload.array('photos', MAX_AI_ASSESSMENT_IMAGES),
    asyncHandler(async (req, res) => {
      const files = (req.files as Express.Multer.File[]) || [];
      if (files.length === 0) {
        res.status(400).json({ error: 'Upload at least one clear tree photograph for AI health analysis.' });
        return;
      }

      let categoriesInput: string[] = [];
      if (typeof req.body?.categories === 'string' && req.body.categories.trim()) {
        try {
          const parsed = JSON.parse(req.body.categories);
          if (Array.isArray(parsed)) categoriesInput = parsed.map((c) => String(c || '').trim());
        } catch {
          res.status(400).json({ error: 'Invalid image category metadata' });
          return;
        }
      }

      const validatedImages: Array<{
        buffer: Buffer;
        mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
        originalName: string;
        size: number;
        category: string;
      }> = [];

      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        if (file.size === 0) {
          res.status(400).json({ error: `Image "${file.originalname}" is empty.` });
          return;
        }
        if (file.size > MAX_IMAGE_SIZE_BYTES) {
          res.status(413).json({ error: `Image "${file.originalname}" exceeds the 5 MB limit.` });
          return;
        }
        const detectedMime = detectImageMimeFromBytes(file.buffer);
        if (!detectedMime || !ALLOWED_IMAGE_MIMES.has(detectedMime)) {
          res.status(400).json({
            error: `File "${file.originalname}" is not a valid JPEG, PNG, or WebP image.`,
          });
          return;
        }
        const requestedCategory = categoriesInput[i] || 'additional';
        const safeCategory = VALID_IMAGE_CATEGORIES.has(requestedCategory) ? requestedCategory : 'additional';
        validatedImages.push({
          buffer: file.buffer,
          mimeType: detectedMime,
          originalName: path.basename(file.originalname || `photo_${i + 1}`).slice(0, 120),
          size: file.size,
          category: safeCategory,
        });
      }

      const cleanText = (v: unknown, maxLen: number) =>
        typeof v === 'string' ? v.trim().slice(0, maxLen) : '';
      const cleanNum = (v: unknown) => {
        const n = Number(v);
        return Number.isFinite(n) && n >= 0 ? n : 0;
      };

      const allowedStatuses = new Set(['Alive', 'Newly Planted', 'Dead', 'Felled', 'Missing']);
      const rawStatus = cleanText(req.body?.status, 30);

      const visionResult = await analyzeTreeImagesWithGemini(
        {
          treeCode: 'NEW-ENTRY',
          commonName: cleanText(req.body?.common_name, 120),
          scientificName: cleanText(req.body?.scientific_name, 120),
          zoneName: cleanText(req.body?.zone_name, 120) || null,
          currentGirthCm: cleanNum(req.body?.girth_cm),
          currentHeightM: cleanNum(req.body?.height_m),
          currentCanopyM: cleanNum(req.body?.canopy_spread_m),
          currentStatus: allowedStatuses.has(rawStatus) ? rawStatus : 'Alive',
        },
        validatedImages.map((img) => ({
          category: img.category,
          mimeType: img.mimeType,
          buffer: img.buffer,
          originalName: img.originalName,
        }))
      );

      const pr = visionResult.report;
      const prDend = pr.estimatedDendrometry;
      const prDendText = prDend
        ? [
            prDend.girthCm !== null ? `Girth: ${prDend.girthCm} cm` : null,
            prDend.diameterCm !== null ? `DBH: ${prDend.diameterCm} cm` : null,
            prDend.heightM !== null ? `Height: ${prDend.heightM} m` : null,
            prDend.canopySpreadM !== null ? `Canopy: ${prDend.canopySpreadM} m` : null,
          ].filter(Boolean).join(', ') || 'Not estimable from photo'
        : 'Not estimable';

      await logMongoAudit({
        userId: req.user!.id,
        userName: req.user!.name,
        action: 'AI_PREVIEW_ANALYSIS',
        entityType: 'tree',
        entityId: 'NEW-ENTRY',
        details: `Species: ${pr.plantIdentification?.detectedCommonName || 'Unknown'} (${pr.plantIdentification?.detectedScientificName || 'Unknown'}) | Health: ${pr.overallHealthScore ?? 'N/A'}/5 (${pr.healthCategory}) | AI Dendrometry (${prDend?.confidenceLevel || 'Low'} conf): ${prDendText} | Images: ${validatedImages.length}`,
      });

      res.json({
        report: visionResult.report,
        model: visionResult.model,
        analyzed_at: new Date().toISOString(),
        image_count: validatedImages.length,
      });
    })
  );

  router.post(
    '/trees/:id/ai-analyze',
    requireRole('admin', 'faculty', 'student'),
    aiUpload.array('photos', MAX_AI_ASSESSMENT_IMAGES),
    asyncHandler(async (req, res) => {
      const treeId = Number(req.params.id);
      if (!Number.isFinite(treeId)) {
        res.status(400).json({ error: 'Invalid tree ID' });
        return;
      }

      const files = (req.files as Express.Multer.File[]) || [];
      if (files.length === 0) {
        res.status(400).json({ error: 'Upload at least one clear tree photograph for AI health analysis.' });
        return;
      }

      const [treesCol, speciesCol, zonesCol, usersCol, photosCol, healthCol] = await Promise.all([
        getMongoCollection('trees'),
        getMongoCollection('species'),
        getMongoCollection('zones'),
        getMongoCollection('users'),
        getMongoCollection('treeImages'),
        getMongoCollection('healthAssessments'),
      ]);

      const tree = await treesCol.findOne({ legacyId: treeId });
      if (!tree) {
        res.status(404).json({ error: 'Tree not found' });
        return;
      }
      const isOwner = tree.createdByLegacyId === req.user!.id;
      if (tree.verificationStatus !== 'Approved' && !canViewUnapproved(req) && !isOwner) {
        res.status(403).json({ error: 'You do not have permission to analyze this pending tree record' });
        return;
      }

      // Parse per-file categories safely
      let categoriesInput: string[] = [];
      if (typeof req.body?.categories === 'string' && req.body.categories.trim()) {
        try {
          const parsed = JSON.parse(req.body.categories);
          if (Array.isArray(parsed)) categoriesInput = parsed.map((c) => String(c || '').trim());
        } catch {
          res.status(400).json({ error: 'Invalid image category metadata' });
          return;
        }
      }

      // Strict magic-byte validation on every uploaded image
      const validatedImages: Array<{
        buffer: Buffer;
        mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
        originalName: string;
        size: number;
        category: string;
      }> = [];

      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        if (file.size === 0) {
          res.status(400).json({ error: `Image "${file.originalname}" is empty.` });
          return;
        }
        if (file.size > MAX_IMAGE_SIZE_BYTES) {
          res.status(413).json({ error: `Image "${file.originalname}" exceeds the 5 MB limit.` });
          return;
        }
        const detectedMime = detectImageMimeFromBytes(file.buffer);
        if (!detectedMime || !ALLOWED_IMAGE_MIMES.has(detectedMime)) {
          res.status(400).json({
            error: `File "${file.originalname}" is not a valid JPEG, PNG, or WebP image.`,
          });
          return;
        }
        const requestedCategory = categoriesInput[i] || 'additional';
        const safeCategory = VALID_IMAGE_CATEGORIES.has(requestedCategory) ? requestedCategory : 'additional';
        validatedImages.push({
          buffer: file.buffer,
          mimeType: detectedMime,
          originalName: path.basename(file.originalname || `photo_${i + 1}`).slice(0, 120),
          size: file.size,
          category: safeCategory,
        });
      }

      const [spDoc, zDoc, userDoc] = await Promise.all([
        speciesCol.findOne({ legacyId: Number(tree.speciesLegacyId) }),
        typeof tree.zoneLegacyId === 'number' ? zonesCol.findOne({ legacyId: tree.zoneLegacyId }) : null,
        usersCol.findOne({ legacyId: req.user!.id }, { projection: { _id: 1 } }),
      ]);

      // Run Gemini Vision analysis across ALL images together first (so failed AI calls never leave orphan GridFS blobs)
      const visionResult = await analyzeTreeImagesWithGemini(
        {
          treeCode: String(tree.treeCode),
          commonName: spDoc?.commonName ? String(spDoc.commonName) : 'Unknown Species',
          scientificName: spDoc?.scientificName ? String(spDoc.scientificName) : '',
          zoneName: zDoc?.name ? String(zDoc.name) : null,
          currentGirthCm: Number(tree.currentGirthCm ?? 0),
          currentHeightM: Number(tree.currentHeightM ?? 0),
          currentCanopyM: Number(tree.currentCanopyM ?? 0),
          currentStatus: String(tree.status ?? 'Alive'),
        },
        validatedImages.map((img) => ({
          category: img.category,
          mimeType: img.mimeType,
          buffer: img.buffer,
          originalName: img.originalName,
        }))
      );

      // Persist all images to MongoDB GridFS
      const assessmentKey = `ai:${crypto.randomUUID()}`;
      const now = new Date();
      const uploadedGridFsIds: ObjectId[] = [];
      const savedImageDocs: any[] = [];

      try {
        for (let i = 0; i < validatedImages.length; i++) {
          const img = validatedImages[i];
          const ext = img.mimeType === 'image/png' ? '.png' : img.mimeType === 'image/webp' ? '.webp' : '.jpg';
          const safeFilename = `ai_${tree.treeCode}_${Date.now()}_${i + 1}${ext}`;
          const gridFsFileId = await uploadImageToGridFS({
            buffer: img.buffer,
            filename: safeFilename,
            contentType: img.mimeType,
            metadata: {
              treeLegacyId: treeId,
              treeCode: String(tree.treeCode),
              assessmentKey,
              category: img.category,
              originalName: img.originalName,
              uploadedByLegacyId: req.user!.id,
            },
          });
          uploadedGridFsIds.push(gridFsFileId);

          const { doc: photoDoc } = await insertWithAutoLegacyId('treeImages', (legacyId) => ({
            legacyId,
            treeLegacyId: treeId,
            treeObjectId: tree._id,
            surveyLegacyId: null,
            surveyObjectId: null,
            assessmentKey,
            category: img.category,
            storageType: 'gridfs',
            gridFsFileId,
            filePath: `/api/media/${gridFsFileId.toHexString()}`,
            originalName: img.originalName,
            mimeType: img.mimeType,
            fileSize: img.size,
            uploadedByLegacyId: req.user!.id,
            uploadedByObjectId: (userDoc?._id as ObjectId) ?? null,
            createdAt: now,
            createdAtRaw: now.toISOString(),
          }));
          savedImageDocs.push(photoDoc);
        }

        const report = visionResult.report;
        const previousScore =
          typeof tree.currentHealthScore === 'number' ? Number(tree.currentHealthScore) : null;
        const nextScore = report.overallHealthScore;

        const assessmentDoc = {
          assessmentKey,
          assessmentSource: 'gemini_vision',
          sourceSurveyLegacyId: null,
          sourceSurveyObjectId: null,
          treeLegacyId: treeId,
          treeObjectId: tree._id,
          treeCode: String(tree.treeCode),
          speciesCommonName: spDoc?.commonName ? String(spDoc.commonName) : '',
          speciesScientificName: spDoc?.scientificName ? String(spDoc.scientificName) : '',
          assessedByLegacyId: req.user!.id,
          assessedByObjectId: (userDoc?._id as ObjectId) ?? null,
          assessedByName: req.user!.name,
          assessedAt: now,
          assessedAtRaw: now.toISOString(),
          saved: false,
          savedAt: null,
          notes: null,
          aiModel: visionResult.model,
          imageCount: savedImageDocs.length,
          previousHealthScore: previousScore,
          healthScore: nextScore,
          healthCategory: report.healthCategory,
          healthDelta: nextScore !== null && previousScore !== null ? nextScore - previousScore : null,
          assessmentOutcome: report.assessmentOutcome,
          confidenceLevel: report.confidenceLevel,
          aiReport: report,
          status: report.overallHealthScore === 0 ? 'Dead' : String(tree.status || 'Alive'),
          conditionNotes: report.summary,
          linkedSurveyLegacyId: null,
          verificationStatus: 'Pending',
          createdAt: now,
          createdAtRaw: now.toISOString(),
        };

        await healthCol.insertOne(assessmentDoc);

        const rDend = report.estimatedDendrometry;
        const rDendText = rDend
          ? [
              rDend.girthCm !== null ? `Girth: ${rDend.girthCm} cm` : null,
              rDend.diameterCm !== null ? `DBH: ${rDend.diameterCm} cm` : null,
              rDend.heightM !== null ? `Height: ${rDend.heightM} m` : null,
              rDend.canopySpreadM !== null ? `Canopy: ${rDend.canopySpreadM} m` : null,
            ].filter(Boolean).join(', ') || 'Not estimable'
          : 'Not estimable';

        await logMongoAudit({
          userId: req.user!.id,
          userName: req.user!.name,
          action: 'RUN_AI_HEALTH_ANALYSIS',
          entityType: 'tree',
          entityId: tree.treeCode,
          details: `Key: ${assessmentKey} | Species: ${report.plantIdentification?.detectedCommonName || 'Unknown'} (${report.plantIdentification?.detectedScientificName || 'Unknown'}) | Outcome: ${report.assessmentOutcome} | Score: ${nextScore ?? 'N/A'}/5 (${report.healthCategory}) | AI Dendrometry (${rDend?.confidenceLevel || 'Low'} conf): ${rDendText} | Images: ${savedImageDocs.length}`,
        });

        res.status(201).json({
          assessment: formatAIAssessment(assessmentDoc, savedImageDocs),
        });
      } catch (err) {
        // Roll back GridFS uploads & image docs if DB persistence fails
        await Promise.all(uploadedGridFsIds.map((id) => deleteGridFsFile(id).catch(() => {})));
        await photosCol.deleteMany({ assessmentKey }).catch(() => {});
        throw err;
      }
    })
  );

  router.post(
    '/trees/:id/ai-assessments/:assessmentKey/save',
    requireRole('admin', 'faculty', 'student'),
    asyncHandler(async (req, res) => {
      const treeId = Number(req.params.id);
      const assessmentKey = String(req.params.assessmentKey || '').trim();
      if (!Number.isFinite(treeId) || !/^ai:[a-f0-9-]+$/i.test(assessmentKey)) {
        res.status(400).json({ error: 'Invalid tree ID or assessment identifier' });
        return;
      }

      const [treesCol, healthCol, photosCol, usersCol, surveysCol] = await Promise.all([
        getMongoCollection('trees'),
        getMongoCollection('healthAssessments'),
        getMongoCollection('treeImages'),
        getMongoCollection('users'),
        getMongoCollection('surveys'),
      ]);

      const assessment = await healthCol.findOne({ assessmentKey, assessmentSource: 'gemini_vision' });
      if (!assessment) {
        res.status(404).json({ error: 'AI health assessment not found' });
        return;
      }
      // Strictly prevent associating an assessment with a different tree
      if (Number(assessment.treeLegacyId) !== treeId) {
        res.status(403).json({ error: 'Assessment does not belong to this tree record' });
        return;
      }

      const tree = await treesCol.findOne({ legacyId: treeId });
      if (!tree) {
        res.status(404).json({ error: 'Tree not found' });
        return;
      }
      const isAssessor = assessment.assessedByLegacyId === req.user!.id;
      if (!canViewUnapproved(req) && !isAssessor) {
        res.status(403).json({ error: 'You do not have permission to save this assessment' });
        return;
      }

      const notes = req.body?.notes ? String(req.body.notes).trim().slice(0, 1000) : null;
      const createSurvey = Boolean(req.body?.create_survey);
      const now = new Date();
      let linkedSurveyLegacyId: number | null = assessment.linkedSurveyLegacyId ?? null;

      if (createSurvey && !linkedSurveyLegacyId && typeof assessment.healthScore === 'number') {
        const userDoc = await usersCol.findOne({ legacyId: req.user!.id }, { projection: { _id: 1 } });
        const verificationStatus = req.user!.role === 'student' ? 'Pending' : 'Approved';
        const nextStatus =
          assessment.healthScore === 0 && !DEAD_STATUSES.has(String(tree.status))
            ? 'Dead'
            : String(tree.status || 'Alive');

        const { doc: svDoc, legacyId: surveyId } = await insertWithAutoLegacyId('surveys', (legacyId) => ({
          legacyId,
          treeLegacyId: treeId,
          treeObjectId: tree._id,
          surveyorLegacyId: req.user!.id,
          surveyorObjectId: (userDoc?._id as ObjectId) ?? null,
          surveyorName: req.user!.name,
          surveyDate: assessment.assessedAt ?? now,
          surveyDateRaw: assessment.assessedAtRaw ?? now.toISOString(),
          previousGirthCm: Number(tree.currentGirthCm),
          girthCm: Number(tree.currentGirthCm),
          diameterCm: Number(tree.currentDiameterCm),
          heightM: Number(tree.currentHeightM),
          canopySpreadM: Number(tree.currentCanopyM),
          previousHealthScore: Number(tree.currentHealthScore),
          healthScore: Number(assessment.healthScore),
          status: nextStatus,
          conditionNotes: notes
            ? `[AI Visual Screening] ${notes}`
            : `[AI Visual Screening] ${String(assessment.aiReport?.summary || '')}`.slice(0, 1000),
          gpsAccuracyM: tree.gpsAccuracyM ?? null,
          latitude: Number(tree.latitude),
          longitude: Number(tree.longitude),
          location: { type: 'Point', coordinates: [Number(tree.longitude), Number(tree.latitude)] },
          verificationStatus,
          reviewedByLegacyId: verificationStatus === 'Approved' ? req.user!.id : null,
          reviewedByObjectId: verificationStatus === 'Approved' ? ((userDoc?._id as ObjectId) ?? null) : null,
          reviewComment: null,
          offlineClientId: null,
          createdAt: now,
          updatedAt: now,
          createdAtRaw: now.toISOString(),
          updatedAtRaw: now.toISOString(),
        }));
        linkedSurveyLegacyId = surveyId;

        await photosCol.updateMany(
          { treeLegacyId: treeId, assessmentKey },
          { $set: { surveyLegacyId: surveyId, surveyObjectId: svDoc._id } }
        );

        if (verificationStatus === 'Approved') {
          await treesCol.updateOne(
            { legacyId: treeId },
            {
              $set: {
                currentHealthScore: Number(assessment.healthScore),
                status: nextStatus,
                lastSurveyDate: assessment.assessedAt ?? now,
                lastSurveyDateRaw: assessment.assessedAtRaw ?? now.toISOString(),
                updatedAt: now,
                updatedAtRaw: now.toISOString(),
              },
            }
          );
        }
      }

      await healthCol.updateOne(
        { assessmentKey, treeLegacyId: treeId },
        {
          $set: {
            saved: true,
            savedAt: now,
            notes,
            linkedSurveyLegacyId,
          },
        }
      );

      const updated = await healthCol.findOne({ assessmentKey, treeLegacyId: treeId });
      const images = await photosCol
        .find({ treeLegacyId: treeId, assessmentKey })
        .sort({ legacyId: 1 })
        .toArray();

      await logMongoAudit({
        userId: req.user!.id,
        userName: req.user!.name,
        action: 'SAVE_AI_ASSESSMENT',
        entityType: 'tree',
        entityId: tree.treeCode,
        details: `Key: ${assessmentKey}, Score: ${updated?.healthScore ?? 'Inconclusive'}, Linked survey: ${linkedSurveyLegacyId ?? 'none'}`,
      });
      broadcastEvent({
        type: 'tree:updated',
        treeId,
        treeCode: String(tree.treeCode),
        actorName: req.user!.name,
        summary: `Saved AI health assessment for ${tree.treeCode}`,
      });

      res.json({
        assessment: formatAIAssessment(updated, images),
      });
    })
  );

  router.delete(
    '/trees/:id/ai-assessments/:assessmentKey',
    requireRole('admin', 'faculty', 'student'),
    asyncHandler(async (req, res) => {
      const treeId = Number(req.params.id);
      const assessmentKey = String(req.params.assessmentKey || '').trim();
      if (!Number.isFinite(treeId) || !/^ai:[a-f0-9-]+$/i.test(assessmentKey)) {
        res.status(400).json({ error: 'Invalid tree ID or assessment identifier' });
        return;
      }
      const [healthCol, photosCol] = await Promise.all([
        getMongoCollection('healthAssessments'),
        getMongoCollection('treeImages'),
      ]);
      const assessment = await healthCol.findOne({ assessmentKey, assessmentSource: 'gemini_vision' });
      if (!assessment || Number(assessment.treeLegacyId) !== treeId) {
        res.status(404).json({ error: 'AI health assessment not found' });
        return;
      }
      const canDelete =
        req.user!.role === 'admin' ||
        (!assessment.saved && assessment.assessedByLegacyId === req.user!.id);
      if (!canDelete) {
        res.status(403).json({ error: 'Only administrators can delete saved health assessments' });
        return;
      }
      const images = await photosCol
        .find({ treeLegacyId: treeId, assessmentKey }, { projection: { gridFsFileId: 1 } })
        .toArray();
      await Promise.all([
        healthCol.deleteOne({ assessmentKey, treeLegacyId: treeId }),
        photosCol.deleteMany({ treeLegacyId: treeId, assessmentKey }),
      ]);
      for (const im of images) {
        if (im.gridFsFileId) {
          await deleteGridFsFile(im.gridFsFileId).catch(() => {});
        }
      }
      res.json({ deleted: true });
    })
  );

  return router;
}
