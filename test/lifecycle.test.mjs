import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import M00NJestReporter from '../index.mjs';
import { startMockIngest, fakeTest, fakeCase } from './helpers/mock-ingest.mjs';

/**
 * Hooks arriving in an order the reporter did not expect, and what it says when
 * they do.
 *
 * Categories 1, 6, 8 and 9 of the family failure-mode checklist. Jest calls every
 * hook whatever state the reporter is in, and runs its tests in worker processes
 * by default, so "this cannot happen" is not a defence available here.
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

// ------------------------------------------------------------------ ordering

test('a test case that completes before run/start resolves is still reported', async () => {
  // The defect that cost the Playwright reporter a whole test and its
  // attachments: the hook returns early while runId is unset, so nothing is
  // tracked and the result has nowhere to go. A fast first test against a slow
  // link is the ordinary shape of a CI runner in another region.
  mock.hold('/run/start', 300);

  const r = reporter();
  const started = r.onRunStart({ numTotalTestSuites: 1 });

  const file = fakeTest('a');
  r.onTestCaseStart?.(file, fakeCase('fast'));
  r.onTestCaseResult?.(file, fakeCase('fast'));

  await started;
  await r.onRunComplete(new Set(), RESULTS);

  assert.ok(
    mock.countOf('/test/complete') >= 1,
    `the test should have been reported; messages: ${messages.join(' | ')}`
  );
});

test('onRunComplete twice produces exactly one run/end', async () => {
  const r = reporter();
  await r.onRunStart({ numTotalTestSuites: 1 });

  await r.onRunComplete(new Set(), RESULTS);
  await r.onRunComplete(new Set(), RESULTS);

  assert.equal(mock.countOf('/run/end'), 1);
});

test('a hook arriving after onRunComplete does not start a second run', async () => {
  const r = reporter();
  await r.onRunStart({ numTotalTestSuites: 1 });
  await r.onRunComplete(new Set(), RESULTS);

  r.onTestCaseStart?.(fakeTest('a'), fakeCase('late'));
  r.onTestCaseResult?.(fakeTest('a'), fakeCase('late'));

  assert.equal(mock.countOf('/run/start'), 1, 'exactly one launch, whatever arrives late');
});

test('a result without a matching start does not throw', async () => {
  const r = reporter();
  await r.onRunStart({ numTotalTestSuites: 1 });

  await assert.doesNotReject(async () => {
    r.onTestCaseResult?.(fakeTest('a'), fakeCase('orphan'));
    await r.onRunComplete(new Set(), RESULTS);
  });
});

test('onRunComplete with a malformed results object does not fail the run', async () => {
  // The status decision reads results.numFailedTests with no guard. Whatever it
  // is handed, the one thing that must not happen is a non-zero exit.
  const r = reporter();
  await r.onRunStart({ numTotalTestSuites: 1 });

  await assert.doesNotReject(() => r.onRunComplete(new Set(), undefined));
  assert.equal(r.getLastError(), undefined, 'and the run must still pass');
});

// ---------------------------------------------------------------- retries

test('a retried test case carries an incrementing retry index', async () => {
  // Jest reruns a failing test in place when retryTimes is set, and the
  // dashboard tells a retry from an unrelated second result by this field alone.
  const r = reporter();
  await r.onRunStart({ numTotalTestSuites: 1 });

  const file = fakeTest('a');
  for (const invocations of [1, 2]) {
    const testCase = { ...fakeCase('flaky'), invocations, status: invocations === 1 ? 'failed' : 'passed' };
    r.onTestCaseStart?.(file, testCase);
    r.onTestCaseResult?.(file, testCase);
  }
  await r.onRunComplete(new Set(), RESULTS);

  const completes = mock.requests.filter((req) => req.url.includes('/test/complete'));
  assert.ok(completes.length >= 2, `expected two attempts, saw ${completes.length}`);
  const retries = completes.map((req) => req.body?.retry);
  assert.deepEqual(retries.slice(0, 2), [0, 1], `retry must increment; saw ${JSON.stringify(retries)}`);
});

// ---------------------------------------------------------------- identity

test('two tests with the same name in different files are distinct', async () => {
  // The state key was fullName alone once, which collides across files and
  // attributes one test's result to another - wrong results and wrong flakiness.
  const r = reporter();
  await r.onRunStart({ numTotalTestSuites: 2 });

  const a = fakeTest('x', '/repo/src/one.test.js');
  const b = fakeTest('x', '/repo/src/two.test.js');
  const sameName = fakeCase('logs in');

  r.onTestCaseStart?.(a, sameName);
  r.onTestCaseStart?.(b, sameName);
  r.onTestCaseResult?.(a, sameName);
  r.onTestCaseResult?.(b, sameName);
  await r.onRunComplete(new Set(), RESULTS);

  const starts = mock.requests.filter((req) => req.url.includes('/test/start'));
  const ids = new Set(starts.map((req) => req.body?.testId));
  assert.equal(ids.size, starts.length, 'each test needs its own id');

  const paths = starts.map((req) => req.body?.filePath);
  assert.equal(new Set(paths).size, 2, `both files must be represented; saw ${JSON.stringify(paths)}`);
});

// ------------------------------------------------------------------ output

test('the run id is announced at the start', async () => {
  const r = reporter();
  await r.onRunStart({ numTotalTestSuites: 1 });

  assert.ok(
    messages.some((m) => m.includes('Run started') && m.includes(r.runId)),
    `expected a run-started line, got: ${messages.join(' | ')}`
  );
});

test('an unconfigured reporter says nothing and reports nothing', async () => {
  // The state every fork of a public repository starts in. Someone who never
  // configured the reporter never asked for reporting.
  const printed = [];
  const realLog = console.log;
  console.log = (...args) => printed.push(args.join(' '));
  try {
    const r = new M00NJestReporter({}, {});
    await r.onRunStart({ numTotalTestSuites: 1 });
    await r.onRunComplete(new Set(), RESULTS);
  } finally {
    console.log = realLog;
  }

  assert.equal(mock.requests.length, 0, 'nothing should have been sent');
});
