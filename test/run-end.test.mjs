import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import M00NJestReporter from '../index.mjs';
import { startMockIngest, fakeTest, fakeCase } from './helpers/mock-ingest.mjs';

/**
 * How a run ends, and the three ways it used to end badly.
 *
 * Categories 2, 4 and 8 of the family failure-mode checklist. Everything here is
 * about the state the dashboard is left in when something goes wrong mid-run -
 * which is precisely when the user goes to look at it.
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
  // The breaker exists so a dead server does not slow the suite down, and that
  // part works. What did not: disabling the reporter also skipped run/end, so
  // the launch stayed "Running" at the top of the Launches list forever - and a
  // rolling deploy during a long suite is enough to produce one. The user then
  // has a permanently open run nobody can close from the UI.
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
  // onRunStart reset `disabled` to false to recover from a previous watch-mode
  // run - and that reset also undid the one set at construction for a missing
  // key. Every forked PR without secrets then hit the network and reported our
  // own failure into their log, which reads as our reporter crashing.
  const r = new M00NJestReporter({}, { serverUrl: mock.url, apiKey: '' });
  r.log = (level, ...rest) => messages.push(`${level}: ${rest.join(' ')}`);
  assert.equal(r.disabled, true, 'precondition: no key means disabled');

  await r.onRunStart({ numTotalTestSuites: 1 });
  await r.onRunComplete(new Set(), results());

  assert.equal(mock.requests.length, 0,
    `a reporter that said it was disabled must not talk to the server: ${JSON.stringify(mock.requests.map((q) => q.url))}`);
});

test('watch mode still recovers a run disabled by a server that came back', async () => {
  // The other direction, and the reason the reset was written. A transient
  // outage must not disable reporting for the rest of the watch session.
  const r = reporter();
  await r.onRunStart({ numTotalTestSuites: 1 });
  r.disabled = true;

  await r.onRunComplete(new Set(), results());
  await r.onRunStart({ numTotalTestSuites: 1 });

  assert.equal(r.disabled, false, 'a run-time failure must not outlive its run');
});

// -------------------------------------------------- a file that never loads

test('a test file that fails to load is reported, not silently missing', async () => {
  // The single most important thing a dashboard can show - the file that broke
  // the build - was the one thing it could not. A syntax error or a bad import
  // means Jest never calls onTestCaseStart for anything in the file, so nothing
  // was ever sent: the launch simply had fewer tests than the run before it,
  // with no indication that a file had died.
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
  // The wait for pending operations raced against a 60-second timeout that was
  // never cleared on the winning path. Node keeps that handle alive, so every
  // run - including every green one - ended with Jest's "did not exit one
  // second after the test run completed" warning, and sent the user hunting
  // for an open handle in their own code. That search is the expensive part.
  //
  // Measured from outside, because nothing inside the process can tell our
  // timer apart from the test runner's own.
  const started = Date.now();
  const child = spawn(process.execPath, [fileURLToPath(new URL('./fixtures/exit-timing.mjs', import.meta.url))], {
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
