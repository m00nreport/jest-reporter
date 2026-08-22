import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import M00NJestReporter from '../index.mjs';
import { startMockIngest } from './helpers/mock-ingest.mjs';

/**
 * What the transport does when the server says no.
 *
 * Categories 2, 3 and 4 of the family failure-mode checklist. Every assertion is
 * on the number of requests the mock received, because "was this retried" has no
 * other honest answer.
 *
 * The permanent-code list here is the shortest in the family - three entries
 * where the ingest service emits eleven codes a retry cannot fix - so most of
 * this file is about what that costs.
 */

let mock;
let http;

before(async () => {
  mock = await startMockIngest();
  const reporter = new M00NJestReporter({}, { serverUrl: mock.url, apiKey: 'm00n_test_key' });
  reporter.log = () => {};
  http = reporter.http;
});

after(async () => {
  await mock.close();
});

beforeEach(() => mock.reset());

// ------------------------------------------------------------------ transient

test('a transient 500 is retried and then succeeds', async () => {
  mock.failNext('/run/start', 1, 500);

  const resp = await http.post('/api/ingest/v2/run/start', {});

  assert.equal(resp.error, undefined);
  assert.equal(mock.countOf('/run/start'), 2);
});

test('a 502 from a proxy is transient', async () => {
  // The shape a load balancer produces mid-deploy. Treating it as permanent would
  // lose the call for a server that is about to come back.
  mock.failNext('/test/complete', 1, 502, 'Bad Gateway');

  await http.post('/api/ingest/v2/test/complete', {});

  assert.equal(mock.countOf('/test/complete'), 2);
});

test('a transient error that never clears gives up rather than looping', async () => {
  mock.route('/run/start', 503, { error: 'unavailable' });

  const resp = await http.post('/api/ingest/v2/run/start', {});

  assert.ok(resp.error);
  const attempts = mock.countOf('/run/start');
  assert.ok(attempts >= 2 && attempts <= 5, `expected a bounded number of attempts, got ${attempts}`);
});

// ------------------------------------------------------------------ permanent

// Every code the ingest service emits that a retry cannot fix, read off
// services/ingest. Enumerated rather than sampled, because this reporter's list
// held three of them and the missing eight each cost a full retry cycle on every
// call for the rest of the suite.
const PERMANENT = [
  'API_KEY_REQUIRED',
  'INVALID_API_KEY',
  'INVALID_API_KEY_FORMAT',
  'SUBSCRIPTION_INACTIVE',
  'RUN_ACCESS_DENIED',
  'RUN_NOT_FOUND',
  'RUN_NOT_ACTIVE',
  'RUN_ATTACHMENT_LIMIT_EXCEEDED',
  'ATTACHMENT_TOO_LARGE',
  'PRESIGN_BINDING_UNKNOWN',
  'UPLOAD_NOT_FOUND',
];

for (const code of PERMANENT) {
  test(`${code} is attempted exactly once`, async () => {
    mock.reset();
    mock.route('/test/complete', 400, { error: 'denied', code });

    const resp = await http.post('/api/ingest/v2/test/complete', {});

    assert.equal(mock.countOf('/test/complete'), 1, `${code} was retried`);
    assert.equal(resp.permanent, true, `${code} should be reported as permanent`);
  });
}

test('an unrecognised error code is still retried', async () => {
  // The safe default. Treating an unknown code as permanent would silently drop
  // data for any code the service adds later.
  mock.route('/test/complete', 500, { error: 'weird', code: 'SOMETHING_NEW' });

  await http.post('/api/ingest/v2/test/complete', {});

  assert.ok(mock.countOf('/test/complete') > 1);
});

// ------------------------------------------------------- bodies that are not ours

test('a non-JSON error body does not throw out of the client', async () => {
  // A proxy answering 413 with HTML is the common shape. In the JUnit reporter the
  // equivalent threw an unchecked exception straight into the user's test.
  mock.route('/test/complete', 413, '<html>Payload Too Large</html>', 'text/html');

  const resp = await http.post('/api/ingest/v2/test/complete', {});

  assert.ok(resp && typeof resp === 'object', 'a response object, not a throw');
});

test('a 200 with a non-JSON body does not throw either', async () => {
  mock.route('/run/end', 200, 'OK', 'text/plain');

  const resp = await http.post('/api/ingest/v2/run/end', {});

  assert.ok(resp && typeof resp === 'object');
});

test('a 200 of the wrong shape is not mistaken for a started run', async () => {
  mock.route('/run/start', 200, { unexpected: true });

  const resp = await http.post('/api/ingest/v2/run/start', {});

  assert.equal(resp.runId, undefined);
});

// --------------------------------------------------------------- the API key

test('every request carries the API key', async () => {
  await http.post('/api/ingest/v2/run/start', {});

  assert.equal(mock.lastOf('/run/start').headers['x-api-key'], 'm00n_test_key');
});

test('a body that cannot be serialized is dropped rather than thrown', async () => {
  // A circular reference in user metadata. JSON.stringify throws, and a reporter
  // that let that escape would fail the user's run over their own object graph.
  const circular = {};
  circular.self = circular;

  await assert.doesNotReject(() => http.post('/api/ingest/v2/run/end', circular));
});
