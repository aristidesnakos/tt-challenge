import 'dotenv/config';

function req(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (!v) throw new Error(`Missing required env var: ${name} (see .env.example)`);
  return v;
}

export const env = {
  databaseUrl: req('DATABASE_URL', 'postgres://brain:brain@localhost:5432/secondbrain'),

  s3Endpoint: req('S3_ENDPOINT', 'http://localhost:9000'),
  s3AccessKey: req('S3_ACCESS_KEY', 'minio-root'),
  s3SecretKey: req('S3_SECRET_KEY', 'minio-secret'),
  s3Bucket: req('S3_BUCKET', 'daw-corpus'),

  sqsEndpoint: req('SQS_ENDPOINT', 'http://localhost:9324'),
  sqsQueue: req('SQS_QUEUE', 'ingest'),

  anthropicModel: req('ANTHROPIC_MODEL', 'claude-sonnet-5'),
  apiPort: Number(req('API_PORT', '8787')),
};

/** Read lazily: the pipeline (ingest/embed) must run with no key present. */
export function anthropicKey(): string {
  return req('ANTHROPIC_API_KEY');
}
