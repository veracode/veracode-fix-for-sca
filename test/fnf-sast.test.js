const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const core = require('@actions/core');
const exec = require('@actions/exec');
const github = require('@actions/github');

const SRC = path.join(__dirname, '..', 'src');
const CORRELATION_ID = '123e4567-e89b-42d3-a456-426614174000';

let workspaceDir;
let inputs;
let outputs;
let saved;

beforeEach(() => {
  workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fnf-sast-'));
  fs.mkdirSync(path.join(workspaceDir, 'source-code'));
  fs.mkdirSync(path.join(workspaceDir, 'veracode_artifact_directory'));
  fs.writeFileSync(path.join(workspaceDir, 'veracode_artifact_directory', 'results.json'), JSON.stringify({ findings: [] }));

  inputs = { 'fix-remote': 'true' };
  outputs = {};
  saved = {
    getInput: core.getInput, setOutput: core.setOutput, setFailed: core.setFailed,
    info: core.info, warning: core.warning, error: core.error,
    startGroup: core.startGroup, endGroup: core.endGroup,
    exec: exec.exec, payload: github.context.payload, exit: process.exit,
    env: { ...process.env },
  };
  core.getInput = (name) => inputs[name] || '';
  core.setOutput = (name, value) => { outputs[name] = value; };
  core.setFailed = (msg) => { outputs.failed = msg; };
  core.info = core.warning = core.error = core.startGroup = core.endGroup = () => {};
  process.exit = () => {};
  process.env.GITHUB_WORKSPACE = workspaceDir;
  process.env.VERACODE_API_KEY_ID = '';
  delete process.env.FNF_FEATURE_FLAG;
  delete process.env.CORRELATION_ID;
});

afterEach(() => {
  Object.assign(core, {
    getInput: saved.getInput, setOutput: saved.setOutput, setFailed: saved.setFailed,
    info: saved.info, warning: saved.warning, error: saved.error,
    startGroup: saved.startGroup, endGroup: saved.endGroup,
  });
  exec.exec = saved.exec;
  github.context.payload = saved.payload;
  process.exit = saved.exit;
  process.env = saved.env;
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(SRC)) delete require.cache[key];
  }
  fs.rmSync(workspaceDir, { recursive: true, force: true });
});

// Records calls; the CLI emits cliStdout, `git diff --name-only` emits diffStdout.
function stubExec({ cliStdout = '', diffStdout = '' } = {}) {
  const calls = [];
  exec.exec = async (cmd, args, opts = {}) => {
    calls.push({ cmd, args, env: opts.env });
    const out = cmd === 'git' ? (args.includes('--name-only') ? diffStdout : '') : cliStdout;
    if (out && opts.listeners?.stdout) opts.listeners.stdout(Buffer.from(out));
    return 0;
  };
  return calls;
}

function stubModule(name, fn) {
  const file = require.resolve(path.join(SRC, name));
  require.cache[file] = { id: file, filename: file, loaded: true, exports: fn };
}

// Loads index.js with its collaborators stubbed and waits for main() to settle.
async function runIndex(fixOutput) {
  const calls = { runFixSast: [], createPr: 0, uploadPrComment: 0 };
  stubModule('setup-ast-grep', async () => {});
  stubModule('fetch-sast-results', async () => {});
  stubModule('run-fix-sca', async () => ({ hasChanges: false }));
  stubModule('run-fix-sast', async (...args) => { calls.runFixSast.push(args); return fixOutput; });
  stubModule('create-pr', async () => { calls.createPr++; return { prResponse: { number: 7, html_url: 'u' } }; });
  stubModule('upload-pr-comment', async () => { calls.uploadPrComment++; });
  require(path.join(SRC, 'index.js'));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.strictEqual(outputs.failed, undefined);
  return calls;
}

test('runFixSast: FNF passes env to the CLI and returns early on the FNF marker', async () => {
  const runFixSast = require(path.join(SRC, 'run-fix-sast'));
  const calls = stubExec({ cliStdout: 'INF Building GitHubContext for FNF callback\n' });

  const result = await runFixSast(workspaceDir, '', 'SAST-1', path.join(workspaceDir, 'source-code'), true, CORRELATION_ID);

  assert.deepStrictEqual(result, { hasChanges: false, fireAndForget: true });
  assert.strictEqual(calls.length, 1, 'no git diff after FNF submission');
  assert.strictEqual(calls[0].env.FNF_FEATURE_FLAG, 'true');
  assert.strictEqual(calls[0].env.CORRELATION_ID, CORRELATION_ID);
  assert.strictEqual(outputs['run-next-step'], 'false');
});

test('runFixSast: FNF enabled but CLI without FNF support falls back to polling', async () => {
  const runFixSast = require(path.join(SRC, 'run-fix-sast'));
  stubExec({ diffStdout: 'src/a.java\n' });

  const result = await runFixSast(workspaceDir, '', 'SAST-1', path.join(workspaceDir, 'source-code'), true, CORRELATION_ID);

  assert.strictEqual(result.hasChanges, true);
  assert.strictEqual(result.fireAndForget, undefined);
});

test('runFixSast: polling mode sets no FNF env and checks git diff', async () => {
  const runFixSast = require(path.join(SRC, 'run-fix-sast'));
  const calls = stubExec({ diffStdout: 'src/a.java\n' });

  const result = await runFixSast(workspaceDir, '', 'SAST-1', path.join(workspaceDir, 'source-code'));

  assert.strictEqual(result.hasChanges, true);
  assert.strictEqual(calls[0].env.FNF_FEATURE_FLAG, undefined);
  assert.strictEqual(calls[0].env.CORRELATION_ID, undefined);
  assert.ok(calls.some((c) => c.cmd === 'git' && c.args.includes('--name-only')));
});

test('runFixSast: a CWE with no known severity gets the medium emoji', async () => {
  const runFixSast = require(path.join(SRC, 'run-fix-sast'));
  const sourceCodeDir = path.join(workspaceDir, 'source-code');
  fs.writeFileSync(path.join(workspaceDir, 'veracode_artifact_directory', 'results.json'), JSON.stringify({
    findings: [{ cwe_id: 89 }, { cwe_id: 117, severity: 0 }, { cwe_id: 78, severity: 4 }],
  }));
  fs.writeFileSync(path.join(sourceCodeDir, 'sast-fix-report.md'), '• **Successful Fix:** CWE-89 (1) CWE-117 (1) CWE-78 (1)\n');
  stubExec();

  const { reportContent } = await runFixSast(workspaceDir, '', 'SAST-1', sourceCodeDir);

  assert.ok(reportContent.includes('🟡 CWE-89 (1) 🟡 CWE-117 (1) 🟠 CWE-78 (1)'), reportContent);
});

test('runFixSast: a worker-rendered report is not enriched again', async () => {
  const runFixSast = require(path.join(SRC, 'run-fix-sast'));
  const sourceCodeDir = path.join(workspaceDir, 'source-code');
  fs.writeFileSync(path.join(workspaceDir, 'veracode_artifact_directory', 'results.json'), JSON.stringify({
    findings: [{ cwe_id: 89, severity: 5 }],
  }));
  const workerReport = '• **Successful Fix:** **1 vulnerability** 🔴 CWE-89 (1)  \n\n> [!NOTE]\n> Rescan is recommended to confirm CWE fixes.\n';
  fs.writeFileSync(path.join(sourceCodeDir, 'sast-fix-report.md'), workerReport);
  stubExec();

  const { reportContent } = await runFixSast(workspaceDir, '', 'SAST-1', sourceCodeDir);

  assert.strictEqual(reportContent, workerReport);
  assert.strictEqual(fs.readFileSync(path.join(sourceCodeDir, 'sast-fix-report.md'), 'utf8'), workerReport);
});

test('index: SAST + FNF passes enableFnf/correlationId and skips PR and comment', async () => {
  inputs = { ...inputs, 'fix-sast-params': 'SAST-1', 'fnf-feature-flag': 'true' };
  github.context.payload = { client_payload: { user_config: { correlation_id: CORRELATION_ID } } };

  const calls = await runIndex({ hasChanges: false, fireAndForget: true });

  assert.strictEqual(calls.runFixSast[0][4], true);
  assert.strictEqual(calls.runFixSast[0][5], CORRELATION_ID);
  assert.strictEqual(calls.createPr, 0);
  assert.strictEqual(calls.uploadPrComment, 0);
  assert.ok(!fs.existsSync(path.join(workspaceDir, 'source-code', 'sca-fix-status')));
});

test('index: SAST without correlation id keeps polling flow and creates the PR', async () => {
  inputs = { ...inputs, 'fix-sast-params': 'SAST-1', 'fnf-feature-flag': 'true' };
  github.context.payload = { client_payload: { user_config: {} } };

  const calls = await runIndex({ hasChanges: true, reportContent: 'report' });

  assert.strictEqual(calls.runFixSast[0][4], false);
  assert.strictEqual(calls.createPr, 1);
  assert.strictEqual(calls.uploadPrComment, 1);
});

test('index: SAST polling with no changes posts no comment and leaves it to the app', async () => {
  inputs = { ...inputs, 'fix-sast-params': 'SAST-1' };
  github.context.payload = { client_payload: { user_config: {} } };

  const calls = await runIndex({ hasChanges: false, reportContent: 'report' });

  assert.strictEqual(calls.createPr, 0);
  assert.strictEqual(calls.uploadPrComment, 0);
  assert.strictEqual(fs.readFileSync(path.join(workspaceDir, 'source-code', 'sca-fix-status'), 'utf8'), 'NO_CHANGES_DETECTED');
});

test('index: SAST with fnf-feature-flag false keeps polling flow', async () => {
  inputs = { ...inputs, 'fix-sast-params': 'SAST-1', 'fnf-feature-flag': 'false' };
  github.context.payload = { client_payload: { user_config: { correlation_id: CORRELATION_ID } } };

  const calls = await runIndex({ hasChanges: true, reportContent: 'report' });

  assert.strictEqual(calls.runFixSast[0][4], false);
  assert.strictEqual(calls.createPr, 1);
});
