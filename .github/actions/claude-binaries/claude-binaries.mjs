// Downloads the two executables that the pinned claude-code-action would
// otherwise fetch while it runs (Bun, and Claude Code through an install
// script that downloads and runs the latest release, not the pinned one),
// checks each against the SHA-256 committed in hashes.json, and only then
// makes them available to the action through its path_to_bun_executable and
// path_to_claude_code_executable inputs. With those inputs set the action
// downloads and installs nothing itself.
//
// Nothing is extracted, moved or made executable until BOTH hashes match, so a
// file that failed the check never reaches a directory a later step uses.
// The file names are fixed ("bun" and "claude"): the action puts a file's
// directory on PATH and calls Bun by name.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  createReadStream,
  createWriteStream,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync
} from 'node:fs';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const PLATFORM = 'linux-x64';
const ATTEMPTS = 3;

const unsupported = (platform) =>
  `claude-binaries supports ${PLATFORM} only; this runner is ${platform}.`;
const mismatch = (name, version, expected, actual) =>
  `Hash mismatch for ${name} ${version}: expected ${expected}, got ${actual}. Nothing was installed.`;

const readHashes = () => JSON.parse(readFileSync(join(import.meta.dirname, 'hashes.json'), 'utf8'));

const sha256File = async (path) => {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
};

// Streams to disk, so a 300 MB executable is never held in memory. A network
// error is retried; a bad status is not, and neither is a hash mismatch (that
// is checked by the caller, once, on what reached the disk).
export const downloadFile = async ({ url, destination }) => {
  if (new URL(url).protocol !== 'https:') throw new Error(`Refusing a non-https URL: ${url}`);
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { redirect: 'follow' });
      if (new URL(response.url).protocol !== 'https:') {
        throw new Error(`${url} redirected to a non-https URL.`);
      }
      if (response.status !== 200) {
        const error = new Error(`${url} answered ${response.status}.`);
        error.final = true;
        throw error;
      }
      await pipeline(Readable.fromWeb(response.body), createWriteStream(destination));
      return;
    } catch (error) {
      if (error.final || attempt >= ATTEMPTS) throw error;
    }
  }
};

export async function main({
  env = process.env,
  platform = `${process.platform}-${process.arch}`,
  hashes = readHashes(),
  download = downloadFile,
  log = console.log,
  setOutput = (name, value) => appendFileSync(env.GITHUB_OUTPUT, `${name}=${value}\n`)
} = {}) {
  if (platform !== PLATFORM) {
    log(unsupported(platform));
    return 1;
  }
  const { bun, claude } = hashes.platforms[PLATFORM];

  const installDir = resolve(env.INSTALL_DIR);
  const downloadDir = join(installDir, 'download');
  const binDir = join(installDir, 'bin');
  rmSync(installDir, { recursive: true, force: true });
  mkdirSync(downloadDir, { recursive: true });

  const files = { bun: join(downloadDir, 'bun.zip'), claude: join(downloadDir, 'claude') };
  for (const [name, entry] of [
    ['bun', bun],
    ['claude', claude]
  ]) {
    await download({ url: entry.url, destination: files[name] });
    const actual = await sha256File(files[name]);
    if (actual !== entry.sha256) {
      rmSync(downloadDir, { recursive: true, force: true });
      log(mismatch(name, entry.version, entry.sha256, actual));
      return 1;
    }
  }

  mkdirSync(binDir, { recursive: true });
  const bunPath = join(binDir, 'bun');
  const claudePath = join(binDir, 'claude');
  // The one member is extracted into the download directory and then moved, so
  // the archive's own directory layout never reaches the bin directory.
  execFileSync('unzip', ['-q', '-o', '-j', files.bun, bun.archiveMember, '-d', downloadDir]);
  renameSync(join(downloadDir, 'bun'), bunPath);
  renameSync(files.claude, claudePath);
  chmodSync(bunPath, 0o755);
  chmodSync(claudePath, 0o755);
  rmSync(downloadDir, { recursive: true, force: true });

  log(`Verified bun ${bun.version} (${PLATFORM}): sha256 ${bun.sha256}`);
  log(`Verified claude ${claude.version} (${PLATFORM}): sha256 ${claude.sha256}`);
  setOutput('bun_path', bunPath);
  setOutput('claude_path', claudePath);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(await main());
}
