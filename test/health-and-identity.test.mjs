import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import M00NJestReporter from '../index.mjs';
import { startMockIngest, fakeTest, fakeCase } from './helpers/mock-ingest.mjs';

/**
 * Two ways a whole run's results disappear without anyone being told.
 *
 * Categories 2 and 7 of the failure-mode checklist.
 */

let mock;
let messages;

beforeEach(async () => {
  mock = await startMockIngest();
  messages = [];
});

afterEach(async () => {
  await mock.close();
});

function reporter(options = {}) {
  const r = new M00NJestReporter({}, { serverUrl: mock.url, apiKey: 'm00n_test_key', ...options });
  r.log = (level, ...rest) => messages.push(`${level}: ${rest.join(' ')}`);
  return r;
}

const RESULTS = {
  numFailedTests: 0, numPassedTests: 1, numTotalTests: 1,
  numFailedTestSuites: 0, numPassedTestSuites: 1, numTotalTestSuites: 1,
  wasInterrupted: false, testResults: [], startTime: 0,
};

// -------------------------------------------------------------- the probe

test('a 404 on the probe path does not silence a run the server accepts', async () => {
  // The shape a reverse proxy forwarding only /api/* produces, and the shape of
  // any server that simply does not implement the path. run/start succeeds, so
  // there IS a launch - and the reporter used to disable itself anyway and leave
  // it empty forever.
  mock.route('/healthz', 404, { error: 'not found' });

  const r = reporter();
  await r.onRunStart({ numTotalTestSuites: 1 });

  assert.equal(r.disabled, false, `a run the server accepted must be reported: ${messages.join(' | ')}`);
  assert.ok(r.runId, 'and it must have a run id');
});

test('an SPA shell answering 200 is not taken for a healthy service', async () => {
  // The reason a status-only probe survived so long: the cloud answers an
  // unrouted path with the app shell and a 200, so the gate passes against a
  // service it never reached. Fail-closed and fail-open at the same time.
  mock.route('/healthz', 200, '<!doctype html><html></html>', 'text/html');
  mock.route('/api/ingest/health', 404, { error: 'not found' });
  mock.route('/run/start', 500, { error: 'boom' });

  const r = reporter();
  await r.onRunStart({ numTotalTestSuites: 1 });

  assert.ok(
    messages.some((m) => m.toLowerCase().includes('unavailable')),
    `the user should be told the server is unreachable, not just that run/start failed: ${messages.join(' | ')}`
  );
});

test('a probe that fails is not what decides whether reporting happens', async () => {
  mock.route('/healthz', 503, { error: 'down' });
  mock.route('/api/ingest/health', 503, { error: 'down' });

  const r = reporter();
  await r.onRunStart({ numTotalTestSuites: 1 });

  assert.equal(mock.countOf('/run/start'), 1, 'run/start is what decides, so it must be attempted');
});

// ------------------------------------------------------------- identity

test('two tests with the same name in different files both arrive', async () => {
  // activeTestCases was keyed on fullName alone, and Jest reuses names across
  // files constantly - "renders", "returns 200", "throws on bad input". The
  // second start overwrote the first, so the first test's result was posted
  // against the second test's id and the first was never completed at all: one
  // wrong result, one test hanging in the dashboard forever.
  const r = reporter();
  await r.onRunStart({ numTotalTestSuites: 2 });

  const fileA = fakeTest('x', '/repo/src/one.test.js');
  const fileB = fakeTest('x', '/repo/src/two.test.js');
  const sameName = fakeCase('renders');

  await r.onTestCaseStart?.(fileA, sameName);
  await r.onTestCaseStart?.(fileB, sameName);
  await r.onTestCaseResult?.(fileA, { ...sameName, status: 'passed' });
  await r.onTestCaseResult?.(fileB, { ...sameName, status: 'failed', failureMessages: ['nope'] });
  await r.onRunComplete(new Set(), RESULTS);

  const starts = mock.requests.filter((q) => q.url.includes('/test/start'));
  const completes = mock.requests.filter((q) => q.url.includes('/test/complete'));

  assert.equal(starts.length, 2, 'both tests should have started');
  assert.equal(completes.length, 2, 'and both should have completed');

  const startedIds = new Set(starts.map((q) => q.body?.testId));
  const completedIds = new Set(completes.map((q) => q.body?.testId));
  assert.deepEqual([...completedIds].sort(), [...startedIds].sort(),
    'each result must be reported against the id its own test started with');
});

test('a name that repeats in the same file is still one test per occurrence', async () => {
  // The other direction: keying too widely would merge or duplicate legitimately
  // distinct runs of the same describe block.
  const r = reporter();
  await r.onRunStart({ numTotalTestSuites: 1 });

  const file = fakeTest('x', '/repo/src/one.test.js');
  const first = { ...fakeCase('renders', ['suite A']) };
  const second = { ...fakeCase('renders', ['suite B']) };

  await r.onTestCaseStart?.(file, first);
  await r.onTestCaseStart?.(file, second);
  await r.onTestCaseResult?.(file, first);
  await r.onTestCaseResult?.(file, second);
  await r.onRunComplete(new Set(), RESULTS);

  assert.equal(mock.requests.filter((q) => q.url.includes('/test/complete')).length, 2);
});
