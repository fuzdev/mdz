# @fuzdev/mdz

## 0.15.0

### Minor Changes

- Update dependencies (BREAKING CHANGES) ([4cadca5](https://github.com/fuzdev/mdz/commit/4cadca5))
  
  Breaking dependency changes:
  - @fuzdev/fuz_util: 0.87.0 → 0.89.0 (minor)
- break: nesting is capped at 32 levels, counting blockquotes, list levels, links, and tags together, so deep quotes and lists no longer crash the parser, or an ordinary page that renders them; past the cap a `>`, list marker, `[`, or `<tag>` is shown as text in `mdz_parse`, `MdzStreamParser`, and `svelte_preprocess_mdz` alike, and in a list item a line with such a `>` or marker becomes a paragraph; when streamed, unclosed tags such as `Vec<T>` count too, so 32 of them in a paragraph leave a later link or tag as text; links and tags alone were capped at 100, and the `MAX_INLINE_NESTING_DEPTH` export is now `MAX_NESTING_DEPTH` ([ad60eec](https://github.com/fuzdev/mdz/commit/ad60eec))

### Patch Changes

- perf: `MdzStreamParser` no longer rescans a run of `>` or whitespace at the start of a line on every chunk, which took quadratic time for a long run that arrived in small chunks ([ad60eec](https://github.com/fuzdev/mdz/commit/ad60eec))
- fix: `mdz_parse` opens an ordered list that starts at any number right after a table, as `MdzStreamParser` does, instead of leaving a line like `2. a` there as text ([fc2f3ba](https://github.com/fuzdev/mdz/commit/fc2f3ba))
- fix: the tag text `MdzNodeView` and `MdzStreamNodeView` show for an unregistered tag takes `negative_60` instead of `color_c_50`, which was under AA contrast in light themes and pinned the error color to red where a theme moves the negative intent off it ([f78e88a](https://github.com/fuzdev/mdz/commit/f78e88a))

## 0.14.0

### Minor Changes

- Update dependencies (BREAKING CHANGES) ([8cf7ca8](https://github.com/fuzdev/mdz/commit/8cf7ca8))
  
  Breaking dependency changes:
  - @fuzdev/fuz_util: 0.83.0 → 0.87.0 (minor)

## 0.13.0

### Minor Changes

- break: `**`, `_`, and `~~` share one boundary rule — an opener can't follow a word char or precede whitespace, a closer can't follow whitespace or precede a word char, and the first closer candidate decides — so intraword and inner-spaced emphasis is now literal in `mdz_parse`, `MdzStreamParser`, and `svelte_preprocess_mdz` alike (`foo**bar**baz`, `a~~b~~c`, `**404**s`, `** x **`, `_ x _`, `2 ** 3 ** 4`); move the delimiters to word boundaries, or use a registered `<strong>`/`<em>` element for intraword emphasis; a stray delimiter no longer pairs a closer with the next opener, so `a ** b **c**` bolds only `c`; renames the `check_close_word_boundary` export to `check_close_boundary`, replaces `is_italic_boundary_blocker` with `is_delimiter_outer_blocker` and adds `is_delimiter_inner_blocker`, and `scan_closer_boundary` takes the delimiter ([171a04f](https://github.com/fuzdev/mdz/commit/171a04f))

### Patch Changes

- fix: a node ending at a blockquote line boundary no longer ends past the next line's `>` prefix (`> q\n> - x` gives the paragraph `[2, 3)`, not `[2, 5)`), and `MdzStreamParser` now matches `mdz_parse` on a quote ending in a bare `>`; affects `start`/`end` offsets only ([8b7bfd7](https://github.com/fuzdev/mdz/commit/8b7bfd7))

## 0.12.0

### Minor Changes

- break: a bare `/absolute` path no longer auto-links — `see /docs/api` is plain text in `mdz_parse`, `MdzStreamParser`, and `svelte_preprocess_mdz` alike; write an absolute internal link as `[text](/docs/api)`, which renders the same under both versions, so convert intentional bare links before upgrading (one missed degrades to plain text, no build fails); `./` and `../` auto-links and the rendering of `[text](/path)` are unchanged; removes the `is_at_absolute_path` and `try_auto_path_absolute` exports, and `is_bare_path_prefix('/')` is now `false` ([c490d36](https://github.com/fuzdev/mdz/commit/c490d36))

## 0.11.0

### Minor Changes

- Update dependencies (BREAKING CHANGES) ([fef964b](https://github.com/fuzdev/mdz/commit/fef964b))
  
  Breaking dependency changes:
  - @fuzdev/fuz_util: 0.81.0 → 0.83.0 (minor)

## 0.10.0

### Minor Changes

- feat: auto-detected paths (`./foo`, `../foo`, `/foo`) link directly after an opening `(` not preceded by an ASCII letter, digit, or `]`, and a path opened by `(` ends at its matching `)`, so `(./foo.md)` and `**(./foo.md)**` link the path with the parens as text while `foo(./bar)` and a failed link's `[a](./b c)` stay literal; the auto-link trailing trim of punctuation and unbalanced `)` repeats to a fixpoint (`(see ./a.md.)` links `./a.md`); a reference with nothing after its prefix or scheme (`(/)`, `a ./) b`, `see http://)`) no longer links; and the streaming parser now matches `mdz_parse` when an auto-link swallows an open span's first closer (`**see /a**b and c**`, `_(./my_file.md)_`), leaving the opener literal ([ac09204](https://github.com/fuzdev/mdz/commit/ac09204))
- feat: `Mdz` and `MdzNodeView` take an opt-in `source_offsets` prop that puts each node's `start` and `end` on the elements rendered for it as `data-mdz-start` and `data-mdz-end` — blocks, inline formatting, every rendered link, and registered elements — and passes them as props to injected `code` and `codeblock` components (typed `MdzSourceOffsetProps` on `MdzCodeComponent` and `MdzCodeblockComponent`), so a consumer can map rendered output back to its source and match anchors to link nodes by offset; off by default with unchanged output, not inherited by a nested `Mdz`, absent from `MdzStream`, and `svelte_preprocess_mdz` leaves a usage that sets it to the runtime ([c786b94](https://github.com/fuzdev/mdz/commit/c786b94))

### Patch Changes

- fix: declaration maps resolve to the shipped source, so go-to-definition lands in `src/lib` ([52f97c3](https://github.com/fuzdev/mdz/commit/52f97c3))
- fix: `mdz_from_tsdoc` returns `@see` content that opens with a backtick as written, so `` @see `foo` for bar `` renders `foo` as code instead of wrapping it in a second pair of backticks, which left both spans literal ([1a67f71](https://github.com/fuzdev/mdz/commit/1a67f71))

## 0.9.0

### Minor Changes

- Update dependencies (BREAKING CHANGES) ([c084223](https://github.com/fuzdev/mdz/commit/c084223))
  
  Breaking dependency changes:
  - @fuzdev/fuz_util: 0.80.0 → 0.81.0 (minor)

## 0.8.1

### Patch Changes

- fix `Mdz` `inline` rendering a block `<p>` inside its `<span>` by unwrapping a lone paragraph, at runtime and in the preprocessor; a dynamic `inline` now falls back to runtime rendering ([98b3a73](https://github.com/fuzdev/mdz/commit/98b3a73))
- fix precompiled text losing whitespace at element edges, matching the runtime renderer ([98b3a73](https://github.com/fuzdev/mdz/commit/98b3a73))
- fix `MdzPrecompiled` throwing during render when static `Mdz` content is empty or only whitespace ([98b3a73](https://github.com/fuzdev/mdz/commit/98b3a73))

## 0.8.0

### Minor Changes

- Update dependencies (BREAKING CHANGES) ([fb9b667](https://github.com/fuzdev/mdz/commit/fb9b667))
  
  Breaking dependency changes:
  - @fuzdev/fuz_util: 0.79.0 → 0.80.0 (minor)

## 0.7.0

### Minor Changes

- Update dependencies (BREAKING CHANGES) ([811fc98](https://github.com/fuzdev/mdz/commit/811fc98))

  Breaking dependency changes:

  - @fuzdev/fuz_util: 0.78.0 → 0.79.0 (minor)

- chore: upgrade fuz_util 0.78.0 ([9e50a45](https://github.com/fuzdev/mdz/commit/9e50a45))

### Patch Changes

- new logo: a pen nib hovering over an inkwell ([3bb193a](https://github.com/fuzdev/mdz/commit/3bb193a))

## 0.6.0

### Minor Changes

- chore: upgrade fuz_util 0.77.0 ([f658a44](https://github.com/fuzdev/mdz/commit/f658a44))

## 0.5.0

### Minor Changes

- **breaking** feat: tag attributes — quoted string (`"`/`'`) and bare boolean attributes on components and elements (`<Alert status="error">`, `<aside class="box">`); element attributes filter to a closed inert allowlist (`class`, `title`, `lang`, `dir`, `role`, `aria-label`/`-hidden`/`-describedby`/`-labelledby`, others dropped with a DEV warning), components receive only the attributes named at registration (`MdzComponents` entries are a bare component, which gets none, or `{component, props}` with a name list or `'all'`; the preprocessor's `components` option mirrors it as `{path, props}`), and a rendered component that throws falls back to its literal placeholder via a per-component `<svelte:boundary>`; malformed forms stay literal text; `MdzNodeElement`/`MdzNodeComponent` gain a required `attributes: Array<MdzAttribute>` and the `open` opcode an optional `attributes`; an element registered as `false` now renders as an unregistered placeholder ([#7](https://github.com/fuzdev/mdz/pull/7))
- **breaking** fix: internal links render verbatim under the base path via `resolve()`'s pathname form instead of as route ids, so `(group)` segments, interior `//`, `[...]` segments, and `?query`/`#fragment` contents are no longer rewritten (and `[param]` segments no longer throw); a leading `/` followed by any `/` or `\` run collapses to one `/`; precompiled output emits `resolve('docs/foo')` without the leading slash; `MdzLinkRender`'s `resolve` variant carries `path` (no leading slash) instead of `href` ([1561458](https://github.com/fuzdev/mdz/commit/1561458))

## 0.4.0

### Minor Changes

- **breaking** feat: support SvelteKit 3 (`@sveltejs/kit` peer `^3`); TSDoc examples for `SveltePreprocessMdzOptions.components` and `MdzToSvelteOptions.components` use `#lib/` import paths, and `svelte_preprocess_mdz`'s `@returns` points at `sveltekit({preprocess})` in `vite.config.ts` ([f5e37c7](https://github.com/fuzdev/mdz/commit/f5e37c7))

## 0.3.0

### Minor Changes

- perf: add an optional `nodes` prop to `Mdz` for rendering a pre-parsed `MdzNode` tree, skips `mdz_parse` ([#6](https://github.com/fuzdev/mdz/pull/6))

## 0.2.0

### Minor Changes

- feat: tables ([#3](https://github.com/fuzdev/mdz/pull/3))
- feat: tables nested in list items ([#5](https://github.com/fuzdev/mdz/pull/5))

## 0.1.0

### Minor Changes

- extract from fuz_ui ([#1](https://github.com/fuzdev/mdz/pull/1))
