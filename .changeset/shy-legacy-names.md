---
'@fuzdev/mdz': patch
---

fix: `svelte_preprocess_mdz` leaves an `Mdz` for the runtime when an `{#each}` index, a `let:` directive, or a legacy `$:` declares a name that its markup would import
