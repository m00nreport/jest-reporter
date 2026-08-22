// M00N Jest Reporter - Custom Jest reporter for M00N Report dashboard
//
// Full Jest Reporter API Support (Jest 29+):
// - onRunStart(results, options) - Run begins with estimatedTime & showStatus
// - onTestFileStart(test) - Test file begins execution (Jest 28+)
// - onTestStart(test) - Alias for onTestFileStart
// - onTestCaseStart(test, testCaseStartInfo) - Individual test case begins (Jest 28+)
// - onTestCaseResult(test, testCaseResult) - Individual test case completes (Jest 28+)
// - onTestResult(test, testResult, aggregatedResult) - Test file completes
// - onTestFileResult(test, testResult, aggregatedResult) - Alias for onTestResult (Jest 28+)
// - onRunComplete(testContexts, results) - Run ends with full aggregated results
// - getLastError() - Return any error that occurred during reporting
//
// ReporterContext Support (3rd constructor parameter, Jest 28+):
// - firstRun: boolean - Whether this is the first run in watch mode
// - previousSuccess: boolean - Whether the previous run succeeded
// - changedFiles: Set<string> - Files that changed since last run
// - sourcesRelatedToTestsInChangedFiles: Set<string> - Related source files
//
// Test Data Captured:
// - perfStats: { start, end, runtime, slow } - Performance metrics
// - console: ConsoleBuffer - Console output from tests
// - coverage: CoverageMapData - Code coverage data
// - snapshot: { added, matched, updated, unmatched, unchecked } - Snapshot stats
// - memoryUsage: number - Memory usage in bytes
// - displayName: string - Project display name (multi-project support)
// - leaks: boolean - Whether memory leaks were detected
// - openHandles: Array<Error> - Open handles that prevented clean exit
//
// AssertionResult (individual test) contains:
// - ancestorTitles: string[] - Describe block hierarchy
// - title: string - Test name
// - fullName: string - Full test name including ancestors
// - status: 'passed' | 'failed' | 'skipped' | 'pending' | 'todo' | 'disabled'
// - duration: number - Test duration in ms
// - failureMessages: string[] - Failure/error messages
// - failureDetails: unknown[] - Detailed failure information
// - numPassingAsserts: number - Number of passing assertions
// - retryReasons: string[] - Reasons for retry (if retried)
// - location: { column, line } - Source location
// - invocations: number - Number of times test was invoked
//
// Usage in jest.config.js:
//   reporters: [
//     'default',
//     ['./reporter/m00n-jest-reporter.mjs', {
//       serverUrl: 'http://localhost:4001',  // Required: ingest service URL
//       apiKey: 'm00n_xxxxxxxxxxxx...',      // Required: project API key (identifies both org and project)
//       launch: 'My test run',               // Optional: run title
//       tags: ['smoke', 'api'],              // Optional: tags array
//       attributes: {                        // Optional: custom key-value metadata
//         ciJobUrl: 'https://...',
//         environment: 'staging',
//       },
//       debug: false,                        // Optional: debug logs
//       realtime: true,                      // Optional: stream steps in real-time
//       includeConsole: false,               // Optional: include console output
//       includeCoverage: false,              // Optional: include coverage summary
//       includeSnapshots: true,              // Optional: include snapshot info
//       slowTestThreshold: 5000,             // Optional: threshold for slow tests (ms)
//     }]
//   ]
//
// Or via environment variables:
//   M00N_SERVER_URL, M00N_API_KEY, M00N_LAUNCH, M00N_TAGS

import crypto from 'crypto';

// ============================================================================
// HELPERS
// ============================================================================

function nowIso() {
  return new Date().toISOString();
}

function parseTags(tags) {
  if (!tags) return [];
  if (Array.isArray(tags)) {
    return tags.filter(t => typeof t === 'string' && t.trim()).map(t => t.trim());
  }
  if (typeof tags === 'string') {
    return tags.split(',').map(t => t.trim()).filter(Boolean);
  }
  return [];
}

/**
 * Extract a clean filename from a full file path
 */
function extractFileName(filePath) {
  if (!filePath) return null;
  const parts = filePath.split(/[/\\]/);
  return parts[parts.length - 1];
}

/**
 * Format bytes to human readable string
 */
function formatBytes(bytes) {
  if (!bytes || bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
}

/**
 * Format duration in ms to human readable string
 */
function formatDuration(ms) {
  if (!ms) return '0ms';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(2)}s`;
  const mins = Math.floor(ms / 60000);
  const secs = ((ms % 60000) / 1000).toFixed(1);
  return `${mins}m ${secs}s`;
}

/**
 * Strip ANSI escape codes from a string.
 * Jest uses ANSI codes for terminal colorization which appear as garbage
 * characters when displayed in browser UI.
 * 
 * Handles: colors, styles, cursor movement, and other escape sequences
 */
function stripAnsi(str) {
  if (!str || typeof str !== 'string') return str;
  // eslint-disable-next-line no-control-regex
  return str.replace(/\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g, '');
}

// ============================================================================
// HTTP CLIENT - Simple fetch with retry and timeout
// ============================================================================

// Errors no retry can fix, read off services/ingest rather than copied from a
// sibling reporter.
//
// This list held three of these eleven. Each missing code cost a full retry cycle
// - three attempts and two backoff sleeps - on every call for the rest of the
// suite, and RUN_ATTACHMENT_LIMIT_EXCEEDED is the worst of them: once a run is
// over its quota, EVERY remaining attachment paid that cycle to be told the same
// thing again.
//
// PROJECT_NOT_FOUND is kept although the current service never sends it: an older
// self-hosted deployment might, and a code that costs nothing to carry is cheaper
// than the retry storm its absence would cause.
const PERMANENT_ERROR_CODES = new Set([
  'PROJECT_NOT_FOUND',
  'API_KEY_REQUIRED',
  'INVALID_API_KEY',
  'INVALID_API_KEY_FORMAT',
  'SUBSCRIPTION_INACTIVE',
  'RUN_ACCESS_DENIED',
  'RUN_NOT_FOUND',
  'RUN_NOT_ACTIVE',
  'ATTACHMENT_TOO_LARGE',
  'RUN_ATTACHMENT_LIMIT_EXCEEDED',
  'PRESIGN_BINDING_UNKNOWN',
  'UPLOAD_NOT_FOUND',
]);

/**
 * A positive finite number, or the default.
 *
 * Options arrive from a JSON config file as often as from code, so "30000" and
 * "" and null all turn up here. Zero is rejected deliberately: as a timeout it
 * would abort instantly and as a retry count it would send nothing at all, and
 * neither is what anyone means by setting it.
 */
/**
 * The key a test case is tracked under.
 *
 * A test's identity is its file plus its full name, never the name alone: Jest
 * reuses names across files as a matter of course.
 */
function caseKey(filePath, fullName) {
  // JSON rather than a separator character: a NUL makes the source file read as
  // binary to ordinary tools, and every printable separator can appear in a path
  // or a test name.
  return JSON.stringify([filePath || '', fullName]);
}

function positiveNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

class HttpClient {
  constructor(baseUrl, options = {}) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.apiKey = options.apiKey;
    this.timeout = options.timeout || 30000;
    this.maxRetries = options.maxRetries || 3;
    this.debug = options.debug || false;
  }

  log(...args) {
    if (this.debug) {
      console.log('[M00NJestReporter]', ...args);
    }
  }

  async post(path, body, options = {}) {
    const url = `${this.baseUrl}${path}`;
    const timeout = options.timeout || this.timeout;
    const maxRetries = options.noRetry ? 1 : this.maxRetries;

    // Safely serialize body
    let bodyJson;
    try {
      bodyJson = JSON.stringify(body);
    } catch (e) {
      return { error: 'json_serialization_failed', serviceUnavailable: true };
    }

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeout);

      try {
        const headers = { 'Content-Type': 'application/json' };
        if (this.apiKey) headers['X-API-Key'] = this.apiKey;

        const response = await fetch(url, {
          method: 'POST',
          headers,
          body: bodyJson,
          signal: controller.signal,
        });

        // The timeout stays ARMED until the body has been read. fetch resolves as
        // soon as the headers arrive, so clearing it here - which is where it used
        // to be - disarmed the only thing that could interrupt a body that never
        // comes. A server answering its headers and then stalling left this call
        // waiting forever, with the suite already finished and nothing in the
        // output pointing anywhere near reporting. A reporter that hangs someone's
        // CI job is worse than one that loses their data.
        if (response.ok) {
          const parsed = await response.json().catch(() => ({ ok: true }));
          clearTimeout(timeoutId);
          return parsed;
        }

        const errorData = await response.json().catch(() => ({}));
        clearTimeout(timeoutId);
        
        // Permanent errors - don't retry
        if (PERMANENT_ERROR_CODES.has(errorData.code)) {
          return { error: errorData.code, permanent: true };
        }

        // Transient error - retry
        if (attempt < maxRetries) {
          this.log(`Retry ${attempt}/${maxRetries} after HTTP ${response.status}`);
          const delay = Math.min(1000 * Math.pow(2, attempt - 1), 5000);
          await new Promise(r => setTimeout(r, delay));
          continue;
        }

        return { error: errorData.error || `HTTP ${response.status}`, serviceUnavailable: true };
      } catch (err) {
        clearTimeout(timeoutId);

        if (attempt < maxRetries && err.name !== 'AbortError') {
          this.log(`Retry ${attempt}/${maxRetries} after error: ${err.message}`);
          const delay = Math.min(1000 * Math.pow(2, attempt - 1), 5000);
          await new Promise(r => setTimeout(r, delay));
          continue;
        }

        // Mark as service unavailable so caller knows the service is down
        return { error: err.message || 'network_error', serviceUnavailable: true };
      }
    }
    
    // Fallback return (should not reach here, but ensures no undefined return)
    return { error: 'max_retries_exceeded', serviceUnavailable: true };
  }

  // Fire-and-forget request (for step streaming)
  // Designed to NEVER throw - all errors are silently caught
  fire(path, body) {
    try {
      const url = `${this.baseUrl}${path}`;
      const headers = { 'Content-Type': 'application/json' };
      if (this.apiKey) headers['X-API-Key'] = this.apiKey;

      // Safely serialize body
      let bodyJson;
      try {
        bodyJson = JSON.stringify(body);
      } catch (e) {
        return; // Skip if serialization fails
      }

      fetch(url, {
        method: 'POST',
        headers,
        body: bodyJson,
      }).catch(() => {
        // Silently ignore all errors - this is fire-and-forget
      });
    } catch (e) {
      // Silently ignore all errors
    }
  }

}

// ============================================================================
// M00N JEST REPORTER - Full Jest Reporter API Implementation
// ============================================================================

export default class M00NJestReporter {
  /**
   * Constructor receives:
   * @param {Object} globalConfig - Jest global configuration
   * @param {Object} options - Reporter options from jest.config.js
   * @param {Object} reporterContext - Reporter context (Jest 28+)
   *   - firstRun: boolean - Whether this is the first run in watch mode
   *   - previousSuccess: boolean - Whether the previous run succeeded
   *   - changedFiles: Set<string> - Files that changed since last run
   *   - sourcesRelatedToTestsInChangedFiles: Set<string> - Related source files
   *   - startRun: function - Function to programmatically start a new run
   */
  constructor(globalConfig, options = {}, reporterContext = {}) {
    this.globalConfig = globalConfig;
    this.options = options;
    this.reporterContext = reporterContext;
    
    // Get config from options or environment variables
    this.serverUrl = options.serverUrl || process.env.M00N_SERVER_URL;
    this.apiKey = options.apiKey || process.env.M00N_API_KEY;
    this.launch = options.launch || process.env.M00N_LAUNCH || `Jest Run ${new Date().toLocaleDateString()}`;
    this.tags = parseTags(options.tags || process.env.M00N_TAGS);
    this.attributes = options.attributes && typeof options.attributes === 'object' 
      ? options.attributes 
      : {};
    this.debug = options.debug || process.env.M00N_DEBUG === 'true';
    // `realtime`, `flushInterval`, `maxBatchSize` and `includeConsole` used to be
    // read here and then used by nothing: this reporter sends every result as it
    // completes and has no batcher to configure, and console output is captured
    // per FILE by Jest, so "attach it to each test" was never implementable as
    // written. They are gone rather than faked - a documented option that does
    // nothing is worse than an absent one, because the user stops looking for
    // the real cause.
    this.includeCoverage = options.includeCoverage || false;
    this.includeSnapshots = options.includeSnapshots !== false;
    this.slowTestThreshold = positiveNumber(options.slowTestThreshold, 5000);
    
    
    this.disabled = false;
    this.runId = null;
    
    // Track active test cases (for onTestCaseStart/onTestCaseResult)
    this.activeTestCases = new Map(); // fullName -> { testId, startedAt, ... }
    
    // Track ATTEMPT COUNT per test for retry handling
    // Key: fullName, Value: current attempt number (1, 2, 3...)
    // In Jest, onTestCaseStart is called for EACH attempt (including retries)
    this.testAttemptCounts = new Map(); // fullName -> attemptNumber
    
    // Track COMPLETED test cases to avoid duplicate reporting
    // When onTestCaseResult fires, we add to this set
    // When onTestResult fires, we skip tests already in this set
    this.completedTestCases = new Set(); // fullName
    
    // Track test files (for onTestFileStart)
    this.activeTestFiles = new Map(); // testFilePath -> { tests: [], startedAt, ... }
    
    // Stats
    this.stats = {
      testsReported: 0,
      testCasesStarted: 0,
      testCasesCompleted: 0,
      errors: 0,
      slowTests: 0,
      retriedTests: 0,
    };
    
    // Jest run metadata
    this.runMetadata = {
      estimatedTime: 0,
      showStatus: false,
      firstRun: reporterContext.firstRun ?? true,
      previousSuccess: reporterContext.previousSuccess ?? true,
      changedFiles: reporterContext.changedFiles ? Array.from(reporterContext.changedFiles) : [],
      seed: globalConfig.seed,
      maxWorkers: globalConfig.maxWorkers,
      rootDir: globalConfig.rootDir,
      ci: globalConfig.ci,
      watchMode: globalConfig.watch || globalConfig.watchAll,
    };
    
    // Aggregated test results
    this.testResults = {
      coverage: null,
      snapshots: {
        added: 0,
        matched: 0,
        updated: 0,
        unmatched: 0,
        unchecked: 0,
        total: 0,
      },
      perfStats: {
        totalRuntime: 0,
        slowTests: [],
      },
      memoryUsage: [],
      openHandles: [],
    };
    
    this.errorMessages = [];
    
    // Validate required options
    // _unconfigured, not just disabled: onRunStart resets `disabled` so a
    // watch session recovers from a transient outage, and that reset used to
    // undo this one too. Every forked PR without secrets then went to the
    // network anyway and printed our failure into their log, which reads as our
    // reporter crashing on them. A missing option cannot be fixed by a retry,
    // so it is remembered separately and the reset leaves it alone.
    if (!this.serverUrl) {
      this.log('warn', '"serverUrl" is required. Set via options or M00N_SERVER_URL env. Reporter disabled.');
      this.disabled = true;
      this._unconfigured = true;
      return;
    }
    
    if (!this.apiKey) {
      this.log('warn', '"apiKey" is required. Set via options or M00N_API_KEY env. Reporter disabled.');
      this.disabled = true;
      this._unconfigured = true;
      return;
    }
    
    // Initialize HTTP client
    // Read from the caller rather than hardcoded. Both of these are documented
    // options and both were pinned here, so setting either did nothing at all -
    // and the one situation where a user reaches for them is the one where the
    // defaults are already failing them.
    this.http = new HttpClient(this.serverUrl, {
      apiKey: this.apiKey,
      timeout: positiveNumber(options.timeout, 30000),
      // noRetry is the documented "send each request once", and it was read
      // nowhere. It collapses to a retry ceiling of 1.
      maxRetries: options.noRetry ? 1 : positiveNumber(options.maxRetries, 3),
      debug: this.debug,
    });
    
    // Track pending operations
    this.pendingOperations = [];
    
    // Log reporter context info in debug mode
    if (this.debug) {
      this.log('debug', 'Reporter context:', {
        firstRun: this.runMetadata.firstRun,
        previousSuccess: this.runMetadata.previousSuccess,
        changedFilesCount: this.runMetadata.changedFiles.length,
        seed: this.runMetadata.seed,
        maxWorkers: this.runMetadata.maxWorkers,
        ci: this.runMetadata.ci,
        watchMode: this.runMetadata.watchMode,
      });
    }
  }

  log(level, ...args) {
    const prefix = '[M00NJestReporter]';
    if (level === 'debug' && !this.debug) return;
    if (level === 'error') console.error(prefix, ...args);
    else if (level === 'warn') console.warn(prefix, ...args);
    else console.log(prefix, ...args);
  }

  addError(message) {
    this.stats.errors++;
    if (this.errorMessages.length < 10) {
      this.errorMessages.push(message);
    }
  }

  // -------------------------------------------------------------------------
  // JEST REPORTER LIFECYCLE HOOKS
  // -------------------------------------------------------------------------

  /**
   * Called at the start of a test run.
   * @param {AggregatedResult} results - Initial aggregated results
   * @param {ReporterOnStartOptions} options - Run start options
   *   - estimatedTime: number - Estimated time for the run in seconds
   *   - showStatus: boolean - Whether to show status updates
   */
  /**
   * Liveness probe. Two paths, a validated body, and no authority over anything.
   *
   * /api/ingest/health is tried first because it is the edge-routable path in the
   * published contract and the one that survives a proxy forwarding only /api/*.
   * The body check is the half that matters in production: the M00N Report cloud
   * answers an unrouted path with the single-page app shell and a 200, so a probe
   * reading only the status passes against a service it never reached - which made
   * a fail-closed gate simultaneously fail-open, and is why this survived to a
   * published release.
   */
  async probeHealth() {
    const base = String(this.serverUrl || '').replace(/[/]+$/, '');
    for (const path of ['/api/ingest/health', '/healthz']) {
      try {
        const resp = await fetch(`${base}${path}`, {
          method: 'GET',
          signal: AbortSignal.timeout(3000),
        });
        if (!resp.ok) continue;
        const body = await resp.json().catch(() => null);
        if (body && body.ok === true) return true;
      } catch {
        // try the next path; an unreachable probe is not an error worth raising
      }
    }
    return false;
  }

  async onRunStart(results, options) {
    // Created on the FIRST line, before anything that can yield. A test case can
    // reach onTestCaseStart in the same tick this is called, and a promise
    // assigned later is undefined at exactly the moment it is needed - which is
    // the whole scenario: a fast first test against a slow run/start.
    this._runStartPromise = new Promise((resolve) => { this._runStartReady = resolve; });

    // =========================================================================
    // CRITICAL: Reset ALL state at the start of each run
    // In Jest watch mode, the same reporter instance is reused across runs.
    // Without this reset, state from interrupted/previous runs would bleed into
    // new runs, causing tests to be reported to the wrong runId or stats to
    // accumulate incorrectly.
    // =========================================================================
    this.disabled = Boolean(this._unconfigured);  // a run-time failure must not outlive its run
    this.runId = null;      // Clear old runId - will be set after successful /run/start
    this._serviceUnavailableCount = 0;
    
    // Clear all tracking Maps and Sets
    this.activeTestCases.clear();
    this.testAttemptCounts.clear();
    this.completedTestCases.clear();
    this.activeTestFiles.clear();
    
    // Reset stats counters
    this.stats = {
      testsReported: 0,
      testCasesStarted: 0,
      testCasesCompleted: 0,
      errors: 0,
      slowTests: 0,
      retriedTests: 0,
    };
    
    // Reset aggregated test results
    this.testResults = {
      coverage: null,
      snapshots: {
        added: 0,
        matched: 0,
        updated: 0,
        unmatched: 0,
        unchecked: 0,
        total: 0,
      },
      perfStats: {
        totalRuntime: 0,
        slowTests: [],
      },
      memoryUsage: [],
      openHandles: [],
    };
    
    // Clear pending operations from previous run (they're orphaned now)
    this.pendingOperations = [];
    
    // Clear error messages
    this.errorMessages = [];
    
    // =========================================================================
    // End of state reset
    // =========================================================================

    // A reporter that told the user it was disabled makes no request at all -
    // not even the health probe. Anything else contradicts the warning it
    // printed, and on a forked PR without secrets that lone failing request is
    // the only thing the contributor sees from us.
    if (this.disabled) {
      this._runStartReady?.();
      return;
    }

    // Wrap entire onRunStart in try-catch to ensure test run continues even if reporter fails
    try {
      const total = results.numTotalTestSuites || 0;
      const startedAt = nowIso();

      // Capture Jest's estimatedTime and showStatus
      this.runMetadata.estimatedTime = options?.estimatedTime || 0;
      this.runMetadata.showStatus = options?.showStatus || false;

      this.log('info', `Starting run with ${total} test suites (estimated: ${formatDuration(this.runMetadata.estimatedTime * 1000)})...`);

      // The probe is ADVISORY. It used to return here, which disabled the whole
      // run on one unroutable GET - and behind a reverse proxy that forwards only
      // /api/*, or on any server that does not implement that path, that is every
      // run. run/start below is what actually decides whether reporting is
      // possible; this only chooses the wording when run/start has independently
      // failed.
      const probeOk = await this.probeHealth();

      // Build launch metadata
      const launchMetadata = {
        framework: 'jest',
        jestVersion: this.globalConfig.version || 'unknown',
        nodeVersion: process.version,
        platform: process.platform,
        ci: this.runMetadata.ci,
        watchMode: this.runMetadata.watchMode,
        maxWorkers: this.runMetadata.maxWorkers,
        seed: this.runMetadata.seed,
        firstRun: this.runMetadata.firstRun,
        previousSuccess: this.runMetadata.previousSuccess,
        estimatedTime: this.runMetadata.estimatedTime,
        changedFilesCount: this.runMetadata.changedFiles.length,
      };

      // Start run - project is determined by the API key
      // Held so a test case that finishes first can wait for it instead of being
      // dropped. Assigned to the promise, not to its result, which is the point.
      const runStartPromise = this.http.post('/api/ingest/v2/run/start', {
        launch: this.launch,
        tags: this.tags,
        attributes: this.attributes,
        total,
        startedAt,
        metadata: launchMetadata,
      });
      const resp = await runStartPromise;

      if (resp.error) {
        // The probe's one real job: telling a user whose run/start failed whether
        // the server is unreachable or their key is wrong. Two very different
        // next actions.
        if (!probeOk) {
          this.log('warn', `Server unavailable at ${this.serverUrl}. Reporter disabled - tests will continue without reporting.`);
        } else if (resp.permanent) {
          this.log('warn', `${resp.error}. Reporter disabled - tests will continue without reporting.`);
        } else {
          this.log('warn', `Failed to start run: ${resp.error}. Reporter disabled - tests will continue without reporting.`);
        }
        this.disabled = true;
        this._runStartReady?.();
        return;
      }

      this.runId = resp.runId;
      this.runMetadata.startedAt = startedAt;
      this._runStartReady?.();
      
      this.log('info', `Run started: ${this.runId}`);
    } catch (err) {
      // Catch any unexpected errors during initialization
      this.log('warn', `Reporter initialization failed: ${err.message}. Tests will continue without reporting.`);
      this.addError(`Reporter initialization failed: ${err.message}`);
      this.disabled = true;
    } finally {
      // In a finally, not in the catch. Anything waiting on run/start must be
      // released on EVERY exit from this function, and a reporter that hangs a
      // user's suite is a worse failure than one that drops a test.
      this._runStartReady?.();
    }
  }

  /**
   * Called when a test FILE begins execution (Jest 28+).
   * This is called once per test file, before any tests in that file run.
   * @param {Test} test - The test file
   *   - context: TestContext - Test context with config, resolver, etc.
   *   - path: string - Full path to the test file
   *   - duration?: number - Duration if available
   */
  onTestFileStart(test) {
    if (this.disabled || !this.runId) return;

    try {
      const testFilePath = test.path;
      const fileName = extractFileName(testFilePath);
      
      this.activeTestFiles.set(testFilePath, {
        startedAt: nowIso(),
        fileName,
        testCases: [],
        displayName: test.context?.config?.displayName || null,
        projectId: test.context?.config?.id || null,
      });
      
      if (this.debug) {
        this.log('debug', `Test file started: ${fileName}`);
      }
    } catch (err) {
      // Silently ignore errors
    }
  }

  /**
   * Alias for onTestFileStart (older Jest versions used this name)
   */
  onTestStart(test) {
    // In Jest, onTestStart is called at the FILE level, not individual test level
    // Individual tests are handled by onTestCaseStart
    this.onTestFileStart(test);
  }

  /**
   * Called BEFORE an individual test case runs (Jest 28+).
   * This allows real-time tracking of which test is currently running.
   * NOT called for skipped or todo tests.
   * 
   * @param {Test} test - The test file context
   * @param {TestCaseStartInfo} testCaseStartInfo - Info about the starting test case
   *   - ancestorTitles: string[] - Describe block hierarchy
   *   - fullName: string - Full test name including ancestors
   *   - mode: TestMode - 'run' | 'skip' | 'only' | 'todo'
   *   - title: string - Test name
   *   - startedAt?: number - Start timestamp
   */
  async onTestCaseStart(test, testCaseStartInfo) {
    // Deliberately NOT gated on runId. This returned early while run/start was in
    // flight, so a test that finished first was never tracked and its result had
    // nowhere to go - the same defect the Playwright reporter carried, and the
    // same ordinary trigger: a fast first test on a link slower than the suite,
    // which is a CI runner in a different region.
    //
    // Everything up to activeTestCases.set must run BEFORE this function yields,
    // because Jest does not await it and onTestCaseResult can arrive first. Only
    // the network call below waits.
    if (this.disabled) return;

    try {
      const testId = crypto.randomUUID();
      const fullName = testCaseStartInfo.fullName;
      const startedAt = testCaseStartInfo.startedAt 
        ? new Date(testCaseStartInfo.startedAt).toISOString()
        : nowIso();
      
      const filePath = test.path;
      const fileName = extractFileName(filePath);
      
      // Track attempt number for this test (for retry handling)
      // In Jest, onTestCaseStart is called for EACH attempt including retries
      // Attempt 1 = first run (retry: 0)
      // Attempt 2 = first retry (retry: 1)
      // etc.
      const currentAttempt = (this.testAttemptCounts.get(fullName) || 0) + 1;
      this.testAttemptCounts.set(fullName, currentAttempt);
      const retryNumber = currentAttempt - 1; // 0 for first run, 1 for first retry, etc.
      
      // Build titlePath matching dashboard expected structure
      const titlePath = [
        'Jest',                                    // [0] Project/runner
        testCaseStartInfo.ancestorTitles[0] || 'Tests',  // [1] Top suite (used as badge)
        fileName || 'test.js',                     // [2] File name
        ...testCaseStartInfo.ancestorTitles,       // [3...] Describe blocks
        testCaseStartInfo.title,                   // Final: Test title
      ];
      
      // Store active test case info (including attempt number)
      // Keyed by file AND name. fullName alone collides across files, and Jest
      // reuses names constantly - "renders", "returns 200", "throws on bad input".
      // The second start overwrote the first, so the first test's result was
      // posted against the second test's id and the first was never completed:
      // one wrong result, one test left hanging in the dashboard forever.
      this.activeTestCases.set(caseKey(filePath, fullName), {
        testId,
        startedAt,
        titlePath,
        filePath,
        ancestorTitles: testCaseStartInfo.ancestorTitles,
        title: testCaseStartInfo.title,
        mode: testCaseStartInfo.mode,
        attemptNumber: currentAttempt,
        retryNumber,
      });
      
      this.stats.testCasesStarted++;

      // The case is tracked by now, so it is safe to yield. run/start may still be
      // in flight on a fast first test.
      if (!this.runId && this._runStartPromise) {
        try {
          await this._runStartPromise;
        } catch {
          // onRunStart has already reported whatever went wrong
        }
      }
      if (this.disabled || !this.runId) return;

      // Fire test/start event with correct retry number
      this.http.fire('/api/ingest/v2/test/start', {
        runId: this.runId,
        testId,
        titlePath,
        filePath,
        retry: retryNumber, // 0 = First Run, 1 = Retry #1, etc.
        startedAt,
      });
      
      if (this.debug) {
        this.log('debug', `Test case started: ${fullName} (attempt #${currentAttempt}, retry: ${retryNumber})`);
      }
    } catch (err) {
      this.addError(`Test case start error: ${err.message}`);
    }
  }

  /**
   * Called AFTER an individual test case completes (Jest 28+).
   * This provides immediate feedback for each test.
   * 
   * @param {Test} test - The test file context
   * @param {TestCaseResult} testCaseResult - Result of the test case (AssertionResult)
   *   - ancestorTitles: string[] - Describe block hierarchy
   *   - title: string - Test name
   *   - fullName: string - Full test name
   *   - status: 'passed' | 'failed' | 'skipped' | 'pending' | 'todo' | 'disabled' | 'focused'
   *   - duration?: number - Test duration in ms
   *   - failureMessages: string[] - Failure messages
   *   - failureDetails: unknown[] - Detailed failure info
   *   - numPassingAsserts: number - Number of passing assertions
   *   - retryReasons?: string[] - Reasons for retry
   *   - location?: { column, line } - Source location
   *   - invocations?: number - Number of invocations
   */
  async onTestCaseResult(test, testCaseResult) {
    // Same reason as onTestCaseStart: a fast first test can reach here while
    // run/start is still in flight, and returning early loses the result rather
    // than delaying it.
    if (this.disabled) return;

    if (!this.runId && this._runStartPromise) {
      try {
        await this._runStartPromise;
      } catch {
        // onRunStart has already reported whatever went wrong
      }
    }
    if (this.disabled || !this.runId) return;

    try {
      const fullName = testCaseResult.fullName;
      const activeTestCase = this.activeTestCases.get(caseKey(test.path, fullName));
      
      let testId, startedAt, titlePath, filePath;
      
      if (activeTestCase) {
        // Use data from onTestCaseStart
        testId = activeTestCase.testId;
        startedAt = activeTestCase.startedAt;
        titlePath = activeTestCase.titlePath;
        filePath = activeTestCase.filePath;
        this.activeTestCases.delete(caseKey(test.path, fullName));
      } else {
        // Test case wasn't tracked (skipped/todo tests skip onTestCaseStart)
        testId = crypto.randomUUID();
        startedAt = new Date(Date.now() - (testCaseResult.duration || 0)).toISOString();
        filePath = test.path;
        const fileName = extractFileName(filePath);
        
        titlePath = [
          'Jest',
          testCaseResult.ancestorTitles[0] || 'Tests',
          fileName || 'test.js',
          ...testCaseResult.ancestorTitles,
          testCaseResult.title,
        ];
        
        // Fire start event for skipped/todo tests
        this.http.fire('/api/ingest/v2/test/start', {
          runId: this.runId,
          testId,
          titlePath,
          filePath,
          retry: 0,
          startedAt,
        });
      }
      
      // Map Jest status to M00N status
      let status = 'passed';
      if (testCaseResult.status === 'failed') status = 'failed';
      else if (['skipped', 'pending', 'todo', 'disabled'].includes(testCaseResult.status)) {
        status = 'skipped';
      }
      
      const duration = testCaseResult.duration || 0;
      const endedAt = nowIso();
      
      // Track slow tests
      if (duration > this.slowTestThreshold) {
        this.stats.slowTests++;
        this.testResults.perfStats.slowTests.push({
          fullName,
          duration,
          file: extractFileName(filePath),
        });
      }
      
      // Get retry information from the active test case
      // The retry number was tracked when onTestCaseStart was called
      const retryNumber = activeTestCase?.retryNumber || 0;
      const retryReasons = testCaseResult.retryReasons || [];
      const wasRetried = retryReasons.length > 0 || retryNumber > 0;
      
      // Track retried tests (only count once per test, not per attempt)
      if (wasRetried && retryNumber === retryReasons.length) {
        // This is the final attempt - count it as a retried test
        this.stats.retriedTests++;
      }
      
      // Build error object (strip ANSI codes for clean display in dashboard)
      let error = null;
      if (testCaseResult.failureMessages && testCaseResult.failureMessages.length > 0) {
        error = {
          message: stripAnsi(testCaseResult.failureMessages.join('\n')),
          stack: stripAnsi(testCaseResult.failureDetails?.[0]?.stack || testCaseResult.failureMessages[0]),
        };
      }
      
      // Build test metadata
      const testMetadata = {
        invocations: testCaseResult.invocations,
        numPassingAsserts: testCaseResult.numPassingAsserts,
        retryReasons: testCaseResult.retryReasons,
        location: testCaseResult.location,
        wasRetried,
        attemptNumber: activeTestCase?.attemptNumber || 1,
      };
      
      // Send test completion with correct retry number
      // The retry number matches what was sent in test/start
      const operation = this.http.post('/api/ingest/v2/test/complete', {
        testId,
        runId: this.runId,
        titlePath,
        filePath,
        retry: retryNumber, // 0 = First Run, 1 = Retry #1, etc.
        startedAt,
        endedAt,
        status,
        duration,
        error,
        attachments: [],
        metadata: testMetadata,
      }).then(resp => {
        if (resp.error) {
          this.addError(`Failed to report test: ${resp.error}`);
          if (resp.serviceUnavailable && !this.disabled) {
            this._serviceUnavailableCount = (this._serviceUnavailableCount || 0) + 1;
            if (this._serviceUnavailableCount >= 5) {
              this.log('warn', 'Multiple service failures detected. Disabling reporter for remaining tests.');
              this.disabled = true;
            }
          }
        } else {
          this.stats.testCasesCompleted++;
          this._serviceUnavailableCount = 0;
        }
      }).catch(err => {
        this.addError(`Unexpected error reporting test: ${err.message}`);
      });

      this.pendingOperations.push(operation);
      
      // Mark this test as completed to avoid duplicate reporting in onTestResult
      this.completedTestCases.add(fullName);
      
      if (this.debug) {
        this.log('debug', `Test case completed: ${fullName} (${status}, ${duration}ms)`);
      }
    } catch (err) {
      this.addError(`Test case result error: ${err.message}`);
    }
  }

  /**
   * Called when a test FILE completes.
   * Contains aggregated results for all tests in the file.
   * 
   * @param {Test} test - The test file
   * @param {TestResult} testResult - Complete result for the test file
   *   - testFilePath: string - Path to the test file
   *   - testResults: AssertionResult[] - Results for each test case
   *   - numFailingTests: number
   *   - numPassingTests: number
   *   - numPendingTests: number
   *   - numTodoTests: number
   *   - perfStats: { start, end, runtime, slow }
   *   - console?: ConsoleBuffer - Console output
   *   - coverage?: CoverageMapData - Coverage data
   *   - snapshot: { added, matched, updated, ... }
   *   - memoryUsage?: number - Memory usage in bytes
   *   - displayName?: string - Project display name
   *   - leaks: boolean - Whether memory leaks detected
   *   - openHandles: Error[] - Open handles
   *   - failureMessage?: string
   *   - skipped: boolean
   * @param {AggregatedResult} aggregatedResult - Running total of all results
   */
  onTestResult(test, testResult, aggregatedResult) {
    if (this.disabled || !this.runId) return;

    try {
      const filePath = test.path || testResult.testFilePath;
      const fileName = extractFileName(filePath);
      
      // Collect performance stats
      if (testResult.perfStats) {
        this.testResults.perfStats.totalRuntime += testResult.perfStats.runtime || 0;
        
        if (testResult.perfStats.slow) {
          if (this.debug) {
            this.log('debug', `Slow test file: ${fileName} (${formatDuration(testResult.perfStats.runtime)})`);
          }
        }
      }
      
      // Collect memory usage
      if (testResult.memoryUsage) {
        this.testResults.memoryUsage.push({
          file: fileName,
          bytes: testResult.memoryUsage,
        });
      }
      
      // Collect snapshot stats
      if (testResult.snapshot && this.includeSnapshots) {
        this.testResults.snapshots.added += testResult.snapshot.added || 0;
        this.testResults.snapshots.matched += testResult.snapshot.matched || 0;
        this.testResults.snapshots.updated += testResult.snapshot.updated || 0;
        this.testResults.snapshots.unmatched += testResult.snapshot.unmatched || 0;
        this.testResults.snapshots.unchecked += testResult.snapshot.unchecked || 0;
      }
      
      // Track open handles (potential memory leaks)
      if (testResult.openHandles && testResult.openHandles.length > 0) {
        this.testResults.openHandles.push({
          file: fileName,
          count: testResult.openHandles.length,
        });
      }
      
      // Collect coverage summary if enabled
      if (this.includeCoverage && testResult.coverage) {
        // Coverage data is typically aggregated at the end
        // Here we just note that coverage data exists
        if (!this.testResults.coverage) {
          this.testResults.coverage = { files: [] };
        }
        this.testResults.coverage.files.push(fileName);
      }
      
      // A file that never loaded reports itself.
      //
      // A syntax error or a bad import means Jest calls no per-test hook for
      // anything in the file - there are no test cases to report, because none
      // were ever defined. So the single most important thing a dashboard can
      // show, the file that broke the build, was the one thing it could not:
      // the launch just had fewer tests than the run before it, with nothing to
      // say why. One synthetic result per dead file, carrying the load error.
      this.reportSuiteLoadFailure(testResult, filePath, fileName);

      // Process any test cases that weren't handled by onTestCaseResult
      // (for Jest versions < 28 or fallback)
      // Check completedTestCases to avoid duplicate reporting
      for (const result of testResult.testResults) {
        if (!this.completedTestCases.has(result.fullName)) {
          // This test wasn't processed by onTestCaseResult - process it now
          this.processTestCaseResultFallback(result, filePath, fileName);
          // Mark as completed
          this.completedTestCases.add(result.fullName);
        }
      }
      
      // Clear completed test cases for this file to free memory
      // (We keep the set around for the duration of the file processing)
      
      // Clear file from active files
      this.activeTestFiles.delete(filePath);
      this.stats.testsReported++;
      
      if (this.debug) {
        this.log('debug', `Test file completed: ${fileName} (${testResult.numPassingTests} passed, ${testResult.numFailingTests} failed)`);
      }
    } catch (err) {
      this.addError(`Error in onTestResult: ${err.message}`);
    }
  }

  /**
   * Alias for onTestResult (Jest 28+ naming)
   */
  onTestFileResult(test, testResult, aggregatedResult) {
    this.onTestResult(test, testResult, aggregatedResult);
  }

  /**
   * Report a test file that failed before any test in it could run.
   *
   * Only when the file produced no test results at all: a file whose tests ran
   * reports itself through them, and emitting this as well would add a phantom
   * test to every ordinary run. `testExecError` is Jest's own signal for it;
   * `failureMessage` with an empty result list is the same event seen through
   * an older Jest.
   */
  reportSuiteLoadFailure(testResult, filePath, fileName) {
    const cases = testResult.testResults || [];
    if (cases.length > 0) return;
    const execError = testResult.testExecError;
    if (!execError && !testResult.failureMessage) return;

    const message = stripAnsi(
      execError?.message || testResult.failureMessage || 'Test file failed to run'
    );
    const stack = stripAnsi(execError?.stack || testResult.failureMessage || message);
    const testId = crypto.randomUUID();
    const titlePath = ['Jest', 'Suite failures', fileName || 'test.js', 'Test file failed to run'];
    const endedAt = nowIso();
    const startedAt = new Date(Date.now() - (testResult.perfStats?.runtime || 0)).toISOString();

    this.http.fire('/api/ingest/v2/test/start', {
      runId: this.runId, testId, titlePath, filePath, retry: 0, startedAt,
    });

    const operation = this.http.post('/api/ingest/v2/test/complete', {
      testId,
      runId: this.runId,
      titlePath,
      filePath,
      retry: 0,
      startedAt,
      endedAt,
      status: 'failed',
      duration: testResult.perfStats?.runtime || 0,
      error: { message, stack },
      attachments: [],
    }).then(resp => {
      if (resp.error) {
        this.addError(`Failed to report suite failure: ${resp.error}`);
      } else {
        this.stats.testCasesCompleted++;
      }
    }).catch(err => {
      this.addError(`Unexpected error reporting suite failure: ${err.message}`);
    });

    this.pendingOperations.push(operation);
  }

  /**
   * Fallback method to process test cases for Jest versions that don't support
   * onTestCaseStart/onTestCaseResult, or for tests that were missed.
   */
  processTestCaseResultFallback(result, filePath, fileName) {
    try {
      const testId = crypto.randomUUID();
      
      const ancestorTitles = result.ancestorTitles || [];
      const testTitle = result.title || 'Test';
      
      const titlePath = [
        'Jest',
        ancestorTitles[0] || 'Tests',
        fileName || 'test.js',
        ...ancestorTitles,
        testTitle,
      ];
      
      let status = 'passed';
      if (result.status === 'failed') status = 'failed';
      else if (['skipped', 'pending', 'todo', 'disabled'].includes(result.status)) {
        status = 'skipped';
      }

      const duration = result.duration || 0;
      const endedAt = nowIso();
      const startedAt = new Date(Date.now() - duration).toISOString();

      // Build error object (strip ANSI codes for clean display in dashboard)
      let error = null;
      if (result.failureMessages && result.failureMessages.length > 0) {
        error = {
          message: stripAnsi(result.failureMessages.join('\n')),
          stack: stripAnsi(result.failureDetails?.[0]?.stack || result.failureMessages[0]),
        };
      }

      // Fire test/start event
      this.http.fire('/api/ingest/v2/test/start', {
        runId: this.runId,
        testId,
        titlePath,
        filePath,
        retry: 0,
        startedAt,
      });

      const operation = this.http.post('/api/ingest/v2/test/complete', {
        testId,
        runId: this.runId,
        titlePath,
        filePath,
        retry: 0,
        startedAt,
        endedAt,
        status,
        duration,
        error,
        attachments: [],
      }).then(resp => {
        if (resp.error) {
          this.addError(`Failed to report test: ${resp.error}`);
        } else {
          this.stats.testCasesCompleted++;
        }
      }).catch(err => {
        this.addError(`Unexpected error reporting test: ${err.message}`);
      });

      this.pendingOperations.push(operation);
    } catch (err) {
      this.addError(`Test processing error: ${err.message}`);
    }
  }

  /**
   * Called when the entire test run completes.
   * @param {Set<TestContext>} testContexts - Set of all test contexts
   * @param {AggregatedResult} results - Final aggregated results
   *   - numFailedTests, numPassedTests, numPendingTests, numTodoTests
   *   - numFailedTestSuites, numPassedTestSuites, numPendingTestSuites
   *   - numTotalTests, numTotalTestSuites
   *   - startTime: number - Run start timestamp
   *   - success: boolean - Whether the run succeeded
   *   - testResults: TestResult[] - All test file results
   *   - wasInterrupted: boolean - Whether run was interrupted
   *   - coverageMap?: CoverageMap - Full coverage map
   *   - snapshot: SnapshotSummary - Aggregated snapshot stats
   *   - openHandles: Error[] - Aggregated open handles
   *   - runExecError?: SerializableError - Runtime execution error
   */
  async onRunComplete(testContexts, results) {
    // Idempotent. Jest normally calls this once, but watch mode reuses the same
    // reporter instance and a wrapping reporter can call it again; the cost of
    // not guarding it is a duplicate run/end and a duplicate summary, both of
    // which read as a bug in the reporter rather than in the caller.
    if (this._completed) return;
    this._completed = true;

    // Always print summary at the end, even if disabled
    const printSummaryOnExit = () => {
      try {
        this.printSummary(results);
      } catch (e) {
        // Ignore summary errors
      }
    };
    
    // Only `!this.runId` returns early. A reporter disabled mid-run still has a
    // launch open on the server, and skipping run/end left it "Running" at the
    // top of the Launches list forever - a rolling deploy during a long suite
    // was enough to produce one, and nothing in the UI can close it.
    if (!this.runId) {
      printSummaryOnExit();
      return;
    }

    try {

      // Wait for all pending operations with timeout. Skipped when the reporter
      // was disabled: those operations are against a server we have given up
      // on, and waiting on them only delays the one request still worth making.
      if (!this.disabled && this.pendingOperations.length > 0) {
        this.log('info', `Waiting for ${this.pendingOperations.length} pending operations...`);
        // The handle is cleared on BOTH paths. Left running, it holds Node's
        // event loop open for the full minute after an otherwise finished run,
        // which is what produced Jest's "did not exit one second after the test
        // run completed" on every green run - and sent the user looking for an
        // open handle in their own code.
        let timer = null;
        try {
          const timeout = new Promise(resolve => {
            timer = setTimeout(() => resolve('timeout'), 60000);
          });
          const waitResult = await Promise.race([
            Promise.allSettled(this.pendingOperations),
            timeout
          ]);
          
          if (waitResult === 'timeout') {
            this.addError('Timeout waiting for pending operations - some data may be lost');
          }
        } catch (e) {
          this.addError(`Error waiting for pending operations: ${e.message}`);
        } finally {
          if (timer) clearTimeout(timer);
        }
      }

      // Small delay for final network I/O
      if (!this.disabled) {
        await new Promise(r => setTimeout(r, 200));
      }

      // Determine final status
      let status = 'finished';
      if (results.numFailedTests > 0 || results.numFailedTestSuites > 0) {
        status = 'failed';
      } else if (results.wasInterrupted) {
        status = 'interrupted';
      } else if (results.numPassedTests > 0) {
        status = 'passed';
      }

      // Build run summary metadata
      const runSummary = {
        // Test counts
        numTotalTests: results.numTotalTests,
        numPassedTests: results.numPassedTests,
        numFailedTests: results.numFailedTests,
        numPendingTests: results.numPendingTests,
        numTodoTests: results.numTodoTests,
        
        // Suite counts
        numTotalTestSuites: results.numTotalTestSuites,
        numPassedTestSuites: results.numPassedTestSuites,
        numFailedTestSuites: results.numFailedTestSuites,
        numPendingTestSuites: results.numPendingTestSuites,
        
        // Timing
        duration: Date.now() - results.startTime,
        startTime: results.startTime,
        
        // Status
        success: results.success,
        wasInterrupted: results.wasInterrupted,
        
        // Snapshots (from aggregated results), when the user asked for them
        snapshots: !this.includeSnapshots ? undefined : results.snapshot ? {
          added: results.snapshot.added,
          matched: results.snapshot.matched,
          updated: results.snapshot.updated,
          unmatched: results.snapshot.unmatched,
          unchecked: results.snapshot.unchecked,
          total: results.snapshot.total,
          failure: results.snapshot.failure,
        } : this.testResults.snapshots,
        
        // Slow tests
        slowTests: this.testResults.perfStats.slowTests.slice(0, 10),
        
        // Open handles
        openHandlesCount: results.openHandles?.length || 0,
        
        // Coverage (summary only), when the user asked for it
        coverageAvailable: this.includeCoverage ? !!results.coverageMap : undefined,
        
        // Reporter stats
        reporterStats: {
          testCasesStarted: this.stats.testCasesStarted,
          testCasesCompleted: this.stats.testCasesCompleted,
          slowTests: this.stats.slowTests,
          retriedTests: this.stats.retriedTests,
          errors: this.stats.errors,
        },
      };

      // Send run end
      try {
        const resp = await this.http.post('/api/ingest/v2/run/end', {
          runId: this.runId,
          status,
          endedAt: nowIso(),
          metadata: runSummary,
        });

        if (resp.error) {
          this.log('warn', `Failed to end run: ${resp.error}`);
        } else {
          this.log('info', `Run completed: ${this.runId}`);
        }
      } catch (e) {
        this.log('warn', `Error ending run: ${e.message}`);
      }

      printSummaryOnExit();
    } catch (err) {
      this.log('warn', `Error in reporter onRunComplete: ${err.message}`);
      this.addError(`Error finishing the run: ${err.message}`);
      printSummaryOnExit();
    }
  }

  printSummary(results) {
    console.log('\n' + '═'.repeat(60));
    console.log('[M00NJestReporter] Run Summary');
    console.log('─'.repeat(60));
    console.log(`  Run ID:        ${this.runId || 'N/A'}`);
    console.log(`  Test Cases:    ${this.stats.testCasesCompleted} completed`);
    
    if (results) {
      console.log('─'.repeat(60));
      console.log('  Jest Results:');
      console.log(`    Passed:      ${results.numPassedTests}/${results.numTotalTests} tests`);
      console.log(`    Failed:      ${results.numFailedTests}`);
      console.log(`    Pending:     ${results.numPendingTests}`);
      console.log(`    Todo:        ${results.numTodoTests}`);
      console.log(`    Duration:    ${formatDuration(Date.now() - results.startTime)}`);
      
      if (this.stats.slowTests > 0) {
        console.log(`    Slow tests:  ${this.stats.slowTests} (>${formatDuration(this.slowTestThreshold)})`);
      }
      
      if (this.stats.retriedTests > 0) {
        console.log(`    Retried:     ${this.stats.retriedTests}`);
      }
      
      // Snapshot summary
      if (results.snapshot && (results.snapshot.added || results.snapshot.updated || results.snapshot.unmatched)) {
        console.log('─'.repeat(60));
        console.log('  Snapshots:');
        if (results.snapshot.added) console.log(`    Added:       ${results.snapshot.added}`);
        if (results.snapshot.updated) console.log(`    Updated:     ${results.snapshot.updated}`);
        if (results.snapshot.unmatched) console.log(`    Unmatched:   ${results.snapshot.unmatched}`);
        if (results.snapshot.unchecked) console.log(`    Unchecked:   ${results.snapshot.unchecked}`);
      }
    }
    
    if (this.stats.errors > 0) {
      console.log('─'.repeat(60));
      console.log(`  Errors:        ${this.stats.errors}`);
      console.log('  Error Details:');
      for (const msg of this.errorMessages) {
        console.log(`    • ${msg}`);
      }
    }
    
    // Show run metadata in debug mode
    if (this.debug) {
      console.log('─'.repeat(60));
      console.log('  Debug Info:');
      console.log(`    First run:   ${this.runMetadata.firstRun}`);
      console.log(`    Watch mode:  ${this.runMetadata.watchMode}`);
      console.log(`    CI:          ${this.runMetadata.ci}`);
      console.log(`    Seed:        ${this.runMetadata.seed || 'N/A'}`);
      console.log(`    Workers:     ${this.runMetadata.maxWorkers}`);
    }
    
    console.log('═'.repeat(60) + '\n');
  }

  /**
   * Required by the Jest reporter interface, and the one method here that can
   * change the outcome of someone's build.
   *
   * Jest calls this after the run and FAILS the run, exiting non-zero, if it
   * returns anything truthy. It exists so a reporter can abort a build. This
   * reporter never wants that: a reporting problem is not a test failure, and
   * that promise is the reason it is safe to add to a pipeline that matters.
   *
   * So it returns undefined unconditionally, and the field it used to return is
   * gone rather than merely unassigned - there is nothing left to set by
   * accident. Failures are recorded with addError() and printed in the run
   * summary, which informs without deciding.
   *
   * @returns {undefined} always
   */
  getLastError() {
    return undefined;
  }
}
