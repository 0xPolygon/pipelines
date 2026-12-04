import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import { main, stripJsonc } from './static-deploy-guard.mjs';

const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

// A scratch checkout: `files` maps repository-relative paths to contents.
const checkout = (files = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'static-deploy-guard-'));
  roots.push(root);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
};

const run = ({ env, cwd = checkout(), newDelimiter }) => {
  const lines = [];
  const code = main({ env, cwd, log: (l) => lines.push(l), newDelimiter });
  return { code, out: lines.join('\n') };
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

describe('static deploy guard: config', () => {
  const config = (overrides = {}) => ({
    CHECK: 'config',
    WORKING_DIRECTORY: '.',
    ASSETS_DIRECTORY: 'dist',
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

  it('F4: removes a committed assets directory and says so', () => {
    const cwd = checkout({ 'wrangler.toml': ok, 'dist/index.html': 'old', 'dist/a/b.js': 'x' });
    const { code, out } = run({ env: config(), cwd });
    assert.equal(code, 0);
    assert.equal(existsSync(join(cwd, 'dist')), false);
    assert.match(out, /^Removed the committed dist from the checkout/);
    assert.equal(existsSync(join(cwd, 'wrangler.toml')), true);
  });

  it('F4: removes the assets directory under the working directory only', () => {
    const cwd = checkout({
      'apps/site/wrangler.toml': ok,
      'apps/site/build/client/index.html': 'old',
      'build/client/keep': 'x'
    });
    const env = config({ WORKING_DIRECTORY: 'apps/site', ASSETS_DIRECTORY: 'build/client' });
    assert.equal(run({ env, cwd }).code, 0);
    assert.equal(existsSync(join(cwd, 'apps/site/build/client')), false);
    assert.equal(existsSync(join(cwd, 'apps/site/build')), true);
    assert.equal(existsSync(join(cwd, 'build/client/keep')), true);
  });

  it('F4: fails instead of removing when the assets directory is a symbolic link', () => {
    const outside = checkout({ 'keep.txt': 'x' });
    const cwd = checkout({ 'wrangler.toml': ok });
    symlinkSync(outside, join(cwd, 'dist'));
    const { code, out } = run({ env: config(), cwd });
    assert.equal(code, 1);
    assert.match(out, /passes through a symbolic link/);
    assert.equal(existsSync(join(outside, 'keep.txt')), true);
  });

  it('F4: fails when a directory on the way to the assets is a symbolic link', () => {
    const outside = checkout({ 'wrangler.toml': ok, 'dist/keep.txt': 'x' });
    const cwd = checkout({});
    symlinkSync(outside, join(cwd, 'site'));
    const { code } = run({ env: config({ WORKING_DIRECTORY: 'site' }), cwd });
    assert.equal(code, 1);
    assert.equal(existsSync(join(outside, 'dist/keep.txt')), true);
  });

  it('F5: passes a plain configuration with no assets directory present', () => {
    const { code, out } = run({ env: config(), cwd: toml(ok) });
    assert.equal(code, 0);
    assert.equal(out, 'Wrangler configuration ok: wrangler.toml has no custom build command');
  });

  it('F6: fails when a deploy redirect exists in the working directory or above it', () => {
    const redirect = '{"configPath":"../dist/wrangler.json"}';
    for (const [WORKING_DIRECTORY, at] of [
      ['.', '.wrangler/deploy/config.json'],
      ['apps/site', 'apps/site/.wrangler/deploy/config.json'],
      ['apps/site', 'apps/.wrangler/deploy/config.json'],
      ['apps/site', '.wrangler/deploy/config.json']
    ]) {
      const cwd = checkout({ [`${WORKING_DIRECTORY}/wrangler.toml`]: ok, [at]: redirect });
      const { code, out } = run({ env: config({ WORKING_DIRECTORY }), cwd });
      assert.equal(code, 1, at);
      assert.equal(out.split('\n').length, 1, out);
      assert.match(
        out,
        new RegExp(`^::error::"${at.replaceAll('.', '\\.')}" exists; wrangler deploy`)
      );
    }
  });

  it('F6: ignores a redirect below or beside the working directory', () => {
    const cwd = checkout({
      'apps/site/wrangler.toml': ok,
      'apps/site/sub/.wrangler/deploy/config.json': '{}',
      'apps/other/.wrangler/deploy/config.json': '{}',
      '.wrangler/state/v3/cache': 'x'
    });
    const { code, out } = run({ env: config({ WORKING_DIRECTORY: 'apps/site' }), cwd });
    assert.equal(code, 0, out);
  });

  it('F7: fails when a wrangler configuration sits above the working directory', () => {
    for (const above of [
      'wrangler.json',
      'wrangler.jsonc',
      'wrangler.toml',
      'apps/wrangler.toml'
    ]) {
      const cwd = checkout({
        'apps/site/wrangler.toml': ok,
        [above]: '{"name":"s","build":{"command":"x"}}'
      });
      const { code, out } = run({ env: config({ WORKING_DIRECTORY: 'apps/site' }), cwd });
      assert.equal(code, 1, above);
      assert.equal(out.split('\n').length, 1, out);
      assert.match(
        out,
        new RegExp(`^::error::"${above.replaceAll('.', '\\.')}" is above the working directory`)
      );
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

  it('F9: fails on a carriage return not followed by a line feed', () => {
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

  it('F9: accepts CRLF line endings', () => {
    for (const [file, text] of [
      ['wrangler.toml', `# note\r\n${ok.replaceAll('\n', '\r\n')}`],
      ['wrangler.jsonc', '{\r\n  // note\r\n  "name": "s",\r\n}\r\n']
    ]) {
      const { code, out } = run({ env: config(), cwd: checkout({ [file]: text }) });
      assert.equal(code, 0, out);
    }
  });

  it('F10: fails on an assets directory that tools read or run from', () => {
    for (const ASSETS_DIRECTORY of [
      'node_modules/.bin',
      'public/node_modules',
      'public/Node_Modules/x',
      '.wrangler',
      '.wrangler/deploy',
      './.git/hooks',
      '.github',
      '.GitHub/workflows',
      '.pipelines/x'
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

  it('F10: accepts other dot-directories and plain build directories', () => {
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

describe('static deploy guard: check selection', () => {
  it('fails on an unknown CHECK', () => {
    for (const CHECK of ['', 'deploy', 'Context']) {
      const { code, out } = run({ env: { CHECK } });
      assert.equal(code, 1, CHECK);
      assert.match(out, /^::error::CHECK ".*" is not one of context, build-env, config\.$/);
    }
  });
});
