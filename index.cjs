// CommonJS wrapper for M00N Jest Reporter
// This allows the reporter to work with both ESM and CommonJS consumers

// Dynamic import wrapper for ESM module
let M00NJestReporter;

// Use dynamic import to load the ESM module
const loadReporter = async () => {
  if (!M00NJestReporter) {
    const module = await import('./index.mjs');
    M00NJestReporter = module.default;
  }
  return M00NJestReporter;
};

// Export a class that wraps the ESM reporter
// Jest reporter constructor: (globalConfig, options, reporterContext)
class M00NJestReporterWrapper {
  constructor(globalConfig, options, reporterContext) {
    this.globalConfig = globalConfig;
    this.options = options;
    this.reporterContext = reporterContext;
    this.reporter = null;
    this._initPromise = this._init();
  }

  async _init() {
    const ReporterClass = await loadReporter();
    this.reporter = new ReporterClass(this.globalConfig, this.options, this.reporterContext);
  }

  async _ensureReady() {
    await this._initPromise;
  }

  // Jest Reporter API methods

  async onRunStart(results, options) {
    await this._ensureReady();
    return this.reporter.onRunStart(results, options);
  }

  onTestFileStart(test) {
    // Sync method - reporter should be ready by now
    if (this.reporter) {
      return this.reporter.onTestFileStart(test);
    }
  }

  onTestStart(test) {
    if (this.reporter) {
      return this.reporter.onTestStart(test);
    }
  }

  onTestCaseStart(test, testCaseStartInfo) {
    if (this.reporter) {
      return this.reporter.onTestCaseStart(test, testCaseStartInfo);
    }
  }

  onTestCaseResult(test, testCaseResult) {
    if (this.reporter) {
      return this.reporter.onTestCaseResult(test, testCaseResult);
    }
  }

  onTestResult(test, testResult, aggregatedResult) {
    if (this.reporter) {
      return this.reporter.onTestResult(test, testResult, aggregatedResult);
    }
  }

  onTestFileResult(test, testResult, aggregatedResult) {
    if (this.reporter) {
      return this.reporter.onTestFileResult(test, testResult, aggregatedResult);
    }
  }

  async onRunComplete(testContexts, results) {
    await this._ensureReady();
    return this.reporter.onRunComplete(testContexts, results);
  }

  getLastError() {
    if (this.reporter) {
      return this.reporter.getLastError();
    }
    return undefined;
  }
}

module.exports = M00NJestReporterWrapper;
module.exports.default = M00NJestReporterWrapper;
