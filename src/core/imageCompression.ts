/**
 * Adaptive Customer Location Photo Compression Utility
 *
 * - Validates file type (with extension fallback for mobile/WebView pickers
 *   that return an empty `file.type`) and guards against oversized/corrupt files
 * - Reads owned image bytes reliably (FileReader fallback if object URL fails)
 *   so temporary gallery URIs are never kept after the picker closes
 * - Decodes with an explicit timeout to prevent hangs on broken files
 * - Resizes oversized smartphone photos to max 1024px edge
 * - Strips EXIF metadata automatically via canvas re-encoding
 * - Guarantees JPEG stays strictly under Firestore locationPhotos limits
 *   (target <= 95 KB; hard ceiling <= 240 KB / dataUrl <= 350,000 chars)
 * - Generates a crisp 160px thumbnail (hard ceiling dataUrl <= 38,000 chars)
 */

import type { CustomerLocationPhoto } from './types';
import {
  LOCATION_PHOTO_MAX_COMPRESSED_BYTES,
  LOCATION_PHOTO_MAX_DATA_URL_LEN,
  LOCATION_PHOTO_MAX_THUMB_URL_LEN,
} from './photoStorage';
import { generateId } from './validation';

const MAX_FULL_EDGE = 1024;
const TARGET_FULL_BYTES = 95 * 1024;
const HARD_MAX_BYTES = LOCATION_PHOTO_MAX_COMPRESSED_BYTES - 20_000; // 240 KB headroom
const HARD_MAX_DATA_URL_LEN = LOCATION_PHOTO_MAX_DATA_URL_LEN - 10_000; // 350k headroom
const HARD_MAX_THUMB_URL_LEN = LOCATION_PHOTO_MAX_THUMB_URL_LEN - 2_000; // 38k headroom
const MAX_THUMB_EDGE = 160;
export const MAX_SOURCE_FILE_BYTES = 20 * 1024 * 1024; // 20 MB guard
const IMAGE_DECODE_TIMEOUT_MS = 12_000;

const ALLOWED_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'heic', 'heif', 'avif']);

export interface CompressionResult {
  photo: Omit<CustomerLocationPhoto, 'customerId' | 'businessId' | 'uploadedBy'> & {
    dataUrl: string;
  };
  savedPercent: number;
}

export function isSupportedImageFile(file: File): boolean {
  const mime = (file.type || '').toLowerCase();
  if (mime.startsWith('image/')) return true;
  if (!mime) {
    const ext = (file.name || '').split('.').pop()?.toLowerCase() || '';
    return ALLOWED_EXTENSIONS.has(ext);
  }
  return false;
}

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string' && reader.result.length > 0) {
        resolve(reader.result);
      } else {
        reject(new Error('Could not read the selected image bytes from your device.'));
      }
    };
    reader.onerror = () => {
      reject(new Error('Unable to access the selected photo file. Please re-select it from your gallery.'));
    };
    reader.readAsDataURL(file);
  });
}

export function estimateDataUrlBytes(dataUrl: string): number {
  const base64Part = dataUrl.split(',')[1] || '';
  return Math.round((base64Part.length * 3) / 4);
}

function loadImageFromSrc(src: string, isObjectUrl: boolean): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      if (isObjectUrl) {
        try {
          URL.revokeObjectURL(src);
        } catch {
          // Ignore revoke failure
        }
      }
      fn();
    };
    const timer = window.setTimeout(() => {
      img.src = '';
      finish(() => reject(new Error('Decoding the selected photo timed out. Try a smaller or standard JPEG/PNG photo.')));
    }, IMAGE_DECODE_TIMEOUT_MS);

    img.onload = () => {
      if ((img.naturalWidth || img.width) <= 0 || (img.naturalHeight || img.height) <= 0) {
        finish(() => reject(new Error('The selected image appears empty or corrupted.')));
        return;
      }
      finish(() => resolve(img));
    };
    img.onerror = () => {
      finish(() => reject(new Error('Unable to decode the selected image file.')));
    };
    img.src = src;
  });
}

async function loadImageFromFile(file: File, preloadedDataUrl?: string): Promise<HTMLImageElement> {
  const ext = (file.name || '').split('.').pop()?.toLowerCase() || '';
  const mime = (file.type || '').toLowerCase();
  const isHeic = mime.includes('heic') || mime.includes('heif') || ext === 'heic' || ext === 'heif';

  // Prefer owned dataUrl if already read for immediate preview; otherwise try objectUrl then FileReader fallback.
  if (preloadedDataUrl) {
    try {
      return await loadImageFromSrc(preloadedDataUrl, false);
    } catch (err) {
      if (isHeic) {
        throw new Error('HEIC/HEIF photos are not supported by this browser. Please select a JPEG, PNG, or WebP photo (or take a photo with the camera).');
      }
      throw err;
    }
  }

  try {
    const objectUrl = URL.createObjectURL(file);
    return await loadImageFromSrc(objectUrl, true);
  } catch {
    try {
      const dataUrl = await readFileAsDataUrl(file);
      return await loadImageFromSrc(dataUrl, false);
    } catch {
      if (isHeic) {
        throw new Error('HEIC/HEIF photos are not supported by this browser. Please select a JPEG, PNG, or WebP photo (or take a photo with the camera).');
      }
      throw new Error('Unable to decode the selected image file. It may be corrupted or in an unsupported format.');
    }
  }
}

function renderResizedJpeg(
  img: HTMLImageElement,
  maxEdge: number,
  quality: number
): { dataUrl: string; width: number; height: number } {
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  const scale = Math.min(1, maxEdge / Math.max(srcW, srcH, 1));
  const width = Math.max(1, Math.round(srcW * scale));
  const height = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Image processing is unavailable on this device.');
  }
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);
  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  return { dataUrl, width, height };
}

export async function compressLocationPhoto(
  file: File,
  existingVersion = 0,
  preloadedDataUrl?: string
): Promise<CompressionResult> {
  if (!isSupportedImageFile(file)) {
    throw new Error('Unsupported file format. Please choose a JPEG, PNG, or WebP image.');
  }
  const originalBytes = file.size || 0;
  if (originalBytes === 0) {
    throw new Error('The selected image file is empty. Please pick another photo.');
  }
  if (originalBytes > MAX_SOURCE_FILE_BYTES) {
    throw new Error(`This photo is too large (${formatBytes(originalBytes)}). Please choose a photo under 20 MB.`);
  }

  const img = await loadImageFromFile(file, preloadedDataUrl);

  // Adaptive stepped quality targeting <= TARGET_FULL_BYTES while preserving landmark clarity
  let best = renderResizedJpeg(img, MAX_FULL_EDGE, 0.78);
  let compressedBytes = estimateDataUrlBytes(best.dataUrl);

  const passes: [number, number][] = [
    [MAX_FULL_EDGE, 0.68],
    [MAX_FULL_EDGE, 0.58],
    [MAX_FULL_EDGE, 0.48],
    [MAX_FULL_EDGE, 0.4],
    [800, 0.52],
    [640, 0.45],
    [480, 0.4],
  ];
  for (const [edge, q] of passes) {
    if (compressedBytes <= TARGET_FULL_BYTES && best.dataUrl.length <= HARD_MAX_DATA_URL_LEN) {
      break;
    }
    best = renderResizedJpeg(img, edge, q);
    compressedBytes = estimateDataUrlBytes(best.dataUrl);
  }

  if (
    !best.dataUrl.startsWith('data:image/jpeg;base64,') ||
    best.dataUrl.length > HARD_MAX_DATA_URL_LEN ||
    compressedBytes > HARD_MAX_BYTES
  ) {
    throw new Error('Could not compress this photo to a safe size. Please select a different image.');
  }

  let thumb = renderResizedJpeg(img, MAX_THUMB_EDGE, 0.65);
  if (thumb.dataUrl.length > HARD_MAX_THUMB_URL_LEN) {
    thumb = renderResizedJpeg(img, 128, 0.5);
  }
  if (thumb.dataUrl.length > HARD_MAX_THUMB_URL_LEN) {
    thumb = renderResizedJpeg(img, 96, 0.42);
  }
  if (!thumb.dataUrl.startsWith('data:image/jpeg;base64,') || thumb.dataUrl.length > HARD_MAX_THUMB_URL_LEN) {
    throw new Error('Could not generate a valid thumbnail for this photo. Please try another image.');
  }

  const now = Date.now();
  const savedPercent =
    originalBytes > 0 ? Math.max(0, Math.round(((originalBytes - compressedBytes) / originalBytes) * 100)) : 0;

  return {
    photo: {
      id: generateId('photo'),
      dataUrl: best.dataUrl,
      thumbnailDataUrl: thumb.dataUrl,
      mimeType: 'image/jpeg',
      width: best.width,
      height: best.height,
      originalBytes,
      compressedBytes,
      createdAt: now,
      updatedAt: now,
      version: existingVersion + 1,
    },
    savedPercent,
  };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
