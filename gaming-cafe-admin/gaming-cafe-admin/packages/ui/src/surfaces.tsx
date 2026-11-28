import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from './cn.js';

export function GlassPanel({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn('rounded-[var(--radius-card)] border border-white/10 bg-white/[0.04] shadow-2xl shadow-black/40 backdrop-blur-xl', className)}
      {...props}
    />
  );
}

export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('rounded-[var(--radius-card)] border border-line bg-card', className)} {...props} />;
}

/**
 * Layered ambient background: blurred brand orbs + fine grid + grain. Pure CSS (transform/opacity),
 * aria-hidden, and frozen automatically under prefers-reduced-motion.
 */
export function AmbientBackground({ className, children }: { className?: string; children?: ReactNode }) {
  return (
    <div aria-hidden className={cn('pointer-events-none absolute inset-0 overflow-hidden', className)}>
      <div className="absolute -left-[10%] -top-[20%] h-[60vmax] w-[60vmax] animate-orb-drift rounded-full bg-brand/25 blur-[120px]" />
      <div className="absolute -right-[15%] top-[10%] h-[50vmax] w-[50vmax] animate-orb-drift rounded-full bg-brand-2/20 blur-[120px] [animation-delay:-6s]" />
      <div className="absolute bottom-[-30%] left-[30%] h-[40vmax] w-[40vmax] animate-orb-drift rounded-full bg-brand-3/10 blur-[140px] [animation-delay:-12s]" />
      <div className="absolute inset-0 bg-[linear-gradient(rgba(255,255,255,0.035)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.035)_1px,transparent_1px)] bg-[size:56px_56px] [mask-image:radial-gradient(ellipse_at_center,black_30%,transparent_75%)]" />
      <div className="absolute inset-0 opacity-[0.06] mix-blend-overlay [background-image:url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%22160%22 height=%22160%22><filter id=%22n%22><feTurbulence type=%22fractalNoise%22 baseFrequency=%220.9%22 numOctaves=%222%22/></filter><rect width=%22100%25%22 height=%22100%25%22 filter=%22url(%23n)%22/></svg>')]" />
      {children}
    </div>
  );
}

export function StatusDot({ tone = 'success', pulse = false, className }: { tone?: 'success' | 'warning' | 'danger' | 'muted'; pulse?: boolean; className?: string }) {
  const color = { success: 'bg-success', warning: 'bg-warning', danger: 'bg-danger', muted: 'bg-muted' }[tone];
  return (
    <span className={cn('relative inline-flex h-2.5 w-2.5', className)}>
      {pulse && <span className={cn('absolute inline-flex h-full w-full animate-ping rounded-full opacity-60', color)} />}
      <span className={cn('relative inline-flex h-2.5 w-2.5 rounded-full', color)} />
    </span>
  );
}
