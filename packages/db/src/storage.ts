import { readFile } from 'node:fs/promises';
import {
  GetObjectCommand,
  PutBucketLifecycleConfigurationCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export interface StorageConfig {
  endpoint: string;
  publicEndpoint?: string | undefined;
  region: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
}

/** S3-compatible object storage (RustFS locally). Keys: runs/<runId>/... */
export class Storage {
  private s3: S3Client;
  private pub: S3Client;
  readonly bucket: string;
  constructor(c: StorageConfig) {
    const base = {
      region: c.region,
      forcePathStyle: true,
      credentials: { accessKeyId: c.accessKey, secretAccessKey: c.secretKey },
    };
    this.s3 = new S3Client({ ...base, endpoint: c.endpoint });
    // Presigned URLs must be signed for the host the browser uses.
    this.pub = c.publicEndpoint ? new S3Client({ ...base, endpoint: c.publicEndpoint }) : this.s3;
    this.bucket = c.bucket;
  }
  async put(key: string, body: Buffer | Uint8Array, contentType: string): Promise<void> {
    await this.s3.send(
      new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: contentType }),
    );
  }
  async putFile(key: string, path: string, contentType: string): Promise<void> {
    await this.put(key, await readFile(path), contentType);
  }
  /**
   * §5.26 artifact retention: everything under `runs/` expires after `days`. Applied by the orchestrator at
   * startup so ARTIFACT_RETENTION_DAYS is the single source of truth (the dev init script uses the default).
   */
  async ensureRetention(days: number): Promise<void> {
    await this.s3.send(
      new PutBucketLifecycleConfigurationCommand({
        Bucket: this.bucket,
        LifecycleConfiguration: {
          Rules: [
            {
              ID: 'artifact-retention',
              Status: 'Enabled',
              Filter: { Prefix: 'runs/' },
              Expiration: { Days: days },
            },
          ],
        },
      }),
    );
  }

  async url(key: string, ttlSec = 3600): Promise<string> {
    return getSignedUrl(this.pub, new GetObjectCommand({ Bucket: this.bucket, Key: key }), {
      expiresIn: ttlSec,
    });
  }
}

/** Bounded-concurrency background uploads (§5.18: concurrency 4); never throws into the run. */
export class UploadQueue {
  private active = 0;
  private waiting: (() => void)[] = [];
  private inflight = new Set<Promise<void>>();
  private readonly limit: number;
  private readonly onError: (e: unknown) => void;
  constructor(limit = 4, onError: (e: unknown) => void = () => {}) {
    this.limit = limit;
    this.onError = onError;
  }
  push(job: () => Promise<void>): void {
    const p = (async () => {
      if (this.active >= this.limit) await new Promise<void>((r) => this.waiting.push(r));
      this.active++;
      try {
        await job();
      } catch (e) {
        this.onError(e);
      } finally {
        this.active--;
        this.waiting.shift()?.();
      }
    })();
    this.inflight.add(p);
    void p.finally(() => this.inflight.delete(p));
  }
  async drain(): Promise<void> {
    while (this.inflight.size) await Promise.allSettled([...this.inflight]);
  }
}

/** Storage from the shared S3_* env vars. */
export function storageFromEnv(env: {
  S3_ENDPOINT: string;
  S3_PUBLIC_ENDPOINT?: string | undefined;
  S3_REGION: string;
  S3_BUCKET: string;
  S3_ACCESS_KEY: string;
  S3_SECRET_KEY: string;
}): Storage {
  return new Storage({
    endpoint: env.S3_ENDPOINT,
    publicEndpoint: env.S3_PUBLIC_ENDPOINT,
    region: env.S3_REGION,
    bucket: env.S3_BUCKET,
    accessKey: env.S3_ACCESS_KEY,
    secretKey: env.S3_SECRET_KEY,
  });
}
