# Releasing

1. Bump `version` in `package.json` and `.claude-plugin/plugin.json` (a test keeps them equal), then merge to `main`.
2. Create a GitHub release with the tag `v<version>`, for example `v0.1.0`.
3. The [Release workflow](../.github/workflows/release.yml) runs the tests, publishes to npm with provenance (skipped if that version was already published by hand), and moves the action's major tag (`v0`), so `uses: guiespinosaaraya-web/pin-anything@v0` picks up the release.

To list the action on the GitHub Marketplace, tick "Publish this Action to the GitHub Marketplace" when you create the release.

The workflow needs one repository secret, `NPM_TOKEN`: an npm automation token from an account that can publish `pin-anything`. Add it under Settings → Secrets and variables → Actions.

To publish by hand instead: `npm login`, then `npm publish --access public` from a clean checkout of the tag.

To refresh the README demo after a change to the output: `npm run demo` (needs Python 3 with Pillow).
