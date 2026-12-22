# Versions and releases

## Version numbers

KiWi uses [semantic versioning](https://semver.org): `MAJOR.MINOR.PATCH`. One number covers the
whole project: the root, `server/` and `web/` `package.json` files carry the same version, and the four
images are tagged with it (`ghcr.io/dev-guardy/kiwi-server:0.2.0`, …). `KIWI_VERSION` in `.env` picks the images a
deployment runs.

**Breaking changes.** For people who run KiWi, these are breaking:

- a setting removed or changed in meaning;
- an API or MCP response changed in a way an existing client would misread;
- an upgrade that needs a step by hand: `cli reindex --drop` after an index mapping change, a
  changed `EMBEDDING_DIMS`, a data move;
- a change in who may read what.

A migration that applies itself when the API starts is not breaking.

**Which number moves:**

- Before 1.0, a breaking change raises MINOR (0.1 → 0.2) and anything else PATCH.
- From 1.0 on, a breaking change raises MAJOR.

**Migrations go forward only.** Returning to an earlier release takes that release's images together
with a backup taken before the upgrade ([BACKUP.md](BACKUP.md)).

## The changelog

[CHANGELOG.md](../CHANGELOG.md) lists what changed for the
people who use and run KiWi, newest first, in the form of [Keep a Changelog](https://keepachangelog.com).

A pull request that changes something they will notice adds a line under **Unreleased**, in one of:
Added, Changed, Deprecated, Removed, Fixed, Security. Upgrade steps go under a separate heading,
**Upgrading**, which a release must not leave out.

## The repository's address

The documents link within the repository by relative paths, so they do not name it. Its address,
`https://github.com/dev-guardy/kiwi`, is written in the root `package.json` (`repository`, `homepage` and `bugs`)
and in the clone command of the two READMEs' quick start.

## Making a release

Pushing a tag `vX.Y.Z` does the building: `.github/workflows/release.yml` checks that the tag, the
three `package.json` files and the changelog name the same version, builds the four images for x86-64
and arm64, publishes them to `ghcr.io/dev-guardy/kiwi-<image>`, and drafts the GitHub release. What
comes before the tag and after the draft is done by a person:

1. **Start from a green `main`.** CI passes on the commit to be released, including the image builds.
2. **Run what CI cannot.**
   - The end-to-end test with a real search engine: `pnpm --filter @kiwi/server test:e2e`, with
     `E2E_OPENSEARCH_URL` set.
   - `cli check` against a configured installation.
   - A backup and restore drill on a copy ([BACKUP.md](BACKUP.md#a-restore-drill)).
   - An upgrade from the previous release: its images with some data, then the new images on the
     same volumes. The API must start, apply its migrations, and serve the old pages.
3. **Check what will be published.**
   - `node scripts/check-publish.mjs`: no data, secrets or personal addresses.
   - `node scripts/third-party.mjs --check`: the licence list is current.
   - Read [docs/THIRD_PARTY.md](THIRD_PARTY.md) for anything new.
4. **Write the version.**
   - Set `"version"` in `package.json`, `server/package.json` and `web/package.json`.
   - In the changelog, rename **Unreleased** to `## [X.Y.Z] - YYYY-MM-DD` (the workflow looks for that
     heading), then open a new empty **Unreleased** above it.
   - Bring [docs/STATUS.md](STATUS.md) up to date: the date of the check, and what moved between
     working, partial and defective.
   - Check that `README.md` and `README.ko.md` say the same.
   - Commit that as `Release X.Y.Z`.
5. **Tag it.** `git tag -a vX.Y.Z -m "KiWi X.Y.Z"`, then push the commit and the tag. The workflow
   gives the images the version's tag, and `latest` unless the version is a pre-release (`X.Y.Z-rc.1`).
   **The first time only:** a package a workflow makes is private. Open each of the four under the
   owner's *Packages*, and under *Package settings* change its visibility to public.
6. **Check what was published** on a machine that has none of it:
   `KIWI_VERSION=X.Y.Z docker compose up -d` in an empty folder that holds only `compose.yaml`.
7. **Build the bundles for closed networks.** `scripts/offline-bundle.sh`, once per target platform
   (`PLATFORM=linux/amd64`, `linux/arm64`), writes each with its SHA-256 checksum.
8. **Publish.** Read the drafted release, attach the bundles and their checksums, and publish it.
9. **After.** Check that the release notes' upgrade steps work as written on a deployment of the
   previous release.

A security fix follows the same steps, from the private advisory's branch. The advisory is
published together with the release ([SECURITY.md](../SECURITY.md)).
