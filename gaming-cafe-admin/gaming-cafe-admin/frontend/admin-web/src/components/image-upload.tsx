import { useState } from 'react';
import { Film, ImagePlus, X } from 'lucide-react';
import { Spinner } from '@gcs/ui';
import { api } from '../services/api.js';
import { errText } from './kit.js';

export type Purpose = 'station' | 'game' | 'menu' | 'branding' | 'hero' | 'gallery' | 'experience' | 'og' | 'blog' | 'tournament' | 'event' | 'offer';

/** Uploads to /admin/uploads (server re-encodes to WebP) and returns the public URL. */
export function ImageUpload({ purpose, value, onChange, label = 'Image' }: { purpose: Purpose; value: string | null | undefined; onChange: (url: string | null) => void; label?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">{label}</p>
      <div className="flex items-center gap-3">
        {value ? (
          <div className="relative">
            <img src={value} alt="" className="h-20 w-28 rounded-lg border border-line object-cover" />
            <button type="button" aria-label="Remove image" onClick={() => onChange(null)} className="absolute -right-2 -top-2 rounded-full bg-danger p-1 text-white">
              <X className="h-3 w-3" />
            </button>
          </div>
        ) : null}
        <label className="flex h-20 w-28 cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-line text-xs text-muted hover:border-brand-2 hover:text-ink">
          {busy ? <Spinner /> : <ImagePlus className="h-5 w-5" aria-hidden />}
          {busy ? 'Uploading' : value ? 'Replace' : 'Upload'}
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp,image/avif"
            className="sr-only"
            disabled={busy}
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              if (file.size > 8 * 1024 * 1024) return setError('Images must be under 8 MB');
              setBusy(true);
              setError(null);
              try {
                const res = await api.upload<{ url: string }>(`/api/v1/admin/uploads?purpose=${purpose}&name=${encodeURIComponent(file.name)}`, file);
                onChange(res.url);
              } catch (err) {
                setError(errText(err));
              } finally {
                setBusy(false);
              }
            }}
          />
        </label>
      </div>
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    </div>
  );
}

/**
 * Looping clip for a game or station (MP4/WebM, up to 40 MB): uploads to /admin/uploads/video and returns the public
 * URL. The customer website plays it on the game / station cards, muted and looped.
 */
export function VideoUpload({ purpose, value, onChange, label = 'Video' }: { purpose: 'station' | 'game'; value: string | null | undefined; onChange: (url: string | null) => void; label?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">{label} <span className="font-normal text-muted">(MP4 or WebM, up to 40 MB, plays muted on loop)</span></p>
      <div className="flex items-center gap-3">
        {value ? (
          <div className="relative">
            <video src={value} muted loop autoPlay playsInline className="h-20 w-32 rounded-lg border border-line object-cover" />
            <button type="button" aria-label="Remove video" onClick={() => onChange(null)} className="absolute -right-2 -top-2 rounded-full bg-danger p-1 text-white">
              <X className="h-3 w-3" />
            </button>
          </div>
        ) : null}
        <label className="flex h-20 w-32 cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-line text-xs text-muted hover:border-brand-2 hover:text-ink">
          {busy ? <Spinner /> : <Film className="h-5 w-5" aria-hidden />}
          {busy ? 'Uploading' : value ? 'Replace video' : 'Upload video'}
          <input
            type="file"
            accept="video/mp4,video/webm"
            className="sr-only"
            disabled={busy}
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              if (file.size > 40 * 1024 * 1024) return setError('Videos must be under 40 MB');
              setBusy(true);
              setError(null);
              try {
                const res = await api.upload<{ url: string }>(`/api/v1/admin/uploads/video?purpose=${purpose}&name=${encodeURIComponent(file.name)}`, file);
                onChange(res.url);
              } catch (err) {
                setError(errText(err));
              } finally {
                setBusy(false);
              }
            }}
          />
        </label>
      </div>
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    </div>
  );
}

export function MultiImageUpload({ purpose, value, onChange, max = 6 }: { purpose: Purpose; value: string[]; onChange: (v: string[]) => void; max?: number }) {
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">Photos</p>
      <div className="flex flex-wrap gap-3">
        {value.map((url) => (
          <div key={url} className="relative">
            <img src={url} alt="" className="h-20 w-28 rounded-lg border border-line object-cover" />
            <button type="button" aria-label="Remove photo" onClick={() => onChange(value.filter((v) => v !== url))} className="absolute -right-2 -top-2 rounded-full bg-danger p-1 text-white">
              <X className="h-3 w-3" />
            </button>
          </div>
        ))}
        {value.length < max && <ImageUpload purpose={purpose} value={null} onChange={(u) => u && onChange([...value, u])} label="" />}
      </div>
    </div>
  );
}
