import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Express } from 'express';

/**
 * Every route the API serves, with its full path, for security sweeps and docs/api-routes.md. Express 5 keeps only
 * matcher functions on layers, so a router's mount path is found by testing every literal path passed to `.use()`
 * anywhere in src/ (app.ts and nested routers alike): the right one is the candidate the layer's matcher consumes
 * completely. Routers mounted without a path add nothing.
 */
export interface RouteEntry {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  path: string;
}

interface Layer {
  name?: string;
  matchers?: Array<(p: string) => false | { path: string }>;
  route?: { path: string | string[]; methods: Record<string, boolean> };
  handle?: { stack?: Layer[] };
}

const SRC_DIR = fileURLToPath(new URL('../../src/', import.meta.url));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return f === 'generated' ? [] : sourceFiles(p);
    return p.endsWith('.ts') ? [p] : [];
  });
}

function mountCandidates(): string[] {
  const found = sourceFiles(SRC_DIR).flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/\.use\(\s*'(\/[^']*)'/g)].map((m) => m[1]!));
  return [...new Set(found)].sort((a, b) => b.length - a.length);
}

function mountOf(layer: Layer, candidates: string[]): string {
  const match = layer.matchers?.[0];
  if (!match) return '';
  for (const c of candidates) {
    const m = match(c);
    if (m && m.path === c) return c;
  }
  return '';
}

function walk(stack: Layer[], prefix: string, out: RouteEntry[], candidates: string[]) {
  for (const l of stack) {
    if (l.route) {
      const paths = Array.isArray(l.route.path) ? l.route.path : [l.route.path];
      for (const p of paths) {
        if (typeof p !== 'string') continue;
        for (const [method, on] of Object.entries(l.route.methods)) {
          if (on && ['get', 'post', 'put', 'patch', 'delete'].includes(method)) out.push({ method: method as RouteEntry['method'], path: `${prefix}${p}`.replace(/\/+/g, '/') });
        }
      }
    } else if (l.handle?.stack) {
      walk(l.handle.stack, `${prefix}${mountOf(l, candidates)}`, out, candidates);
    }
  }
}

export function routeTable(app: Express): RouteEntry[] {
  const candidates = mountCandidates();
  const out: RouteEntry[] = [];
  const root = (app as unknown as { router: { stack: Layer[] } }).router.stack;
  for (const l of root) {
    if (l.route) walk([l], '', out, candidates);
    else if (l.handle?.stack) walk(l.handle.stack, mountOf(l, candidates), out, candidates);
  }
  const seen = new Set<string>();
  return out.filter((r) => {
    const k = `${r.method} ${r.path}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Fills `:param` segments (and regex routes are skipped by callers) with the given value. */
export const fill = (path: string, value: string) => path.replace(/:([A-Za-z_]+)(\([^)]*\))?/g, value);
