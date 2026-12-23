# mdz

> small and strict markdown dialect built for streaming, web authoring, docs, and untrusted content

mdz (`@fuzdev/mdz`) is a small and strict markdown dialect built to
stream, aimed at devs and AI agents rather than nontechnical end-users.
Its two primary motivating use cases: authoring content with Svelte
components, and rendering TSDoc/JSDoc comments on docs websites with
domain-specific parsing and behavior (like backticked identifiers
linkifying to API docs); the streaming parser extends the same grammar to
LLM output. It provides an incremental streaming parser, a synchronous
token parser, a Svelte 5 renderer, and a build-time preprocessor that
compiles static mdz content to plain Svelte markup.

For coding conventions, see Skill(fuz-stack).

## Releases

IMPORTANT: never bump the package version or publish — that's the user's
responsibility.

## Gro commands

```bash
gro check     # typecheck, test, format check
gro typecheck # typecheck only (faster iteration)
gro test      # run tests with vitest
gro build     # build for production (library + static docs site)
gro deploy    # build, commit, and push to deploy branch
gro sync      # regenerate files and run svelte-kit sync
```

## Benchmarks

```bash
npm run benchmark              # run parser benchmarks, compare against baseline
npm run benchmark:save         # save current results as the new baseline
npm run benchmark:clean        # remove the local baseline (forces a fresh seed)
npm run benchmark:render       # run render benchmarks (SSR + MdzStreamState)
npm run benchmark:render:save  # save render results as the new baseline
npm run benchmark:render:clean # remove the local render baseline
```

The baselines live at `src/benchmarks/baseline.json` and
`src/benchmarks/render/baseline.json` and are **gitignored** — local-only.
Inputs are shared between the two suites via `benchmark_inputs.ts`.

The parser suite (`mdz.benchmark.ts`, run via `gro run`) compares the sync
parser (`lexer-based`) against the streaming pipeline under several feed
strategies: `streaming` / `opcodes-only` (one-shot feed, with and without the
tree bridge), `streaming 64B` (64-byte chunks — exercises cross-chunk buffer
compaction and search-memo invalidation), and `char-by-char` (inputs up to
30KB — linear on line-bounded input at ~4 MB/s, per-feed overhead dominates;
the cap just keeps the suite's wall clock reasonable). Adversarial inputs
guard specific non-linear failure modes: "large dense inline" (failed
delimiter/closing-tag searches must not rescan — the sync `#index_of` memo),
"mismatched tags" (a closer that matches no open tag walks a stack that the nesting cap keeps short), "hold
line code" / "hold line link" (held candidates re-entered every feed must
resume their terminator scans via the `buffer_index_of` memo, not rescan the
growing line), and "nested inline cap" (deep `[`/`<a>` past the nesting
cap — the sync lexer's revert re-scan and the streaming `open_link_tag_depth`
cap must keep both parsers linear and overflow-free). A residual super-linear term remains when a hold pins the
buffer against compaction (V8 rope flattening per feed) — only a chunked
buffer abstraction would remove it, and it needs a multi-KB single line fed
in small chunks to matter.

The render suite (`render.benchmark.test.ts`) runs under vitest because the
Svelte pipeline needs the compiler — it measures SSR through `Mdz` and
`MdzStream` (via `svelte/server`'s `render`, no DOM needed) and the reactive
consumer's `MdzStreamState.apply_batch` in isolation. It's gated behind the
`BENCHMARK_RENDER` env var, so plain `gro test` skips it.

## Key dependencies

The published package depends on:

- Svelte 5 — component framework (peer)
- SvelteKit — the renderer components resolve links via `$app/paths` (peer)
- fuz_util (`@fuzdev/fuz_util`) — string/path/escape helpers used only by the
  build-time preprocessor (a required peer; the core parser/renderer imports no
  `@fuzdev` package at runtime — fuz_util is reached only through the
  preprocessor)
- `esm-env` — `DEV` flag (optional peer; the required `svelte`/`@sveltejs/kit`
  peers both depend on it, so it's always present)
- `magic-string`, `zimmerframe` — used only by the preprocessor
  (`dependencies`; neither is a singleton, so mdz ships its own copy rather
  than leaning on Svelte's transitive resolution)
- `@types/estree` — preprocessor types only (optional peer; erased at build,
  and Svelte provides it transitively)

The docs site additionally uses fuz_css, fuz_ui, fuz_code, and Gro as dev
dependencies; the published package depends on none of them. In particular,
fuz_code and fuz_ui are **not** runtime dependencies — code blocks and inline
code render through an injection seam (see below).

## Scope

mdz is a **markdown dialect and renderer**:

- a deliberately small, unambiguous grammar (no setext headings, no reference
  links, intraword delimiters stay literal, one nesting budget over quotes, list
  levels, links, and tags — past it a `>`, list marker, `[`, or `<tag>` renders
  literal, a strict untrusted-content bound that keeps the recursive renderers
  off the stack's limit; both parsers agree on it except after enough _unclosed_
  tags or `[` to reach it — see `MAX_NESTING_DEPTH`)
- an incremental streaming parser (`MdzStreamParser`) producing opcodes, for
  rendering partial/streaming input
- a synchronous parser (`mdz_parse`) producing an `MdzNode` tree
- Svelte 5 components that render either form
- a Svelte preprocessor that precompiles static content

### What mdz does NOT include

- CommonMark/GFM compatibility (it is a dialect, not a superset)
- syntax highlighting (inject a highlighter — see the rendering seam)
- a CSS framework or themed components (use fuz_css / fuz_ui)
- sanitization of arbitrary HTML (only registered components/elements render,
  and element attributes filter to a closed inert allowlist)

## Syntax

| Feature                | Syntax                                                                                                                                                                                                                                                                                                    |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inline code            | `` `code` ``                                                                                                                                                                                                                                                                                              |
| Bold / italic / strike | `**bold**`, `_italic_`, `~~strike~~` (single `*`/`~` is literal); one boundary rule for all three — an opener can't follow a word char or precede whitespace, a closer can't follow whitespace or precede a word char, and the first closer candidate decides, so there is no intraword emphasis (`foo**bar**baz` is literal) |
| Links                  | auto-detected URLs (after a non-word char), `./relative` / `../relative` (after whitespace or a `(` not preceded by an ASCII letter/digit or `]`), `[text](url)`                                                                                                                                          |
| Headings               | `# Heading` (column 0; gets a slugified `id` for fragment links)                                                                                                                                                                                                                                          |
| Lists                  | `- item` / `1. item` (column 0 starts; indent nests, blank lines contained, items hold paragraphs/lists/code blocks/blockquotes/tables on their own indented lines; marker-line remainder is inline-only)                                                                                                 |
| Blockquotes            | `> ` per line (no lazy continuation); nesting via `>>` or `> > `; bare `>` is the in-quote paragraph break; a blank line ends the quote; content is a mini-document                                                                                                                                       |
| Code blocks            | fenced with optional language hints; an unclosed fence consumes to EOF (or to the end of its enclosing blockquote)                                                                                                                                                                                        |
| Horizontal rule        | `---` on its own line                                                                                                                                                                                                                                                                                     |
| Tables                 | `\| a \| b \|` rows + a `\| --- \| :-: \|` delimiter row (colons set per-column alignment); leading **and** trailing `\|` required; inline-only cells (`` `code` `` protects pipes, `\|` is a literal pipe); a header/delimiter column-count mismatch stays a paragraph; body rows pad/truncate at render |
| Components / elements  | `<Alert status="error">…</Alert>` / `<aside class="box">…</aside>` (must be registered); attributes are quoted strings (`"` or `'`) or bare booleans (`<input disabled />`); **elements** filter to a closed inert allowlist (`class`, `title`, `lang`, `dir`, `role`, `aria-label`/`-hidden`/`-describedby`/`-labelledby`), **components** receive only the attributes named in their registered `props` (a bare entry gets none, `props: 'all'` passes everything); malformed forms (unquoted, spaced `=`, `={…}`, duplicate name, newline in the open tag) stay literal text |
| Paragraphs / breaks    | blank line between paragraphs; single newlines are soft breaks; `<br />` (registered) for hard breaks                                                                                                                                                                                                     |

Whitespace follows standard markdown semantics: the parser preserves
whitespace in text nodes (literal `\n`, no `<br>` nodes), but the default
rendering applies no `white-space` style, so single newlines collapse to
spaces. The `whitespace` prop on `Mdz` / `MdzStream` / `MdzPrecompiled`
opts into `pre-line` (every newline is a line break, for chat-style input)
or `pre-wrap` (spaces and tabs preserved too).

## Architecture

The two parsers are two input regimes over one grammar: the sync pipeline
owns random-access input (static content, the preprocessor — anything you
have as a complete string), the streaming pipeline owns append-only input
(content arriving in chunks). Parity tests bind them; the sync parser is
the normative reference. The streaming invariant, stated precisely: no
implicit retroactivity — corrections to already-emitted output are bounded,
local, and reified as opcodes (`revert`, `wrap`, `trim_text`); re-parsing
is the banned implicit form.

Blockquotes are **nested parsers** in both pipelines — a quote's content is
a mini-document behind the per-line prefix, so the sync lexer sub-lexes the
stripped content (token positions remapped to source offsets) and the
streaming parser feeds an inner parser state per quote (shared id counter,
opcodes forwarded with positions remapped, line-bounded prefix holds).
Everything inside a quote — lists, fences, headings, deeper quotes —
follows from the recursion rather than from per-construct quote handling.

Tables follow GFM's pipe-table shape, tightened to the streaming grain.
Recognition is a bounded one-line lookahead: a column-0 `| … |` row holds until
its next line resolves as a delimiter row (`| --- | :-: |`) with a matching
column count — if it does, the table commits; if not, the held line flushes as
a paragraph (the false-negative-over-false-positive default). Required outer
pipes make a row self-identifying at column 0; cell splitting protects
inline-code spans and treats `\|` as a literal pipe (the only escape mdz
recognizes, scoped to cells). Body rows then stream one per line. Because a row
is always fully buffered before it emits, the streaming parser parses each
cell's inline content with the sync reference and replays it as opcodes, so the
two pipelines agree by construction. Tables open at the top level, inside
blockquotes (free via the recursive quote parser), and as list-item block
children — a deeper pipe row whose delimiter is likewise indented, recognized on
the fence/quote-in-item dispatch and ended by a dedent. They never start on a
marker line (`- | a |` is inline text, like `- ```ts`).

### Parsing pipeline

- `mdz.ts` — the public `mdz_parse(content)` entry; `MdzNode` types
- `mdz_lexer.ts` → `mdz_token_parser.ts` — the synchronous lexer + parser
- `mdz_helpers.ts` — shared helpers (heading-id slugify, relative-path
  resolution, safe-reference checks)

### Streaming pipeline

- `mdz_stream_parser.ts` (+ the `mdz_stream_parser_*` modules) — an
  incremental parser that emits opcodes as input arrives
- `mdz_opcodes.ts` — opcode type definitions
- `mdz_opcodes_to_nodes.ts` — bridges opcodes back to an `MdzNode` tree
- `mdz_stream_state.svelte.ts` — reactive Svelte 5 state (`MdzStreamState`)

### Rendering

- `Mdz.svelte` — render static content: `<Mdz content="**hi**" />`, or a
  pre-parsed tree via `<Mdz nodes={parsed} />` to skip `mdz_parse` at render
  (for a tree the consumer already holds — see § Pre-computation); pass
  exactly one of `content`/`nodes`
- `MdzStream.svelte` — render streaming content from an `MdzStreamState`
- source offsets — `<Mdz source_offsets>` puts each node's `start`/`end` on
  the elements rendered for it (`data-mdz-start`/`data-mdz-end`) and passes
  them to injected `code`/`codeblock` components as props, for mapping
  output back to source (scroll sync, click-to-source, matching anchors to
  link nodes). A prop on `Mdz` and `MdzNodeView`, not a context, so a nested
  `Mdz` doesn't inherit it; off, the output is unchanged. `MdzStream` has
  none (`MdzStreamState` doesn't track offsets), and the preprocessor leaves
  a usage that sets it to the runtime
- `MdzNodeView.svelte` / `MdzStreamNodeView.svelte` — recursive node
  renderers; the recursion is **snippet-based** (a `render_node` snippet
  calling itself), so a tree costs one component instance and one set of
  context reads at its root rather than per node — contexts are therefore
  resolved once per tree, not per subtree
- `MdzRoot.svelte` — context provider for `base`, `components`, `elements`,
  `code`, and `codeblock`
- `MdzPrecompiled.svelte` — wrapper for preprocessor output
- `mdz_contexts.ts` — the rendering contexts and their registry types

### Build-time

- `mdz_to_svelte.ts` — converts an `MdzNode` array to a Svelte markup string,
  matching `MdzNodeView.svelte`'s runtime output per configuration
- `svelte_preprocess_mdz.ts` — compiles static `<Mdz content="…">` usages to
  pre-rendered `<MdzPrecompiled>` markup at build time
- `tsdoc_mdz.ts` — bridges TSDoc `@see` text into mdz

## Rendering seam

mdz core renders inline code and code blocks as **plain elements** by default
(`<code>` and `<pre><code>`). Consumers inject richer renderers — there are two
matching surfaces:

**Runtime** — via contexts (set through `MdzRoot` props or directly):

- `mdz_components_context` — custom components usable in content (`<Alert>`),
  bare or as `{component, props}` naming the attributes passed as props
- `mdz_elements_context` — allowed HTML elements (`<aside>`)
- `mdz_base_context` — base path for resolving relative links
- `mdz_code_context` — component for inline `` `code` `` (receives `reference`,
  plus `MdzSourceOffsetProps` under `source_offsets`)
- `mdz_codeblock_context` — component for code blocks (receives `lang`,
  `content`, plus `MdzSourceOffsetProps` under `source_offsets`)

The `code`/`codeblock` prop contracts match fuz_ui's `DocsLink` (auto-links API
identifiers) and fuz_code's `Code` (syntax highlighting), so they drop in
directly. This repo's own docs site wires both — that's why fuz_ui/fuz_code are
dev dependencies.

**Build-time** — `svelte_preprocess_mdz` mirrors the runtime via the
`code_component_import` and `codeblock_component_import` options. When unset,
precompiled output is plain, identical to the runtime default; when set to the
same components used at runtime, precompiled and runtime output stay identical.

## Trust and render targets

mdz renders untrusted content, and the escaping story is deliberately
Svelte-shaped: the runtime views emit text through Svelte expressions
(auto-escaped) and the preprocessor emits Svelte markup escaped by fuz_util's
`escape_svelte_text` — there is **no raw-HTML output path and no `{@html}`
anywhere**. Unregistered components/elements never become live markup — the
runtime views render a visible inert placeholder (the escaped tag name and its
attributes as `<code>`, children still rendered as mdz content) and
`mdz_to_svelte` sets `has_unconfigured_tags` so the preprocessor skips
precompiling such trees. Element attributes filter to a closed, hand-vetted
allowlist of inert names (nothing URL-, script-, or DOM-clobbering-bearing), so
an element's attributes are inert whichever elements a consumer registers. The
element names aren't vetted: a registered `script` or `style` acts on the
content's text, so leave both out with untrusted content;
component attributes pass only the props named at registration (`{component,
props: [...]}`; a bare entry passes none, `props: 'all'` everything), and each
rendered component sits in its own `<svelte:boundary>` so one that throws on an
unexpected value degrades to the placeholder instead of breaking the tree (on the server this
needs `render`'s `transformError`). Link references pass the `mdz_is_safe_reference`
protocol gate before becoming an `href`. Any future raw-HTML emission (e.g. collapsing static subtrees to
pre-rendered HTML strings rendered via `{@html}`) would move XSS-escaping out
of Svelte and into mdz's own emitter — a trust-boundary change to design
deliberately, not an incremental optimization.

The three renderers (`MdzNodeView`, `MdzStreamNodeView`, `mdz_to_svelte`)
share one grammar and stay in sync by construction: rendering _decisions_
(link safety + resolve-vs-raw classification via `mdz_classify_link`, void
elements, element attribute filtering, heading ids, table header/body
normalization) live in `mdz_helpers.ts`, and the parity tests bind their
outputs. `mdz_to_svelte` emits **Svelte markup, not HTML** — `{`/`}` and the whitespace
the compiler would trim or collapse escape to Svelte expressions, and attribute
values are expressions — so its output
cannot be repurposed as raw HTML. A fourth render target (say an HTML-string
emitter) should be added by parameterizing the emission over a target
interface, not as another hand-synced switch.

### Pre-computation

Static content is already fully optimized: `svelte_preprocess_mdz` compiles
it to Svelte markup and the Svelte compiler turns the static parts into
template HTML, with registered components staying live; the preprocessor
falls back to runtime rendering (rather than degrading) when content isn't
representable. Dynamic content parses at render, and that's the intended
path — the parser is fast (microseconds for a typical doc-comment field)
while pre-parsed `MdzNode` JSON serializes several times larger than its
source string, so shipping pre-parsed trees or pre-rendered HTML tends to
cost more in payload and renderer-sync risk than the parse it saves. The
`nodes` prop on `Mdz` serves consumers that already hold a tree; it is not
an invitation to pre-parse. Measure before pre-computing.

## Documentation system

The docs site reuses fuz_ui's tome + auto-generated API docs system. Library
metadata arrives at runtime from the `svelte-docinfo` Vite plugin
(`virtual:svelte-docinfo`); `src/routes/library.ts` combines it with
`package.json`. CSS utility classes come from the `vite_plugin_fuz_css` Vite
plugin (`virtual:fuz.css`). No generated files are committed.

Internal-but-exported plumbing is excluded from the API docs with
per-declaration `@nodocs` tags: everything in the `mdz_stream_parser_*`
support modules, `context_helpers.ts`'s vendored `create_context`, and
`mdz_helpers.ts`'s char-code/grammar constants, character predicates, path
probes, and blockquote prefix machinery (the no-barrels convention forces
these exports). New plumbing exports should get `@nodocs` too; the
documented surface is the parse/stream/render/preprocess API plus the
`mdz_*` helper cluster.

## Testing

Tests live in `src/test/` (not co-located). The runtime renderers are covered
by SSR tests (`mdz_render.test.ts` — `svelte/server`'s `render`, no DOM
environment); `mdz_to_svelte.render_parity.test.ts` binds `mdz_to_svelte`'s
generated markup to the runtime renderer's SSR output across the whole fixture
corpus (normalized), and `mdz_render.stream_parity.test.ts` binds `MdzStream`'s
SSR to `Mdz`'s — so the build-time, sync, and streaming render paths can't
drift silently. Both skip tag-bearing input, so tags have their own pair:
`mdz_render.tag_parity.test.ts` binds `MdzStream` to `Mdz` with registries set
(attribute and prop filtering, the component boundary, placeholders), and
`mdz_to_svelte.attribute_parity.test.ts` compiles `mdz_to_svelte`'s output with
Svelte and diffs its SSR against the runtime's, so attribute semantics are
Svelte's own on both sides. Complexity invariants are guarded two ways:
`mdz_scaling.test.ts` runs nested-construct and streaming-hold inputs at large
`n` under generous timeouts (a regression overflows or times out), and
`mdz_scaling_ratio.test.ts` asserts machine-independent work ratios via the
`mdz_debug_work` counter (2× input → ~2× work is linear, ~4× quadratic — a
ratio, so thermal drift cancels); `mdz_nesting_cap.test.ts` locks the
`MAX_NESTING_DEPTH` boundary and the sync/stream differential battery.
Fixture-based tests drive both the parser and the preprocessor:

| Category                          | Input          | Tests                       |
| --------------------------------- | -------------- | --------------------------- |
| `fixtures/mdz/`                   | `input.mdz`    | the parser (`mdz_parse`)    |
| `fixtures/svelte_preprocess_mdz/` | `input.svelte` | the preprocessor transforms |

**Never manually edit `expected.json`** — change the input and regenerate:

```bash
gro task --allow-write=src/test/fixtures/mdz src/test/fixtures/mdz/update.task.ts  # parser fixtures
gro task src/test/fixtures/svelte_preprocess_mdz/update.task.ts  # preprocessor fixtures
```

The preprocessor fixtures are generated with `DEFAULT_TEST_OPTIONS` (in
`src/test/fixtures/svelte_preprocess_mdz/svelte_preprocess_mdz_test_helpers.ts`),
which models a fully configured consumer; `src/test/mdz_to_svelte.test.ts`
covers the unconfigured plain defaults.

## Project standards

- TypeScript strict mode
- Svelte 5 with runes API
- tsv (`gro format`) with tabs, 100 char width
- Tests in `src/test/` (not co-located)
- snake_case for functions/variables, PascalCase for types/components
- real source extensions in imports (`.ts`, `.svelte`); `src/lib` imports relatively, everything else via `#lib/*` / `#routes/*`

## Related projects

- [`fuz_ui`](../fuz_ui/CLAUDE.md) — Svelte UI library; injects `DocsLink` into
  mdz for API-doc links and renders mdz throughout its docs
- [`fuz_code`](../fuz_code/CLAUDE.md) — syntax highlighting; injected for code
  blocks
- [`fuz_util`](../fuz_util/CLAUDE.md) — utility functions (peer dependency)
- [`fuz_css`](../fuz_css/CLAUDE.md) — semantic-first CSS framework (dev dependency for the docs)
