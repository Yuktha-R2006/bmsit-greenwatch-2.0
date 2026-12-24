const MAX_DIMENSION = 1600;
const TARGET_MAX_BYTES = 1.2 * 1024 * 1024; // Compress photos larger than 1.2 MB for fast mobile uploads
const HARD_MAX_BYTES = 5 * 1024 * 1024;
const ACCEPTED_OUTPUT_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

async function decodeImageSource(file: File): Promise<{
  width: number;
  height: number;
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
  cleanup: () => void;
}> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return {
        width: bitmap.width,
        height: bitmap.height,
        draw: (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h),
        cleanup: () => bitmap.close(),
      };
    } catch {
      // Fall back to HTMLImageElement
    }
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode image file'));
      el.src = objectUrl;
    });
    return {
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
      cleanup: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

/**
 * Optimizes large smartphone camera photos client-side before upload so they
 * stay well under the 5 MB server limit and analyze quickly with Gemini Vision.
 */
export async function optimizeTreeImageForUpload(file: File): Promise<File> {
  if (!file || file.size === 0) {
    throw new Error('Selected image file is empty.');
  }

  const isKnownSafeType = ACCEPTED_OUTPUT_TYPES.has(file.type);
  const looksLikeImage = file.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif)$/i.test(file.name);

  if (!looksLikeImage) {
    throw new Error(`"${file.name}" is not a supported image file (use JPEG, PNG, or WebP).`);
  }

  // Fast path for already compact JPEG/PNG/WebP images
  if (isKnownSafeType && file.size <= TARGET_MAX_BYTES) {
    return file;
  }

  const source = await decodeImageSource(file);
  try {
    const maxSide = Math.max(source.width, source.height);
    if (isKnownSafeType && file.size <= HARD_MAX_BYTES && maxSide <= MAX_DIMENSION) {
      return file;
    }

    const scale = maxSide > MAX_DIMENSION ? MAX_DIMENSION / maxSide : 1;
    const targetW = Math.max(1, Math.round(source.width * scale));
    const targetH = Math.max(1, Math.round(source.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      if (isKnownSafeType && file.size <= HARD_MAX_BYTES) return file;
      throw new Error('Browser canvas is unavailable to optimize this large photo.');
    }

    // White background so transparent PNGs convert cleanly to JPEG
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetW, targetH);
    source.draw(ctx, targetW, targetH);

    // Progressively lower quality only if needed to stay under 5 MB
    const qualities = [0.85, 0.72, 0.6];
    let outBlob: Blob | null = null;
    for (const q of qualities) {
      outBlob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), 'image/jpeg', q)
      );
      if (outBlob && outBlob.size <= HARD_MAX_BYTES) break;
    }

    if (!outBlob || outBlob.size === 0) {
      throw new Error(`Could not compress "${file.name}". Please pick a smaller image.`);
    }
    if (outBlob.size > HARD_MAX_BYTES) {
      throw new Error(`"${file.name}" is still over 5 MB after compression. Try a closer crop.`);
    }

    const baseName = file.name.replace(/\.[^.]+$/, '') || 'tree_photo';
    return new File([outBlob], `${baseName}.jpg`, {
      type: 'image/jpeg',
      lastModified: Date.now(),
    });
  } finally {
    source.cleanup();
  }
}
