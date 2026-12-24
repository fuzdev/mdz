# mdz usage docs

The usage docs routes (`/docs/usage`) — the guided tour of the mdz dialect.

## Pages

- `+page.svelte` - the usage guide with interactive examples; its
  compatibility section is a short highlights table linking to the full
  divergence table on the grammar page, so a change to a highlight goes in both
- `grammar/mdz_grammar.mdz` - formal grammar, the normative syntax reference,
  verified against the parser source (rendered via Mdz). No test reads it, so
  update it with the parsers. Its example snippets sit inside code fences, so
  they render literally. The full CommonMark/GFM divergence table lives in
  `grammar/+page.svelte` as HTML after the rendered grammar.
