import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { describe, it } from 'node:test';
import { crc32 } from 'node:zlib';

import { main } from './claude-binaries.mjs';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

// A zip with one stored member, built here so that the test needs no zip tool
// and commits no binary fixture.
const zipOf = (name, content) => {
  const nameBytes = Buffer.from(name);
  const crc = crc32(content);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(content.length, 18);
  local.writeUInt32LE(content.length, 22);
  local.writeUInt16LE(nameBytes.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(content.length, 20);
  central.writeUInt32LE(content.length, 24);
  central.writeUInt16LE(nameBytes.length, 28);
  const localPart = Buffer.concat([local, nameBytes, content]);
  const centralPart = Buffer.concat([central, nameBytes]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(centralPart.length, 12);
  end.writeUInt32LE(localPart.length, 16);
  return Buffer.concat([localPart, centralPart, end]);
};

const MEMBER = 'bun-linux-x64/bun';
const BUN_BYTES = Buffer.from('#!/bin/sh\necho bun\n');
const CLAUDE_BYTES = Buffer.from('#!/bin/sh\necho claude\n');
const BUN_ZIP = zipOf(MEMBER, BUN_BYTES);

const BUN_URL = 'https://example.test/bun.zip';
const CLAUDE_URL = 'https://example.test/claude';
const hashesFor = ({ claudeSha = sha256(CLAUDE_BYTES) } = {}) => ({
  platforms: {
    'linux-x64': {
      bun: { version: '1.0.0', url: BUN_URL, sha256: sha256(BUN_ZIP), archiveMember: MEMBER },
      claude: { version: '2.0.0', url: CLAUDE_URL, sha256: claudeSha }
    }
  }
});

const download = async ({ url, destination }) => {
  writeFileSync(destination, url === BUN_URL ? BUN_ZIP : CLAUDE_BYTES);
};

const run = async ({ hashes, platform = 'linux-x64', downloader = download }) => {
  const installDir = join(mkdtempSync(join(tmpdir(), 'claude-binaries-')), 'claude-binaries');
  const logs = [];
  const outputs = {};
  const code = await main({
    env: { INSTALL_DIR: installDir },
    platform,
    hashes,
    download: downloader,
    log: (line) => logs.push(line),
    setOutput: (name, value) => {
      outputs[name] = value;
    }
  });
  return { code, logs, outputs, installDir, files: (dir) => readdirSync(join(installDir, dir)) };
};

describe('claude-binaries', () => {
  it('installs the verified files under the names the action looks for', async () => {
    const result = await run({ hashes: hashesFor() });
    try {
      assert.equal(result.code, 0);
      assert.deepEqual(Object.keys(result.outputs).sort(), ['bun_path', 'claude_path']);
      for (const [key, name, bytes] of [
        ['bun_path', 'bun', BUN_BYTES],
        ['claude_path', 'claude', CLAUDE_BYTES]
      ]) {
        const path = result.outputs[key];
        assert.ok(isAbsolute(path));
        assert.equal(path, join(result.installDir, 'bin', name));
        assert.deepEqual(readFileSync(path), bytes);
        assert.ok(statSync(path).mode & 0o100, `${name} must be executable`);
      }
      assert.deepEqual(result.files('.').sort(), ['bin']);
      assert.ok(
        result.logs.some((line) => line.startsWith('Verified bun 1.0.0 (linux-x64): sha256 '))
      );
      assert.ok(
        result.logs.some((line) => line.startsWith('Verified claude 2.0.0 (linux-x64): sha256 '))
      );
    } finally {
      rmSync(join(result.installDir, '..'), { recursive: true, force: true });
    }
  });

  it('installs nothing when a hash does not match', async () => {
    const wrong = `${sha256(CLAUDE_BYTES).slice(0, -1)}${sha256(CLAUDE_BYTES).endsWith('0') ? '1' : '0'}`;
    const result = await run({ hashes: hashesFor({ claudeSha: wrong }) });
    try {
      assert.equal(result.code, 1);
      assert.deepEqual(result.outputs, {});
      assert.equal(existsSync(join(result.installDir, 'bin')), false);
      assert.equal(existsSync(join(result.installDir, 'download')), false);
      assert.deepEqual(result.logs, [
        `Hash mismatch for claude 2.0.0: expected ${wrong}, got ${sha256(CLAUDE_BYTES)}. Nothing was installed.`
      ]);
    } finally {
      rmSync(join(result.installDir, '..'), { recursive: true, force: true });
    }
  });

  it('refuses a platform other than linux-x64 before downloading anything', async () => {
    const result = await run({
      hashes: hashesFor(),
      platform: 'darwin-arm64',
      downloader: async () => {
        throw new Error('download must not be called');
      }
    });
    rmSync(join(result.installDir, '..'), { recursive: true, force: true });
    assert.equal(result.code, 1);
    assert.deepEqual(result.logs, [
      'claude-binaries supports linux-x64 only; this runner is darwin-arm64.'
    ]);
  });
});

describe('hashes.json', () => {
  const OFFICIAL = {
    bun: (version) =>
      `https://github.com/oven-sh/bun/releases/download/bun-v${version}/bun-linux-x64.zip`,
    claude: (version) =>
      `https://downloads.claude.ai/claude-code-releases/${version}/linux-x64/claude`
  };

  // Returns what is wrong with a hash file; empty when it is sound.
  const problems = (hashes) => {
    const found = [];
    const platforms = Object.keys(hashes.platforms);
    if (platforms.length !== 1 || platforms[0] !== 'linux-x64') {
      found.push(`platforms must be exactly linux-x64, got ${platforms.join(', ')}`);
    }
    const entries = hashes.platforms['linux-x64'] ?? {};
    for (const [name, versionKey] of [
      ['bun', 'bunVersion'],
      ['claude', 'claudeCodeVersion']
    ]) {
      const entry = entries[name] ?? {};
      if (!/^[0-9a-f]{64}$/.test(entry.sha256 ?? ''))
        found.push(`${name}: sha256 is not 64 lowercase hex`);
      if (entry.url !== OFFICIAL[name](entry.version)) {
        found.push(`${name}: url is not the official url of version ${entry.version}`);
      }
      if (entry.version !== hashes.action[versionKey]) {
        found.push(
          `${name}: version ${entry.version} is not the action's ${hashes.action[versionKey]}`
        );
      }
    }
    return found;
  };

  const committed = JSON.parse(readFileSync(join(import.meta.dirname, 'hashes.json'), 'utf8'));

  it('is sound: official URLs that carry the versions the action expects', () => {
    assert.deepEqual(problems(committed), []);
  });
});
