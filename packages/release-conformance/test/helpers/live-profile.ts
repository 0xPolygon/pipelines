import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Profile } from '../../src/types.ts';

import { deriveProfile } from '../../src/canonical.ts';
import { parseWorkflow } from '../../src/workflow-model.ts';

export const TRIGGER = 'apps-npm-release-trigger.yml';
export const RELEASE = 'apps-npm-release.yml';

const repoRoot = join(import.meta.dirname, '..', '..', '..', '..');
/** The repository's own release workflow and trigger: the shape that is on main. */
export const liveWorkflows = join(repoRoot, '.github', 'workflows');
/** Skeleton of the attestation shape that is not on main yet. */
export const skeletonDir = join(import.meta.dirname, '..', 'fixtures', 'canonical', 'pr2');

export const profileFrom = ({ dir }: { dir: string }): Profile => {
  const read = (name: string) =>
    parseWorkflow({ file: name, text: readFileSync(join(dir, name), 'utf8') });
  return deriveProfile({ trigger: read(TRIGGER), release: read(RELEASE) });
};

/** The profile derived from the live files, through the same loader and derivation the CLI uses. */
export const liveProfile = (): Profile => profileFrom({ dir: liveWorkflows });
export const skeletonProfile = (): Profile => profileFrom({ dir: skeletonDir });
