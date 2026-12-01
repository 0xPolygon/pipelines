import type { FetchLike } from './pin-resolver.ts';
import type { PinVerdict, Profile, ScanResult } from './types.ts';

import { FULL_SHA, normalizeWorkflowTarget } from './canonical.ts';
import { resolvePins } from './pin-resolver.ts';
import { isSharedCallee } from './repo-scan.ts';

/**
 * The full SHAs that shared callers pin the release workflow to. Only refs whose
 * target is the shared workflow itself are collected, matched case-insensitively
 * as the rule matches it; the rule rejects any other target without a lookup.
 */
export const collectPinnedShas = ({
  scanned,
  profile
}: {
  scanned: ScanResult;
  profile: Profile;
}): Set<string> => {
  const pinned = new Set<string>();
  const callee = normalizeWorkflowTarget(profile.callee);
  for (const file of scanned.files) {
    if (file.class !== 'shared-caller') continue;
    for (const job of file.model.jobs) {
      const uses = job.uses;
      if (uses === undefined || uses.local || !isSharedCallee(uses) || !FULL_SHA.test(uses.ref)) {
        continue;
      }
      if (normalizeWorkflowTarget(`${uses.owner}/${uses.repo}/${uses.path}`) !== callee) continue;
      pinned.add(uses.ref);
    }
  }
  return pinned;
};

/** Verdicts for every SHA the scanned callers pin; the token goes only to the resolver. */
export const resolveScannedPins = ({
  scanned,
  profile,
  token,
  fetchFn
}: {
  scanned: ScanResult;
  profile: Profile;
  token?: string;
  fetchFn?: FetchLike;
}): Promise<Map<string, PinVerdict>> =>
  resolvePins({
    shas: collectPinnedShas({ scanned, profile }),
    ...(token === undefined || token === '' ? {} : { token }),
    ...(fetchFn === undefined ? {} : { fetchFn })
  });
