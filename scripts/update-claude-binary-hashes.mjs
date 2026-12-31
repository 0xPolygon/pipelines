// Regenerates .github/actions/claude-binaries/hashes.json: the versions that
// the pinned claude-code-action expects, and the SHA-256 of each executable as
// its publisher states it.
//
//   node scripts/update-claude-binary-hashes.mjs          write the file
//   node scripts/update-claude-binary-hashes.mjs --check  write nothing; exit 1 if the file differs
//
// The versions are read from the action's source at the commit both review
// workflows pin. They live in three places (the base action, the full action
// and an entrypoint), so the script fails unless each pin is found and the
// readings of the same pin agree: a version the action does not itself use
// would make the verification step check the wrong binary.
//
// It executes nothing it fetches and downloads no binary. The hashes are the
// publishers' own (Bun's release checksum file, Claude Code's release
// manifest) and neither signature is verified here, so what protects a caller
// is a person comparing the new hashes with those sources at each bump.

import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(import.meta.dirname, '..');
const HASHES_PATH = '.github/actions/claude-binaries/hashes.json';
const WORKFLOWS = [
  '.github/workflows/apps-agent-review.yml',
  '.github/workflows/apps-claude-code-review.yml'
];
const REPOSITORY = 'anthropics/claude-code-action';
const PLATFORM = 'linux-x64';

const rawUrl = (sha, path) => `https://raw.githubusercontent.com/${REPOSITORY}/${sha}/${path}`;

export class UpdateError extends Error {}

const fetchText = async (url) => {
  const response = await fetch(url);
  if (response.status !== 200) throw new UpdateError(`${url} answered ${response.status}.`);
  return response.text();
};

const actionCommit = (root) => {
  const found = new Map();
  for (const workflow of WORKFLOWS) {
    const text = readFileSync(join(root, workflow), 'utf8');
    for (const match of text.matchAll(
      /^\s*(?:-\s*)?uses:\s*anthropics\/claude-code-action(?:\/[^@\s]*)?@([0-9a-f]{40})\b/gm
    )) {
      found.set(match[1], workflow);
    }
  }
  if (found.size !== 1) {
    throw new UpdateError(
      `Expected the two workflows to pin exactly one ${REPOSITORY} commit; found ${found.size}: ${[...found.keys()].join(', ') || 'none'}.`
    );
  }
  return [...found.keys()][0];
};

// Exactly one reading per file: a second match means the file changed shape
// and which one the action uses is no longer clear.
const readPin = ({ text, pattern, file, what }) => {
  const matches = [...text.matchAll(pattern)];
  if (matches.length !== 1) {
    throw new UpdateError(`${file}: expected exactly one ${what}, found ${matches.length}.`);
  }
  return matches[0][1];
};

const sameOrThrow = ({ what, readings }) => {
  const distinct = new Set(readings.map((reading) => reading.value));
  if (distinct.size !== 1) {
    throw new UpdateError(
      `The pinned action disagrees with itself about ${what}: ${readings
        .map((reading) => `${reading.file} says ${reading.value}`)
        .join('; ')}.`
    );
  }
  return readings[0].value;
};

export async function build({ root = ROOT, fetchText: get = fetchText } = {}) {
  const sha = actionCommit(root);
  const files = {};
  for (const path of ['base-action/action.yml', 'action.yml', 'src/entrypoints/run.ts']) {
    files[path] = await get(rawUrl(sha, path));
  }

  const bunPattern = /^\s*bun-version:\s*['"]?(\d+\.\d+\.\d+)['"]?\s*$/gm;
  const bunVersion = sameOrThrow({
    what: 'the Bun version',
    readings: ['base-action/action.yml', 'action.yml'].map((file) => ({
      file,
      value: readPin({ text: files[file], pattern: bunPattern, file, what: 'bun-version' })
    }))
  });
  const claudeVersion = sameOrThrow({
    what: 'the Claude Code version',
    readings: [
      {
        file: 'base-action/action.yml',
        value: readPin({
          text: files['base-action/action.yml'],
          pattern: /CLAUDE_CODE_VERSION="(\d+\.\d+\.\d+)"/g,
          file: 'base-action/action.yml',
          what: 'CLAUDE_CODE_VERSION'
        })
      },
      {
        file: 'src/entrypoints/run.ts',
        value: readPin({
          text: files['src/entrypoints/run.ts'],
          pattern: /const claudeCodeVersion = "(\d+\.\d+\.\d+)"/g,
          file: 'src/entrypoints/run.ts',
          what: 'claudeCodeVersion constant'
        })
      }
    ]
  });

  const bunBase = `https://github.com/oven-sh/bun/releases/download/bun-v${bunVersion}`;
  const bunArchive = `bun-${PLATFORM}.zip`;
  const bunSums = `${bunBase}/SHASUMS256.txt`;
  const bunLines = (await get(bunSums))
    .split('\n')
    .map((line) => line.match(/^([0-9a-f]{64}) [ *](\S+)$/))
    .filter((match) => match && match[2] === bunArchive);
  if (bunLines.length !== 1) {
    throw new UpdateError(
      `${bunSums}: expected one line for ${bunArchive}, found ${bunLines.length}.`
    );
  }

  const claudeBase = `https://downloads.claude.ai/claude-code-releases/${claudeVersion}`;
  const manifestUrl = `${claudeBase}/manifest.json`;
  const manifest = JSON.parse(await get(manifestUrl));
  if (manifest.version !== claudeVersion) {
    throw new UpdateError(
      `${manifestUrl}: its version is ${manifest.version}, but the pinned action expects ${claudeVersion}.`
    );
  }
  const claudeSha = manifest.platforms?.[PLATFORM]?.checksum;
  if (typeof claudeSha !== 'string' || !/^[0-9a-f]{64}$/.test(claudeSha)) {
    throw new UpdateError(`${manifestUrl}: no SHA-256 checksum for ${PLATFORM}.`);
  }

  return {
    action: {
      repository: REPOSITORY,
      sha,
      bunVersion,
      claudeCodeVersion: claudeVersion
    },
    platforms: {
      [PLATFORM]: {
        bun: {
          version: bunVersion,
          url: `${bunBase}/${bunArchive}`,
          sha256: bunLines[0][1],
          archiveMember: `bun-${PLATFORM}/bun`,
          checksumSource: bunSums
        },
        claude: {
          version: claudeVersion,
          url: `${claudeBase}/${PLATFORM}/claude`,
          sha256: claudeSha,
          checksumSource: manifestUrl
        }
      }
    }
  };
}

const flatten = (value, prefix = '') =>
  Object.entries(value).flatMap(([key, child]) =>
    child !== null && typeof child === 'object'
      ? flatten(child, `${prefix}${key}.`)
      : [[`${prefix}${key}`, child]]
  );

export async function main({
  argv = process.argv.slice(2),
  root = ROOT,
  fetchText: get = fetchText,
  log = console.log
} = {}) {
  const check = argv.includes('--check');
  let expected;
  try {
    expected = await build({ root, fetchText: get });
  } catch (error) {
    if (!(error instanceof UpdateError)) throw error;
    log(error.message);
    return 1;
  }
  const path = join(root, HASHES_PATH);
  const text = `${JSON.stringify(expected, null, 2)}\n`;

  if (!check) {
    writeFileSync(path, text);
    log(`Wrote ${HASHES_PATH}.`);
    return 0;
  }
  let committed;
  try {
    committed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    log(`${HASHES_PATH} cannot be read as JSON.`);
    return 1;
  }
  const have = new Map(flatten(committed));
  const want = new Map(flatten(expected));
  const differing = [...new Set([...have.keys(), ...want.keys()])].filter(
    (key) => have.get(key) !== want.get(key)
  );
  if (differing.length === 0 && readFileSync(path, 'utf8') === text) {
    log(`${HASHES_PATH} is current.`);
    return 0;
  }
  for (const key of differing) {
    log(`${key}: committed ${have.get(key)}, expected ${want.get(key)}`);
  }
  if (differing.length === 0) log(`${HASHES_PATH} holds the right values in another format.`);
  return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(await main());
}
