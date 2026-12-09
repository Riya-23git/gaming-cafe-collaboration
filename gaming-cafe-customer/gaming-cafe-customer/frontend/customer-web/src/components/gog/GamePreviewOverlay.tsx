import { memo, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface GamePreview {
  /** Card id, so the same card is not reopened by the hover that is still on it after closing. */
  id: string;
  title: string;
  clip: string;
  poster?: string | undefined;
  href: string;
}

const CLOSE_MS = 260;

/**
 * Full-screen preview of one game's clip, above the whole site. It owns its own <video> element and state and is
 * rendered into <body> through a portal, so it never touches any other video on the page (the home hero background
 * keeps playing exactly as before). Closing pauses this clip and drops its source so the browser releases the stream.
 * Starts muted (browsers only autoplay muted video); the sound button unmutes on a real tap / click.
 */
export const GamePreviewOverlay = memo(function GamePreviewOverlay({ preview, onClose }: { preview: GamePreview; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const [closing, setClosing] = useState(false);
  const [muted, setMuted] = useState(true);
  const closingRef = useRef(false);

  const release = () => {
    const v = video.current;
    if (!v) return;
    v.pause();
    v.removeAttribute('src');
    v.load(); // frees the network stream and decoder for this element only
  };

  const close = () => {
    if (closingRef.current) return;
    closingRef.current = true;
    video.current?.pause();
    setClosing(true);
    window.setTimeout(() => {
      release();
      onClose();
    }, CLOSE_MS);
  };

  // A new game: start it from the beginning (muted autoplay), focus the close button, listen for Esc.
  useEffect(() => {
    closingRef.current = false;
    setClosing(false);
    setMuted(true);
    const v = video.current;
    if (v) {
      v.muted = true;
      v.currentTime = 0;
      void v.play().catch(() => undefined);
    }
    const prev = document.activeElement as HTMLElement | null;
    closeBtn.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    const html = document.documentElement;
    const overflow = html.style.overflow;
    html.style.overflow = 'hidden'; // no page scroll under the overlay (does not affect any video)
    return () => {
      window.removeEventListener('keydown', onKey);
      html.style.overflow = overflow;
      prev?.focus?.({ preventScroll: true });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset only when the game changes
  }, [preview.id, preview.clip]);

  // Unmount (e.g. leaving the page): release this clip only.
  useEffect(() => release, []);

  const toggleSound = () => {
    const v = video.current;
    if (!v) return;
    v.muted = !v.muted;
    setMuted(v.muted);
    if (v.paused) void v.play().catch(() => undefined);
  };

  return createPortal(
    <div className={`gpv${closing ? ' is-closing' : ''}`} role="dialog" aria-modal="true" aria-label={`${preview.title} video preview`}>
      <video
        ref={video}
        key={preview.clip}
        className="gpv-video"
        src={preview.clip}
        poster={preview.poster}
        autoPlay
        muted
        loop
        playsInline
        preload="auto"
      />
      <div className="gpv-shade" aria-hidden />
      <div className="gpv-bar">
        <p className="gpv-title">{preview.title}</p>
        <div className="gpv-actions">
          <button type="button" className="gpv-sound" onClick={toggleSound} aria-pressed={!muted} aria-label={muted ? 'Turn sound on' : 'Turn sound off'}>
            {muted ? <SoundOff /> : <SoundOn />}
          </button>
          <a className="gpv-book" href={preview.href}>Book {preview.title}</a>
        </div>
      </div>
      <button ref={closeBtn} type="button" className="gpv-close" onClick={close} aria-label="Close video preview">
        <svg viewBox="0 0 24 24" aria-hidden focusable="false"><path d="M6 6l12 12M18 6L6 18" /></svg>
      </button>
    </div>,
    document.body,
  );
});

function SoundOff() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden focusable="false"><path d="M4 9h4l5-4v14l-5-4H4z" /><path d="M17 9l4 6M21 9l-4 6" /></svg>
  );
}
function SoundOn() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden focusable="false"><path d="M4 9h4l5-4v14l-5-4H4z" /><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12" /></svg>
  );
}
