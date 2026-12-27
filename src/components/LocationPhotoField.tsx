import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  CloudUpload,
  ImagePlus,
  Loader2,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import {
  compressLocationPhoto,
  formatBytes,
  isSupportedImageFile,
  MAX_SOURCE_FILE_BYTES,
  readFileAsDataUrl,
} from '../core/imageCompression';
import { useLocationPhotoSrc } from '../core/photoStorage';
import type { CustomerLocationPhoto } from '../core/types';

export type PendingLocationPhoto = Omit<
  CustomerLocationPhoto,
  'customerId' | 'businessId' | 'uploadedBy'
> & {
  customerId?: string;
  businessId?: string;
  uploadedBy?: string;
};

interface LocationPhotoFieldProps {
  value: PendingLocationPhoto | CustomerLocationPhoto | null | undefined;
  onChange: (photo: PendingLocationPhoto | null) => void;
  existingVersion?: number;
  savedPhotoId?: string | null;
  label?: string;
  helperText?: string;
  uploadError?: string | null;
  onRetryUpload?: () => void;
  uploading?: boolean;
  disabled?: boolean;
}

export const LocationPhotoField: React.FC<LocationPhotoFieldProps> = ({
  value,
  onChange,
  existingVersion = 0,
  savedPhotoId = null,
  label = 'Location Photo (Optional)',
  helperText = 'Capture the entrance, gate, signboard, or nearby landmark so riders recognize the spot easily. Compressed automatically for reliable storage and fast offline access.',
  uploadError = null,
  onRetryUpload,
  uploading = false,
  disabled = false,
}) => {
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const selectionSeqRef = useRef(0);

  const [processing, setProcessing] = useState(false);
  const [instantPreviewUrl, setInstantPreviewUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedPercent, setSavedPercent] = useState<number | null>(null);
  const [imgRenderError, setImgRenderError] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const resolved = useLocationPhotoSrc(value);
  const previewSrc = instantPreviewUrl || resolved.src;

  useEffect(() => {
    setImgRenderError(false);
  }, [previewSrc]);

  const isSavedRecord = Boolean(
    value && savedPhotoId && value.id === savedPhotoId && !instantPreviewUrl && !processing
  );
  const isPendingSync = Boolean(value?.uploadStatus === 'pending_sync');

  const handleFile = async (file: File | undefined) => {
    // User cancelled picker — preserve existing selected/saved photo untouched!
    if (!file) return;

    const seq = ++selectionSeqRef.current;
    setError(null);
    setImgRenderError(false);

    if (!isSupportedImageFile(file)) {
      setError('Unsupported file format. Please choose a JPEG, PNG, or WebP photo.');
      resetInputs();
      return;
    }
    if ((file.size || 0) === 0) {
      setError('The selected photo file appears empty. Please choose another image.');
      resetInputs();
      return;
    }
    if (file.size > MAX_SOURCE_FILE_BYTES) {
      setError(`This photo is too large (${formatBytes(file.size)}). Please choose a photo under 20 MB.`);
      resetInputs();
      return;
    }

    setProcessing(true);
    let ownedDataUrl: string | undefined;
    try {
      // Read owned bytes immediately so the preview appears right away and never depends on a temporary gallery URI.
      try {
        ownedDataUrl = await readFileAsDataUrl(file);
        if (selectionSeqRef.current !== seq) return;
        setInstantPreviewUrl(ownedDataUrl);
      } catch {
        // Fallback: compression will attempt object URL decode.
      }

      const result = await compressLocationPhoto(file, existingVersion, ownedDataUrl);
      if (selectionSeqRef.current !== seq) return;
      onChange(result.photo);
      setSavedPercent(result.savedPercent);
      setInstantPreviewUrl(null);
    } catch (err) {
      if (selectionSeqRef.current !== seq) return;
      setInstantPreviewUrl(null);
      setError(
        err instanceof Error
          ? err.message
          : 'Could not process that photo. You can try another image or keep your previous photo.'
      );
    } finally {
      if (selectionSeqRef.current === seq) {
        setProcessing(false);
      }
      resetInputs();
    }
  };

  const resetInputs = () => {
    if (cameraInputRef.current) cameraInputRef.current.value = '';
    if (galleryInputRef.current) galleryInputRef.current.value = '';
  };

  const busy = processing || uploading || disabled;

  return (
    <div className="rounded-[22px] dp-glass-regular p-4 space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-xs font-bold text-[#0A1C3F]">{label}</p>
          <p className="text-[0.6875rem] text-slate-600 mt-0.5 leading-relaxed">{helperText}</p>
        </div>
      </div>

      {/* Hidden camera & gallery inputs (broad image accept for Android/iOS pickers) */}
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*,.jpg,.jpeg,.png,.webp,.heic,.heif"
        capture="environment"
        onChange={(e) => void handleFile(e.target.files?.[0])}
        className="hidden"
      />
      <input
        ref={galleryInputRef}
        type="file"
        accept="image/*,.jpg,.jpeg,.png,.webp,.heic,.heif"
        onChange={(e) => void handleFile(e.target.files?.[0])}
        className="hidden"
      />

      {processing && (
        <div className="flex items-center gap-2 p-2.5 rounded-lg bg-white border border-slate-300 text-xs text-[#0A1C3F]">
          <Loader2 className="w-4 h-4 text-[#FF6B00] animate-spin shrink-0" />
          <span>Optimizing selected photo for reliable storage…</span>
        </div>
      )}

      {uploading && (
        <div className="flex items-center gap-2 p-2.5 rounded-lg bg-orange-50 border border-orange-200 text-xs text-[#0A1C3F]">
          <Loader2 className="w-4 h-4 text-[#FF6B00] animate-spin shrink-0" />
          <span>Uploading location photo to cloud storage…</span>
        </div>
      )}

      {error && (
        <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-300 text-[0.6875rem] text-amber-900 space-y-1">
          <p className="font-semibold flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-700" />
            <span>{error}</span>
          </p>
          <p>
            If camera permission was denied in your device settings, enable Camera access for DeliverPin or pick an existing photo from your gallery. Any previously saved photo has been kept.
          </p>
        </div>
      )}

      {uploadError && (
        <div className="p-2.5 rounded-lg bg-red-50 border border-red-300 text-[0.6875rem] text-red-900 space-y-2">
          <p className="font-semibold flex items-start gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-red-700" />
            <span>{uploadError}</span>
          </p>
          {onRetryUpload && (
            <button
              type="button"
              disabled={busy}
              onClick={onRetryUpload}
              className="inline-flex items-center gap-1.5 min-h-[34px] px-3 rounded-lg bg-red-700 text-white text-[0.6875rem] font-bold hover:bg-red-800 disabled:opacity-50"
            >
              <RefreshCw className="w-3 h-3" />
              Retry Upload
            </button>
          )}
        </div>
      )}

      {previewSrc || value ? (
        <div className="space-y-2.5">
          <div className="relative rounded-lg overflow-hidden border border-slate-300 bg-white min-h-[120px] flex items-center justify-center">
            {previewSrc && !imgRenderError ? (
              <img
                src={previewSrc}
                alt="Customer location preview"
                onError={() => setImgRenderError(true)}
                className="w-full max-h-56 object-cover"
              />
            ) : resolved.loading ? (
              <div className="py-10 flex items-center gap-2 text-xs text-slate-600">
                <Loader2 className="w-4 h-4 animate-spin text-[#FF6B00]" />
                Loading saved photo…
              </div>
            ) : (
              <div className="p-4 text-center space-y-2">
                <p className="text-xs font-medium text-slate-700">
                  {resolved.error || 'Could not display this photo preview.'}
                </p>
                {resolved.error && (
                  <button
                    type="button"
                    onClick={resolved.retry}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-[#0A1C3F]"
                  >
                    <RefreshCw className="w-3 h-3" />
                    Retry Load
                  </button>
                )}
              </div>
            )}

            {!processing && (
              <span
                className={`absolute top-2 left-2 inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-white text-[0.6875rem] font-bold shadow ${
                  isSavedRecord && !isPendingSync
                    ? 'bg-[#0D9488]'
                    : isPendingSync
                      ? 'bg-amber-600'
                      : 'bg-[#0A1C3F]'
                }`}
              >
                {isSavedRecord && !isPendingSync ? (
                  <>
                    <CheckCircle2 className="w-3 h-3" />
                    Saved
                  </>
                ) : isPendingSync ? (
                  <>
                    <CloudUpload className="w-3 h-3" />
                    Saved on device (pending upload)
                  </>
                ) : (
                  <>
                    <CloudUpload className="w-3 h-3" />
                    Ready — tap Save below
                  </>
                )}
              </span>
            )}
          </div>

          {value && !processing && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[0.6875rem] text-slate-600 tabular-nums">
              <span>
                {value.width}×{value.height}px · {formatBytes(value.compressedBytes)}
                {savedPercent !== null && savedPercent > 0 && value.originalBytes > 0
                  ? ` (from ${formatBytes(value.originalBytes)}, -${savedPercent}%)`
                  : ''}
              </span>
              <span className="font-medium text-[#0D9488]">
                {isSavedRecord && !isPendingSync
                  ? 'Uploaded & saved on this device'
                  : isPendingSync
                    ? 'Uploads automatically when online'
                    : 'Not saved yet — confirm form to persist'}
              </span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setConfirmRemove(false);
                cameraInputRef.current?.click();
              }}
              className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 rounded-full dp-glass-control text-xs font-semibold disabled:opacity-50"
            >
              <Camera className="w-3.5 h-3.5" />
              Take Photo
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setConfirmRemove(false);
                galleryInputRef.current?.click();
              }}
              className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 rounded-full dp-glass-control text-xs font-semibold disabled:opacity-50"
            >
              <ImagePlus className="w-3.5 h-3.5" />
              Choose from Gallery
            </button>
            {value && (
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmRemove((prev) => !prev)}
                className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 rounded-full border border-red-300/80 bg-red-50/80 dark:bg-red-500/15 text-xs font-semibold text-red-700 dark:text-red-300 hover:bg-red-100/80 ml-auto disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Remove Photo
              </button>
            )}
          </div>

          {confirmRemove && value && (
            <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg bg-red-50 border border-red-300 text-[0.6875rem]">
              <span className="text-red-900 font-medium">
                Remove this location photo when you save?
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setConfirmRemove(false)}
                  className="min-h-[32px] px-2.5 rounded-md border border-slate-300 bg-white font-semibold text-slate-700"
                >
                  Keep Photo
                </button>
                <button
                  type="button"
                  onClick={() => {
                    selectionSeqRef.current++;
                    setConfirmRemove(false);
                    onChange(null);
                    setInstantPreviewUrl(null);
                    setSavedPercent(null);
                    setError(null);
                  }}
                  className="min-h-[32px] px-2.5 rounded-md bg-red-700 text-white font-bold hover:bg-red-800"
                >
                  Yes, Remove Photo
                </button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => cameraInputRef.current?.click()}
            className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 rounded-full dp-glass-navy-cta text-xs font-semibold disabled:opacity-50"
          >
            <Camera className="w-4 h-4" />
            Take Photo
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => galleryInputRef.current?.click()}
            className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 rounded-full dp-glass-control text-xs font-semibold disabled:opacity-50"
          >
            <ImagePlus className="w-4 h-4" />
            Choose from Gallery
          </button>
        </div>
      )}
    </div>
  );
};
