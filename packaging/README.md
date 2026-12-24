# packaging

Templates for installing tmb through a package manager. The design is in [1_INSTALL.md](../docs/flows/1_INSTALL.md#package-managers).

**Planned (trustmybot/tmb#91): no package manager installs tmb yet.** The templates and the workflow are built. The [Homebrew tap](https://github.com/trustmybot/homebrew-tmb) exists but is not supported yet: macOS blocks an unsigned download by Homebrew, and notarization needs an Apple Developer account. The Scoop bucket, the token and the winget package do not exist yet. Until then, install with the installer script.

| Template | Becomes | Pushed to (Planned) |
|---|---|---|
| [homebrew/cask.rb](homebrew/cask.rb) | `Casks/tmb.rb`, `Casks/tmb@rc.rb`, `Casks/tmb@dev.rb` | The tap, `trustmybot/homebrew-tmb` |
| [scoop/manifest.json](scoop/manifest.json) | `bucket/tmb.json`, `bucket/tmb-rc.json`, `bucket/tmb-dev.json` | The bucket, `trustmybot/scoop-tmb` |
| [winget/](winget/) | `manifests/t/TrustMyBot/tmb[/RC or /Dev]/<version>/*.yaml` | Nothing: kept as the workflow run's artifact, for a pull request to `microsoft/winget-pkgs` |

[scripts/package-managers.ts](../scripts/package-managers.ts) fills in a template's `{{...}}` from a release's version and `SHA256SUMS`. [.github/workflows/package-managers.yml](../.github/workflows/package-managers.yml) runs it after each dev, rc and stable release, and can be run by hand for a published version.

To try a template locally:

```sh
curl -fsSL https://github.com/trustmybot/tmb-releases/releases/download/dev/SHA256SUMS -o /tmp/SHA256SUMS
bun scripts/package-managers.ts render "$(curl -fsSL https://github.com/trustmybot/tmb-releases/releases/download/dev/VERSION)" /tmp/SHA256SUMS /tmp/tmb-manifests
```

## What the Human sets up

Only the Homebrew tap exists. While the token or a repo is missing, the workflow skips the push with a notice and the release still succeeds.

1. An Apple Developer account, to notarize the macOS build. The cask does not work on macOS without it.
2. Done: the public repo `trustmybot/homebrew-tmb`. Once it is supported, users run `brew install --cask trustmybot/tmb/tmb` (or `tmb@rc`, `tmb@dev`).
3. A public repo `trustmybot/scoop-tmb`, with one commit. Users then run `scoop bucket add tmb https://github.com/trustmybot/scoop-tmb` and `scoop install tmb/tmb` (or `tmb-rc`, `tmb-dev`).
4. A secret `TMB_PACKAGING_TOKEN` on `trustmybot/tmb`: a fine-grained token with Contents read and write on those two repos only.
5. A submission to winget's list: a pull request to `microsoft/winget-pkgs` with the manifests from a stable run's artifact, and the same for rc. Later versions can be submitted the same way.
