No full copies of the release workflow live here. Tests that need the shape that is on
main read the repository's own .github/workflows/apps-npm-release.yml and its trigger
(test/helpers/live-profile.ts). expected-profiles/npm-release.json is the profile that
shape must derive; test/canonical-profile.test.ts fails when they drift, so a workflow
change must update that JSON on purpose.
pr2/: a SKELETON of the attestation shape, which is not on main yet: only what the
profile derivation reads (job permissions, events, inputs, secret names). Its derived
profile is expected-profiles/npm-release.pr2.json. Delete pr2/ and that JSON when the
shape lands on main; the live files then cover it.
