<!-- Write in English or Korean. Never include real documents, personal data or secrets. -->

## What and why

<!-- What changes, for whom, and why this way. Link the issue it settles. -->

## How it was checked

<!-- The commands you ran and what they showed: tests, `cli check`, a run on the demo corpus. -->

## Checklist

- [ ] Tests cover the change, and fail without it.
- [ ] `pnpm lint`, `pnpm knip`, `pnpm typecheck`, `pnpm test` and `pnpm --filter @kiwi/web build` pass.
- [ ] Read rights: anything new that shows, combines, caches or exports material applies the rule that a reader must be able to read every source (SECURITY.md).
- [ ] A schema change is a new migration with the next number; no applied migration was edited.
- [ ] Text people see is in both languages (server `src/i18n/{en,ko}`, web `src/i18n/locales/{en,ko}`), in the words of docs/GLOSSARY.md.
- [ ] Documentation changed with the behaviour (`README.ko.md` with `README.md`).
- [ ] A new or changed dependency: `node scripts/third-party.mjs` was run and its result read.
- [ ] `CHANGELOG.md` has an entry under "Unreleased" if users or operators will notice the change.
- [ ] `node scripts/check-publish.mjs` passes: no data, secrets or personal addresses.
