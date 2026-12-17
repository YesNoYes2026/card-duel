# 5.59 rollback (protected milestone)

5.59 is the stable live build. Artifacts and everything after it start at 6.0.

- Git: branch `release-5.59` is exactly commit a4dfa12 (5.59). Do not commit to it.
- Live files at 5.59: `index.html`, `worlds.json`, `campaign.json`, icons, manifest (repo root).
- Server: `game_function.ts` here is the Supabase Edge Function `game` as deployed (version 12). Redeploy it with the same name `game` to restore the 5.59 server.
- To roll back: restore the root files from `release-5.59` onto `main`, and redeploy `game_function.ts` only if the server was changed after 5.59.
- Artifacts (6.x) are test-only so far; live and `game` are untouched since 5.59.
