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

It's published and pre-stable: breaking changes are expected.

Conventions and standing rules: the [fuz-stack skill](https://docs.fuz.dev/skills/fuz-stack).

```bash
gro check # typecheck, test, format check
```

It runs no ESLint, no build, and no benchmarks. CI adds the first two, as
`gro check --build --lint` does locally. Only the build fails on a dead link in the docs
site.

Where to look:

- **What the syntax is**: `src/routes/docs/usage/grammar/mdz_grammar.mdz` is the
  normative reference. The table in the `+page.svelte` beside it lists the differences
  from CommonMark and GFM, so check there before calling literal text a parser bug.
- **Changing the syntax**: change both parsers, `mdz_lexer.ts` with
  `mdz_token_parser.ts` and `mdz_stream_parser.ts` with its `mdz_stream_parser_*.ts`
  modules, then the grammar page and its table, and add a fixture. A new node type also
  goes through both opcode consumers and the three renderers, below. Read
  [Architecture](#architecture) first.
- **Where the two parsers may disagree**: the comment on the `MdzStreamParser` class
  lists the known kinds, `mdz_streaming_determinism.mdz` lists them for users, and
  `mdz_parser_parity.test.ts` treats any other as a bug. Every fixture must parse the
  same in both, so an input where they differ goes in that test, not in the fixtures.
- **Opcodes**: `mdz_opcodes.ts` for the types, and
  `src/routes/docs/streaming/mdz_streaming_opcodes.mdz` for how a wrong guess is undone.
  Two consumers apply them, `mdz_opcodes_to_nodes.ts` and `mdz_stream_state.svelte.ts`.
- **What a node renders as**: three renderers, `MdzNodeView.svelte`,
  `MdzStreamNodeView.svelte`, and `mdz_to_svelte.ts`. Read
  [Trust and render targets](#trust-and-render-targets) before changing one.
- **What the preprocessor compiles**, and where its output can differ from the runtime:
  the module comment of `svelte_preprocess_mdz.ts`.
- **TSDoc**: `tsdoc_mdz.ts` converts a `@see` tag's content to mdz, `{@link}` included.
- **Parser speed**: `mdz_scaling_ratio.test.ts` and `mdz_scaling.test.ts` guard the
  inputs they list against super-linear work, in the gate. `npm run benchmark` times the
  parsers, and `npm run benchmark:render` times SSR through `Mdz` and `MdzStream`, and
  `MdzStreamState.apply_batch` in isolation, each against a gitignored local baseline.
  The comments in `benchmark_inputs.ts` say what the adversarial inputs guard.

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

mdz is a **markdown dialect and renderer**, with a deliberately small, unambiguous
grammar: no setext headings, no reference links, and intraword delimiters stay literal.

Quotes, list levels, links, and tags share one nesting budget. Past it a `>`, list
marker, `[`, or `<tag>` renders literal, a strict untrusted-content bound that keeps the
recursive renderers off the stack's limit. Both parsers agree on it except after enough
_unclosed_ tags or `[` to reach it — see `MAX_NESTING_DEPTH`.

### What mdz does NOT include

- CommonMark/GFM compatibility (it is a dialect, not a superset)
- syntax highlighting (inject a highlighter — see the rendering seam)
- a CSS framework or themed components (use fuz_css / fuz_ui)
- sanitization of arbitrary HTML (only registered components/elements render,
  and element attributes filter to a closed inert allowlist)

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
stripped content and the streaming parser feeds an inner parser state per quote.
Everything inside a quote — lists, fences, headings, deeper quotes —
follows from the recursion rather than from per-construct quote handling.

`MdzNodeView.svelte` and `MdzStreamNodeView.svelte` recurse through **snippets** (a
`render_node` snippet calling itself), so a tree costs one component instance and one set
of context reads at its root rather than per node. Contexts are therefore resolved once
per tree, not per subtree: an mdz context that a registered component sets doesn't reach
the content inside its tag.

## Rendering seam

mdz core renders inline code and code blocks as **plain elements** by default
(`<code>` and `<pre><code>`). Consumers inject richer renderers — there are two
matching surfaces:

**Runtime** — via the contexts in `mdz_contexts.ts`, set through `MdzRoot` props or
directly: the components and elements usable in content, the base path for relative
links, and the components for inline code and code blocks.

The `code`/`codeblock` prop contracts match fuz_ui's `DocsLink` (auto-links API
identifiers) and fuz_code's `Code` (syntax highlighting), so they drop in
directly.

**Build-time** — `svelte_preprocess_mdz` mirrors the runtime via the
`code_component_import` and `codeblock_component_import` options. When unset,
precompiled output is plain, identical to the runtime default; when set to the
same components used at runtime, precompiled and runtime output stay identical,
apart from the differences that the module comment of `svelte_preprocess_mdz.ts` lists.

An `MdzRoot` prop left `undefined` falls back to the enclosing context's value. The
fallback pattern is encapsulated in `mdz_set_context_with_fallback()` —
prefer it over calling `.set(() => value ?? ancestor?.())` by hand.

## Trust and render targets

mdz renders untrusted content, and the escaping story is deliberately Svelte-shaped: the
runtime views emit text through Svelte expressions (auto-escaped) and the preprocessor
emits Svelte markup, with text escaped by fuz_util's `escape_svelte_text` and the
content's strings in attribute values by its `escape_js_string` — there is **no raw-HTML
output path and no `{@html}` anywhere**. Unregistered components/elements never become
live markup — the runtime views render a visible inert placeholder (the escaped tag name
and its attributes as `<code>`, children still rendered as mdz content) and
`mdz_to_svelte` sets `has_unconfigured_tags` so the preprocessor skips precompiling such
trees. Element attributes filter to a closed, hand-vetted allowlist of inert names
(nothing URL-, script-, or DOM-clobbering-bearing), so an element's attributes are inert
whichever elements a consumer registers. The element names aren't vetted: a registered
`script` or `style` acts on the content's text, so leave both out with untrusted
content. Component attributes pass only the props named at registration: `{component,
props: [...]}` passes those listed, a bare entry none, and `props: 'all'` everything.
Each registered component that the runtime views render sits in its own
`<svelte:boundary>`, so one that throws on an unexpected value degrades to the
placeholder instead of breaking the tree. On the server this needs `render`'s
`transformError`. Precompiled markup has no boundary, and neither do the injected `code`
and `codeblock` components. Link references pass the `mdz_is_safe_reference` protocol
gate before becoming an `href`. Any future raw-HTML emission (e.g. collapsing static
subtrees to pre-rendered HTML strings rendered via `{@html}`) would move XSS-escaping
out of Svelte and into mdz's own emitter — a trust-boundary change to design
deliberately, not an incremental optimization.

The three renderers (`MdzNodeView`, `MdzStreamNodeView`, `mdz_to_svelte`) share one
grammar. Their rendering _decisions_ (link safety + resolve-vs-raw classification via
`mdz_classify_link`, void elements, element attribute filtering, heading ids) live in
`mdz_helpers.ts`, but each writes its own markup, so a change to one belongs in the
others. Source offsets are the exception: only `MdzNodeView` writes them, on the element
it renders for each node (see `source_offsets` in `Mdz.svelte`). The parity tests bind
their outputs. `mdz_to_svelte` emits **Svelte markup, not HTML**: `{`, `}`, the
content's strings in attribute values, and any whitespace that the compiler would trim
or collapse are written as Svelte expressions, so its output cannot be repurposed as raw
HTML. A fourth render target (say an HTML-string emitter) should be added by
parameterizing the emission over a target interface, not as another hand-synced switch.

## Pre-computation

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

The docs site reuses fuz_ui's tome + auto-generated API docs system.

The grammar and streaming docs are `.mdz` files imported with `?raw` and
rendered by the `Mdz` component. The streaming page is split into per-section
`mdz_streaming_*.mdz` files, one per `TomeSection` so each heading registers in the docs
nav.

Internal-but-exported plumbing is excluded from the API docs with
per-declaration `@nodocs` tags, such as everything in the `mdz_stream_parser_*`
support modules, `context_helpers.ts`'s vendored `create_context`, and
`mdz_helpers.ts`'s char-code/grammar constants, character predicates, path
probes, and blockquote prefix machinery (the no-barrels convention forces
these exports). New plumbing exports should get `@nodocs` too; the
documented surface is the parse/stream/render/preprocess API plus the
`mdz_*` helper cluster.

## Testing

The runtime renderers are covered by SSR tests (`mdz_render.test.ts` — `svelte/server`'s
`render`, no DOM environment); `mdz_to_svelte.render_parity.test.ts` binds
`mdz_to_svelte`'s generated markup to the runtime renderer's SSR output across the whole
fixture corpus (normalized), and `mdz_render.stream_parity.test.ts` binds `MdzStream`'s
SSR to `Mdz`'s — so the build-time, sync, and streaming render paths can't drift
silently. Both skip tag-bearing input, so tags have their own pair:
`mdz_render.tag_parity.test.ts` binds `MdzStream` to `Mdz` with registries set
(attribute and prop filtering, the component boundary, placeholders), and
`mdz_to_svelte.attribute_parity.test.ts` compiles `mdz_to_svelte`'s output with Svelte
and diffs its SSR against the runtime's, so attribute semantics are Svelte's own on both
sides.

**Never manually edit `expected.json`** — change the input or the code, regenerate, and
read the diff, since a regression is written there too:

```bash
gro task --allow-write=src/test/fixtures/mdz src/test/fixtures/mdz/update.task.ts  # parser fixtures
gro task src/test/fixtures/svelte_preprocess_mdz/update.task.ts  # preprocessor fixtures
```
