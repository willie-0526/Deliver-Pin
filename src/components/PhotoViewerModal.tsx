import React, { useEffect, useState } from 'react';
import { Camera, CloudUpload, Download, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import { ModalSheet } from './ModalSheet';
import { formatBytes } from '../core/imageCompression';
import { isSafeImageSrc, useLocationPhotoSrc } from '../core/photoStorage';
import type { CustomerLocationPhoto } from '../core/types';

export const CustomerLocationThumbnail: React.FC<{
  photo: CustomerLocationPhoto;
  alt: string;
  className?: string;
  onClick?: (e: React.MouseEvent<HTMLImageElement>) => void;
}> = ({ photo, alt, className = 'w-10 h-10 rounded-xl object-cover ring-1 ring-white/80 dark:ring-white/20 shadow-sm shrink-0', onClick }) => {
  const [failed, setFailed] = useState(false);
  const src = isSafeImageSrc(photo.thumbnailDataUrl)
    ? photo.thumbnailDataUrl
    : isSafeImageSrc(photo.dataUrl)
      ? photo.dataUrl
      : null;

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (!src || failed) {
    return (
      <div
        className={`${className} bg-slate-100 flex items-center justify-center text-slate-500`}
        title="Location photo unavailable"
      >
        <Camera className="w-4 h-4" />
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      onClick={onClick}
      onError={() => setFailed(true)}
      className={className}
    />
  );
};

export const CustomerLocationBanner: React.FC<{
  photo: CustomerLocationPhoto;
  alt: string;
}> = ({ photo, alt }) => {
  const resolved = useLocationPhotoSrc(photo);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [resolved.src]);

  if (resolved.loading && !resolved.src) {
    return (
      <div className="w-full h-44 bg-slate-100 flex items-center justify-center gap-2 text-xs text-slate-600">
        <Loader2 className="w-4 h-4 animate-spin text-[#FF6B00]" />
        Loading location photo…
      </div>
    );
  }

  if (!resolved.src || failed) {
    return (
      <div className="w-full h-36 bg-slate-100 flex flex-col items-center justify-center gap-2 p-4 text-center">
        <Camera className="w-5 h-5 text-slate-400" />
        <p className="text-xs text-slate-600">
          {resolved.error || 'Could not load this saved location photo.'}
        </p>
      </div>
    );
  }

  return (
    <img
      src={resolved.src}
      alt={alt}
      onError={() => setFailed(true)}
      className="w-full h-44 object-cover"
    />
  );
};

interface PhotoViewerModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  photo: CustomerLocationPhoto | null | undefined;
  offlineHint?: boolean;
  onEdit?: () => void;
  onRemove?: () => void;
}

export const PhotoViewerModal: React.FC<PhotoViewerModalProps> = ({
  open,
  onClose,
  title,
  subtitle,
  photo,
  offlineHint = false,
  onEdit,
  onRemove,
}) => {
  const resolved = useLocationPhotoSrc(open ? photo : null);
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [resolved.src, open]);

  if (!open || !photo) return null;

  const isPendingSync = photo.uploadStatus === 'pending_sync';
  const downloadableSrc = resolved.fullSrc || resolved.src;

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title={title}
      subtitle={subtitle || 'Customer location / landmark photo'}
      size="lg"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {onEdit && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onEdit();
                }}
                className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-full dp-glass-navy-cta text-xs font-semibold"
              >
                <Camera className="w-3.5 h-3.5" />
                Replace / Edit Photo
              </button>
            )}
            {onRemove && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onRemove();
                }}
                className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-full border border-red-300/80 bg-red-50/80 dark:bg-red-500/15 text-red-700 dark:text-red-300 text-xs font-semibold hover:bg-red-100/80"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Remove
              </button>
            )}
          </div>
          {downloadableSrc && (
            <a
              href={downloadableSrc}
              download={`deliverpin-${photo.customerId}.jpg`}
              className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-full dp-glass-control text-xs font-semibold"
            >
              <Download className="w-3.5 h-3.5" />
              Save Copy
            </a>
          )}
        </div>
      }
    >
      <div className="space-y-3">
        <div className="rounded-[20px] overflow-hidden border border-white/50 dark:border-white/15 bg-slate-950/90 min-h-[200px] flex items-center justify-center relative shadow-inner">
          {resolved.src && !imgFailed ? (
            <img
              src={resolved.src}
              alt={title}
              onError={() => setImgFailed(true)}
              className="w-full max-h-[60vh] object-contain"
            />
          ) : resolved.loading ? (
            <div className="py-16 flex items-center gap-2 text-xs text-slate-200">
              <Loader2 className="w-4 h-4 animate-spin text-[#FF6B00]" />
              Loading full-resolution photo…
            </div>
          ) : (
            <div className="p-8 text-center space-y-2 text-slate-200">
              <p className="text-xs font-medium">
                {resolved.error || 'Could not display this saved photo.'}
              </p>
              <button
                type="button"
                onClick={resolved.retry}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white text-[#0A1C3F] text-xs font-semibold"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry
              </button>
            </div>
          )}

          {resolved.loading && resolved.isThumbnailFallback && (
            <span className="absolute bottom-2 right-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-black/70 text-white text-[0.6875rem] font-medium">
              <Loader2 className="w-3 h-3 animate-spin" />
              Loading full resolution…
            </span>
          )}
        </div>

        {resolved.error && resolved.isThumbnailFallback && (
          <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-[0.6875rem] text-amber-900">
            <span>Showing saved preview thumbnail. {resolved.error}</span>
            <button
              type="button"
              onClick={resolved.retry}
              className="inline-flex items-center gap-1 font-bold underline shrink-0"
            >
              <RefreshCw className="w-3 h-3" />
              Retry
            </button>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 tabular-nums">
          <span>
            {photo.width}×{photo.height}px · {formatBytes(photo.compressedBytes)} · Updated{' '}
            {new Date(photo.updatedAt).toLocaleString()}
          </span>
          {isPendingSync ? (
            <span className="inline-flex items-center gap-1 font-semibold text-amber-700">
              <CloudUpload className="w-3.5 h-3.5" />
              Saved on device — pending cloud upload
            </span>
          ) : offlineHint ? (
            <span className="font-semibold text-[#0D9488]">
              {resolved.fullSrc ? 'Uploaded & saved on this device' : 'Available offline once saved'}
            </span>
          ) : null}
        </div>
      </div>
    </ModalSheet>
  );
};
