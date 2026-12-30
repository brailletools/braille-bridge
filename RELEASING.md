# Releasing braille-bridge

`main` only changes through pull requests, and every release is a version tag on `main`.
Other repos depend on those tags (webeditor clones the tag named in its `braille-bridge.version`),
so a tag always means the same code.

## Making a change

1. Branch from an up-to-date `main`: `git switch main && git pull && git switch -c my-change`.
2. Open a pull request. CI (`lint`, `test`) must pass before it can merge.
3. Merge the PR. Never push to `main` directly.

## Cutting a release

1. In a PR, bump `version` in `package.json` (pre-1.0: bump the minor for features or breaking
   changes, the patch for fixes) and merge it.
2. Tag the merge commit — the tag **must equal `v` + the `package.json` version**:

   ```bash
   git switch main && git pull
   git log -1 --oneline            # confirm this is the merge commit you mean to release
   git tag v0.3.2
   git push origin v0.3.2
   ```

3. The **Release** workflow validates the tag (format `vX.Y.Z`; matches `package.json`; the commit
   is on `main`), publishes the package to npm, and creates a GitHub Release with generated notes.
   If validation fails, the workflow run says why. A version that's already on npm is skipped, so
   re-running the workflow is safe.

Tags are protected: `v*` tags can be created but **never moved or deleted**. If a tag turns out to
be wrong, don't try to fix it — publish the next patch version. (If you truly must remove one, an
admin has to temporarily disable the tag ruleset in Settings → Rules.)

## npm trusted publishing

The workflow publishes with npm's trusted publishing: GitHub proves to npm which repo and
workflow is publishing, so no npm token is stored here and no 2FA prompt is needed. npm also
attaches a provenance statement linking each version to the workflow run that built it.

npm only allows a trusted publisher on a package that already exists, so the first version
(0.6.1) was published by hand, and then trusted publishing was set up once by an owner of the
`@brailletools` npm org:

```bash
npm trust github @brailletools/braille-bridge --repo brailletools/braille-bridge --file release.yml --allow-publish
```

(or on npmjs.com: package → Settings → Trusted Publisher → GitHub Actions). If the workflow
file is ever renamed, update the trusted publisher to match, or publishing will fail.

## Rolling a release out to webeditor

webeditor doesn't pick up new braille-bridge releases by itself. In a webeditor PR, change
`braille-bridge.version` to the new tag. CI clones that tag, so a pin to a tag that doesn't exist
yet fails — **tag first, then bump the pin**. A weekly workflow in webeditor opens an issue when
its pin is behind the latest tag.
