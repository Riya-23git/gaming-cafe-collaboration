import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import express, { Router } from 'express';
import sharp, { type Metadata } from 'sharp';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { localStorage, storage } from '../../lib/storage.js';
import { rateLimit } from '../../http/middleware/rate-limit.js';
import { sendOk } from '../../http/response.js';
import { requireTenant, requireTenantId } from '../../tenancy/context.js';
import { tenantStorageKey } from '../../tenancy/keys.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { audit } from '../audit/audit.js';
import { currentStaff, requirePermission } from '../auth/middleware.js';

/**
 * Image uploads: raw body (no multipart parser), max 8 MB.
 *  1. Type detected from the file's magic bytes (Content-Type is not trusted); SVG is never accepted.
 *  2. Sharp decodes with a pixel limit, auto-rotates, strips EXIF/GPS metadata and writes WebP
 *     variants (480/960/1600/2400 px wide, never upscaled).
 *  3. The plan's storage quota is enforced; the record lands in file_uploads under tenants/{id}/….
 */
export const uploadsRouter: Router = Router();

const MAX_BYTES = 8 * 1024 * 1024;
const WIDTHS = [480, 960, 1600, 2400];
const PURPOSES = [
  'station',
  'game',
  'menu',
  'branding',
  'hero',
  'gallery',
  'experience',
  'og',
  'blog',
  'tournament',
  'event',
  'offer',
] as const;

export function sniffImage(buf: Buffer): 'jpeg' | 'png' | 'webp' | 'avif' | 'gif' | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return 'png';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP')
    return 'webp';
  if (
    buf.toString('ascii', 4, 8) === 'ftyp' &&
    ['avif', 'avis'].includes(buf.toString('ascii', 8, 12))
  )
    return 'avif';
  if (buf.toString('ascii', 0, 4) === 'GIF8') return 'gif';
  return null;
}

uploadsRouter.post(
  '/uploads',
  requirePermission('dashboard:view'),
  rateLimit({
    name: 'uploads',
    limit: 120,
    windowSeconds: 3600,
    key: () => 'tenant',
    onRedisError: 'open',
  }),
  express.raw({ type: () => true, limit: MAX_BYTES }),
  async (req, res) => {
    const purpose = z.enum(PURPOSES).parse(req.query.purpose);
    const body = req.body as unknown;
    if (!Buffer.isBuffer(body) || body.length === 0)
      throw new AppError('BAD_REQUEST', 'Send the image as the request body');
    const kind = sniffImage(body);
    if (!kind)
      throw new AppError(
        'VALIDATION_FAILED',
        'Only JPEG, PNG, WebP, AVIF or GIF images are allowed',
      );

    let meta: Metadata;
    try {
      meta = await sharp(body, { limitInputPixels: 50_000_000 }).metadata();
    } catch {
      throw new AppError('VALIDATION_FAILED', 'This image could not be read');
    }
    if (!meta.width || !meta.height || meta.width < 64 || meta.height < 64)
      throw new AppError('VALIDATION_FAILED', 'Image must be at least 64×64 pixels');

    const widths = [
      ...new Set([...WIDTHS.filter((w) => w < meta.width!), Math.min(meta.width, 2400)]),
    ].sort((a, b) => a - b);
    let outputs: Array<{ width: number; height: number; data: Buffer }>;
    try {
      outputs = await Promise.all(
        widths.map(async (w) => {
          const out = await sharp(body, { limitInputPixels: 50_000_000, animated: false })
            .rotate()
            .resize({ width: w, withoutEnlargement: true })
            .webp({ quality: 80 })
            .toBuffer({ resolveWithObject: true });
          return { width: out.info.width, height: out.info.height, data: out.data };
        }),
      );
    } catch {
      // Header parsed but pixel data is corrupt/truncated.
      throw new AppError('VALIDATION_FAILED', 'This image could not be read');
    }
    const totalBytes = outputs.reduce((n, o) => n + o.data.length, 0);

    const db = tenantDb();
    const limitMb = requireTenant().plan?.limits.storageLimitMb ?? 0;
    const used = (await db.fileUpload.aggregate({ _sum: { sizeBytes: true } }))._sum.sizeBytes ?? 0;
    if (used + totalBytes > limitMb * 1024 * 1024)
      throw new AppError(
        'PLAN_LIMIT_REACHED',
        `Storage limit of ${limitMb} MB reached. Delete unused images or upgrade your plan.`,
      );

    const id = randomBytes(10).toString('hex');
    const variants: Array<{
      width: number;
      height: number;
      key: string;
      url: string;
      bytes: number;
    }> = [];
    try {
      for (const o of outputs) {
        const key = tenantStorageKey(purpose, `${id}-${o.width}`, 'webp');
        await storage().put(key, o.data, 'image/webp');
        variants.push({
          width: o.width,
          height: o.height,
          key,
          url: storage().publicUrl(key),
          bytes: o.data.length,
        });
      }
    } catch (err) {
      logger.error({ err }, 'upload storage failed');
      await Promise.allSettled(variants.map((v) => storage().remove(v.key)));
      throw new AppError('SERVICE_UNAVAILABLE', 'Could not store the image. Please try again.');
    }
    const largest = variants[variants.length - 1]!;
    const row = await db.fileUpload.create({
      data: {
        tenantId: requireTenantId(),
        storageKey: largest.key,
        originalName: String(req.query.name ?? `${purpose}.${kind}`).slice(0, 255),
        mimeType: 'image/webp',
        sizeBytes: totalBytes,
        width: largest.width,
        height: largest.height,
        variants: variants.map(({ width, height, url, bytes, key }) => ({
          width,
          height,
          url,
          bytes,
          key,
        })),
        purpose,
        uploadedById: currentStaff().staffId,
      },
    });
    await audit({
      action: 'file.uploaded',
      entityType: 'file_upload',
      entityId: row.id,
      after: { purpose, bytes: totalBytes },
    });
    sendOk(
      res,
      {
        id: row.id,
        url: largest.url,
        width: largest.width,
        height: largest.height,
        variants: variants.map(({ width, url }) => ({ width, url })),
      },
      undefined,
      201,
    );
  },
);

/**
 * Clip uploads for games and stations (Games / Stations → Video): raw body, MP4 or WebM, max 40 MB.
 * The type comes from the file's magic bytes (not Content-Type); the file is stored as sent (no re-encoding) and
 * counts against the plan's storage quota like images.
 */
const MAX_VIDEO_BYTES = 40 * 1024 * 1024;
const VIDEO_PURPOSES = ['station', 'game'] as const;

export function sniffVideo(buf: Buffer): 'mp4' | 'webm' | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'webm';
  if (buf.toString('ascii', 4, 8) === 'ftyp') {
    const brand = buf.toString('ascii', 8, 12);
    // ISO base media: avif/heic are images, not clips.
    if (['avif', 'avis', 'heic', 'heix', 'mif1', 'msf1'].includes(brand)) return null;
    return 'mp4';
  }
  return null;
}

uploadsRouter.post(
  '/uploads/video',
  requirePermission('dashboard:view'),
  rateLimit({ name: 'uploads-video', limit: 30, windowSeconds: 3600, key: () => 'tenant', onRedisError: 'open' }),
  express.raw({ type: () => true, limit: MAX_VIDEO_BYTES }),
  async (req, res) => {
    const purpose = z.enum(VIDEO_PURPOSES).parse(req.query.purpose);
    const body = req.body as unknown;
    if (!Buffer.isBuffer(body) || body.length === 0) throw new AppError('BAD_REQUEST', 'Send the video as the request body');
    const kind = sniffVideo(body);
    if (!kind) throw new AppError('VALIDATION_FAILED', 'Only MP4 or WebM videos are allowed');

    const db = tenantDb();
    const limitMb = requireTenant().plan?.limits.storageLimitMb ?? 0;
    const used = (await db.fileUpload.aggregate({ _sum: { sizeBytes: true } }))._sum.sizeBytes ?? 0;
    if (used + body.length > limitMb * 1024 * 1024)
      throw new AppError('PLAN_LIMIT_REACHED', `Storage limit of ${limitMb} MB reached. Delete unused files or upgrade your plan.`);

    const mime = kind === 'mp4' ? 'video/mp4' : 'video/webm';
    const key = tenantStorageKey(purpose, randomBytes(10).toString('hex'), kind);
    try {
      await storage().put(key, body, mime);
    } catch (err) {
      logger.error({ err }, 'video upload storage failed');
      throw new AppError('SERVICE_UNAVAILABLE', 'Could not store the video. Please try again.');
    }
    const url = storage().publicUrl(key);
    const row = await db.fileUpload.create({
      data: {
        tenantId: requireTenantId(),
        storageKey: key,
        originalName: String(req.query.name ?? `${purpose}.${kind}`).slice(0, 255),
        mimeType: mime,
        sizeBytes: body.length,
        width: null,
        height: null,
        variants: [],
        purpose,
        uploadedById: currentStaff().staffId,
      },
    });
    await audit({ action: 'file.uploaded', entityType: 'file_upload', entityId: row.id, after: { purpose, bytes: body.length, kind } });
    sendOk(res, { id: row.id, url }, undefined, 201);
  },
);

uploadsRouter.get('/uploads', requirePermission('dashboard:view'), async (req, res) => {
  const purpose = z.enum(PURPOSES).optional().parse(req.query.purpose);
  const db = tenantDb();
  const [rows, used] = await Promise.all([
    db.fileUpload.findMany({
      where: purpose ? { purpose } : {},
      orderBy: { createdAt: 'desc' },
      take: 100,
    }),
    db.fileUpload.aggregate({ _sum: { sizeBytes: true } }),
  ]);
  sendOk(res, {
    usedBytes: used._sum.sizeBytes ?? 0,
    limitBytes: (requireTenant().plan?.limits.storageLimitMb ?? 0) * 1024 * 1024,
    items: rows.map((r) => ({
      id: r.id,
      purpose: r.purpose,
      url: storage().publicUrl(r.storageKey),
      width: r.width,
      height: r.height,
      sizeBytes: r.sizeBytes,
      createdAt: r.createdAt.toISOString(),
    })),
  });
});

/** Public file serving for the local driver (S3/R2 files are served by the CDN). */
export const filesRouter: Router = Router();
filesRouter.get(/^\/(tenants\/.+)$/, async (req, res, next) => {
  const local = localStorage();
  if (!local) return next();
  const key = (req.params as unknown as Record<string, string>)[0] ?? '';
  // Clips: stream with HTTP Range support so browsers can play and seek (Safari requires ranges).
  const video = /\.(mp4|webm)$/.exec(key)?.[1];
  if (video) {
    try {
      const path = local.path(key);
      const { size } = await stat(path);
      res.setHeader('Content-Type', video === 'mp4' ? 'video/mp4' : 'video/webm');
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
      if (m && (m[1] || m[2])) {
        const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
        const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
        if (start >= size || start > end) {
          res.status(416).setHeader('Content-Range', `bytes */${size}`).end();
          return;
        }
        res.status(206).setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
        res.setHeader('Content-Length', String(end - start + 1));
        createReadStream(path, { start, end }).pipe(res);
        return;
      }
      res.setHeader('Content-Length', String(size));
      createReadStream(path).pipe(res);
    } catch {
      res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: 'File not found' } });
    }
    return;
  }
  try {
    const buf = await local.read(key);
    const ext = key.slice(key.lastIndexOf('.') + 1);
    const types: Record<string, string> = { webp: 'image/webp', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', avif: 'image/avif' };
    res.setHeader('Content-Type', types[ext] ?? 'application/octet-stream');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(buf);
  } catch {
    res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: 'File not found' } });
  }
});
