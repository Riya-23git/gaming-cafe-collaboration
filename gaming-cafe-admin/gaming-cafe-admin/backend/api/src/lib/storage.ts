import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DeleteObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { env } from '../config/env.js';

/**
 * Object storage abstraction. Keys are always tenant-prefixed (tenants/{id}/…, see tenancy/keys.ts).
 *  - local: files on disk, served by the API at /api/files/{key} (development, single-server installs)
 *  - s3:    any S3-compatible store (Cloudflare R2 recommended) behind a CDN
 */
export interface StorageDriver {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  remove(key: string): Promise<void>;
  publicUrl(key: string): string;
}

const SAFE_KEY = /^tenants\/[a-z0-9]+\/[a-z-]+\/\d{4}\/\d{2}\/[A-Za-z0-9_-]+\.(webp|jpg|jpeg|png|avif|pdf|mp4|webm)$/;

export function assertSafeKey(key: string): void {
  if (!SAFE_KEY.test(key)) throw new RangeError('Invalid storage key');
}

class LocalStorage implements StorageDriver {
  private root = resolve(apiRoot(), env().LOCAL_STORAGE_DIR);
  path(key: string): string {
    assertSafeKey(key);
    const p = resolve(this.root, key);
    if (!p.startsWith(this.root + sep)) throw new RangeError('Invalid storage key');
    return p;
  }
  async put(key: string, body: Buffer): Promise<void> {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, body);
  }
  async remove(key: string): Promise<void> {
    await rm(this.path(key), { force: true });
  }
  read(key: string): Promise<Buffer> {
    return readFile(this.path(key));
  }
  publicUrl(key: string): string {
    return `/api/files/${key}`;
  }
}

class S3Storage implements StorageDriver {
  private client: S3Client;
  private bucket: string;
  constructor() {
    const e = env();
    if (!e.S3_BUCKET || !e.S3_ACCESS_KEY_ID || !e.S3_SECRET_ACCESS_KEY || !e.STORAGE_PUBLIC_BASE_URL) {
      throw new Error('STORAGE_DRIVER=s3 requires S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY and STORAGE_PUBLIC_BASE_URL');
    }
    this.bucket = e.S3_BUCKET;
    this.client = new S3Client({
      region: e.S3_REGION,
      ...(e.S3_ENDPOINT ? { endpoint: e.S3_ENDPOINT } : {}),
      credentials: { accessKeyId: e.S3_ACCESS_KEY_ID, secretAccessKey: e.S3_SECRET_ACCESS_KEY },
    });
  }
  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    assertSafeKey(key);
    await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: contentType, CacheControl: 'public, max-age=31536000, immutable' }));
  }
  async remove(key: string): Promise<void> {
    assertSafeKey(key);
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
  publicUrl(key: string): string {
    return `${env().STORAGE_PUBLIC_BASE_URL!.replace(/\/$/, '')}/${key}`;
  }
}

let driver: StorageDriver | undefined;
export function storage(): StorageDriver {
  driver ??= env().STORAGE_DRIVER === 's3' ? new S3Storage() : new LocalStorage();
  return driver;
}

export function localStorage(): LocalStorage | null {
  const s = storage();
  return s instanceof LocalStorage ? s : null;
}

/**
 * The API package folder (the nearest one holding package.json, found from this module: src/lib in dev, dist when
 * built). A relative LOCAL_STORAGE_DIR such as "./storage" resolves against it, so uploads and the logo are found
 * however the API is started (pnpm from the repo root, a process manager, `node dist/server.js` from elsewhere).
 * Absolute paths (e.g. /data/storage in Docker, or a folder shared by two APIs) are used as given.
 */
function apiRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (existsSync(join(dir, 'package.json'))) return dir;
    const up = dirname(dir);
    if (up === dir) return process.cwd();
    dir = up;
  }
}
