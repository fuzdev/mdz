---
'@fuzdev/mdz': patch
---

perf: `MdzStreamParser` no longer rescans a run of `>` or whitespace at the start of a line on every chunk, which took quadratic time for a long run that arrived in small chunks
