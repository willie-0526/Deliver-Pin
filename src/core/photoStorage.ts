/**
 * Persistent Customer Location Photo Storage & Retrieval
 *
 * Uses DeliverPin's configured Firestore database (dedicated subcollection
 * `businesses/{businessId}/locationPhotos/{photoId}`) paired with IndexedDB
 * offline caching (`localDb.locationPhotos`).
 *
 * Note: Firebase Storage bucket `spring-shuttle-94flp.firebasestorage.app` is
 * not provisioned in this project (returns HTTP 404). Storing compressed JPEG
 * bytes in a dedicated, RBAC-protected Firestore subcollection keeps customer
 * records compact, enforces business-level isolation, and works reliably
 * across devices and offline sessions without adding a new external service.
 */

import { useEffect, useState } from 'react';
import { deleteDoc, doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { auth, db, isQuotaExceededError } from './firebase';
import { localDb } from './localDb';
import type { CustomerLocationPhoto, StoredLocationPhoto } from './types';

export const LOCATION_PHOTO_MAX_DATA_URL_LEN = 360_000;
export const LOCATION_PHOTO_MAX_THUMB_URL_LEN = 40_000;
export const LOCATION_PHOTO_MAX_COMPRESSED_BYTES = 260_000;
export const LOCATION_PHOTO_UPLOAD_TIMEOUT_MS = 20_000;

export function getLocationPhotoPath(businessId: string, photoId: string): string {
  return `businesses/${businessId}/locationPhotos/${photoId}`;
}

export function isSafeImageSrc(src: string | null | undefined): src is string {
  if (!src || typeof src !== 'string') return false;
  return (
    src.startsWith('data:image/') ||
    src.startsWith('blob:') ||
    src.startsWith('https://') ||
    src.startsWith('http://')
  );
}

export function validateStoredLocationPhoto(photo: StoredLocationPhoto): void {
  if (!photo.id || !photo.customerId || !photo.businessId) {
    throw new Error('Location photo is missing required record identifiers.');
  }
  if (photo.mimeType !== 'image/jpeg') {
    throw new Error('Location photo must be encoded as JPEG before saving.');
  }
  if (
    !photo.dataUrl ||
    !photo.dataUrl.startsWith('data:image/jpeg;base64,') ||
    photo.dataUrl.length <= 32
  ) {
    throw new Error('Location photo image data is invalid or corrupted.');
  }
  if (photo.dataUrl.length > LOCATION_PHOTO_MAX_DATA_URL_LEN) {
    throw new Error('Location photo is still too large after compression. Please pick a smaller image.');
  }
  if (
    !photo.thumbnailDataUrl ||
    !photo.thumbnailDataUrl.startsWith('data:image/jpeg;base64,') ||
    photo.thumbnailDataUrl.length <= 32 ||
    photo.thumbnailDataUrl.length > LOCATION_PHOTO_MAX_THUMB_URL_LEN
  ) {
    throw new Error('Location photo thumbnail is invalid or exceeds the allowed size.');
  }
  if (!Number.isFinite(photo.compressedBytes) || photo.compressedBytes <= 0 || photo.compressedBytes > LOCATION_PHOTO_MAX_COMPRESSED_BYTES) {
    throw new Error('Location photo compressed byte size is out of bounds.');
  }
}

export function toFirestoreFriendlyPhotoError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();
  if (lower.includes('timeout')) {
    return 'Photo upload timed out. Check your internet connection and tap Retry.';
  }
  if (isQuotaExceededError(err)) {
    return 'Cloud storage daily quota reached. Your photo is kept ready — tap Retry later or save on this device for automatic upload.';
  }
  if (lower.includes('permission') || lower.includes('insufficient')) {
    return 'You do not have permission to upload customer location photos for this business.';
  }
  if (lower.includes('offline') || lower.includes('unavailable') || lower.includes('network')) {
    return 'Network unavailable while uploading photo. Your selected photo is still here — tap Retry or save on this device.';
  }
  if (lower.includes('too large') || lower.includes('maximum') || lower.includes('size')) {
    return 'The compressed photo exceeded cloud size limits. Please choose another photo.';
  }
  return msg || 'Failed to upload location photo. Please try again.';
}

export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error(`${label} timeout after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      }
    );
  });
}

/**
 * Builds the compact metadata reference stored on the Customer document.
 * Strips the full-res `dataUrl` once it is stored in `locationPhotos/{id}` so
 * routine customer edits stay fast and well under Firestore doc limits.
 */
export function buildCustomerPhotoReference(
  photo: StoredLocationPhoto,
  uploadStatus: 'uploaded' | 'pending_sync'
): CustomerLocationPhoto {
  return {
    id: photo.id,
    customerId: photo.customerId,
    businessId: photo.businessId,
    thumbnailDataUrl: photo.thumbnailDataUrl,
    storagePath: getLocationPhotoPath(photo.businessId, photo.id),
    uploadStatus,
    mimeType: 'image/jpeg',
    width: photo.width,
    height: photo.height,
    originalBytes: photo.originalBytes,
    compressedBytes: photo.compressedBytes,
    uploadedBy: photo.uploadedBy,
    createdAt: photo.createdAt,
    updatedAt: photo.updatedAt,
    version: photo.version,
  };
}

/**
 * Uploads compressed JPEG bytes to Firestore `businesses/{businessId}/locationPhotos/{photoId}`
 * and waits for server acknowledgement (with explicit timeout).
 */
export async function uploadLocationPhotoToCloud(
  photo: StoredLocationPhoto,
  timeoutMs = LOCATION_PHOTO_UPLOAD_TIMEOUT_MS
): Promise<{ storagePath: string }> {
  validateStoredLocationPhoto(photo);
  if (!navigator.onLine) {
    throw new Error('Network unavailable while uploading photo.');
  }
  if (!auth.currentUser) {
    throw new Error('Sign in to upload location photos to cloud storage.');
  }
  const storagePath = getLocationPhotoPath(photo.businessId, photo.id);
  const docRef = doc(db, storagePath);
  try {
    await withTimeout(
      setDoc(docRef, {
        id: photo.id,
        customerId: photo.customerId,
        businessId: photo.businessId,
        dataUrl: photo.dataUrl,
        thumbnailDataUrl: photo.thumbnailDataUrl,
        mimeType: photo.mimeType,
        width: photo.width,
        height: photo.height,
        originalBytes: photo.originalBytes,
        compressedBytes: photo.compressedBytes,
        uploadedBy: photo.uploadedBy,
        createdAt: photo.createdAt,
        updatedAt: photo.updatedAt,
        version: photo.version,
        serverSyncedAt: serverTimestamp(),
      }),
      timeoutMs,
      'Photo upload'
    );
    return { storagePath };
  } catch (err) {
    throw new Error(toFirestoreFriendlyPhotoError(err));
  }
}

/**
 * Best-effort deletion of a superseded or removed locationPhoto document.
 * Always call ONLY AFTER the Customer document update has succeeded.
 */
export async function deleteLocationPhotoFromCloudBestEffort(
  businessId: string,
  photoId: string
): Promise<void> {
  if (!businessId || businessId === 'local' || !photoId) return;
  if (!navigator.onLine || !auth.currentUser) return;
  try {
    await withTimeout(
      deleteDoc(doc(db, getLocationPhotoPath(businessId, photoId))),
      10_000,
      'Old photo cleanup'
    );
  } catch (err) {
    console.warn('Non-fatal old location photo cleanup failure:', err);
  }
}

/**
 * Resolves the full-resolution image data URL for a CustomerLocationPhoto:
 * 1. Inline `dataUrl` (unsaved staged preview or legacy record)
 * 2. Local IndexedDB cache (`localDb.locationPhotos`)
 * 3. Firestore `businesses/{businessId}/locationPhotos/{id}` (cached back into IndexedDB)
 */
export async function resolveFullLocationPhotoUrl(
  photo: Pick<CustomerLocationPhoto, 'id' | 'businessId' | 'customerId' | 'dataUrl' | 'storagePath'>
): Promise<string | null> {
  if (isSafeImageSrc(photo.dataUrl)) {
    return photo.dataUrl;
  }

  try {
    const cached = await localDb.getLocationPhoto(photo.id);
    if (cached && isSafeImageSrc(cached.dataUrl)) {
      return cached.dataUrl;
    }
  } catch (err) {
    console.warn('Could not read local location photo cache:', err);
  }

  if (
    photo.businessId &&
    photo.businessId !== 'local' &&
    typeof navigator !== 'undefined' &&
    navigator.onLine &&
    auth.currentUser
  ) {
    const path = photo.storagePath || getLocationPhotoPath(photo.businessId, photo.id);
    const snap = await withTimeout(getDoc(doc(db, path)), 15_000, 'Photo fetch');
    if (snap.exists()) {
      const data = snap.data() as StoredLocationPhoto;
      if (isSafeImageSrc(data.dataUrl)) {
        try {
          await localDb.putLocationPhoto({
            ...data,
            id: photo.id,
            businessId: photo.businessId,
            customerId: data.customerId || photo.customerId,
          });
        } catch {
          // Non-fatal cache write failure
        }
        return data.dataUrl;
      }
    }
  }

  return null;
}

export interface ResolvedPhotoState {
  /** Best available image source (full photo when ready, else thumbnail). */
  src: string | null;
  /** Full-resolution image source once resolved (never the thumbnail). */
  fullSrc: string | null;
  loading: boolean;
  isThumbnailFallback: boolean;
  error: string | null;
  retry: () => void;
}

export function useLocationPhotoSrc(
  photo:
    | (Pick<CustomerLocationPhoto, 'id' | 'dataUrl' | 'thumbnailDataUrl' | 'storagePath'> & {
        businessId?: string;
        customerId?: string;
      })
    | null
    | undefined
): ResolvedPhotoState {
  const inlineFull = isSafeImageSrc(photo?.dataUrl) ? photo!.dataUrl! : null;
  const thumb = isSafeImageSrc(photo?.thumbnailDataUrl) ? photo!.thumbnailDataUrl : null;
  const photoId = photo?.id || null;
  const businessId = photo?.businessId || '';
  const customerId = photo?.customerId || '';
  const storagePath = photo?.storagePath || undefined;

  const [resolvedFull, setResolvedFull] = useState<string | null>(inlineFull);
  const [loading, setLoading] = useState<boolean>(Boolean(photoId && !inlineFull));
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    if (!photoId) {
      setResolvedFull(null);
      setLoading(false);
      setError(null);
      return;
    }
    if (inlineFull) {
      setResolvedFull(inlineFull);
      setLoading(false);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    resolveFullLocationPhotoUrl({
      id: photoId,
      businessId,
      customerId,
      storagePath,
    })
      .then((url) => {
        if (cancelled) return;
        setResolvedFull(url);
        if (!url) {
          setError(
            navigator.onLine
              ? 'Full-resolution photo could not be found in cloud storage.'
              : 'Full-resolution photo is not downloaded offline yet.'
          );
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setError(toFirestoreFriendlyPhotoError(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [photoId, inlineFull, businessId, customerId, storagePath, reloadNonce]);

  const src = resolvedFull || thumb;
  return {
    src,
    fullSrc: resolvedFull,
    loading,
    isThumbnailFallback: Boolean(!resolvedFull && thumb),
    error,
    retry: () => setReloadNonce((n) => n + 1),
  };
}
