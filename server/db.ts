import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const DATA_DIR = path.resolve(process.cwd(), 'data');
export const UPLOADS_DIR = path.resolve(process.cwd(), 'uploads');
export const GEOJSON_DIR = path.resolve(process.cwd(), 'public', 'geojson');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });
if (!fs.existsSync(GEOJSON_DIR)) fs.mkdirSync(GEOJSON_DIR, { recursive: true });

const dbPath = path.join(DATA_DIR, 'bmsit_trees.db');
export const db = new Database(dbPath);

db.pragma('foreign_keys = ON');
db.pragma('journal_mode = WAL');

export function initDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin','faculty','student','public')),
      department TEXT,
      usn_or_id TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS species (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      common_name TEXT NOT NULL,
      scientific_name TEXT NOT NULL UNIQUE,
      family TEXT,
      native_status TEXT NOT NULL DEFAULT 'Native',
      avg_canopy_m REAL,
      description TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS zones (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT,
      color TEXT NOT NULL DEFAULT '#166534',
      boundary_geojson TEXT,
      assigned_surveyor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS trees (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tree_code TEXT NOT NULL UNIQUE,
      physical_tag_no TEXT,
      species_id INTEGER NOT NULL REFERENCES species(id),
      zone_id INTEGER REFERENCES zones(id) ON DELETE SET NULL,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      gps_accuracy_m REAL,
      planted_date TEXT,
      is_newly_planted INTEGER NOT NULL DEFAULT 0,
      current_girth_cm REAL NOT NULL,
      current_diameter_cm REAL NOT NULL,
      current_height_m REAL NOT NULL,
      current_canopy_m REAL NOT NULL DEFAULT 0,
      current_health_score INTEGER NOT NULL CHECK(current_health_score BETWEEN 0 AND 5),
      status TEXT NOT NULL CHECK(status IN ('Alive','Dead','Felled','Missing','Newly Planted')),
      verification_status TEXT NOT NULL DEFAULT 'Pending' CHECK(verification_status IN ('Pending','Approved','Rejected')),
      verified_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      verified_at TEXT,
      review_comment TEXT,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      last_survey_date TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS surveys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tree_id INTEGER NOT NULL REFERENCES trees(id) ON DELETE CASCADE,
      surveyor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      surveyor_name TEXT NOT NULL,
      survey_date TEXT NOT NULL,
      previous_girth_cm REAL,
      girth_cm REAL NOT NULL,
      diameter_cm REAL NOT NULL,
      height_m REAL NOT NULL,
      canopy_spread_m REAL NOT NULL,
      previous_health_score INTEGER,
      health_score INTEGER NOT NULL CHECK(health_score BETWEEN 0 AND 5),
      status TEXT NOT NULL CHECK(status IN ('Alive','Dead','Felled','Missing','Newly Planted')),
      condition_notes TEXT,
      gps_accuracy_m REAL,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      verification_status TEXT NOT NULL DEFAULT 'Pending' CHECK(verification_status IN ('Pending','Approved','Rejected')),
      reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      review_comment TEXT,
      offline_client_id TEXT UNIQUE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS photos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tree_id INTEGER NOT NULL REFERENCES trees(id) ON DELETE CASCADE,
      survey_id INTEGER REFERENCES surveys(id) ON DELETE CASCADE,
      file_path TEXT NOT NULL,
      original_name TEXT,
      mime_type TEXT,
      file_size INTEGER,
      uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      user_name TEXT,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      details TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_trees_zone ON trees(zone_id);
    CREATE INDEX IF NOT EXISTS idx_trees_species ON trees(species_id);
    CREATE INDEX IF NOT EXISTS idx_trees_verification ON trees(verification_status);
    CREATE INDEX IF NOT EXISTS idx_trees_health ON trees(current_health_score);
    CREATE INDEX IF NOT EXISTS idx_trees_status ON trees(status);
    CREATE INDEX IF NOT EXISTS idx_trees_coords ON trees(latitude, longitude);
    CREATE INDEX IF NOT EXISTS idx_surveys_tree ON surveys(tree_id);
    CREATE INDEX IF NOT EXISTS idx_surveys_date ON surveys(survey_date);
    CREATE INDEX IF NOT EXISTS idx_photos_tree ON photos(tree_id);
    CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_log(entity_type, entity_id);
  `);

  const treeCols = db.prepare(`PRAGMA table_info(trees)`).all() as { name: string }[];
  if (!treeCols.some((c) => c.name === 'physical_tag_no')) {
    db.exec(`ALTER TABLE trees ADD COLUMN physical_tag_no TEXT;`);
  }

  seedReferenceCatalogs();
}

function seedReferenceCatalogs() {
  const speciesCount = db.prepare('SELECT COUNT(*) as c FROM species').get() as { c: number };
  if (speciesCount.c === 0) {
    const insertSpecies = db.prepare(`
      INSERT INTO species (common_name, scientific_name, family, native_status, avg_canopy_m, description)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const nativeSpecies = [
      ['Neem', 'Azadirachta indica', 'Meliaceae', 'Native', 8.5, 'Hardy evergreen medicinal tree common across Bengaluru campuses.'],
      ['Honge (Pongam)', 'Pongamia pinnata', 'Fabaceae', 'Native', 7.5, 'Native shade tree valued for nitrogen fixation and dense green canopy.'],
      ['Rain Tree', 'Samanea saman', 'Fabaceae', 'Naturalized', 16.0, 'Wide-spreading umbrella canopy tree providing major campus shade.'],
      ['Gulmohar', 'Delonix regia', 'Fabaceae', 'Naturalized', 11.0, 'Ornamental deciduous tree with bright scarlet seasonal blooms.'],
      ['Peepal', 'Ficus religiosa', 'Moraceae', 'Native', 14.0, 'Sacred native fig species supporting high avian biodiversity.'],
      ['Banyan', 'Ficus benghalensis', 'Moraceae', 'Native', 18.0, 'Large evergreen fig tree with aerial prop roots.'],
      ['Mango', 'Mangifera indica', 'Anacardiaceae', 'Native', 10.0, 'Evergreen fruit and shade tree native to the Indian subcontinent.'],
      ['Jackfruit', 'Artocarpus heterophyllus', 'Moraceae', 'Native', 9.0, 'Broad-leaved evergreen fruit tree well suited to Bengaluru climate.'],
      ['Teak', 'Tectona grandis', 'Lamiaceae', 'Native', 8.0, 'Tall deciduous timber species with broad rough leaves.'],
      ['Copper Pod', 'Peltophorum pterocarpum', 'Fabaceae', 'Naturalized', 10.5, 'Avenue shade tree with yellow blossoms and rust-colored pods.'],
      ['Ashoka', 'Polyalthia longifolia', 'Annonaceae', 'Native', 3.5, 'Tall columnar ornamental tree planted along campus boundaries and avenues.'],
      ['African Tulip', 'Spathodea campanulata', 'Bignoniaceae', 'Exotic', 9.5, 'Ornamental avenue tree with bright orange-red cup blooms.'],
      ['Mahogany', 'Swietenia mahagoni', 'Meliaceae', 'Exotic', 11.0, 'Dense evergreen timber and avenue shade tree.'],
      ['Coconut Palm', 'Cocos nucifera', 'Arecaceae', 'Native', 5.5, 'Tall pinnate palm common around garden edges and hostels.'],
      ['Tamarind', 'Tamarindus indica', 'Fabaceae', 'Naturalized', 12.0, 'Long-lived semi-evergreen tree with dense feathery foliage.'],
      ['Silver Oak', 'Grevillea robusta', 'Proteaceae', 'Exotic', 7.0, 'Fast-growing tall tree widely planted across Bengaluru institutional campuses.']
    ];
    const tx = db.transaction(() => {
      for (const s of nativeSpecies) insertSpecies.run(...s);
    });
    tx();
  }

  // Note: Zones are initialized from verified campus boundary quadrants if empty,
  // and admins can edit/replace their GeoJSON polygons in Zone Management.
  const zoneCount = db.prepare('SELECT COUNT(*) as c FROM zones').get() as { c: number };
  if (zoneCount.c === 0) {
    const insertZone = db.prepare(`
      INSERT INTO zones (code, name, description, color, boundary_geojson)
      VALUES (?, ?, ?, ?, ?)
    `);
    // Subdivisions derived strictly within the verified OSM BMSIT campus polygon (13.1321–13.1356, 77.5660–77.5700)
    const defaultZones = [
      [
        'Z-NORTH',
        'North Campus & Main Entrance',
        'Northern campus frontage along Doddaballapur Road and main approach.',
        '#15803D',
        JSON.stringify({
          type: 'Polygon',
          coordinates: [[[77.56598, 13.13459], [77.56622, 13.13534], [77.56697, 13.13557], [77.56897, 13.13468], [77.56918, 13.13473], [77.56875, 13.13405], [77.56675, 13.13404], [77.56598, 13.13459]]]
        })
      ],
      [
        'Z-CENTRAL',
        'Central Academic & Park Quad',
        'Core academic courtyard and verified OSM central park area.',
        '#047857',
        JSON.stringify({
          type: 'Polygon',
          coordinates: [[[77.56675, 13.13404], [77.56875, 13.13405], [77.56918, 13.13473], [77.56972, 13.13345], [77.56880, 13.13287], [77.56676, 13.13297], [77.56675, 13.13404]]]
        })
      ],
      [
        'Z-SOUTH',
        'South Grounds & Perimeter',
        'Southern campus grounds, sports perimeter, and green buffer.',
        '#0F766E',
        JSON.stringify({
          type: 'Polygon',
          coordinates: [[[77.56676, 13.13297], [77.56880, 13.13287], [77.56865, 13.13214], [77.56712, 13.13281], [77.56676, 13.13297]]]
        })
      ],
      [
        'Z-EAST',
        'East Campus Wing',
        'Eastern campus section toward Avalahalli side.',
        '#166534',
        JSON.stringify({
          type: 'Polygon',
          coordinates: [[[77.56880, 13.13287], [77.57007, 13.13259], [77.56972, 13.13345], [77.56880, 13.13287]]]
        })
      ]
    ];
    const tx = db.transaction(() => {
      for (const z of defaultZones) insertZone.run(...z);
    });
    tx();
  }
}

export function logAudit(params: {
  userId?: number | null;
  userName?: string | null;
  action: string;
  entityType: string;
  entityId?: string | number | null;
  details?: string | null;
}) {
  db.prepare(
    `INSERT INTO audit_log (user_id, user_name, action, entity_type, entity_id, details) VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    params.userId ?? null,
    params.userName ?? 'System',
    params.action,
    params.entityType,
    params.entityId !== undefined && params.entityId !== null ? String(params.entityId) : null,
    params.details ?? null
  );
}
