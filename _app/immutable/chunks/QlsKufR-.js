import{Et as e,H as t,I as n,M as r,O as i,R as a,T as o,Tt as s,U as c,V as l,_t as ee,at as u,bt as d,ct as f,d as te,dt as p,f as ne,lt as m,mt as h,o as re,ot as g,p as _,pt as v,q as y,st as ie,tt as ae,u as oe,xt as b}from"./BAY6cSlF.js";import{t as se}from"./hlySqjxI.js";import{i as x,t as S}from"./DoUSgsP1.js";import{n as C}from"./Cqhf9y-t.js";import{i as w,n as T,t as E}from"./BtVcszD2.js";import{t as D}from"./C4pJFiSo.js";import{t as ce}from"./CxlvE147.js";import{t as O}from"./Da3h79Ti.js";import{t as k}from"./B_ot6Alm.js";import{n as A,r as le,t as j}from"./BLyXV8HG.js";import{t as M}from"./D_lguabS.js";var N=`mdz ships three ways to turn \`.mdz\` text into a rendered tree. Pick based on whether content is static, available all-at-once, or streaming.

### Path 1: \`Mdz\` component (default)

For inline use in a Svelte template, with content known up front:

\`\`\`svelte
<Mdz content="**bold** text" />
\`\`\`

Internally calls \`mdz_parse\` and renders via \`MdzNodeView\`. Best for: documentation pages, alerts, tooltips — anything where you have the full string before render. With [svelte_preprocess_mdz](/docs/svelte_preprocess_mdz) this also compiles away at build time for static strings. To skip the parse, pass a pre-parsed tree instead of a string — \`<Mdz nodes={tree} />\` — for content parsed ahead of render (e.g. a docs site pre-parsing its markdown at build time).

### Path 2: \`mdz_parse\` + \`MdzNodeView\` (one-shot, manual)

For control over wrapper markup, custom whitespace handling, or non-default CSS:

\`\`\`ts
import {mdz_parse} from '@fuzdev/mdz/mdz.js';
import MdzNodeView from '@fuzdev/mdz/MdzNodeView.svelte';

const nodes = mdz_parse(content);
\`\`\`

\`\`\`svelte
<div class="custom white-space:pre">
	{#each nodes as node}
		<MdzNodeView {node} />
	{/each}
</div>
\`\`\`

Same input, same tree as path 1, but you own the surrounding container. \`mdz_parse\` is the canonical reference parser — fixture tests pin its output as the source of truth.

### Path 3: \`MdzStreamParser\` + \`MdzStreamState\` + \`MdzStream\`

For content that arrives in chunks:

\`\`\`ts
import {MdzStreamParser} from '@fuzdev/mdz/mdz_stream_parser.js';
import {MdzStreamState} from '@fuzdev/mdz/mdz_stream_state.svelte.js';

const parser = new MdzStreamParser();
const stream = new MdzStreamState();

// feed chunks as they arrive
parser.feed(chunk);
stream.apply_batch(parser.take_opcodes());

// when done
parser.finish();
stream.apply_batch(parser.take_opcodes());
\`\`\`

\`\`\`svelte
<MdzStream {stream} />
\`\`\`

\`MdzStreamParser\` emits opcodes — small, serializable rendering instructions — as bytes arrive. \`MdzStreamState\` applies them to a reactive Svelte 5 tree. \`MdzStream\` walks that tree and produces DOM. Each layer is replaceable; opcodes are target-agnostic.
`,P=`The split is by input regime. The sync parser (paths 1–2) owns random-access input — content you already have as a complete string. The streaming parser (path 3) owns append-only input — content that arrives over time. They implement one grammar; parity tests bind them, with the sync parser as the normative reference.

Use **path 1** when the content is fixed at write time or arrives from a synchronous source. The svelte_preprocess_mdz preprocessor can collapse the call to a static render.

Use **path 2** when you need custom wrapping markup but still parse all-at-once.

Use **path 3** when chunks arrive over time. The output tree is identical to path 1/2 for the same final input, outside the documented divergences (see below).
`,ue="A streaming parser can't backtrack — it must emit something coherent for every byte it consumes. mdz handles this with **optimistic** opens and explicit reverts.\n\nWhen the parser sees `**` it doesn't know yet whether it'll form bold or end up as literal `**`. It emits `open Bold` immediately. If a closing `**` arrives, it emits `close Bold` and the speculation succeeded. If a paragraph break or EOF interrupts first, it emits `revert Bold` — the consumer drops the wrapper, re-parents the children to the grandparent, and prepends the literal `**` delimiter as text.\n\nThe opcode types are:\n\n- `open` — open a container (Paragraph, Bold, Italic, Link, Heading, List, ListItem, Codeblock, etc.)\n- `close` — close the previously opened container, with deferred metadata resolved at close time (heading id, link reference). May carry `discard: true` for whitespace-only paragraphs the consumer should drop.\n- `text` — create a leaf Text or Code node\n- `append_text` — extend the last text node (avoids one node per character during plain runs)\n- `trim_text` — drop trailing characters from a text node (used for trailing-newline trim at block close)\n- `void` — create a self-contained leaf (Hr)\n- `revert` — undo an optimistic inline open (block structure is never speculative)\n- `wrap` — retroactively wrap an existing text node in a Link (auto-links only — may also split trailing punctuation; see below)\n\nThe full type definition is in `mdz_opcodes.ts`.\n",de="Auto-detected URLs (`https://...`, `./relative`) are the one case where neither optimistic-open nor hold-until-terminator gives a good streaming feel.\n\nIf the parser opens a Link optimistically on every leading `h`, every word starting with h flashes blue before reverting. If it instead holds all bytes until a terminator, a 40-character URL creates a 40-character pause in the rendered output — readers see a stutter.\n\nThe `wrap` opcode resolves both problems. The URL streams as ordinary visible text. When the terminator finally arrives, `wrap` retroactively re-parents that text node inside a Link. The text content never changes — only its parent changes. Readers see prose flowing naturally, then a single moment where the URL upgrades from prose to clickable link. No flash, no pause.\n\n`wrap` also handles trailing punctuation trim. For `https://fuz.dev.`, the `.` is not part of the URL. `wrap` carries `trim_end` and `trim_id` fields that split the text node — the URL portion goes inside the Link, the trailing punctuation becomes a sibling Text node after it.\n",fe="The opcode sequence is **not** deterministic across different chunk sizes. The same input fed as one chunk versus many produces different intermediate `text`/`append_text` splits and different optimistic/revert sequences along the way.\n\nThe final rendered tree matches the one-shot parse except for the kinds of input listed below. Of those, only the ones with inline code can also vary with the chunking. Bold, italic, and strikethrough open optimistically when no closer is visible yet, and four mechanisms keep the chunked result close to the one-shot parse:\n\n- **Greedy rejection carries over.** One-shot parsing rejects a bold, italic, or strikethrough opener whose first closer candidate fails its boundary check. When that candidate only arrives in a later chunk, the streaming parser reverts the already-open container (`revert_failed_close`) — so `the _user_id field` never stays italic and `**404**s` never stays bold, no matter how it's chunked.\n- **A one-character hold at the delimiter.** A `*` or `~` that is the last buffered character waits for the next character to learn whether it doubles into a delimiter; an opener waits for the character after it, and a potential closer at the buffer end waits too, because each one's boundary depends on what follows.\n- **Failed closers can re-open.** After a failed-closer revert, the same delimiter is re-tried as a fresh opener, matching where the one-shot parse continues.\n- **EOF gating.** At `finish()` the buffer is complete, so open decisions stop speculating: bold, italic, and strikethrough open only when their confirmed closer is already in the final buffer, and an inline-code candidate without one degrades to literal text. Content held back during streaming (e.g. behind an undecided backtick) still parses like the one-shot parse when the stream ends, apart from links and tags.\n\nThese kinds of divergence are known, and the list may not be whole:\n\n- **Span-bounded code spans.** An inline-code candidate held across chunks can decide text-vs-code bounded by a wrongly-optimistic bold, italic, or strikethrough — one that opened before its failed closer was visible, where the one-shot parse greedy-rejects it and scans unbounded. This needs a code span holding that failing delimiter, chunked so the span opens before the code span's closing backtick arrives.\n- **Unclosed optimistic code spans.** An inline-code candidate that opened optimistically and never closes consumes its tail as raw code text, so formatting inside it never forms once a newline or EOF flattens it back to text — the parser never re-parses.\n- **EOF-flat links and tags.** `finish()` doesn't open a tag or a `[text](url)` link, or complete one that is open, so one held into EOF parses flat. A last line that starts with a pipe is held as a possible table header, so `| [x](/u) |` ends as text. Auto-links still form.\n- **Block interrupts across optimistic inlines.** A column-0 block line (heading, HR, fence, list marker, quote prefix, table) interrupts the paragraph even when an optimistic inline spans it — the one-shot parse, knowing the closer exists, swallows the line as inline text instead; streaming can't know, and interrupting matches the one-shot parse whenever no closer ever arrives.\n- **Overlapping spans.** When emphasis, a link, and a tag overlap without nesting, the parsers can keep different ones, as in `**[a** b](/u)`.\n- **Link text past its block.** In `# [a\\nb](/u)` the newline ends the heading and the link fails, while the one-shot parse makes the link.\n- **Nested kinds.** `[[1]](/u)` is a link when streamed and literal in the one-shot parse. In `<b>_x <b>y</b> z_</b>` the emphasis forms only when streamed.\n- **The nesting cap.** Unclosed tags and `[` count toward the budget of 32 levels when streamed, so once they use it up, a later link or tag in the paragraph stays text only when streamed.\n- **Blank inline code.** A paragraph of only blank inline code is dropped when it arrives whole.\n\nChunked-equals-one-shot is asserted across chunk sizes in `src/test/mdz_parser_parity.test.ts`, including failed-closer and delimiter-run inputs.\n",F=`Once emitted, opcodes are never mutated or removed. This means:

- A consumer can persist the opcode stream and replay it later.
- A network protocol can carry opcodes from parser to renderer.
- The renderer never re-parses.

The \`revert\` and \`trim_text\` opcodes look retroactive but aren't — they're new opcodes the consumer interprets as "drop these nodes" or "shorten this string". The stream itself only grows.

Stated precisely, the invariant is **no implicit retroactivity**. Corrections to already-emitted output are allowed — but they must be bounded, local, and expressed in the stream itself (\`revert\`, \`wrap\`, \`trim_text\`), so the set of things that can ever visually change is enumerable and testable. Re-parsing is the unbounded, implicit form of correction — "anything in this region may now differ, go figure out what" — which pushes diffing onto every consumer and excludes write-once targets. That is what mdz bans, and it's why the dialect is restricted: every construct must be decidable within a bounded hold or correctable with a local opcode.

This is the core of [pngwn's opcode insight](https://bsky.app/profile/pngwn.at/post/3mi527zntb22n): because no opcode is ever mutated or removed, the stream itself is the incremental interface — no tree to produce, no diffing to minimize work, and any target (a Svelte tree, HTML, native views) can consume it.
`,I="mdz ships two opcode consumers:\n\n- `mdz_opcodes_to_nodes(opcodes)` — replays an opcode array into an `MdzNode[]` tree, the one `mdz_parse` produces outside the documented divergences. Used by tests to assert parity. Useful when you want the static tree shape but already have opcodes (e.g. cached from an earlier stream).\n\n- `MdzStreamState` — applies opcodes to a reactive Svelte 5 tree of `MdzStreamNode` instances. Each node's `content`, `children`, and the fields that a later opcode sets are `$state`, so Svelte updates only what changed. `MdzStream` renders the tree.\n\nThe two consumers' outputs are structurally equivalent (parity tests assert this). `MdzStreamState` is built for fine-grained reactivity and keeps per-id node identity for granular updates, so it skips a couple of tidies (adjacent-Text merging, single-tag paragraph unwrap) that `mdz_opcodes_to_nodes` applies at tree-build time.\n",L="- **Divergences from the one-shot parse**, as documented above. Most need unusual input, but some are ordinary: `[[1]](/u)` becomes a link, and a last line like `| [x](/u) |` stays text.\n- **Opcode stream order varies with chunking**, and the final tree does too for some inline code, as documented above.\n- **No partial-revert** — once a container closes, it's committed. Mid-render edits aren't supported.\n- **Single-pass** — backtracking would defeat the streaming guarantee. Ambiguous syntax (e.g. unclosed `[`) renders as visible text via revert rather than re-parsing.\n- **A table's header holds one line** — a pipe row (`| a | b |`) renders only once its delimiter row (`| - | - |`) arrives, the bounded lookahead that tells a table from a paragraph of literal pipes; body rows then stream one per line. This is intentional, not a stall: there's no useful partial render of a header before it's known to be a table.\n",pe="- `MdzStreamParser` — the parser class\n- `MdzStreamState` — reactive consumer\n- `mdz_opcodes_to_nodes` — tree consumer\n- `MdzOpcode` — opcode type union\n- [grammar](/docs/usage/grammar) — formal grammar for the dialect\n",me=a(`<p class="color_d_60">(press <button type="button" class="inline palette_d sized_sm">stream</button> to begin)</p>`),he=a(`<p>Each character fed to <!> <code>open</code>, <code>text</code>, <code>close</code> sequences form, and <code>revert</code> when an
					optimistic assumption (e.g. unclosed <code>~~</code>) is abandoned.</p> <!>`,1),ge=a(`<!> <p>Click the stream button below — each character is fed one at a time to show how constructs
				build incrementally:</p> <!> <div class="row_wrap gap_md mb_md"><button type="button"> </button> <button type="button">reset</button> <button type="button" aria-label="back one character">◀</button> <button type="button" aria-label="forward one character">▶</button> <label class="row gap_xs"><input type="range" min="10" max="200" step="10"/> </label></div> <label class="row gap_md mb_md"><small>scrub<br/> </small> <input type="range" min="0" step="1" aria-label="scrub stream position"/></label> <div class="panel shade_05 mb_lg p_md"><!></div> <!> <!> <!>`,1),R=a(`<!> <!>`,1),_e=a(`Why <code>wrap</code> exists`,1),ve=a(`<section><p>Use the <code>Mdz</code> component (see <!>) when you have complete
				content upfront. For content that arrives incrementally (e.g. from an LLM), use <!> with <!> and <!>. The parser emits opcodes as rendering instructions
				— never re-parsing — and the state applies them as fine-grained Svelte mutations. The
				streaming design is derived from <a href="https://github.com/pngwn">@pngwn</a>'s ideas in
				this <a href="https://bsky.app/profile/pngwn.at/post/3mi527zntb22n">Bluesky thread</a> (<a href="https://pngwn.at/">pngwn.at</a>), which originated the approach mdz implements:
				restrict the dialect so streaming is tractable, render optimistically and correct when
				wrong, minimize work by never re-parsing, and emit serializable target-agnostic opcodes
				instead of a tree.</p></section> <!> <!> <!> <!> <!> <!> <!> <!> <!> <!>`,1);function z(t,a){b(a,!0);let z=C(`streaming`),B=v(`Streaming renders **bold text** as bold **immediately**, same with _italic_ and ~~strikethrough~~.

#### A heading

A paragraph with a link: https://fuz.dev, which linkifies once fully onscreen (lazily, not optimistically).

- list items confirm as soon as their marker classifies
  - nested ones included

> a blockquote's content is a mini-document
> spanning prefixed lines, with paragraph breaks on bare \`>\` lines
>
> - and the full grammar inside

\`\`\`ts
const y = 1336;
\`\`\`

---

(stream done)`),V=v(m(new A)),H=v(m(new j)),U=v(0),W=v(!1),G=v(!1),K=v(100),q=v(m([])),J,Y=()=>{let e=y(V).take_opcodes();e.length!==0&&(y(H).apply_batch(e),p(q,[...y(q),...e.map(e=>JSON.stringify(e))].slice(-20),!0))},ye=()=>{y(U)>=y(B).length?(y(V).finish(),Y(),p(W,!1),p(G,!0),J!==void 0&&(clearInterval(J),J=void 0)):(y(V).feed(y(B)[y(U)]),Y(),h(U))},X=()=>{y(G)&&Q(),p(W,!0),J=setInterval(ye,y(K))},Z=()=>{p(W,!1),J!==void 0&&(clearInterval(J),J=void 0)},Q=()=>{Z(),p(V,new A,!0),p(H,new j,!0),p(U,0),p(G,!1),p(q,[],!0)},$=e=>{for(Z(),e<y(U)&&(p(V,new A,!0),p(H,new j,!0),p(U,0),p(G,!1),p(q,[],!0));y(U)<e&&y(U)<y(B).length;)y(V).feed(y(B)[y(U)]),h(U);Y(),y(U)>=y(B).length&&!y(G)&&(y(V).finish(),Y(),p(G,!0))};i(()=>()=>{J!==void 0&&clearInterval(J)}),M(t,{get code(){return O},get codeblock(){return S},children:(t,i)=>{w(t,{get tome(){return z},children:(t,i)=>{var a=ve(),d=g(a),m=u(d),h=f(u(m),3);D(h,{slug:`usage`});var v=f(h,2);x(v,{name:`MdzStreamParser`});var b=f(v,2);x(b,{name:`MdzStreamState`});var C=f(b,2);x(C,{name:`MdzStream`}),s(7),e(m),e(d);var w=f(d,2);T(w,{children:(t,i)=>{var a=ge(),d=g(a);E(d,{text:`Demo`});var m=f(d,4);se(m,{lang:`md`,style:`height: 300px`,oninput:Q,"aria-label":`streaming mdz source`,get value(){return y(B)},set value(e){p(B,e,!0)}});var h=f(m,2),v=u(h);_(v,``,{},{width:`85px`});var b=ie(v,!0),C=f(v,2),w=f(C,2),T=f(w,2),D=f(T,2),O=u(D);oe(O);var k=f(O);e(D),e(h);var A=f(h,2),j=u(A);_(j,``,{},{width:`50px`,"text-align":`right`});var M=f(u(j),2);e(j);var N=f(j,2);oe(N),_(N,``,{},{flex:`1`}),e(A);var P=f(A,2);_(P,``,{},{"min-height":`300px`});var ue=u(P),de=t=>{var r=me(),i=f(u(r));s(),e(r),c(`click`,i,()=>y(W)?Z():X()),n(t,r)},fe=e=>{le(e,{get stream(){return y(H)}})};o(ue,e=>{y(U)===0?e(de):e(fe,-1)}),e(P);var F=f(P,2);ce(F,{summary:e=>{s();var t=l();ae(()=>r(t,`opcodes
					(${(y(q).length===20?`last 20`:y(q).length)??``})`)),n(e,t)},children:(t,r)=>{var i=he(),a=g(i),o=f(u(a));x(o,{name:`MdzStreamParser`});var c=f(o);c.nodeValue=` can emit zero or more
					opcodes. This shows the most recent 20: watch `,s(10),e(a);var l=f(a,2);{let e=ee(()=>y(q).length===0?`(no opcodes yet)`:[...y(q)].reverse().join(`
`));S(l,{lang:`json`,get content(){return y(e)}})}n(t,i)},$$slots:{summary:!0,default:!0}});var I=f(F,2);S(I,{lang:`ts`,dangerous_raw_html:`<span class="token_special_keyword">import</span> <span class="token_punctuation">{</span><span class="token_capitalized_identifier token_class_name">MdzStreamParser</span><span class="token_punctuation">}</span> <span class="token_special_keyword">from</span> <span class="token_string">'@fuzdev/mdz/mdz_stream_parser.js'</span><span class="token_punctuation">;</span>
<span class="token_special_keyword">import</span> <span class="token_punctuation">{</span><span class="token_capitalized_identifier token_class_name">MdzStreamState</span><span class="token_punctuation">}</span> <span class="token_special_keyword">from</span> <span class="token_string">'@fuzdev/mdz/mdz_stream_state.svelte.js'</span><span class="token_punctuation">;</span>

<span class="token_keyword">const</span> parser <span class="token_operator">=</span> <span class="token_keyword">new</span> <span class="token_class_name">MdzStreamParser</span><span class="token_punctuation">();</span>
<span class="token_keyword">const</span> stream <span class="token_operator">=</span> <span class="token_keyword">new</span> <span class="token_class_name">MdzStreamState</span><span class="token_punctuation">();</span>

<span class="token_comment">// feed chunks as they arrive</span>
parser<span class="token_punctuation">.</span><span class="token_function">feed</span><span class="token_punctuation">(</span>chunk<span class="token_punctuation">);</span>
stream<span class="token_punctuation">.</span><span class="token_function">apply_batch</span><span class="token_punctuation">(</span>parser<span class="token_punctuation">.</span><span class="token_function">take_opcodes</span><span class="token_punctuation">());</span>

<span class="token_comment">// when done</span>
parser<span class="token_punctuation">.</span><span class="token_function">finish</span><span class="token_punctuation">();</span>
stream<span class="token_punctuation">.</span><span class="token_function">apply_batch</span><span class="token_punctuation">(</span>parser<span class="token_punctuation">.</span><span class="token_function">take_opcodes</span><span class="token_punctuation">());</span>`});var L=f(I,2);S(L,{dangerous_raw_html:`<span class="token_tag"><span class="token_tag"><span class="token_punctuation token_tag_punctuation">&lt;</span>MdzStream</span> <span class="token_svelte_expression"><span class="token_punctuation">{</span><span class="token_lang_ts">stream</span><span class="token_punctuation">}</span></span> <span class="token_punctuation token_tag_punctuation">/></span></span>`}),ae(()=>{r(b,y(W)?`pause`:y(G)?`restart`:`stream`),C.disabled=y(U)===0,w.disabled=y(U)===0,T.disabled=y(G),r(k,` ${y(K)??``}ms`),r(M,` ${y(U)??``}/${y(B).length??``}`),te(N,`max`,y(B).length),ne(N,y(U))}),c(`click`,v,()=>y(W)?Z():X()),c(`click`,C,Q),c(`click`,w,()=>$(y(U)-1)),c(`click`,T,()=>$(y(U)+1)),c(`input`,O,()=>{y(W)&&(Z(),X())}),re(O,()=>y(K),e=>p(K,e)),c(`input`,N,e=>$(+e.currentTarget.value)),n(t,a)},$$slots:{default:!0}});var O=f(w,2);T(O,{children:(e,t)=>{var r=R(),i=g(r);E(i,{text:`Three rendering paths`});var a=f(i,2);k(a,{get content(){return N}}),n(e,r)},$$slots:{default:!0}});var A=f(O,2);T(A,{children:(e,t)=>{var r=R(),i=g(r);E(i,{text:`Picking a path`});var a=f(i,2);k(a,{get content(){return P}}),n(e,r)},$$slots:{default:!0}});var j=f(A,2);T(j,{children:(e,t)=>{var r=R(),i=g(r);E(i,{text:`Opcode design`});var a=f(i,2);k(a,{get content(){return ue}}),n(e,r)},$$slots:{default:!0}});var M=f(j,2);T(M,{children:(e,t)=>{var r=R(),i=g(r);E(i,{text:`Why wrap exists`,children:(e,t)=>{s();var r=_e();s(2),n(e,r)},$$slots:{default:!0}});var a=f(i,2);k(a,{get content(){return de}}),n(e,r)},$$slots:{default:!0}});var z=f(M,2);T(z,{children:(e,t)=>{var r=R(),i=g(r);E(i,{text:`Determinism and chunk boundaries`});var a=f(i,2);k(a,{get content(){return fe}}),n(e,r)},$$slots:{default:!0}});var V=f(z,2);T(V,{children:(e,t)=>{var r=R(),i=g(r);E(i,{text:`Append-only invariant`});var a=f(i,2);k(a,{get content(){return F}}),n(e,r)},$$slots:{default:!0}});var J=f(V,2);T(J,{children:(e,t)=>{var r=R(),i=g(r);E(i,{text:`Consumers`});var a=f(i,2);k(a,{get content(){return I}}),n(e,r)},$$slots:{default:!0}});var Y=f(J,2);T(Y,{children:(e,t)=>{var r=R(),i=g(r);E(i,{text:`Limitations`});var a=f(i,2);k(a,{get content(){return L}}),n(e,r)},$$slots:{default:!0}});var ye=f(Y,2);T(ye,{children:(e,t)=>{var r=R(),i=g(r);E(i,{text:`See also`});var a=f(i,2);k(a,{get content(){return pe}}),n(e,r)},$$slots:{default:!0}}),n(t,a)},$$slots:{default:!0}})},$$slots:{default:!0}}),d()}t([`click`,`input`]);export{z as t};