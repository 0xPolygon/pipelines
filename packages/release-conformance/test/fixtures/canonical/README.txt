No full copies of the release workflow live here. Tests that need the shape that is on
main read the repository's own .github/workflows/apps-npm-release.yml and its trigger
(test/helpers/live-profile.ts). expected-profiles/npm-release.json is the profile that
shape must derive; test/canonical-profile.test.ts fails when they drift, so a workflow
change must update that JSON on purpose.
