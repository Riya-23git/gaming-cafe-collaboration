import { forwardRef, useEffect, useId, useRef, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { cn } from './cn.js';

const control =
  'w-full rounded-xl border border-line bg-bg-2 px-4 py-2.5 text-sm text-ink placeholder:text-muted/60 transition-[border-color,box-shadow] duration-150 focus:border-brand-2 focus:outline-none focus:ring-2 focus:ring-brand-2/30 disabled:opacity-60 aria-[invalid=true]:border-danger';

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...props }, ref) {
  return <input ref={ref} className={cn(control, className)} {...props} />;
});

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Select({ className, children, ...props }, ref) {
  return (
    <select ref={ref} className={cn(control, 'appearance-none pr-10', className)} {...props}>
      {children}
    </select>
  );
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...props }, ref) {
  return <textarea ref={ref} className={cn(control, 'min-h-24', className)} {...props} />;
});

/**
 * Accessible field wrapper: wires label, hint and error to the control via ids.
 * Pass a render function to receive the ids.
 */
export function Field({ label, hint, error, children, className }: { label: string; hint?: ReactNode; error?: string; className?: string; children: (ids: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean }) => ReactNode }) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errId = error ? `${id}-err` : undefined;
  const describedBy = [hintId, errId].filter(Boolean).join(' ') || undefined;
  return (
    <div className={cn('space-y-1.5', className)}>
      <label htmlFor={id} className="block text-sm font-medium text-ink">
        {label}
      </label>
      {children({ id, ...(describedBy ? { 'aria-describedby': describedBy } : {}), ...(error ? { 'aria-invalid': true } : {}) })}
      {hint && !error && (
        <p id={hintId} className="text-xs text-muted">
          {hint}
        </p>
      )}
      {error && (
        <p id={errId} role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

export const Checkbox = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { label: ReactNode }>(function Checkbox({ label, className, ...props }, ref) {
  return (
    <label className={cn('flex cursor-pointer items-center gap-3 text-sm', className)}>
      <input ref={ref} type="checkbox" className="h-4 w-4 rounded border-line bg-bg-2 accent-[var(--brand-primary)]" {...props} />
      <span>{label}</span>
    </label>
  );
});

export function Alert({ tone = 'danger', children, className }: { tone?: 'danger' | 'success' | 'warning' | 'info'; children: ReactNode; className?: string }) {
  const tones = {
    danger: 'border-danger/40 bg-danger/10 text-red-200',
    success: 'border-success/40 bg-success/10 text-green-200',
    warning: 'border-warning/40 bg-warning/10 text-amber-200',
    info: 'border-brand-2/40 bg-brand-2/10 text-cyan-100',
  };
  return (
    <div role={tone === 'danger' ? 'alert' : 'status'} className={cn('rounded-xl border px-4 py-3 text-sm', tones[tone], className)}>
      {children}
    </div>
  );
}

export function Badge({ children, tone = 'muted', className }: { children: ReactNode; tone?: 'muted' | 'success' | 'warning' | 'danger' | 'brand'; className?: string }) {
  const tones = {
    muted: 'bg-white/5 text-muted border-line',
    success: 'bg-success/10 text-green-300 border-success/30',
    warning: 'bg-warning/10 text-amber-300 border-warning/30',
    danger: 'bg-danger/10 text-red-300 border-danger/30',
    brand: 'bg-brand/15 text-violet-200 border-brand/30',
  };
  return <span className={cn('inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium', tones[tone], className)}>{children}</span>;
}

export function Spinner({ className, label = 'Loading' }: { className?: string; label?: string }) {
  return <span role="status" aria-label={label} className={cn('inline-block h-4 w-4 animate-spin rounded-full border-2 border-current border-r-transparent', className)} />;
}

/** Six single-digit boxes with paste support and SMS/WhatsApp one-time-code autofill. */
export function OtpInput({ value, onChange, disabled, autoFocus, length = 6, label = 'Verification code' }: { value: string; onChange: (v: string) => void; disabled?: boolean; autoFocus?: boolean; length?: number; label?: string }) {
  const refs = useRef<Array<HTMLInputElement | null>>([]);
  useEffect(() => {
    if (autoFocus) refs.current[0]?.focus();
  }, [autoFocus]);
  const set = (i: number, digit: string) => {
    const chars = value.padEnd(length, ' ').split('');
    chars[i] = digit || ' ';
    onChange(chars.join('').replace(/\s+$/, ''));
  };
  return (
    <div role="group" aria-label={label} className="flex justify-between gap-2">
      {Array.from({ length }, (_, i) => (
        <input
          key={i}
          ref={(el) => {
            refs.current[i] = el;
          }}
          inputMode="numeric"
          autoComplete={i === 0 ? 'one-time-code' : 'off'}
          aria-label={`Digit ${i + 1}`}
          maxLength={length}
          disabled={disabled}
          value={value[i]?.trim() ?? ''}
          onChange={(e) => {
            const digits = e.target.value.replace(/\D/g, '');
            if (digits.length > 1) {
              onChange(digits.slice(0, length));
              refs.current[Math.min(digits.length, length) - 1]?.focus();
              return;
            }
            set(i, digits);
            if (digits && i < length - 1) refs.current[i + 1]?.focus();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Backspace' && !value[i]?.trim() && i > 0) refs.current[i - 1]?.focus();
          }}
          className="h-14 w-full rounded-xl border border-line bg-bg-2 text-center font-stat text-2xl text-ink focus:border-brand-2 focus:outline-none focus:ring-2 focus:ring-brand-2/30"
        />
      ))}
    </div>
  );
}

/** Lightweight modal built on the native <dialog> element (focus trap + Esc handled by the browser). */
const MODAL_WIDTH = { md: 'w-[min(92vw,32rem)]', lg: 'w-[min(94vw,44rem)]', xl: 'w-[min(96vw,64rem)]' } as const;

export function Modal({ open, onClose, title, children, size = 'md' }: { open: boolean; onClose: () => void; title: string; children: ReactNode; size?: keyof typeof MODAL_WIDTH }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} onClose={(e) => { if (e.target === e.currentTarget) onClose(); }} aria-labelledby={titleId} className={`m-auto max-h-[92dvh] ${MODAL_WIDTH[size]} overflow-y-auto rounded-2xl border border-line bg-card p-0 text-ink backdrop:bg-black/70 backdrop:backdrop-blur-sm`}>
      <div className="p-6">
        <div className="mb-4 flex items-start justify-between gap-4">
          <h2 id={titleId} className="text-lg font-semibold">{title}</h2>
          <button type="button" onClick={onClose} className="rounded-lg px-2 text-muted hover:text-ink" aria-label="Close">
            ✕
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
