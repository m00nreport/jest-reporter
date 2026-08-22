import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import M00NJestReporter from '../index.mjs';
import { startMockIngest, fakeTest, fakeCase } from '../test-helpers/mock-ingest.mjs';

/**
 * How a run ends: the launch is closed, a file that never loaded is reported,
 * and nothing is left holding the event loop open.
 *
 * Everything here is about the state the dashboard is left in when something
 * goes wrong mid-run - which is precisely when the user goes to look at it.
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

function results(overrides = {}) {
  return {
    numFailedTests: 0, numPassedTests: 1, numTotalTests: 1,
    numFailedTestSuites: 0, numPassedTestSuites: 1, numTotalTestSuites: 1,
    wasInterrupted: false, testResults: [], startTime: 0,
    ...overrides,
  };
}

// ------------------------------------------------- the breaker and run/end

test('a run the breaker gave up on is still closed', async () => {
  // The breaker stops the suite waiting on a dead server, but the launch it
  // already opened stays "Running" until run/end closes it, and nothing in the
  // UI can close it instead. A rolling deploy during a long suite is enough to
  // trip the breaker.
  const r = reporter();
  await r.onRunStart({ numTotalTestSuites: 1 });
  assert.ok(r.runId, 'precondition: the run started');

  mock.route('/test/complete', 503, { error: 'service unavailable' });
  const file = fakeTest('x', '/repo/src/one.test.js');
  for (let i = 0; i < 6; i += 1) {
    const testCase = fakeCase(`t${i}`);
    await r.onTestCaseStart?.(file, testCase);
    await r.onTestCaseResult?.(file, testCase);
  }
  await Promise.allSettled(r.pendingOperations);
  assert.equal(r.disabled, true, 'precondition: the breaker tripped');

  await r.onRunComplete(new Set(), results());

  assert.equal(mock.countOf('/run/end'), 1,
    `the launch must be closed even when reporting was abandoned: ${messages.join(' | ')}`);
});

test('a reporter disabled for missing configuration stays disabled', async () => {
  // onRunStart clears `disabled` so a watch session recovers from a transient
  // outage. A missing key is not transient, so it has to survive that reset:
  // every fork of a public repository without secrets is in this state.
  const r = new M00NJestReporter({}, { serverUrl: mock.url, apiKey: '' });
  r.log = (level, ...rest) => messages.push(`${level}: ${rest.join(' ')}`);
  assert.equal(r.disabled, true, 'precondition: no key means disabled');

  await r.onRunStart({ numTotalTestSuites: 1 });
  await r.onRunComplete(new Set(), results());

  assert.equal(mock.requests.length, 0,
    `a reporter that said it was disabled must not talk to the server: ${JSON.stringify(mock.requests.map((q) => q.url))}`);
});

test('watch mode still recovers a run disabled by a server that came back', async () => {
  // The other direction, and the reason the reset exists: a transient outage
  // must not disable reporting for the rest of the watch session.
  const r = reporter();
  await r.onRunStart({ numTotalTestSuites: 1 });
  r.disabled = true;

  await r.onRunComplete(new Set(), results());
  await r.onRunStart({ numTotalTestSuites: 1 });

  assert.equal(r.disabled, false, 'a run-time failure must not outlive its run');
});

// -------------------------------------------------- a file that never loads

test('a test file that fails to load is reported, not silently missing', async () => {
  // A syntax error or a bad import means Jest never calls onTestCaseStart for
  // anything in the file. Without a synthetic result the launch simply has fewer
  // tests than the run before it, with no indication that a file died.
  const r = reporter();
  await r.onRunStart({ numTotalTestSuites: 1 });

  const file = fakeTest('x', '/repo/src/broken.test.js');
  r.onTestResult?.(file, {
    testFilePath: '/repo/src/broken.test.js',
    testResults: [],
    testExecError: { message: "Cannot find module './missing'", stack: 'at Object.<anonymous>' },
    failureMessage: "Cannot find module './missing'",
    perfStats: { runtime: 12 },
  }, results({ numFailedTestSuites: 1, numTotalTests: 0, numPassedTests: 0 }));

  await Promise.allSettled(r.pendingOperations);

  const completes = mock.requests.filter((q) => q.url.includes('/test/complete'));
  assert.equal(completes.length, 1,
    `the failure must reach the dashboard: ${messages.join(' | ')}`);
  assert.equal(completes[0].body.status, 'failed');
  assert.match(JSON.stringify(completes[0].body), /missing/,
    'and it must carry the reason the file did not load');
});

test('a file that loaded fine adds nothing extra', async () => {
  // The other direction: a suite-level report is emitted only when the file
  // itself failed, or every ordinary run gains a phantom test per file.
  const r = reporter();
  await r.onRunStart({ numTotalTestSuites: 1 });

  const file = fakeTest('x', '/repo/src/ok.test.js');
  const testCase = fakeCase('works');
  await r.onTestCaseStart?.(file, testCase);
  await r.onTestCaseResult?.(file, testCase);
  r.onTestResult?.(file, {
    testFilePath: '/repo/src/ok.test.js',
    testResults: [testCase],
    perfStats: { runtime: 12 },
  }, results());

  await Promise.allSettled(r.pendingOperations);

  assert.equal(mock.countOf('/test/complete'), 1, 'one test ran, so one result');
});

// ------------------------------------------------------- the lingering timer

test('the process exits as soon as the run is over', async () => {
  // The wait for pending operations races a 60-second timeout, and an uncleared
  // handle keeps Node's event loop alive for the rest of that minute - which
  // Jest reports as "did not exit one second after the test run completed".
  //
  // Measured from outside, because nothing inside the process can tell our
  // timer apart from the test runner's own.
  const started = Date.now();
  const child = spawn(process.execPath, [fileURLToPath(new URL('../test-fixtures/exit-timing.mjs', import.meta.url))], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const code = await new Promise((resolve) => child.on('exit', resolve));
  const elapsed = Date.now() - started;

  assert.equal(code, 0, `the lifecycle itself must succeed: ${stderr}`);
  assert.ok(elapsed < 15000,
    `the process took ${elapsed}ms to exit, so something is still holding the loop open`);
});
