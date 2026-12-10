# RFC 0011: One usagemeter

| Field | Value |
|---|---|
| Status | Queued |
| Created | 2026-12-09 |
| Issue | [#259](https://github.com/namastex888/worthit/issues/259) |

## 1. Which repository keeps the name?

### URLs in use before the move

In the table, `R` is `https://github.com/automagik-si/usagemeter/releases`. Run the release rows a second time with the
[installer's literal default base][base]. It still uses the meter's former owner spelling. The README and the script
also give different raw URLs. Source references to worthit below are file and line on [origin/dev at 02ce594][dev].
Meter source links are pinned to [fdc6759][meter], unless a release commit is named.

| What a caller fetches | URL or complete URL family |
|---|---|
| Raw installer | `https://raw.githubusercontent.com/automagik-si/usagemeter/dev/install.sh` and the [literal raw URL in the installer's own usage example][oldraw]. Both select the root file on `dev`. [Meter README, lines 27–40][install] |
| Pinned release, including its own installer | `R/download/<tag>/<file>` for every combination below. A caller can pass the version to the script or set `USAGEMETER_VERSION`. [Installer, lines 84–115][fetch] |
| Latest release and its files | `R/latest` and `R/latest/download/<file>`. An unpinned installer fetches the checksum list first, then the OS/CPU binary if needed. A mirror selected with `USAGEMETER_BASE_URL` uses the same suffixes. [Installer defaults][base], [installer fetches][fetch], [GitHub release links][latest] |
| Report CLI, with Git enabled and no usable installed or cached meter | `https://github.com/{lane-repository}/releases/download/meter-lane/meter.json` ([exact URL in src/collect.mjs:38][lane]), then the **absolute** `assets[platform].url` from that JSON. At inspection each was `https://github.com/{lane-repository}/releases/download/v3.196.4/<platform-binary>`. The lane is hosted outside both repositories. Neither URL is derived from `R`. The client checks the binary against the entry's SHA-256 before saving it. [src/collect.mjs:260–274][download] |

The five pinned tags are [v0.1.0][r1], [v0.2.0][r2], [v0.3.0][r3], [v0.4.0][r4] and [v0.5.0][release-tree]. The six filenames for each tag and
for latest are `install.sh`, `SHA256SUMS`, `usagemeter-darwin-arm64`, `usagemeter-darwin-x86_64`,
`usagemeter-linux-aarch64` and `usagemeter-linux-x86_64`. Latest resolved to [v0.5.0][r5] at
[61165ba][release-tree]. On 2026-12-09, read-only HTTP checks followed both spellings through all 76 raw, release-page
and asset URLs to HTTP 200. The separate manifest and its four advertised binary URLs also answered. These checks
establish reachability before the move. The cutover must also compare pinned bytes. [Release file assembly][assets]

### What happens to each URL?

GitHub requires the destination name to be free. A transfer carries GitHub records such as issues, PRs and releases.
Renames redirect web and Git traffic, but reusing the old name breaks its redirect. Recreating a repository or fork
at the old transfer location permanently removes its transfer redirect. An import of Git history alone cannot carry
release assets or issue and PR records. [Transfer rules][transfer], [rename and name reuse][rename], [releases and tags][about]

| Contract | A · Transfer worthit, rename it usagemeter, import the meter as a subtree | B · Keep the meter, import worthit as a subtree |
|---|---|---|
| Raw installer, both spellings | Must first vacate the meter name. Once reused, the canonical raw path is served by the incoming repository, which must supply the root script. The older spelling must also be tested through its existing route. | Same repository and branch serve the root script. Keep the old spelling reserved and test the shipped script's literal URLs. |
| Pinned asset and installer URLs | The incoming repository already owns the five tag names. Renaming imported tags cannot satisfy old URLs. Each release would need the exact old files under its bare tag, and Git source at those tags would still describe worthit. | Original tags, release records and assets stay together. Preserve each checksum, file and tag target. |
| Latest page and latest downloads | Latest changes from meter to report release as soon as the name is reused. A tarball-only latest breaks installers even if old files were copied. | Latest remains the meter release until the first complete joint release is promoted. All six names remain available thereafter. |
| Lane manifest and its binary URLs | Repository redirects cannot repair this independent route. Keep serving the existing manifest and referenced binaries. | Same obligation. Keep the lane serving existing clients and the same checksum and platform contract for new clients. |

**Recommend B.** Keep the meter repository at its current address, including root `install.sh` on `dev`. Import the
report CLI under `report/` with an unsquashed subtree merge whose parents retain both original histories. Keep its issues, PRs,
release notes and tarballs readable in the original repository. Record the original URL beside each carried-over
issue or PR, since the trackers have independent numbers. Move new work to the surviving tracker. Archive the original after cutover. This costs a second, read-only issue history, but avoids
rebuilding five public releases or relying on a redirect at a reused name. Option B requires no GitHub transfer or rename.

## 2. Tags, versions and latest

Leave the meter's bare tags in place. Preserve **every** imported worthit tag as `worthit/v…`, pointing at its
original Git object, including annotated tag objects. Record and compare the tag object and peeled commit IDs.
For example, the two original `v0.5.0` commits are [meter 61165ba][release-tree] and [worthit 4067e93][worthit5].
Keep the names in both repositories reserved. Keep historical worthit release pages and assets at their original URLs. A namespaced Git tag alone supplies neither.

Seed the unified version counter with the higher of the last worthit and meter release at the freeze. At the
examined heads that is `0.75.0`, so the first joint shipping release would be `v0.76.0`. After that, use one
`v0.N.0` series. The first cut must explicitly read the imported high-water tag and both cutover commits as its
baseline. The current bare-tag matcher would otherwise see only the meter's series. Thereafter count only unified
shipping changes from the last joint tag. One job sets and checks `package.json`, `package-lock.json`, `Cargo.toml` and `Cargo.lock`
and builds from that same tag. Keep RFC 0001's non-shipping commit exemptions.
(`package.json:2–8`, `scripts/version.mjs:16–23,39–50`, `.github/workflows/release.yml:48–92`,
`docs/rfcs/0001-how-worthit-ships.md:23–29`; [Cargo version writer][mv], [meter release job][mr].)

Stage all four binaries, their `SHA256SUMS`, the root installer and the npm tarball on a draft. Verify the full set,
binary versions and checksums, then publish it as latest. Apply this rule to every shipping merge, including
report-only changes. A failed build leaves the earlier latest in place. Retry the same tag without moving it. For a bad latest,
restore the last good complete release as latest. Already upgraded native installs retain their no-downgrade rule.
[GitHub draft and latest controls][manage], [meter build matrix][build], [meter release assets][assets]

## 3. What people type

| Intent | Command after the merge |
|---|---|
| Run the report without installing it | `npx usagemeter@latest` (or `npx usagemeter@latest weekly`) |
| Install the report CLI and query it | `npm install -g usagemeter`, then `usagemeter-report schema`. The `worthit` bin remains an alias. |
| Run the native meter | `usagemeter sync`, `usagemeter status`, `usagemeter --version`, or the existing absolute executable path |

The published npm history dates the `worthit` bin to **0.2.0**. In 0.0.1 the bin was `usagemeter` alone.
0.2.0 and 0.3.0 offered both spellings. Starting with 0.4.0 the report package exposed only `worthit`.
On the examined base the publish loop changes the package name while preserving that bin map.
(`package.json:2–17`, `Makefile:43–49`; [0.0.1][npm1], [0.2.0][npm2], [0.3.0][npm3], [0.4.0][npm4], [published versions][versions].)

Point both new-package bin entries (`usagemeter-report` and `worthit`) at the same Node entry point so npm can
infer the executable. Reserve the bare `usagemeter` executable for Rust. Ship Rust as a separate verified download.
Installing npm writes neither a native executable nor a postinstall downloader. Keep the Node guard against
selecting its own entry point during meter discovery, including when npm and the native install share a PATH. All existing CLI flags, outputs and exit statuses remain
available through their respective tools. Keep the native name and the report alias indefinitely.
[How npm chooses the executable][exec], [npm bin links][bin], [Cargo bin][cargo], [src/collect.mjs:260–274][download]

## 4. npm ownership

Publish future report releases as `usagemeter` alone. After the first working successor is on npm and tested,
the owner deprecates all versions of `worthit` with the message “Renamed to usagemeter. Run npx usagemeter@latest.”
Keep all published versions installable indefinitely. An old `npx worthit` continues to run its last published
version with npm's deprecation notice. The maintained `worthit` executable comes with the successor package.
Keep `make publish` as the owner's release step and `make status` as its receipt. CI may prepare a release or
stage a package as in §8. Only the owner makes it public.
(`Makefile:28–51`, `.github/workflows/release.yml:85–94`; [npm deprecation][deprecate].)

## 5. Report store, meter store and audit

Use `USAGEMETER_HOME` for the **report** store, with `WORTHIT_HOME` as the indefinite fallback. The first nonempty
override wins, even if the other variable or a default directory exists. An override selects one directory and
never initiates migration from another. Keep internal filenames, including `worthit.db`, SQLite sidecars, settings,
retired scans, history and weekly ledgers. The whole directory is the unit of compatibility.
(`src/collect.mjs:19–26`, `src/store.mjs:5–13`, `README.md:393–411`.)

| Default paths, with neither override | What the CLI does |
|---|---|
| Only `~/.worthit` exists | Continue using it in place. On the first store write, create `~/.usagemeter` as a directory symlink to it, with exclusive creation. Both names then reach the same files, including a live SQLite WAL. |
| Only `~/.usagemeter` exists, or neither exists | Use `~/.usagemeter`. On first creation use a private directory. On the first store write add the compatibility name `~/.worthit` pointing to that real directory. |
| Both resolve to the same directory | Use it once. No copy, second scan or repeated migration. |
| Both exist and are distinct, or a path is broken, inaccessible or not a directory | Preserve both entries. Stop before a default-store write or ambiguous query. Identify the conflict on stderr and in the scan audit, and name the explicit override that selects one store. Never pick by size or modification time. |

Serialize adoption, recheck path identities on contention, and never replace a directory entry. Append to `store-migration.jsonl` in the selected store.
Record a durable intent before creating a link, then its outcome under the same operation ID. Include the time, action and logical path names.
Include the migration in the normal run audit whenever one is emitted.
If recording intent fails, leave the paths alone. After interruption reconcile the actual link with the migration audit
before retrying. An unsupported link leaves an existing store usable at its original path and records the fallback.
Queries resolve a single existing store without creating links. Demo bypasses store selection. With `--no-files`,
record adoption in the store migration audit only, consistent with the existing allowance for store writes.
(`src/collect.mjs:29–35`, `README.md:393–402`.)

Use the same resolution for Node readers/writers, Python's cache and meter-log search, query help, settings,
the mod and isolated fixtures. Pass the resolved path to local children. An SSH scanner resolves defaults **on
that machine**. Keep the old per-host cache usable. (`src/collect.mjs:149,163–165,252`, `src/query.mjs:84`,
`src/settings.mjs:4`, `core/extract_usage.py:310,1065–1085`, `README.md:387–391`.)

The Rust store stays at `~/.automagik/meter/`, or `$AM_HOME/meter/` for an absolute `AM_HOME`, with
`METER_STATE_DIR` taking precedence. Report-store adoption never moves or links the Rust store. Preserve Rust's
own earlier-state migration, locking and conflict exit. Keep report reads of `meter.db` read-only and preserve
limit-log discovery and deduplication across the old locations. (`core/extract_usage.py:1065–1099`,
`src/collect.mjs:350–364`; [meter paths][paths], [state and migration][state].)

## 6. Agent contracts and the Herdr catalog

Ship `skills/usagemeter/SKILL.md` and `usagemeter-report schema` (also `npx usagemeter@latest schema`) together.
Keep `skills/worthit` as a discoverable compatibility skill and `worthit schema` as the same JSON contract
indefinitely. The canonical guide, installed skill, `--skill` and schema must agree on fields, proof and exit codes.
Change the repository and skill selector used by `install-skill`. Keep both skills discoverable at the repository
root and include them in the npm tarball. (`AGENTS.md:30–31`, `skills/worthit/SKILL.md:1–28`,
`bin/worthit.mjs:88–90`, `src/query.mjs:152,163`, `README.md:79–87,103–118`.)

Publish the report mod as `herdr-mod/mods/usagemeter`. Keep `herdr-mod/mods/worthit` loadable as a compatibility
entry invoking the same implementation indefinitely. Preserve existing shortcuts and saved mod IDs. Update the
report command and saved-run lookup in both entry points. Keep `herdr-mod/` free of `layouts/`, use a demo preview,
and run `herdr-app check` on both mod directories. The meter's [bot configuration][bots] is separate from the catalog mod.
(`AGENTS.md:32–36`, `herdr-mod/keys.json:3`, `herdr-mod/mods/worthit/mod.json:1`, `herdr-mod/mods/worthit/main.js:2–7,27`.)

## 7. Existing meter installations

A person who installed with the shell script, a desktop app, or a Herdr mod that invokes the meter or reads its store
requires no reinstall, npm runtime, configuration edit or data move for this merger. Keep the absolute path
`~/.local/bin/usagemeter`, its exact version line, numeric no-downgrade check, atomic installation, sync flags,
lock and exit codes, status JSON, summary document and on-disk reader contracts. A report scan continues using
`sync --no-publish --budget-secs 20` and `status`. Retain existing network opt-outs, private caching, SHA-256
verification and audit entries. Test the shipped installer as well as the new one against joint latest.
([Shared binary contract][shared], [meter CLI][cli], [meter summary][summary], `src/collect.mjs:260–274,345–360`, `README.md:384–391`.)

## 8. Redo #251 provenance

[#251][pr251] proposes a dispatch on the release tag with a stage-only trusted publisher, workflow `publish.yml`
and environment `npm`. The base manifest still identifies the original repository (`package.json:51–58`).
After the import, set manifest repository, homepage and bugs links to the surviving repository (including the
package subdirectory where appropriate). Recreate the protected environment and bind the npm publisher for
`usagemeter` to the surviving repository identity, exact workflow filename and environment. Retire old trust
after checking pending stages. Never use a redirect as proof of origin. [Proposed workflow at #251's head][stage],
[npm trusted publishers][trust], [npm provenance][prov]

For the first eligible new tag, stage with provenance, have the owner approve with 2FA within the initial two-day
publisher validation window, and check the public attestation against the surviving repository, workflow and tag
commit. With staging enabled, `make publish` must select owner approval of the matching stage. Keep direct manual
publishing as a deliberate recovery path, never a competing publish of that version. Old attestations stay historical.

## 9. Deliveries, in order

Each PR gets its own issue, synthetic fixture and independent exact-head review (`AGENTS.md:41–49`).

1. **PR · Compatibility baseline.** Capture the URL families, pinned asset digests and tag map. Exercise an old installer against a local release mirror, with pinned, latest, corrupt, already-installed and no-downgrade fixtures. Exercise the separate lane JSON with all four platform keys, digest failure and Git disabled.
2. **Owner · GitHub cutover window.** After the open queue, record both heads, tags and release inventories. Pause competing cuts and npm stages. Keep both repository names reserved. Under B, leave ownership and names in place. A transfer and rename belong solely to the owner if A is ever reconsidered.
3. **PR · Source and history import.** Join the original histories on an integration branch, keep the root installer and isolate the imported workflow files. Compare synthetic colliding annotated tags and both parents. Owner installs the verified namespaced refs, with no force updates. Hold release automation until the joint job is ready.
4. **PR · One release.** Use the freeze baseline, one version writer and a complete draft from one tag. Fixture two tag series, docs-only changes, a missing architecture, failure/retry and an older pinned download. Keep the cutter paused until the successor tarball is ready. Run report and Rust gates before cutting a joint tag.
5. **PR · npm and command names.** Pack the report from its subdirectory. Update bins, package metadata, publish/status and the README. Install the tarball in a fixture prefix alongside a stand-in native meter. Exercise both report bins, npm exec, native lookup and a failed owner publish without contacting npm. After a successful rehearsal the owner enables the joint cutter.
6. **PR · Store adoption.** Cover old-only, new-only, empty, dual, override, broken link, concurrent and interrupted cases with fixture homes. Compare the original files and query results through both names. Check old writers, SSH cache selection, migration audit, demo and no-files behavior.
7. **PR · Skills and catalog.** Exercise both skill selectors, schema JSON equality, both mod IDs, shortcuts and saved-run selection on a fixture home. Check the packed skill files and render the demo preview. Keep the catalog mod discoverable at repository root.
8. **PR · Port #251.** Stage only the successor. Fixture the repository/workflow/tag binding, pending or failed stage, and owner approval path.

- **Owner · GitHub.** Set up the destination environment and protected tag deployment rules after the move.
- **Owner · npm.** Bind the stage-only publisher, approve and verify the first attested successor as in §8. Smoke-test
  npm and all URL families, then deprecate `worthit` on npm.
- **Owner · GitHub archive.** Post the successor pointer and archive the former source repository, preserving the old release URLs.

## 10. Owner question

Which post-queue release window can hold both release jobs and npm publishing while the two histories and the first joint release are verified?

[dev]: https://github.com/namastex888/worthit/tree/02ce5949bcd2fb6eb179a35013fa2e5f6e2ec91b
[meter]: https://github.com/automagik-si/usagemeter/tree/fdc67598b9824bacb0a71efb940b513cf93887a2
[base]: https://github.com/automagik-si/usagemeter/blob/fdc67598b9824bacb0a71efb940b513cf93887a2/install.sh#L16-L22
[oldraw]: https://github.com/automagik-si/usagemeter/blob/fdc67598b9824bacb0a71efb940b513cf93887a2/install.sh#L2-L5
[install]: https://github.com/automagik-si/usagemeter/blob/fdc67598b9824bacb0a71efb940b513cf93887a2/README.md#L27-L51
[fetch]: https://github.com/automagik-si/usagemeter/blob/fdc67598b9824bacb0a71efb940b513cf93887a2/install.sh#L84-L125
[lane]: https://github.com/namastex888/worthit/blob/02ce5949bcd2fb6eb179a35013fa2e5f6e2ec91b/src/collect.mjs#L38
[download]: https://github.com/namastex888/worthit/blob/02ce5949bcd2fb6eb179a35013fa2e5f6e2ec91b/src/collect.mjs#L260-L274
[r5]: https://github.com/automagik-si/usagemeter/releases/tag/v0.5.0
[release-tree]: https://github.com/automagik-si/usagemeter/blob/61165ba1959c71b095c191c315850d81a00507a3/Cargo.toml#L1-L12
[assets]: https://github.com/automagik-si/usagemeter/blob/fdc67598b9824bacb0a71efb940b513cf93887a2/.github/workflows/release.yml#L115-L146
[transfer]: https://docs.github.com/en/repositories/creating-and-managing-repositories/transferring-a-repository
[rename]: https://docs.github.com/en/repositories/creating-and-managing-repositories/renaming-a-repository
[about]: https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases
[latest]: https://docs.github.com/en/repositories/releasing-projects-on-github/linking-to-releases
[worthit5]: https://github.com/namastex888/worthit/blob/4067e939d9d02a8f42a1d6ba906682262fa53240/package.json#L2-L8
[mv]: https://github.com/automagik-si/usagemeter/blob/fdc67598b9824bacb0a71efb940b513cf93887a2/scripts/version.sh#L12-L31
[mr]: https://github.com/automagik-si/usagemeter/blob/fdc67598b9824bacb0a71efb940b513cf93887a2/.github/workflows/release.yml#L34-L89
[manage]: https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository
[build]: https://github.com/automagik-si/usagemeter/blob/fdc67598b9824bacb0a71efb940b513cf93887a2/.github/workflows/build.yml#L17-L27
[npm1]: https://registry.npmjs.org/usagemeter/0.0.1
[npm2]: https://registry.npmjs.org/usagemeter/0.2.0
[npm3]: https://registry.npmjs.org/usagemeter/0.3.0
[npm4]: https://registry.npmjs.org/usagemeter/0.4.0
[versions]: https://registry.npmjs.org/usagemeter
[exec]: https://docs.npmjs.com/cli/v11/commands/npm-exec#description
[bin]: https://docs.npmjs.com/cli/v11/configuring-npm/package-json#bin
[cargo]: https://github.com/automagik-si/usagemeter/blob/fdc67598b9824bacb0a71efb940b513cf93887a2/Cargo.toml#L1-L12
[deprecate]: https://docs.npmjs.com/deprecating-and-undeprecating-packages-or-package-versions
[paths]: https://github.com/automagik-si/usagemeter/blob/fdc67598b9824bacb0a71efb940b513cf93887a2/src/paths.rs#L42-L58
[state]: https://github.com/automagik-si/usagemeter/blob/fdc67598b9824bacb0a71efb940b513cf93887a2/README.md#L124-L154
[bots]: https://github.com/automagik-si/usagemeter/blob/fdc67598b9824bacb0a71efb940b513cf93887a2/.herdr/bots.json#L1-L4
[shared]: https://github.com/automagik-si/usagemeter/blob/fdc67598b9824bacb0a71efb940b513cf93887a2/README.md#L64-L80
[cli]: https://github.com/automagik-si/usagemeter/blob/fdc67598b9824bacb0a71efb940b513cf93887a2/src/main.rs#L9-L29
[summary]: https://github.com/automagik-si/usagemeter/blob/fdc67598b9824bacb0a71efb940b513cf93887a2/README.md#L255-L268
[pr251]: https://github.com/namastex888/worthit/pull/251
[stage]: https://github.com/namastex888/worthit/blob/bf007fd3e67af220a435bf0ae8b0db6665901131/.github/workflows/publish.yml#L91-L139
[trust]: https://docs.npmjs.com/trusted-publishers
[prov]: https://docs.npmjs.com/generating-provenance-statements
[r1]: https://github.com/automagik-si/usagemeter/blob/2b3d9a0fcae4dcd25effe86471226c7e37c52822/Cargo.toml#L1-L3
[r2]: https://github.com/automagik-si/usagemeter/blob/308647436fe39868a7cf011fa9b4de428f7dd890/Cargo.toml#L1-L3
[r3]: https://github.com/automagik-si/usagemeter/blob/fd0ba4c9fc070c6d5835e81112b618561503c66d/Cargo.toml#L1-L3
[r4]: https://github.com/automagik-si/usagemeter/blob/1b81b794117a2dbd0df56c7575aa73e05734670b/Cargo.toml#L1-L3
