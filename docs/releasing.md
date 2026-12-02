# Releasing

1. Bump `version` in `package.json` and `.claude-plugin/plugin.json` (a test keeps them equal), then merge to `main`.
2. Create a GitHub release with the tag `v<version>`, for example `v0.1.0`.
3. The [Release workflow](../.github/workflows/release.yml) runs the tests and publishes to npm with provenance.
4. Move the action's major tag so `uses: guiespinosaaraya-web/pin-anything@v0` picks up the release: `git tag -f v0 v<version> && git push -f origin v0`.

The workflow needs one repository secret, `NPM_TOKEN`: an npm automation token from an account that can publish `pin-anything`. Add it under Settings → Secrets and variables → Actions.

To publish by hand instead: `npm login`, then `npm publish --access public` from a clean checkout of the tag.

To refresh the README demo after a change to the output: `npm run demo` (needs Python 3 with Pillow).
