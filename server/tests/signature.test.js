import { describe, it, expect, vi, afterEach } from 'vitest';
import crypto from 'crypto';

afterEach(() => {
  vi.resetModules();
  vi.unstubAllEnvs();
});

async function loadWithSecret(secret) {
  vi.stubEnv('WA_APP_SECRET', secret);
  vi.resetModules();
  const mod = await import('../src/services/whatsapp.js');
  return mod;
}

describe('webhook signature verification (X-Hub-Signature-256)', () => {
  it('accepts a valid HMAC-SHA256 signature', async () => {
    const wa = await loadWithSecret('my-app-secret');
    const body = JSON.stringify({ entry: [{ changes: [] }] });
    const sig = 'sha256=' + crypto.createHmac('sha256', 'my-app-secret').update(body).digest('hex');
    expect(wa.verifyWebhookSignature(Buffer.from(body), sig)).toBe(true);
  });

  it('rejects a wrong signature', async () => {
    const wa = await loadWithSecret('my-app-secret');
    const body = '{"a":1}';
    expect(wa.verifyWebhookSignature(Buffer.from(body), 'sha256=' + '0'.repeat(64))).toBe(false);
  });

  it('rejects a signature made with another secret', async () => {
    const wa = await loadWithSecret('my-app-secret');
    const body = '{"a":1}';
    const sig = 'sha256=' + crypto.createHmac('sha256', 'other-secret').update(body).digest('hex');
    expect(wa.verifyWebhookSignature(Buffer.from(body), sig)).toBe(false);
  });

  it('rejects malformed / missing headers', async () => {
    const wa = await loadWithSecret('my-app-secret');
    expect(wa.verifyWebhookSignature(Buffer.from('{}'), undefined)).toBe(false);
    expect(wa.verifyWebhookSignature(Buffer.from('{}'), 'sha1=abc')).toBe(false);
  });

  it('fails closed in production when no app secret is configured', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const wa = await loadWithSecret('');
    expect(wa.verifyWebhookSignature(Buffer.from('{}'), 'sha256=' + '0'.repeat(64))).toBe(false);
  });

  it('verify handshake accepts only the configured token', async () => {
    const wa = await loadWithSecret('s');
    expect(wa.verifyHandshake('subscribe', 'test-verify-token', '12345')).toBe('12345');
    expect(wa.verifyHandshake('subscribe', 'wrong', '12345')).toBeNull();
    expect(wa.verifyHandshake('unsubscribe', 'test-verify-token', '12345')).toBeNull();
  });
});
