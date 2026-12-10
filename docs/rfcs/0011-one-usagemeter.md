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

**Recommend B′.** Keep `automagik-si/usagemeter` at its current address. Transfer `namastex888/worthit` to
`automagik-si/worthit` under its own name, after confirming the name is free. With both repositories under one owner,
move each open issue with `gh issue transfer <issue-url> automagik-si/usagemeter`. Import the code under `report/`
by an unsquashed subtree merge that retains both histories, then archive `automagik-si/worthit`. This keeps the
discussion with the people working on each issue. Protect the old repository name for as long as links depend on it.
[GitHub repository transfers][transfer], [GitHub issue transfers][issue-transfer]

Option B imports the same code and archives worthit in place. Option A would instead transfer worthit, vacate and reuse
the meter name, and rebuild five releases at colliding tags. Even with identical assets those Git tags would describe
worthit. Reusing the name also breaks the meter redirect. [GitHub renames][rename], [releases and tags][about]

| Contract | A · Move worthit into the meter name | B · Archive worthit in place | B′ · Transfer worthit under its own name |
|---| --- |---|---|
| Raw installer, both spellings | Recreate the root script at the reused name and test the former owner's raw URL. | Keep root `install.sh` on the meter's `dev`. Reserve and test the earlier spelling. | Same branch, file and paths. |
| Pinned tags, installers and binaries | Reattach exact asset bytes to colliding bare tags. Their source trees still describe worthit. | Preserve the original meter release records, tag objects and asset bytes. | Same tags, releases and bytes. |
| Latest page and downloads | Latest switches to a report release when the name is reused. Its tarball alone breaks installers. | Keep the meter release latest until a joint release has all six files. Keep those names on every release. | Same latest page and files. |
| Independent lane manifest and binary URLs | The lane is independent of both repositories. Keep serving it. | Keep the existing manifest, absolute asset URLs and SHA-256 checks working. | Same external host and checksum contract. |
| Open issue URLs and threads | Worthit threads move with the repository. The displaced meter has its own tracker. | Re-file open work in the successor with links both ways. The original discussion stays in the archive. | Same-owner issue transfer keeps comments and assignees. The issue gets a successor URL and its previous URL redirects. |
| Old repository URL, PRs and release pages/assets | Worthit PRs and releases move with the repository. Old worthit links depend on redirects. | Original URLs serve the archive directly. PR reviews and releases stay there. | Old URLs redirect to the transferred archive, which retains PR reviews and releases. Creating a repository or fork at the old location permanently deletes the repository redirect. Verify old PR, release and download links before archiving. |
| npm provenance ([#251][pr251]) | Rebind and verify the publisher for the new repository identity. | Rebind the publisher for each maintained name to the surviving repository (§8). | Same rebind. The repository redirect cannot establish provenance. |
| herdr.dev catalog entry | Update the catalog source and verify the old entry. | Point the old listing at the successor or retire it after verifying its replacement (§9). | Same catalog step. Verify the entry independently of the GitHub redirect. |

## 2. Tags, versions and latest

Leave the meter's bare tags in place. Preserve **every** imported worthit tag as `worthit/v…`, pointing at its
original Git object, including annotated tag objects. Record and compare the tag object and peeled commit IDs.
For example, the two original `v0.5.0` commits are [meter 61165ba][release-tree] and [worthit 4067e93][worthit5].
Keep the names in both repositories reserved. Keep historical worthit releases and assets reachable from their original URLs as specified in §1. A namespaced Git tag alone supplies neither.

For every cut, match both `v0.N.0` and `worthit/v0.N.0`, strip the optional prefix and choose N one above the largest numeric match.
At the examined heads the next bare tag would be `v0.76.0`. Share that version rule across the release jobs,
`scripts/version.mjs` and `make status`/`make publish`. Keep the original ref when looking up a tag object.
Publish/status select only a complete joint release for npm. Delivery 4 defines the first shipping range.
One job sets and checks `package.json`, `package-lock.json`, `Cargo.toml` and `Cargo.lock`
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

**Recommend a deprecated, maintained npm alias.** Keep both package names in `NAMES`. Publish the same report code
from each joint tag under both names. Once the successor works, deprecate all published `worthit` versions with
“Use npx usagemeter@latest.” Apply the notice to each new alias version and keep old versions installable.
The installed mod's `npx -y worthit@latest` and scheduled `npx worthit@latest weekly` then receive current prices
and store logic. A scheduler calling a global `worthit weekly` needs its installed package updated through npm.

Freezing the alias saves a publisher binding and a second publish per release, but leaves latest callers on old code.
On a newer shared store the frozen collector warns, skips schema setup, then attempts daily upserts and plan-value
replacements using its old pricing and plan logic, including rows marked measured. The §5 link exposes those rows to
both CLIs. Keep owner-run `make publish` and `make status` for both names. Retry a missing version independently.
(`Makefile:11,30–49`, `herdr-mod/mods/worthit/main.js:7,27`, `README.md:104`, `src/collect.mjs:852–858,880–895`; [npm deprecation][deprecate].)

## 5. Report store, meter store and audit

Use `USAGEMETER_HOME` for the **report** store, with `WORTHIT_HOME` as the indefinite fallback. The first nonempty
override wins, even if the other variable or a default directory exists. An override selects one directory and
never initiates migration from another. If the overrides select different directories, name the winning variable on stderr. Keep internal filenames, including `worthit.db`, SQLite sidecars, settings,
retired scans, history and weekly ledgers. The whole directory is the unit of compatibility.
(`src/collect.mjs:19–20,402,849,949`, `README.md:393–411`.)

| Default paths, with neither override | What the CLI does |
|---|---|
| Only `~/.worthit` exists | Continue using it in place. On the first store write, create `~/.usagemeter` as a directory symlink to it, with exclusive creation. Both names then reach the same files, including a live SQLite WAL. |
| Only `~/.usagemeter` exists, or neither exists | Use `~/.usagemeter`. On first creation use a private directory. On the first store write add the compatibility name `~/.worthit` pointing to that real directory. |
| Both resolve to the same directory | Use it once. No copy, second scan or repeated migration. |
| Both exist and are distinct, or a path is broken, inaccessible or not a directory | Preserve both entries. Stop before a default-store write or ambiguous query. Identify the conflict on stderr and in the scan audit, and name the explicit override that selects one store. Never pick by size or modification time. |

Create the link exclusively. After contention or interruption, recheck both path identities using the table above.
Record adoption or an unsupported-link fallback in the normal run audit when emitted. If links are unsupported,
keep using the existing real directory and name it on stderr. Queries only resolve existing paths. Demo bypasses
store selection. `--no-files` keeps its current store-write and audit behavior. (`src/collect.mjs:29–35`, `README.md:393–402`.)

Use the same path resolution for Node readers/writers, Python's cache and meter-log search, query help, settings,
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
Point `install-skill` at the successor and its root skill selectors. The repository root owns the only tracked copies
of `skills/` and `herdr-mod/`. When packing from `report/`, copy both trees into the package staging directory and
include both in its npm files list. Installed `--skill` reads the guide under the package's own `skills/`.
(`AGENTS.md:30–36`, `bin/worthit.mjs:88–90`, `package.json:10–17`, `src/query.mjs:152,163`.)

Ship `herdr-mod/mods/usagemeter` and keep `mods/worthit` as an entry to the same implementation. Keep
`ctrl-alt-w` bound to `mod.open:worthit`. An existing install can keep its old command through the §4 alias and
read the same `~/.worthit/last.json` when the default store paths are linked (§5). Verify an existing install and a fresh catalog install in §9.
Use a demo preview, keep `herdr-mod/` free of `layouts/` and check both mod directories with `herdr-app check`.
The meter's [bot configuration][bots] is separate. (`herdr-mod/keys.json:3`, `herdr-mod/mods/worthit/main.js:7,27`.)

Keep measured and floor semantics, `machines_missing` and `machines_left_out`. The move adds no network request.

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
each of `usagemeter` and `worthit` to the surviving repository identity, exact workflow filename and environment. Retire old trust
after checking pending stages. Never use a redirect as proof of origin. [Proposed workflow at #251's head][stage],
[npm trusted publishers][trust], [npm provenance][prov]

For the first eligible new tag, stage with provenance, have the owner approve with 2FA within the initial two-day
publisher validation window, and check each package's public attestation against the surviving repository, workflow and tag
commit. With staging enabled, `make publish` must select owner approval of the matching stage. Keep direct manual
publishing as a deliberate recovery path, never a competing publish of that version. Old attestations stay historical.

## 9. Deliveries, in order

File each delivery issue and its PR together. Deliveries 1 and 2 use `namastex888/worthit` before any transfer.
Deliveries 3–8 use `automagik-si/usagemeter`. Link both trackers from the cutover issue. Each PR gets an independent
review on its exact head. Fixture data is synthetic.

1. **Compatibility baseline.** Record the URL families, pinned asset digests and tag map. Exercise the independent lane manifest's four platforms, digest failure and Git-disabled behavior.
2. **Final worthit commit and owner cutover.** After the queue clears, pause both release jobs and npm stages. Verify the existing `npx -y usagemeter@latest` runs the report. Land a final commit on `namastex888/worthit` that points the mod's `CMD` there and the README at the successor, retaining the mod ID and shortcut. Record both final heads, tags and release inventories. Under B′ transfer worthit, then transfer its open issues as in §1. Under B re-file open work with backlinks.
3. **Source and history import.** Join the recorded heads, retain the root installer and isolate imported workflow files. Check both parents and colliding annotated tags. The owner installs verified namespaced refs without force updates. Keep release automation paused.
4. **One release.** Test both tag series and docs-only changes. For the first joint tag, use `git log <joint-tag> ^<worthit-cutover-head> ^<meter-cutover-head>` for release notes and the same exclusions for shipping detection. Fixture one new shipping change and historical commits on both sides, and check that only new work appears. Later cuts use the preceding joint tag. Exercise missing assets and retry on the draft. Run the shipped installer against a local mirror of the first joint latest and check a pinned download. Run both report and Rust gates.
5. **npm and command names.** Pack from `report/`, update bins, metadata, README and publish/status. Install both package names in fixture prefixes alongside a native meter. Exercise npm exec, the global weekly command, native lookup and a partial publish/retry without contacting npm.
6. **Store adoption.** Cover the path table, overrides and link contention in fixture homes. Check file identity after retry, old writers, SSH cache selection, normal audit, demo and no-files behavior.
7. **Skills and catalog.** Check both skill selectors, packed files, installed `--skill`, schema equality and demo preview. Exercise the old installed mod and shortcut against the alias and shared saved run. Repeat with both successor mod IDs.
8. **Port #251.** Fixture both package bindings, failed or pending stages and owner approval. Once both packages and the complete draft pass rehearsal, the owner enables the joint cutter.

- **Owner · GitHub and npm.** Configure the destination environment and tag protections. Bind both stage-only publishers. Approve and verify both attestations, both npm names and the §1 URLs, then apply the alias deprecation notice (§4).
- **Owner · herdr.dev and archive.** Re-point the existing catalog entry to the successor, or publish and verify its replacement before retiring the old entry. Check discovery, install, `ctrl-alt-w` and a saved run from the catalog. Verify old issue, PR and release links. Archive worthit at its chosen location last.

## 10. Owner questions

Accepting this RFC accepts B′ and the maintained, deprecated npm alias. The owner settles the following at scheduling.

- Keep publishing the deprecated alias each release, or freeze it with the shared-store consequence in §4?
- Keep open issue threads active under B′ and protect the old URL's redirect, or choose B and retain the archive at its original address?
- How will the herdr.dev entry be re-pointed, or its replacement verified and the old listing retired?
- Which post-queue release window can hold both release jobs and npm publishing through verification of the first joint release?

[issue-transfer]: https://docs.github.com/en/issues/tracking-your-work-with-issues/administering-issues/transferring-an-issue-to-another-repository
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
