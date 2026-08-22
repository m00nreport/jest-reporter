import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import M00NJestReporter from '../index.mjs';
import { startMockIngest } from './helpers/mock-ingest.mjs';

/**
 * Every option in the README must be read by the code, and every option the
 * code reads must be in the README.
 *
 * Category 9 of the family failure-mode checklist. Four documented options were
 * assigned to a field and then used by nothing - `realtime` and `includeConsole`
 * on a reporter with no batcher and no per-test console, `flushInterval` and
 * `maxBatchSize` on one that never batches. A documented option that does
 * nothing is worse than an absent one: the user sets it, the symptom stays, and
 * they stop looking for the real cause.
 *
 * The two directions are checked separately because they fail separately: the
 * first catches a promise we do not keep, the second catches a knob we ship
 * without telling anyone.
 */

const SOURCE = readFileSync(fileURLToPath(new URL('../index.mjs', import.meta.url)), 'utf8');
const README = readFileSync(fileURLToPath(new URL('../README.md', import.meta.url)), 'utf8');

/** The first column of the options table: `name` | env | type | default | text */
function documentedOptions() {
  const names = [];
  for (const line of README.split('\n')) {
    const match = /^\|\s*`(\w+)`\s*\|\s*(?:`M00N_\w+`)?\s*\|\s*`(?:string|number|boolean|object|string\[\])`/.exec(line);
    if (match) names.push(match[1]);
  }
  return names;
}

test('the README documents a set of options, and it is not empty', () => {
  // If the table's shape ever changes, this test must fail loudly rather than
  // pass over an empty list and prove nothing.
  const names = documentedOptions();
  assert.ok(names.length >= 10, `only found ${names.length} documented options: ${names}`);
  assert.ok(names.includes('serverUrl') && names.includes('apiKey'));
});

test('every documented option is read by the reporter', () => {
  const unread = documentedOptions().filter((name) => !SOURCE.includes(`options.${name}`));
  assert.deepEqual(unread, [], `documented but read from nowhere: ${unread.join(', ')}`);
});

test('every option the reporter reads is documented', () => {
  // The reverse direction. `logger`, `perfTracker` and friends are internal
  // plumbing passed between our own objects, not user-facing configuration.
  const internal = new Set(['logger', 'perfTracker', 'fileLogger', 'onStepEvent', 'testId', 'enable']);
  const read = new Set([...SOURCE.matchAll(/options\.(\w+)/g)].map((m) => m[1]));
  const documented = new Set(documentedOptions());
  const undocumented = [...read].filter((name) => !documented.has(name) && !internal.has(name));
  assert.deepEqual(undocumented, [], `read by the code but undocumented: ${undocumented.join(', ')}`);
});

test('noRetry sends each request exactly once', async () => {
  // It was documented from the first release and read by nothing, so the one
  // situation a user reaches for it - a slow network padding their CI time -
  // was exactly the situation where it did not help.
  const mock = await startMockIngest();
  try {
    mock.route('/run/start', 500, { error: 'boom' });
    const r = new M00NJestReporter({}, { serverUrl: mock.url, apiKey: 'k', noRetry: true });
    r.log = () => {};
    await r.onRunStart({ numTotalTestSuites: 1 });

    assert.equal(mock.countOf('/run/start'), 1, 'noRetry means one attempt, not four');
  } finally {
    await mock.close();
  }
});

test('without noRetry the same failure is retried', async () => {
  const mock = await startMockIngest();
  try {
    mock.route('/run/start', 500, { error: 'boom' });
    const r = new M00NJestReporter({}, { serverUrl: mock.url, apiKey: 'k', maxRetries: 3 });
    r.log = () => {};
    await r.onRunStart({ numTotalTestSuites: 1 });

    assert.equal(mock.countOf('/run/start'), 3, 'the default is still three attempts');
  } finally {
    await mock.close();
  }
});
