---
"@fuzdev/mdz": minor
---

break: a bare `/absolute` path no longer auto-links — `see /docs/api` is plain text in `mdz_parse`, `MdzStreamParser`, and `svelte_preprocess_mdz` alike; write an absolute internal link as `[text](/docs/api)`, which renders the same under both versions, so convert intentional bare links before upgrading (one missed degrades to plain text, no build fails); `./` and `../` auto-links and the rendering of `[text](/path)` are unchanged; removes the `is_at_absolute_path` and `try_auto_path_absolute` exports, and `is_bare_path_prefix('/')` is now `false`
