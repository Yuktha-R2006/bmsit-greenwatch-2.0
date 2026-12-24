import fs from 'fs';
import path from 'path';

export const UPLOADS_DIR = path.resolve(process.cwd(), 'uploads');
export const GEOJSON_DIR = path.resolve(process.cwd(), 'public', 'geojson');

if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });
if (!fs.existsSync(GEOJSON_DIR)) fs.mkdirSync(GEOJSON_DIR, { recursive: true });
