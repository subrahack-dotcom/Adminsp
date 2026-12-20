# Shared code
- JSON of unknown shape (server replies read on the website server, browser storage) is read with `jsonRecord`/`isRecord` (`src/lib/json.ts`) and field checks, not with an `as` cast.
