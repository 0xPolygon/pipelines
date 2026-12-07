import assert from 'node:assert/strict';
import * as nodeFs from 'node:fs';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import { main, pathProblem, plainPathProblem, stripJsonc } from './static-deploy-guard.mjs';

const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const scratch = () => {
  const root = mkdtempSync(join(tmpdir(), 'static-deploy-guard-'));
  roots.push(root);
  return root;
};

// A scratch checkout: files maps repository-relative paths to contents.
const checkout = (files = {}) => {
  const root = scratch();
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
};

// The step outputs a check appended to GITHUB_OUTPUT, by name.
const readOutputs = (file) => {
  const outputs = {};
  const lines = readFileSync(file, 'utf8').split('\n');
  for (let i = 0; i < lines.length; ) {
    const header = /^(.+)<<(.+)$/.exec(lines[i]);
    i += 1;
    if (!header) continue;
    const body = [];
    while (i < lines.length && lines[i] !== header[2]) {
      body.push(lines[i]);
      i += 1;
    }
    i += 1;
    outputs[header[1]] = body.join('\n');
  }
  return outputs;
};

const run = ({ env, cwd = checkout(), newDelimiter }) => {
  const outputFile = join(scratch(), 'github-output');
  writeFileSync(outputFile, '');
  const lines = [];
  const code = main({
    env: { GITHUB_OUTPUT: outputFile, ...env },
    cwd,
    log: (l) => lines.push(l),
    newDelimiter
  });
  return { code, out: lines.join('\n'), outputs: readOutputs(outputFile) };
};

const site = { 'package.json': JSON.stringify({ name: '@scope/site', version: '1.2.3' }) };

const context = (overrides = {}) => ({
  CHECK: 'context',
  ENVIRONMENT: 'staging',
  PRODUCTION_ENVIRONMENT: 'production',
  WORKING_DIRECTORY: '.',
  PACKAGE_DIRECTORY: '',
  ASSETS_DIRECTORY: 'dist',
  BUILD_SCRIPT: 'build',
  EVENT_NAME: 'push',
  REF: 'refs/heads/main',
  REF_TYPE: 'branch',
  REF_NAME: 'main',
  DEFAULT_BRANCH: 'main',
  ...overrides
});

const releaseTag = (tag) => ({ REF: `refs/tags/${tag}`, REF_TYPE: 'tag', REF_NAME: tag });

describe('static deploy guard: context', () => {
  it('C1: fails on an empty environment', () => {
    const { code, out } = run({ env: context({ ENVIRONMENT: '' }) });
    assert.equal(code, 1);
    assert.match(out, /^::error::ENVIRONMENT "" is empty or not a valid environment name/);
  });

  it('C1: fails on an environment name with other characters', () => {
    for (const ENVIRONMENT of ['prod uction', '-staging', 'stag/ing', 'staging\nx']) {
      assert.equal(run({ env: context({ ENVIRONMENT }) }).code, 1, ENVIRONMENT);
    }
  });

  it('C1: fails on an empty production environment name', () => {
    assert.equal(run({ env: context({ PRODUCTION_ENVIRONMENT: '' }) }).code, 1);
  });

  it('C2: fails closed on an empty or missing default branch', () => {
    const { code, out } = run({ env: context({ DEFAULT_BRANCH: '' }) });
    assert.equal(code, 1);
    assert.match(out, /default branch is not available/);
    const env = context();
    delete env.DEFAULT_BRANCH;
    assert.equal(run({ env }).code, 1);
  });

  it('C3: fails on an event other than push or workflow_dispatch', () => {
    for (const EVENT_NAME of ['pull_request', 'pull_request_target', 'workflow_run', '']) {
      const { code, out } = run({ env: context({ EVENT_NAME }) });
      assert.equal(code, 1, EVENT_NAME);
      assert.match(out, /runs only on push or workflow_dispatch/);
    }
  });

  it('C3: passes on workflow_dispatch from the default branch', () => {
    assert.equal(run({ env: context({ EVENT_NAME: 'workflow_dispatch' }) }).code, 0);
  });

  it('C4: fails on an absolute, parent-relative or backslashed directory', () => {
    for (const [name, value] of [
      ['WORKING_DIRECTORY', '/srv/site'],
      ['WORKING_DIRECTORY', 'C:/site'],
      ['WORKING_DIRECTORY', 'apps/../..'],
      ['PACKAGE_DIRECTORY', '../other'],
      ['PACKAGE_DIRECTORY', 'apps\\site'],
      ['ASSETS_DIRECTORY', '/tmp/dist'],
      ['ASSETS_DIRECTORY', '../dist']
    ]) {
      const { code, out } = run({ env: context({ [name]: value }) });
      assert.equal(code, 1, `${name}=${value}`);
      assert.match(out, new RegExp(`^::error::${name} `));
    }
  });

  it('C4: fails when the assets directory is empty or the working directory itself', () => {
    for (const ASSETS_DIRECTORY of ['', '.', './', './.']) {
      const { code, out } = run({ env: context({ ASSETS_DIRECTORY }) });
      assert.equal(code, 1, ASSETS_DIRECTORY);
      assert.match(out, /is empty or is the working directory itself/);
    }
  });

  it('C4: accepts nested relative directories', () => {
    const cwd = checkout({ 'apps/site/package.json': site['package.json'] });
    const env = context({
      WORKING_DIRECTORY: 'apps/site',
      ASSETS_DIRECTORY: 'build/client',
      ...releaseTag('@scope/site@1.2.3'),
      ENVIRONMENT: 'production'
    });
    assert.equal(run({ env, cwd }).code, 0);
  });

  it('C5: fails on a build script name with other characters', () => {
    for (const BUILD_SCRIPT of ['', 'build; rm -rf /', 'build && x', '$(x)', 'a b']) {
      const { code, out } = run({ env: context({ BUILD_SCRIPT }) });
      assert.equal(code, 1, BUILD_SCRIPT);
      assert.match(out, /BUILD_SCRIPT .* is not a valid package.json script name/);
    }
  });

  it('C5: accepts script names with colons, dots, dashes and underscores', () => {
    assert.equal(run({ env: context({ BUILD_SCRIPT: 'build:site.prod_v-2' }) }).code, 0);
  });

  it('C6: passes production on the matching release tag', () => {
    const { code, out } = run({
      env: context({ ENVIRONMENT: 'production', ...releaseTag('@scope/site@1.2.3') }),
      cwd: checkout(site)
    });
    assert.equal(code, 0);
    assert.match(
      out,
      /^Static deploy context ok: production from the release tag @scope\/site@1.2.3$/
    );
  });

  it('C6: passes production on workflow_dispatch from the release tag', () => {
    const env = context({
      ENVIRONMENT: 'production',
      EVENT_NAME: 'workflow_dispatch',
      ...releaseTag('@scope/site@1.2.3')
    });
    assert.equal(run({ env, cwd: checkout(site) }).code, 0);
  });

  it('C6: fails production on the default branch', () => {
    const { code, out } = run({ env: context({ ENVIRONMENT: 'production' }), cwd: checkout(site) });
    assert.equal(code, 1);
    assert.match(out, /^::error::production is deployed only from the release tag/);
  });

  it('C6: fails production on a tag of another version or package', () => {
    for (const tag of [
      '@scope/site@1.2.4',
      '@scope/other@1.2.3',
      'v1.2.3',
      '@scope/site@1.2.3-x'
    ]) {
      const env = context({ ENVIRONMENT: 'production', ...releaseTag(tag) });
      const { code, out } = run({ env, cwd: checkout(site) });
      assert.equal(code, 1, tag);
      assert.match(out, /got the tag/);
    }
  });

  it('C6: reads the release tag from the package directory when it is set', () => {
    const cwd = checkout({
      'package.json': JSON.stringify({ name: 'root', version: '0.0.0' }),
      'packages/site/package.json': site['package.json']
    });
    const env = context({
      ENVIRONMENT: 'production',
      PACKAGE_DIRECTORY: 'packages/site',
      ...releaseTag('@scope/site@1.2.3')
    });
    assert.equal(run({ env, cwd }).code, 0);
    assert.equal(run({ env: { ...env, PACKAGE_DIRECTORY: '' }, cwd }).code, 1);
  });

  it('C6: fails production when package.json is missing, unparseable or incomplete', () => {
    const env = context({ ENVIRONMENT: 'production', ...releaseTag('@scope/site@1.2.3') });
    for (const files of [
      {},
      { 'package.json': '{ not json' },
      { 'package.json': JSON.stringify({ name: '@scope/site' }) },
      { 'package.json': JSON.stringify({ name: '@scope/site', version: 123 }) },
      { 'package.json': JSON.stringify({ name: '', version: '' }) },
      { 'package.json': 'null' }
    ]) {
      const { code, out } = run({ env, cwd: checkout(files) });
      assert.equal(code, 1, JSON.stringify(files));
      assert.match(out, /^::error::production is deployed only from the release tag/);
    }
  });

  it('C6: treats a differently cased production name as production', () => {
    const { code } = run({ env: context({ ENVIRONMENT: 'Production' }), cwd: checkout(site) });
    assert.equal(code, 1);
  });

  it('C6: honours a custom production environment name', () => {
    const env = context({ ENVIRONMENT: 'live', PRODUCTION_ENVIRONMENT: 'live' });
    assert.equal(run({ env, cwd: checkout(site) }).code, 1);
    const tagged = { ...env, ...releaseTag('@scope/site@1.2.3') };
    assert.equal(run({ env: tagged, cwd: checkout(site) }).code, 0);
  });

  it('C7: passes staging on the default branch, push and manual', () => {
    for (const EVENT_NAME of ['push', 'workflow_dispatch']) {
      const { code, out } = run({ env: context({ EVENT_NAME }) });
      assert.equal(code, 0);
      assert.equal(out, 'Static deploy context ok: staging from refs/heads/main');
    }
  });

  it('C7: passes staging on the release tag', () => {
    const env = context(releaseTag('@scope/site@1.2.3'));
    assert.equal(run({ env, cwd: checkout(site) }).code, 0);
  });

  it('C7: fails staging on another branch, a lookalike branch or another tag', () => {
    for (const ref of [
      { REF: 'refs/heads/staging', REF_TYPE: 'branch', REF_NAME: 'staging' },
      { REF: 'refs/heads/main-2', REF_TYPE: 'branch', REF_NAME: 'main-2' },
      { REF: 'refs/pull/1/merge', REF_TYPE: 'branch', REF_NAME: '1/merge' },
      releaseTag('v9')
    ]) {
      const { code, out } = run({ env: context(ref), cwd: checkout(site) });
      assert.equal(code, 1, ref.REF);
      assert.match(
        out,
        /^::error::staging is deployed only from refs\/heads\/main or the release tag/
      );
    }
  });
});

describe('static deploy guard: build-env', () => {
  const buildEnv = (BUILD_ENV, extra = {}) => ({ CHECK: 'build-env', BUILD_ENV, ...extra });

  it('B1: passes and writes nothing when empty or blank', () => {
    for (const value of ['', '\n\n', '  \r\n\t\n']) {
      const { code } = run({ env: buildEnv(value) });
      assert.equal(code, 0);
    }
    assert.equal(run({ env: { CHECK: 'build-env' } }).code, 0);
  });

  it('B2: fails on a line that is not NAME=value, naming only the line number', () => {
    for (const [value, line] of [
      ['VITE_A=1\nnot a pair', 2],
      ['lower=x', 1],
      ['\n1ABC=x', 2],
      [' VITE_A=1', 1],
      ['VITE A=1', 1],
      ['=value', 1]
    ]) {
      const { code, out } = run({ env: buildEnv(value, { GITHUB_ENV: '/dev/null' }) });
      assert.equal(code, 1, value);
      assert.equal(
        out,
        `::error::build_env: line ${line} is not NAME=value with NAME in [A-Z][A-Z0-9_]*.`
      );
    }
  });

  it('B2: never prints a value', () => {
    const { out } = run({ env: buildEnv('VITE_SECRETISH=hunter2\nbad line hunter2') });
    assert.doesNotMatch(out, /hunter2/);
  });

  it('B3: fails on reserved names and prefixes', () => {
    for (const name of [
      'GITHUB_TOKEN',
      'RUNNER_TEMP',
      'ACTIONS_RUNTIME_TOKEN',
      'INPUT_X',
      'NPM_CONFIG_REGISTRY',
      'PNPM_HOME',
      'NODE_OPTIONS',
      'CLOUDFLARE_API_TOKEN',
      'WRANGLER_LOG',
      'LD_PRELOAD',
      'DYLD_INSERT_LIBRARIES',
      'PATH',
      'HOME',
      'SHELL',
      'CI',
      'BUILD_SCRIPT'
    ]) {
      const { code, out } = run({ env: buildEnv(`${name}=x`, { GITHUB_ENV: '/dev/null' }) });
      assert.equal(code, 1, name);
      assert.match(out, /which the build environment may not set/);
    }
  });

  it('B4: fails on a name given twice', () => {
    const { code, out } = run({ env: buildEnv('VITE_A=1\nVITE_B=2\nVITE_A=3') });
    assert.equal(code, 1);
    assert.match(out, /line 3 sets VITE_A a second time/);
  });

  it('B5: appends valid lines to GITHUB_ENV in the multi-line form', () => {
    const dir = checkout({ 'github-env': 'EXISTING=1\n' });
    const target = join(dir, 'github-env');
    const delimiters = ['D1', 'D2'];
    const { code, out } = run({
      env: buildEnv('VITE_URL=https://a.example/?x=1=2\r\n\nVITE_EMPTY=\nVITE_SP= a b ', {
        GITHUB_ENV: target
      }),
      newDelimiter: () => delimiters.shift() ?? 'D3'
    });
    assert.equal(code, 0);
    assert.equal(
      readFileSync(target, 'utf8'),
      'EXISTING=1\n' +
        'VITE_URL<<D1\nhttps://a.example/?x=1=2\nD1\n' +
        'VITE_EMPTY<<D2\n\nD2\n' +
        'VITE_SP<<D3\n a b \nD3\n'
    );
    assert.equal(out, 'Build environment ok: exported VITE_URL, VITE_EMPTY, VITE_SP');
  });

  it('B5: picks a delimiter that does not occur in the value', () => {
    const dir = checkout({ 'github-env': '' });
    const target = join(dir, 'github-env');
    const delimiters = ['EOF', 'EOF2'];
    const { code } = run({
      env: buildEnv('VITE_A=xEOFx', { GITHUB_ENV: target }),
      newDelimiter: () => delimiters.shift()
    });
    assert.equal(code, 0);
    assert.equal(readFileSync(target, 'utf8'), 'VITE_A<<EOF2\nxEOFx\nEOF2\n');
  });

  it('B5: uses a random delimiter by default', () => {
    const dir = checkout({ 'github-env': '' });
    const target = join(dir, 'github-env');
    assert.equal(run({ env: buildEnv('VITE_A=1', { GITHUB_ENV: target }) }).code, 0);
    assert.match(readFileSync(target, 'utf8'), /^VITE_A<<(EOF_[0-9a-f-]{36})\n1\n\1\n$/);
  });

  it('B5: writes nothing when any line is invalid', () => {
    const dir = checkout({ 'github-env': '' });
    const target = join(dir, 'github-env');
    assert.equal(run({ env: buildEnv('VITE_A=1\nPATH=/x', { GITHUB_ENV: target }) }).code, 1);
    assert.equal(readFileSync(target, 'utf8'), '');
  });

  it('B6: fails when GITHUB_ENV is unset and there is a value', () => {
    const { code, out } = run({ env: buildEnv('VITE_A=1') });
    assert.equal(code, 1);
    assert.match(out, /GITHUB_ENV is not set/);
  });
});

describe('static deploy guard: context in the deploy job', () => {
  const production = (overrides = {}) =>
    context({
      ENVIRONMENT: 'production',
      REPO_DIRECTORY: 'repo',
      ...releaseTag('@scope/site@1.2.3'),
      ...overrides
    });
  const repoSite = { 'repo/package.json': site['package.json'] };

  it('P1: reads the release tag from the package.json under REPO_DIRECTORY', () => {
    assert.equal(run({ env: production(), cwd: checkout(repoSite) }).code, 0);
  });

  it('P1: a package.json outside REPO_DIRECTORY is not read', () => {
    assert.equal(run({ env: production(), cwd: checkout(site) }).code, 1);
    const wrongVersion = {
      'repo/package.json': JSON.stringify({ name: '@scope/site', version: '9.9.9' })
    };
    assert.equal(run({ env: production(), cwd: checkout({ ...site, ...wrongVersion }) }).code, 1);
  });

  it('P1: reads PACKAGE_DIRECTORY under REPO_DIRECTORY', () => {
    const cwd = checkout({
      'repo/package.json': JSON.stringify({ name: 'root', version: '0.0.0' }),
      'repo/packages/site/package.json': site['package.json']
    });
    const env = production({ PACKAGE_DIRECTORY: 'packages/site' });
    assert.equal(run({ env, cwd }).code, 0);
    assert.equal(run({ env: { ...env, PACKAGE_DIRECTORY: '' }, cwd }).code, 1);
  });

  it('P1: fails closed when the package.json is missing, unparseable or incomplete', () => {
    for (const files of [
      {},
      { 'repo/package.json': '{ not json' },
      { 'repo/package.json': JSON.stringify({ name: '@scope/site' }) },
      { 'repo/package.json': 'null' }
    ]) {
      const { code, out } = run({ env: production(), cwd: checkout(files) });
      assert.equal(code, 1, JSON.stringify(files));
      assert.match(out, /^::error::production is deployed only from the release tag/);
    }
  });

  it('P1: refuses a package.json that is a symbolic link or a directory', () => {
    const target = checkout(site);
    const linked = checkout();
    mkdirSync(join(linked, 'repo'));
    symlinkSync(join(target, 'package.json'), join(linked, 'repo/package.json'));
    assert.equal(run({ env: production(), cwd: linked }).code, 1);
    assert.equal(run({ env: production(), cwd: checkout({ 'repo/package.json/x': 'a' }) }).code, 1);
  });

  it('P1: a branch run needs no package.json', () => {
    assert.equal(run({ env: context({ REPO_DIRECTORY: 'repo' }), cwd: checkout() }).code, 0);
  });

  it('P2: the working and package directories must be plain paths, so the sparse checkout stays exact', () => {
    for (const bad of ['./site', 'site/', 'a//b', 'a/./b', 'a/*', 'a?', '[ab]', 'a/**/b', '']) {
      for (const name of ['WORKING_DIRECTORY', 'PACKAGE_DIRECTORY']) {
        if (name === 'PACKAGE_DIRECTORY' && bad === '') continue;
        const { code, out } = run({ env: context({ [name]: bad }) });
        assert.equal(code, 1, `${name}=${bad}`);
        assert.ok(out.startsWith(`::error::${name} `), out);
      }
    }
  });

  it('P2: accepts ., nested names, spaces and the empty package directory', () => {
    for (const WORKING_DIRECTORY of ['.', 'apps/site', 'a b/c-d_e.f', '.hidden/x']) {
      assert.equal(run({ env: context({ WORKING_DIRECTORY }) }).code, 0, WORKING_DIRECTORY);
    }
    assert.equal(run({ env: context({ PACKAGE_DIRECTORY: '.' }) }).code, 0);
  });

  it('P2: a control character in a directory input is refused', () => {
    for (const WORKING_DIRECTORY of ['site\n/*', 'site\r', 'si\x00te']) {
      const { code, out } = run({ env: context({ WORKING_DIRECTORY }) });
      assert.equal(code, 1, JSON.stringify(WORKING_DIRECTORY));
      assert.match(out, /^::error::WORKING_DIRECTORY ".*" contains a control character/);
    }
    assert.equal(pathProblem('a\x7fb'), 'contains a control character');
  });

  it('P2: REPO_DIRECTORY must stay inside the workspace', () => {
    for (const REPO_DIRECTORY of ['/repo', '../repo', 'a\\b']) {
      assert.equal(run({ env: context({ REPO_DIRECTORY }) }).code, 1, REPO_DIRECTORY);
    }
  });
});

describe('static deploy guard: config', () => {
  const config = (overrides = {}) => ({
    CHECK: 'config',
    WORKING_DIRECTORY: '.',
    ASSETS_DIRECTORY: 'dist',
    WRANGLER_ENVIRONMENT: 'staging',
    ...overrides
  });
  const toml = (text) => checkout({ 'wrangler.toml': text });
  const ok = 'name = "site"\nmain = "src/worker.ts"\n[assets]\ndirectory = "./dist"\n';

  it('C4: config fails on a directory outside the repository', () => {
    for (const env of [
      config({ WORKING_DIRECTORY: '../x' }),
      config({ ASSETS_DIRECTORY: '/dist' }),
      config({ ASSETS_DIRECTORY: '.' })
    ]) {
      assert.equal(run({ env, cwd: toml(ok) }).code, 1);
    }
  });

  it('F1: fails when no wrangler configuration is present', () => {
    const { code, out } = run({ env: config(), cwd: checkout({ 'package.json': '{}' }) });
    assert.equal(code, 1);
    assert.match(
      out,
      /must hold exactly one of wrangler.toml, wrangler.json, wrangler.jsonc; found 0/
    );
  });

  it('F1: fails when more than one wrangler configuration is present', () => {
    const cwd = checkout({ 'wrangler.toml': ok, 'wrangler.jsonc': '{}' });
    const { code, out } = run({ env: config(), cwd });
    assert.equal(code, 1);
    assert.match(out, /found 2/);
  });

  it('F1: looks in the working directory', () => {
    const cwd = checkout({
      'apps/other/wrangler.toml': ok,
      'apps/site/wrangler.json': '{"name":"s"}'
    });
    assert.equal(run({ env: config({ WORKING_DIRECTORY: 'apps/site' }), cwd }).code, 0);
    assert.equal(run({ env: config({ WORKING_DIRECTORY: 'apps' }), cwd }).code, 1);
  });

  it('F2: fails on a [build] table, top level or under an environment', () => {
    for (const text of [
      `${ok}[build]\ncommand = "pnpm run build"\n`,
      `${ok}[build.upload]\nformat = "x"\n`,
      `${ok}[env.staging.build]\ncommand = "x"\n`,
      `${ok}[ env . "staging" . build ]\ncommand = "x"\n`,
      `${ok}[[build]]\ncommand = "x"\n`,
      `${ok}["build"]\ncommand = "x"\n`,
      `${ok}["\\u0062uild"]\ncommand = "x"\n`
    ]) {
      const { code, out } = run({ env: config(), cwd: toml(text) });
      assert.equal(code, 1, text);
      assert.match(out, /^::error::wrangler.toml sets ".*", a custom build command/);
    }
  });

  it('F2: fails on build keys, dotted keys and inline tables', () => {
    for (const text of [
      `build = { command = "x" }\n${ok}`,
      `build.command = "x"\n${ok}`,
      `env.staging.build.command = "x"\n${ok}`,
      `env = { staging = { build = { command = "x" } } }\n${ok}`,
      `${ok}[env.staging]\nbuild = { command = "x" }\n`,
      `${ok}[env.staging]\nbuild.command = "x"\n`,
      `${ok}[env]\nstaging.build.command = "x"\n`,
      `${ok}[env]\nstaging = {\n  build = { command = "x" },\n}\n`
    ]) {
      assert.equal(run({ env: config(), cwd: toml(text) }).code, 1, text);
    }
  });

  it('F2: ignores comments and strings, and build keys in other tables', () => {
    const text =
      '# [build]\n' +
      '#build = "x"\n' +
      `${ok}` +
      'compatibility_flags = [\n  "nodejs_compat", # build = "x"\n]\n' +
      'note = """\n[build]\nbuild = "x"\n"""\n' +
      "raw = '''\n[build]\n'''\n" +
      'quoted = "[build] build = 1"\n' +
      '[vars]\nbuild = "1"\nBUILD_ID = "x"\n' +
      '[env.staging]\nname = "site-staging"\nvars = { build = "1" }\n' +
      '[env.staging.vars]\nbuild = "1"\n' +
      'when = 1979-05-27 07:32:00Z\n';
    const { code, out } = run({ env: config(), cwd: toml(text) });
    assert.equal(code, 0, out);
  });

  it('F2: keeps table context across multi-line strings', () => {
    const text = `${ok}[vars]\nnote = """\n[other]\n"""\n[env.staging]\nbuild = "x"\n`;
    assert.equal(run({ env: config(), cwd: toml(text) }).code, 1);
    const escaped = `note = """a \\""" [vars] """\nbuild = "x"\n${ok}`;
    assert.equal(run({ env: config(), cwd: toml(escaped) }).code, 1);
  });

  it('F2: fails when the TOML cannot be read', () => {
    for (const text of [
      `${ok}[build\n`,
      'name = "unterminated\n',
      'a = """\nopen\n',
      'name site\n'
    ]) {
      const { code, out } = run({ env: config(), cwd: toml(text) });
      assert.equal(code, 1, text);
      assert.match(out, /cannot be read/);
    }
  });

  it('F3: fails on a build key in wrangler.json, top level or under an environment', () => {
    for (const text of [
      '{"name":"s","build":{"command":"x"}}',
      '{"name":"s","env":{"staging":{"build":{"command":"x"}}}}',
      '{"name":"s","\\u0062uild":{}}',
      '{"name":"s","build":null}'
    ]) {
      const { code, out } = run({ env: config(), cwd: checkout({ 'wrangler.json': text }) });
      assert.equal(code, 1, text);
      assert.match(out, /a custom build command/);
    }
  });

  it('F3: reads JSONC comments and trailing commas', () => {
    const text =
      '{\n  // "build": {},\n  /* "build": {} */\n  "name": "s // not a comment",\n' +
      '  "env": { "staging": { "vars": { "build": "1" }, }, },\n}\n';
    const cwd = checkout({ 'wrangler.jsonc': text });
    assert.equal(run({ env: config(), cwd }).code, 0);
    const withBuild = text.replace('"name"', '"build": { "command": "x" },\n  "name"');
    assert.equal(run({ env: config(), cwd: checkout({ 'wrangler.jsonc': withBuild }) }).code, 1);
  });

  it('F3: fails when the JSON does not parse or is not an object', () => {
    for (const text of ['{ "name": ', '[]', '"x"', '{ /* open ']) {
      const { code } = run({ env: config(), cwd: checkout({ 'wrangler.jsonc': text }) });
      assert.equal(code, 1, text);
    }
  });

  it('F5: passes a plain configuration with no assets directory present', () => {
    const { code, out } = run({ env: config(), cwd: toml(ok) });
    assert.equal(code, 0);
    assert.equal(out, 'Wrangler configuration ok: wrangler.toml has no custom build command');
  });

  it('F6: reads only the working directory, whatever sits above it or a redirect beside it', () => {
    const cwd = checkout({
      'apps/site/wrangler.toml': ok,
      'apps/site/.wrangler/deploy/config.json': '{}',
      'apps/wrangler.toml': '{"build":{"command":"x"}}',
      'wrangler.json': '{"name":"s","build":{"command":"x"}}',
      '.wrangler/deploy/config.json': '{}'
    });
    const { code, out, outputs } = run({ env: config({ WORKING_DIRECTORY: 'apps/site' }), cwd });
    assert.equal(code, 0, out);
    assert.equal(outputs['config-file'], 'wrangler.toml');
  });

  it('F6: plainPathProblem refuses what could widen an exact sparse path', () => {
    assert.equal(plainPathProblem('.'), null);
    assert.equal(plainPathProblem('apps/site'), null);
    for (const bad of ['a/', '/a', 'a//b', './a', 'a/../b', 'a*', 'a?b', 'a[1]']) {
      assert.notEqual(plainPathProblem(bad), null, bad);
    }
  });

  // The sample a reviewer found: wrangler's parser ends the line comment at
  // the lone carriage return, so `build` is a real key.
  const loneCrSample =
    '{\n  "name": "x", // note\r  "build": { "command": "echo pwned" },\n  "main": "a.js"\n}';

  it('F8: a JSONC line comment ends at a carriage return', () => {
    const parsed = JSON.parse(stripJsonc(loneCrSample));
    assert.equal(Object.hasOwn(parsed, 'build'), true);
    assert.equal(stripJsonc('// a\r\n1'), '\r\n1');
  });

  it('F8: fails on a carriage return not followed by a line feed', () => {
    for (const [file, text] of [
      ['wrangler.jsonc', loneCrSample],
      ['wrangler.json', '{"name":"s",\r"main":"a.js"}'],
      ['wrangler.toml', `# note\rbuild = "x"\n${ok}`],
      ['wrangler.toml', `${ok}\r`]
    ]) {
      const { code, out } = run({ env: config(), cwd: checkout({ [file]: text }) });
      assert.equal(code, 1, JSON.stringify(text));
      assert.match(
        out,
        /^::error::wrangler\.(toml|json|jsonc) has a carriage return that is not followed by a line feed/
      );
    }
  });

  it('F8: accepts CRLF line endings', () => {
    for (const [file, text] of [
      ['wrangler.toml', `# note\r\n${ok.replaceAll('\n', '\r\n')}`],
      ['wrangler.jsonc', '{\r\n  // note\r\n  "name": "s",\r\n}\r\n']
    ]) {
      const { code, out } = run({ env: config(), cwd: checkout({ [file]: text }) });
      assert.equal(code, 0, out);
    }
  });

  it('C8: fails on an assets directory that tools read or run from', () => {
    for (const ASSETS_DIRECTORY of [
      'node_modules/.bin',
      'public/node_modules',
      'public/Node_Modules/x',
      '.wrangler',
      '.wrangler/deploy',
      './.git/hooks',
      '.github',
      '.GitHub/workflows',
      '.pipelines/x',
      '.worker-bundle',
      '.Worker-Bundle/x'
    ]) {
      for (const env of [config({ ASSETS_DIRECTORY }), context({ ASSETS_DIRECTORY })]) {
        const { code, out } = run({ env, cwd: checkout({ ...site, 'wrangler.toml': ok }) });
        assert.equal(code, 1, `${env.CHECK} ${ASSETS_DIRECTORY}`);
        assert.match(
          out,
          /^::error::ASSETS_DIRECTORY ".*" has a node_modules segment or starts with/
        );
      }
    }
  });

  it('C8: accepts other dot-directories and plain build directories', () => {
    for (const ASSETS_DIRECTORY of [
      '.output/public',
      'build/client',
      'dist',
      'public/.well-known'
    ]) {
      for (const env of [config({ ASSETS_DIRECTORY }), context({ ASSETS_DIRECTORY })]) {
        const { code, out } = run({ env, cwd: checkout({ ...site, 'wrangler.toml': ok }) });
        assert.equal(code, 0, `${env.CHECK} ${ASSETS_DIRECTORY}: ${out}`);
      }
    }
  });
});

describe('static deploy guard: config outputs and links', () => {
  const config = (overrides = {}) => ({
    CHECK: 'config',
    WORKING_DIRECTORY: '.',
    ASSETS_DIRECTORY: 'dist',
    WRANGLER_ENVIRONMENT: 'staging',
    ...overrides
  });
  const hasMain = ({ file, text, WRANGLER_ENVIRONMENT = 'staging' }) => {
    const { code, out, outputs } = run({
      env: config({ WRANGLER_ENVIRONMENT }),
      cwd: checkout({ [file]: text })
    });
    assert.equal(code, 0, out);
    assert.equal(outputs['config-file'], file);
    return outputs['has-main'];
  };

  it('M1: has-main is true when the configuration names a Worker entry at the top level', () => {
    assert.equal(hasMain({ file: 'wrangler.toml', text: 'name = "s"\nmain = "w.ts"\n' }), 'true');
    assert.equal(hasMain({ file: 'wrangler.jsonc', text: '{"name":"s","main":"w.ts"}' }), 'true');
  });

  it('M1: has-main is true when only the deployed environment names one', () => {
    for (const [file, text] of [
      ['wrangler.toml', 'name = "s"\n[env.staging]\nmain = "w.ts"\n'],
      ['wrangler.toml', 'name = "s"\nenv = { staging = { main = "w.ts" } }\n'],
      ['wrangler.toml', 'name = "s"\n[env."staging"]\nmain = "w.ts"\n'],
      ['wrangler.json', '{"env":{"staging":{"main":"w.ts"}}}']
    ]) {
      assert.equal(hasMain({ file, text }), 'true', text);
    }
  });

  it('M1: has-main is false for an assets-only site, another environment, and a key called main elsewhere', () => {
    for (const [file, text] of [
      ['wrangler.toml', 'name = "s"\n[assets]\ndirectory = "./dist"\n'],
      ['wrangler.toml', 'name = "s"\n[env.production]\nmain = "w.ts"\n'],
      ['wrangler.toml', 'name = "s"\n[vars]\nmain = "w.ts"\n'],
      ['wrangler.toml', 'name = "s"\n[assets]\nmain = "x"\n'],
      ['wrangler.json', '{"env":{"production":{"main":"w.ts"}}}'],
      ['wrangler.json', '{"vars":{"main":"w.ts"}}']
    ]) {
      assert.equal(hasMain({ file, text }), 'false', text);
    }
    assert.equal(
      hasMain({
        file: 'wrangler.toml',
        text: 'name = "s"\n[env.production]\nmain = "w.ts"\n',
        WRANGLER_ENVIRONMENT: 'production'
      }),
      'true'
    );
  });

  it('M2: fails on a configuration that is a symbolic link, a dangling one, or a directory', () => {
    const target = checkout({ 'real.toml': 'name = "s"\n' });
    const linked = checkout();
    symlinkSync(join(target, 'real.toml'), join(linked, 'wrangler.toml'));
    const dangling = checkout();
    symlinkSync('/nonexistent/wrangler.toml', join(dangling, 'wrangler.toml'));
    const directory = checkout({ 'wrangler.toml/x': 'a' });
    for (const cwd of [linked, dangling, directory]) {
      const { code, out } = run({ env: config(), cwd });
      assert.equal(code, 1);
      assert.match(out, /^::error::wrangler\.toml (cannot be opened|is not a regular file)/);
    }
  });

  it('M3: fails when GITHUB_OUTPUT is not set', () => {
    const lines = [];
    const cwd = checkout({ 'wrangler.toml': 'name = "s"\n' });
    const code = main({ env: config(), cwd, log: (l) => lines.push(l) });
    assert.equal(code, 1);
    assert.match(lines.join('\n'), /GITHUB_OUTPUT is not set/);
  });
});

describe('static deploy guard: stage-config', () => {
  const assetsOnly = 'name = "site"\n[assets]\ndirectory = "./dist"\n';
  const withMain = 'name = "site"\nmain = "worker/worker.ts"\n[assets]\ndirectory = "./dist"\n';
  const stage = (room, overrides = {}) => ({
    CHECK: 'stage-config',
    REPO_DIRECTORY: 'repo',
    ROOM_DIRECTORY: room,
    WORKING_DIRECTORY: '.',
    ASSETS_DIRECTORY: 'dist',
    WRANGLER_ENVIRONMENT: 'staging',
    ...overrides
  });
  const newRoom = () => join(scratch(), 'room');

  it('S1: copies the configuration, and nothing else, into a new directory', () => {
    const cwd = checkout({
      'repo/wrangler.jsonc': '{"name":"s","main":"w.ts"}\n',
      'repo/package.json': '{}',
      'repo/.env': 'A=1',
      'repo/node_modules/.bin/wrangler': '#!/bin/sh\n'
    });
    const room = newRoom();
    const { code, out, outputs } = run({ env: stage(room), cwd });
    assert.equal(code, 0, out);
    assert.deepEqual(readdirSync(room), ['wrangler.jsonc']);
    assert.equal(
      readFileSync(join(room, 'wrangler.jsonc'), 'utf8'),
      '{"name":"s","main":"w.ts"}\n'
    );
    assert.equal(outputs['config-file'], 'wrangler.jsonc');
    assert.equal(outputs['has-main'], 'true');
  });

  it('S1: reads the working directory of the checkout and says whether a Worker is configured', () => {
    const cwd = checkout({
      'repo/apps/site/wrangler.toml': assetsOnly,
      'repo/wrangler.toml': withMain
    });
    const room = newRoom();
    const { code, outputs } = run({ env: stage(room, { WORKING_DIRECTORY: 'apps/site' }), cwd });
    assert.equal(code, 0);
    assert.equal(readFileSync(join(room, 'wrangler.toml'), 'utf8'), assetsOnly);
    assert.equal(outputs['has-main'], 'false');
  });

  it('S2: fails when the directory exists already, and leaves it alone', () => {
    const cwd = checkout({ 'repo/wrangler.toml': assetsOnly });
    const room = checkout({ 'keep.txt': 'x' });
    const { code, out } = run({ env: stage(room), cwd });
    assert.equal(code, 1);
    assert.match(out, /must not exist yet/);
    assert.deepEqual(readdirSync(room), ['keep.txt']);
  });

  it('S3: fails on no configuration, two, a custom build command, a link or a directory', () => {
    const target = checkout({ 'real.toml': assetsOnly });
    const linked = checkout();
    mkdirSync(join(linked, 'repo'));
    symlinkSync(join(target, 'real.toml'), join(linked, 'repo/wrangler.toml'));
    const cases = [
      { 'repo/package.json': '{}' },
      { 'repo/wrangler.toml': assetsOnly, 'repo/wrangler.json': '{}' },
      { 'repo/wrangler.toml': assetsOnly + '[build]\ncommand = "x"\n' },
      { 'repo/wrangler.toml/x': 'a' }
    ].map((files) => checkout(files));
    for (const cwd of [...cases, linked]) {
      const room = newRoom();
      const { code, out } = run({ env: stage(room), cwd });
      assert.equal(code, 1, out);
      assert.match(out, /^::error::/);
      assert.deepEqual(readdirSync(join(room, '..')), [], 'no directory is made on failure');
    }
  });

  it('S5: a redirect or a configuration above the working directory is never copied', () => {
    const cwd = checkout({
      'repo/apps/site/wrangler.toml': assetsOnly,
      'repo/apps/wrangler.json': '{"build":{"command":"x"}}',
      'repo/wrangler.jsonc': '{}',
      'repo/.wrangler/deploy/config.json': '{"configPath":"../x.json"}',
      'repo/apps/site/.wrangler/deploy/config.json': '{}'
    });
    const room = newRoom();
    const { code, out } = run({ env: stage(room, { WORKING_DIRECTORY: 'apps/site' }), cwd });
    assert.equal(code, 0, out);
    assert.deepEqual(readdirSync(room), ['wrangler.toml']);
  });

  it('S4: fails on a relative or empty room, a repository directory outside the workspace, and a bad environment', () => {
    const cwd = checkout({ 'repo/wrangler.toml': assetsOnly });
    for (const overrides of [
      { ROOM_DIRECTORY: 'room' },
      { ROOM_DIRECTORY: '' },
      { REPO_DIRECTORY: '../repo' },
      { REPO_DIRECTORY: '/repo' },
      { WRANGLER_ENVIRONMENT: 'stag/ing' },
      { WORKING_DIRECTORY: '../x' }
    ]) {
      const env = stage(newRoom(), overrides);
      assert.equal(run({ env, cwd }).code, 1, JSON.stringify(overrides));
    }
  });
});

describe('static deploy guard: room', () => {
  const assetsOnly = 'name = "site"\n[assets]\ndirectory = "./dist"\n';
  const withMain = 'name = "site"\nmain = "worker/worker.ts"\n[assets]\ndirectory = "./dist"\n';
  const site = { 'wrangler.toml': assetsOnly, 'dist/index.html': '<html></html>' };
  const worker = {
    'wrangler.toml': withMain,
    'dist/index.html': '<html></html>',
    '.worker-bundle/worker.js': 'export default {}',
    '.worker-bundle/worker.js.map': '{}',
    '.worker-bundle/README.md': 'x'
  };
  const without = (files, ...names) => {
    const copy = { ...files };
    for (const name of names) delete copy[name];
    return copy;
  };
  // A new deploy directory under a scratch directory, optionally nested
  // deeper, so a manifest can be placed in one of its ancestors.
  const room = (files, nesting = []) => {
    const parent = scratch();
    const dir = join(parent, ...nesting, 'room');
    mkdirSync(dir, { recursive: true });
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    return { parent, dir };
  };
  const env = (dir, overrides = {}) => ({
    CHECK: 'room',
    ROOM_DIRECTORY: dir,
    ASSETS_DIRECTORY: 'dist',
    WRANGLER_ENVIRONMENT: 'staging',
    ...overrides
  });
  const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  it('R1: passes an assets-only directory and exports no bundle entry', () => {
    const { code, out, outputs } = run({ env: env(room(site).dir) });
    assert.equal(code, 0, out);
    assert.equal(outputs['config-file'], 'wrangler.toml');
    assert.equal(outputs['bundle-entry'], '');
  });

  it('R1: passes a directory with a bundled Worker and exports its entry', () => {
    const { code, out, outputs } = run({ env: env(room(worker).dir) });
    assert.equal(code, 0, out);
    assert.equal(outputs['bundle-entry'], '.worker-bundle/worker.js');
  });

  it('R1: accepts a nested assets directory and an .mjs entry', () => {
    const files = {
      ...without(worker, 'dist/index.html', '.worker-bundle/worker.js'),
      'build/client/index.html': 'x',
      '.worker-bundle/index.mjs': 'export default {}'
    };
    const { code, out, outputs } = run({
      env: env(room(files).dir, { ASSETS_DIRECTORY: 'build/client' })
    });
    assert.equal(code, 0, out);
    assert.equal(outputs['bundle-entry'], '.worker-bundle/index.mjs');
  });

  it('E1: fails when a .env file wrangler would load is present, whichever it is', () => {
    for (const name of ['.env', '.env.local', '.env.staging', '.env.staging.local']) {
      const { dir } = room({ ...site, [name]: 'CLOUDFLARE_API_BASE_URL=x' });
      const { code, out } = run({ env: env(dir) });
      assert.equal(code, 1, name);
      assert.match(out, new RegExp(`^::error::"${escape(name)}" exists in the deploy directory`));
    }
  });

  it('E1: the environment file is the one named by WRANGLER_ENVIRONMENT', () => {
    const files = { ...site, '.env.production.local': 'A=1' };
    const staging = run({ env: env(room(files).dir) });
    assert.equal(staging.code, 1);
    assert.match(staging.out, /must hold only the wrangler configuration/);
    const production = run({ env: env(room(files).dir, { WRANGLER_ENVIRONMENT: 'production' }) });
    assert.equal(production.code, 1);
    assert.match(production.out, /^::error::".env.production.local" exists/);
  });

  it('E1: fails on a symbolic link or a directory with the name of a .env file', () => {
    const link = room(site);
    symlinkSync('/nonexistent/target', join(link.dir, '.env'));
    assert.match(run({ env: env(link.dir) }).out, /^::error::".env" exists/);
    const directory = room({ ...site, '.env.local/x': 'A=1' });
    assert.match(run({ env: env(directory.dir) }).out, /^::error::".env.local" exists/);
  });

  it('E2: fails closed on an empty or invalid WRANGLER_ENVIRONMENT', () => {
    const { dir } = room(site);
    for (const WRANGLER_ENVIRONMENT of ['', 'stag/ing', '-x', 'a b', 'x\ny']) {
      const { code, out } = run({ env: env(dir, { WRANGLER_ENVIRONMENT }) });
      assert.equal(code, 1, WRANGLER_ENVIRONMENT);
      assert.match(
        out,
        /^::error::WRANGLER_ENVIRONMENT ".*" is empty or not a valid environment name/
      );
    }
    const unset = env(dir);
    delete unset.WRANGLER_ENVIRONMENT;
    assert.equal(run({ env: unset }).code, 1);
  });

  it('D1: fails when the directory holds anything beyond the configuration, assets and bundle', () => {
    for (const extra of [
      { 'package.json': '{}' },
      { 'tsconfig.json': '{}' },
      { 'src/index.ts': 'x' },
      { 'node_modules/x/index.js': 'x' },
      { '.env.example': 'A=' },
      { '.dev.vars': 'A=1' },
      { 'wrangler.json': '{}' }
    ]) {
      const { code, out } = run({ env: env(room({ ...site, ...extra }).dir) });
      assert.equal(code, 1, JSON.stringify(extra));
      assert.match(out, /^::error::/);
    }
  });

  it('D1: names what is unexpected and what is missing', () => {
    const { out } = run({ env: env(room({ 'wrangler.toml': assetsOnly, 'extra.txt': 'x' }).dir) });
    assert.match(out, /unexpected: \["extra\.txt"\], missing: \["dist"\]/);
  });

  it('D1: a bundle directory without a configured Worker, or a Worker without its bundle, fails', () => {
    const unwanted = room({ ...site, '.worker-bundle/worker.js': 'x' });
    assert.match(run({ env: env(unwanted.dir) }).out, /unexpected: \["\.worker-bundle"\]/);
    const missing = room({ 'wrangler.toml': withMain, 'dist/index.html': 'x' });
    assert.match(run({ env: env(missing.dir) }).out, /missing: \["\.worker-bundle"\]/);
  });

  it('D1: fails when the assets directory is a link or a file', () => {
    const outside = checkout({ 'index.html': 'x' });
    const linked = room({ 'wrangler.toml': assetsOnly });
    symlinkSync(outside, join(linked.dir, 'dist'));
    assert.match(
      run({ env: env(linked.dir) }).out,
      /"dist" in the deploy directory is not a plain directory/
    );
    const file = room({ 'wrangler.toml': assetsOnly, dist: 'not a directory' });
    assert.equal(run({ env: env(file.dir) }).code, 1);
  });

  it('B1: the bundle holds exactly one module with a plain name', () => {
    for (const [names, found] of [
      [['README.md'], '0'],
      [['a.js', 'b.mjs'], '2'],
      [['a b.js'], '"a b.js"'],
      [['-x.js'], '"-x.js"'],
      [['x;y.js'], '"x;y.js"']
    ]) {
      const bundle = Object.fromEntries(names.map((name) => [`.worker-bundle/${name}`, 'x']));
      const files = { ...without(worker, '.worker-bundle/worker.js'), ...bundle };
      const { code, out } = run({ env: env(room(files).dir) });
      assert.equal(code, 1, names.join());
      assert.match(
        out,
        new RegExp(`exactly one .js or .mjs module with a plain name; found ${escape(found)}`)
      );
    }
  });

  it('B1: fails when a bundle entry is a link or a directory is inside the bundle', () => {
    const outside = checkout({ 'real.js': 'x' });
    const linked = room(without(worker, '.worker-bundle/worker.js'));
    symlinkSync(join(outside, 'real.js'), join(linked.dir, '.worker-bundle/worker.js'));
    assert.match(run({ env: env(linked.dir) }).out, /is not a regular file/);
    const nested = room({ ...worker, '.worker-bundle/chunks/a.js': 'x' });
    assert.match(run({ env: env(nested.dir) }).out, /is not a regular file/);
  });

  it('A1: fails when a package.json or tsconfig.json exists in a directory above', () => {
    for (const name of ['package.json', 'tsconfig.json']) {
      const { parent, dir } = room(site);
      writeFileSync(join(parent, name), '{}');
      const { code, out } = run({ env: env(dir) });
      assert.equal(code, 1, name);
      assert.match(out, new RegExp(`^::error::"${escape(join(parent, name))}" exists`));
    }
  });

  it('A1: fails when the manifest is several directories up', () => {
    const { parent, dir } = room(site, ['a', 'b', 'c']);
    writeFileSync(join(parent, 'tsconfig.json'), '{ not json');
    assert.equal(run({ env: env(dir) }).code, 1);
  });

  it('A1: fails when a link makes the real parent hold the manifest', () => {
    const real = room(site, ['x']);
    writeFileSync(join(real.parent, 'x/package.json'), '{}');
    const alias = join(scratch(), 'alias');
    symlinkSync(join(real.parent, 'x', 'room'), alias);
    assert.equal(run({ env: env(alias) }).code, 1);
  });

  it('A1: fails when the bundle directory holds a package.json or tsconfig.json', () => {
    for (const name of ['package.json', 'tsconfig.json']) {
      const { code, out } = run({
        env: env(room({ ...worker, [`.worker-bundle/${name}`]: '{}' }).dir)
      });
      assert.equal(code, 1, name);
      assert.match(out, new RegExp(`worker-bundle/${escape(name)}" exists`));
    }
  });

  it('A1: fails closed when a directory above cannot be searched', () => {
    const { dir } = room(site);
    const fs = {
      ...nodeFs,
      lstatSync: (path, ...rest) => {
        if (String(path).endsWith('package.json') && !String(path).startsWith(dir)) {
          throw Object.assign(new Error('denied'), { code: 'EACCES' });
        }
        return nodeFs.lstatSync(path, ...rest);
      }
    };
    const outputFile = join(scratch(), 'github-output');
    writeFileSync(outputFile, '');
    const lines = [];
    const code = main({
      env: { GITHUB_OUTPUT: outputFile, ...env(dir) },
      fs,
      cwd: dir,
      log: (l) => lines.push(l)
    });
    assert.equal(code, 1);
    assert.match(lines.join('\n'), /cannot be checked \(EACCES\)/);
  });

  it('R2: fails on a configuration with a custom build command, none, or a link', () => {
    const build = room({ ...site, 'wrangler.toml': assetsOnly + '[build]\ncommand = "x"\n' });
    assert.match(run({ env: env(build.dir) }).out, /^::error::wrangler\.toml sets "build"/);
    const none = room({ 'dist/index.html': 'x' });
    assert.match(run({ env: env(none.dir) }).out, /found 0/);
    const outside = checkout({ 'real.toml': assetsOnly });
    const linked = room({ 'dist/index.html': 'x' });
    symlinkSync(join(outside, 'real.toml'), join(linked.dir, 'wrangler.toml'));
    assert.match(run({ env: env(linked.dir) }).out, /wrangler\.toml cannot be opened/);
  });

  it('R5: fails when a deploy redirect or a second configuration is in the directory', () => {
    for (const extra of [
      { '.wrangler/deploy/config.json': '{"configPath":"../x.json"}' },
      { '.wrangler/state/x': 'a' },
      { 'wrangler.jsonc': '{}' }
    ]) {
      const { code, out } = run({ env: env(room({ ...site, ...extra }).dir) });
      assert.equal(code, 1, JSON.stringify(extra));
      assert.match(out, /^::error::/);
    }
  });

  it('R3: fails on a relative or empty directory, or a missing one', () => {
    for (const ROOM_DIRECTORY of ['', 'room', './room']) {
      assert.equal(run({ env: env(ROOM_DIRECTORY) }).code, 1, ROOM_DIRECTORY);
    }
    const { code, out } = run({ env: env(join(scratch(), 'missing')) });
    assert.equal(code, 1);
    assert.match(out, /found 0|cannot be checked/);
  });

  it('R4: fails when the assets directory input is refused', () => {
    const { dir } = room(site);
    for (const ASSETS_DIRECTORY of ['', '.', '../dist', '.worker-bundle', '.WORKER-BUNDLE/x']) {
      assert.equal(run({ env: env(dir, { ASSETS_DIRECTORY }) }).code, 1, ASSETS_DIRECTORY);
    }
  });
});

describe('static deploy guard: check selection', () => {
  it('fails on an unknown CHECK', () => {
    for (const CHECK of ['', 'deploy', 'Context']) {
      const { code, out } = run({ env: { CHECK } });
      assert.equal(code, 1, CHECK);
      assert.match(
        out,
        /^::error::CHECK ".*" is not one of context, build-env, config, stage-config, room\.$/
      );
    }
  });
});
