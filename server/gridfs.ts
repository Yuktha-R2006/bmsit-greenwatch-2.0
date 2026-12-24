import { GridFSBucket, ObjectId, type GridFSFile } from 'mongodb';
import { Readable } from 'stream';
import { getMongoDb } from './mongodb.ts';

export const GRIDFS_BUCKET_NAME = 'treeMedia';

export const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
export const MAX_IMAGE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB per image
export const MAX_AI_ASSESSMENT_IMAGES = 8;

export const IMAGE_CATEGORY_LABELS: Record<string, string> = {
  full_tree: 'Full tree view',
  leaves: 'Leaves',
  branches_crown: 'Branches and crown',
  trunk_bark: 'Trunk and bark',
  base_roots: 'Base and roots',
  additional: 'Additional photographs',
};

export const VALID_IMAGE_CATEGORIES = new Set(Object.keys(IMAGE_CATEGORY_LABELS));

export function detectImageMimeFromBytes(buffer: Buffer): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (!buffer || buffer.length < 12) return null;
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }
  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

export async function getTreeMediaBucket(): Promise<GridFSBucket> {
  const db = await getMongoDb();
  return new GridFSBucket(db, { bucketName: GRIDFS_BUCKET_NAME });
}

export async function uploadImageToGridFS(params: {
  buffer: Buffer;
  filename: string;
  contentType: string;
  metadata: Record<string, unknown>;
}): Promise<ObjectId> {
  const bucket = await getTreeMediaBucket();
  return new Promise<ObjectId>((resolve, reject) => {
    const uploadStream = bucket.openUploadStream(params.filename, {
      metadata: {
        ...params.metadata,
        contentType: params.contentType,
      },
    });
    uploadStream.on('error', reject);
    uploadStream.on('finish', () => {
      resolve(uploadStream.id as ObjectId);
    });
    Readable.from(params.buffer).pipe(uploadStream);
  });
}

export async function findGridFsFile(fileId: string): Promise<GridFSFile | null> {
  if (!ObjectId.isValid(fileId)) return null;
  const bucket = await getTreeMediaBucket();
  const oid = new ObjectId(fileId);
  const files = await bucket.find({ _id: oid }).limit(1).toArray();
  return files[0] ?? null;
}

export async function openGridFsDownloadStream(fileId: string) {
  if (!ObjectId.isValid(fileId)) {
    throw new Error('Invalid media file identifier');
  }
  const bucket = await getTreeMediaBucket();
  return bucket.openDownloadStream(new ObjectId(fileId));
}

export async function deleteGridFsFile(fileId: ObjectId | string | null | undefined): Promise<void> {
  if (!fileId) return;
  const oid = typeof fileId === 'string' ? (ObjectId.isValid(fileId) ? new ObjectId(fileId) : null) : fileId;
  if (!oid) return;
  const bucket = await getTreeMediaBucket();
  try {
    await bucket.delete(oid);
  } catch (err: any) {
    // Ignore "FileNotFound" so cleanup remains idempotent
    if (!/file not found/i.test(String(err?.message || ''))) {
      throw err;
    }
  }
}
