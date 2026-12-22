import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { fail, uuid } from './errors.mjs';

// Website-private immutable records only. No TTL: expiring a reservation would
// make a timeout replay capable of allocating a second public path.
export function createReceipts(objects) {
  async function once(key, value) {
    try {
      if (await objects.putIfAbsent(key, value)) return value;
    } catch (error) {
      // An immutable write may have reached storage before the connection
      // closed. Only the existing winner can resolve it. Never resend here.
      if (!['R2_TIMEOUT', 'R2_CONNECTION', 'R2_UNAVAILABLE'].includes(error?.reason)) throw error;
      const winner = await objects.get(key);
      if (winner) return winner;
      throw error;
    }
    const existing = await objects.get(key);
    if (!existing) fail(503);
    return existing;
  }
  return {
    async check() {
      // One constant object outside the reservation and asset namespaces.
      // A conditional PUT still checks write access when it already exists.
      const key = 'checks/receipts';
      await objects.putIfAbsent(key, { version: 1 });
      const saved = await objects.get(key);
      if (saved?.version !== 1 || Object.keys(saved).length !== 1) fail(503, 'R2_RECORD_INVALID');
    },
    async reserve(kind, key, digest, allocate) {
      // Two kinds only. A batch of images reserves under 'asset' and a removal
      // under 'publish', each with its own random key: a new namespace would
      // add a point lookup to isPrivateIdentifier below for every identifier
      // checked, and these keys are already covered by the two it reads.
      if (!['asset', 'publish'].includes(kind) || !uuid(key) || !/^[a-f0-9]{64}$/.test(digest)) fail();
      const path = `requests/${kind}/${key}`;
      let record = await objects.get(path);
      if (!record) record = await once(path, { digest, plan: await allocate() });
      // The same request key came back carrying different content: honouring
      // it would publish two different copies under one reservation.
      if (record.digest !== digest) fail(409, 'REQUEST_REUSED');
      return record.plan;
    },
    getCandidate: (kind, key) => objects.get(`candidates/${kind}/${key}`),
    saveCandidate: (kind, key, candidate) => once(`candidates/${kind}/${key}`, candidate),
    getResult: (kind, key) => objects.get(`results/${kind}/${key}`),
    saveResult: (kind, key, result) => once(`results/${kind}/${key}`, result),
    getArticle: id => { if (!uuid(id)) fail(); return objects.get(`articles/${id}`); },
    saveArticle: (id, record) => { if (!uuid(id)) fail(); return once(`articles/${id}`, record); },
    getAsset: id => { if (!uuid(id)) fail(); return objects.get(`assets/${id}`); },
    saveAsset: (id, record) => { if (!uuid(id)) fail(); return once(`assets/${id}`, record); },
    async isPrivateIdentifier(id) {
      if (!uuid(id)) fail();
      // Point lookups only: no bucket listing, forum context or private record
      // contents escape this boolean boundary. Public article IDs are excluded.
      // The seven point lookups run together; one after another they made a
      // publication naming every published term take longer than the forum waits.
      const found = await Promise.all(['assets', 'requests/asset', 'requests/publish', 'candidates/asset', 'candidates/publish', 'results/asset', 'results/publish']
        .map(namespace => objects.get(`${namespace}/${id}`)));
      // Storage errors propagate so a failed check is never treated as absence.
      return found.some(record => record !== null);
    },
  };
}

// Never return SDK messages, identifiers, response bodies or bucket names.
function storageFailure(error, write) {
  const status = error?.$metadata?.httpStatusCode;
  const code = error?.Code || error?.code || error?.name;
  if (code === 'NoSuchBucket') fail(503, 'R2_BUCKET_MISSING');
  if (['InvalidAccessKeyId', 'ExpiredToken', 'InvalidToken', 'InvalidSecurity', 'Unauthorized'].includes(code) || status === 401) fail(503, 'R2_AUTH');
  if (code === 'SignatureDoesNotMatch' || code === 'RequestTimeTooSkewed') fail(503, 'R2_SIGNATURE');
  if (status === 403 || code === 'AccessDenied') fail(503, write ? 'R2_WRITE_DENIED' : 'R2_READ_DENIED');
  if (status === 429 || code === 'SlowDown' || code === 'TooManyRequests') fail(503, 'R2_RATE_LIMIT');
  if (['ETIMEDOUT', 'TimeoutError', 'AbortError', 'RequestTimeout'].includes(code) || status === 408 || status === 504) fail(503, 'R2_TIMEOUT');
  if (['ECONNRESET', 'EAI_AGAIN', 'ENOTFOUND', 'ECONNREFUSED', 'EPIPE', 'ERR_TLS_CERT_ALTNAME_INVALID'].includes(code)) fail(503, 'R2_CONNECTION');
  fail(503, 'R2_UNAVAILABLE');
}

const recordLimit = 32768;
const transient = new Set(['ECONNRESET', 'EAI_AGAIN', 'EPIPE']);

// Only the SDK client (remote transport) is injectable. Conditional PutObject is
// the cross-invocation reservation, not a process-local Map or check-then-write.
export function createR2Objects({ client, bucket }) {
  return {
    async get(key) {
      let result;
      for (let attempt = 0; ; attempt++) {
        try {
          result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: `publishing/v1/${key}` }));
          break;
        } catch (error) {
          // A missing bucket, proxy 404 or refused read is not an empty ledger.
          const status = error?.$metadata?.httpStatusCode;
          if ((error?.Code ?? error?.name) === 'NoSuchKey' && (status === undefined || status === 404)) return null;
          if (attempt === 0 && !status && transient.has(error?.code)) continue;
          storageFailure(error, false);
        }
      }
      if (result.ContentLength > recordLimit || !result.Body) {
        result.Body?.destroy?.();
        fail(503, 'R2_RECORD_INVALID');
      }
      let text, record;
      try { text = await result.Body.transformToString(); } catch (error) { storageFailure(error, false); }
      if (Buffer.byteLength(text) > recordLimit) fail(503, 'R2_RECORD_INVALID');
      try { record = JSON.parse(text); } catch { fail(503, 'R2_RECORD_INVALID'); }
      if (!record || typeof record !== 'object' || Array.isArray(record)) fail(503, 'R2_RECORD_INVALID');
      return record;
    },
    async putIfAbsent(key, value) {
      const body = JSON.stringify(value);
      if (Buffer.byteLength(body) > recordLimit) fail(503, 'R2_RECORD_INVALID');
      try {
        await client.send(new PutObjectCommand({ Bucket: bucket, Key: `publishing/v1/${key}`, Body: body, ContentType: 'application/json', CacheControl: 'no-store', IfNoneMatch: '*' }));
        return true;
      } catch (error) {
        if (error?.name === 'PreconditionFailed' || error?.$metadata?.httpStatusCode === 412) return false;
        storageFailure(error, true);
      }
    },
  };
}
