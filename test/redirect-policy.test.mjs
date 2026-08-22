import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import M00NJestReporter from '../index.mjs';
import { startMockIngest } from '../test-helpers/mock-ingest.mjs';

/**
 * Where the API key is allowed to go.
 *
 * The key travels in X-API-Key, a custom header, and a custom header is NOT
 * stripped on a cross-origin redirect the way Authorization is. So whoever
 * answers for the configured server can name any host in a Location and be
 * handed the key that writes to the user's project. The ingest API never
 * redirects, so the only correct answer is to refuse.
 *
 * The second server here is the redirect target, and every assertion is that it
 * received nothing at all.
 */

let ingest;
let elsewhere;

beforeEach(async () => {
  ingest = await startMockIngest();
  elsewhere = await startMockIngest();
});

afterEach(async () => {
  await ingest.close();
  await elsewhere.close();
});

function reporter(options = {}) {
  const r = new M00NJestReporter({}, {
    serverUrl: ingest.url,
    apiKey: 'm00n_secret_key',
    maxRetries: 1,
    ...options,
  });
  r.log = () => {};
  return r;
}

/** Long enough for a followed redirect to have landed, short enough to be free. */
async function settle() {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 10));
}

// ------------------------------------------------------------------- post

for (const status of [301, 302, 307, 308]) {
  test(`a ${status} from the ingest host does not carry the key to the target`, async () => {
    ingest.redirect('/run/start', `${elsewhere.url}/api/ingest/v2/run/start`, status);

    const r = reporter();
    const resp = await r.http.post('/api/ingest/v2/run/start', { name: 'run' });

    assert.equal(elsewhere.requests.length, 0,
      `the key reached the redirect target: ${JSON.stringify(elsewhere.requests[0]?.headers)}`);
    assert.ok(resp.error, 'and the refusal is reported rather than swallowed');
  });
}

test('a redirect to the same origin is refused too', async () => {
  // Same-origin is not safe by construction: the first hop only has to be
  // same-origin, and nothing stops the second from leaving.
  ingest.redirect('/run/start', `${ingest.url}/api/ingest/v2/somewhere-else`, 307);

  const r = reporter();
  const resp = await r.http.post('/api/ingest/v2/run/start', {});

  assert.ok(resp.error);
  assert.equal(ingest.countOf('/somewhere-else'), 0);
});

// ------------------------------------------------------------------- fire

test('the fire-and-forget path does not carry the key to a redirect target', async () => {
  // fire() swallows every error by design, so a leak here is the one that would
  // never be noticed.
  ingest.redirect('/step', `${elsewhere.url}/api/ingest/v2/step`, 307);

  const r = reporter();
  r.http.fire('/api/ingest/v2/step', { step: 'one' });
  await settle();

  assert.equal(elsewhere.requests.length, 0,
    `the key reached the redirect target: ${JSON.stringify(elsewhere.requests[0]?.headers)}`);
});

// ------------------------------------------------------------------ probe

test('the health probe does not follow a redirect', async () => {
  // It carries no key, but it is the first request the reporter makes and it
  // decides the server URL is real. Following a bounce points that judgement at
  // a host the user never configured.
  ingest.redirect('/health', `${elsewhere.url}/healthz`, 307);

  const r = reporter();
  const healthy = await r.probeHealth();

  assert.equal(elsewhere.requests.length, 0);
  assert.equal(healthy, false, 'a server that bounces the probe is not a healthy server');
});

// --------------------------------------------------------- the other direction

test('an ordinary request is untouched by the redirect policy', async () => {
  const r = reporter();
  const resp = await r.http.post('/api/ingest/v2/run/start', {});

  assert.equal(resp.runId, 'run-mock');
  assert.equal(ingest.lastOf('/run/start').headers['x-api-key'], 'm00n_secret_key');
});

test('an ordinary health probe still passes', async () => {
  const r = reporter();
  assert.equal(await r.probeHealth(), true);
});

test('an ordinary fire still arrives', async () => {
  const r = reporter();
  r.http.fire('/api/ingest/v2/step', { step: 'one' });
  await settle();

  assert.equal(ingest.countOf('/step'), 1);
  assert.equal(ingest.lastOf('/step').headers['x-api-key'], 'm00n_secret_key');
});
