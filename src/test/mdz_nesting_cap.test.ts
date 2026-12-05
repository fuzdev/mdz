/**
 * Guards for the inline link/tag nesting-depth cap and the adversarial
 * backtracking cases it sits alongside (Bug 5's follow-up).
 *
 * Two concerns:
 *
 * 1. **Differential battery** — the sync lexer's link/tag failure paths still
 *    rewind and re-tokenize (the `#max_search_index` re-tokenization the memo
 *    kept), and its output on nested/mismatched `[`/`<` is load-bearing (it is
 *    the normative reference the streaming parser is checked against, and it
 *    diverges from the streaming parser on exactly these adversarial inputs).
 *    These summaries pin that output so a lexer refactor can't silently move it.
 *    None of these reach the depth cap.
 *
 * 2. **Nesting-depth cap** — beyond `MAX_INLINE_NESTING_DEPTH` open
 *    `Link`/`Element`/`Component` containers, a further `[`/`<tag>` renders
 *    literal in both parsers. This keeps the sync lexer linear and stack-safe
 *    on pathological nesting (see `mdz_scaling.test.ts`) and is mirrored in the
 *    streaming parser so the two agree on where deep nesting stops nesting.
 */

import { test, assert, describe } from 'vitest';

import { mdz_parse, type MdzNode } from '#lib/mdz.ts';
import { MAX_INLINE_NESTING_DEPTH } from '#lib/mdz_helpers.ts';
import { MdzStreamParser } from '#lib/mdz_stream_parser.ts';
import { mdz_opcodes_to_nodes } from '#lib/mdz_opcodes_to_nodes.ts';

/** Compact structural summary of a node tree — text/code inline, containers as `Type:tag(children)`. */
const summarize = (nodes: Array<MdzNode>): string =>
	nodes
		.map((n): string => {
			if (n.type === 'Text') return JSON.stringify(n.content);
			if (n.type === 'Code') return '`' + n.content + '`';
			if (n.type === 'Codeblock') return 'CB[' + JSON.stringify(n.content) + ']';
			const children = 'children' in n ? '(' + summarize(n.children) + ')' : '';
			const tag = 'name' in n ? n.name : 'reference' in n ? n.reference : undefined;
			return n.type + (tag !== undefined ? ':' + tag : '') + children;
		})
		.join(' ');

const stream_parse = (text: string): Array<MdzNode> => {
	const p = new MdzStreamParser();
	p.feed(text);
	p.finish();
	return mdz_opcodes_to_nodes(p.take_opcodes());
};

const stream_parse_chunked = (text: string, chunk: number): Array<MdzNode> => {
	const p = new MdzStreamParser();
	for (let i = 0; i < text.length; i += chunk) p.feed(text.slice(i, i + chunk));
	p.finish();
	return mdz_opcodes_to_nodes(p.take_opcodes());
};

/** Whether the tree contains a node of the given type at any depth. */
const contains_type = (nodes: Array<MdzNode>, type: string): boolean =>
	nodes.some((n) => n.type === type || ('children' in n && contains_type(n.children, type)));

/** Deepest `Element`/`Component`/`Link` nesting in a tree (0 for none). */
const max_container_depth = (nodes: Array<MdzNode>): number => {
	let max = 0;
	for (const n of nodes) {
		if (!('children' in n)) continue;
		const inner = max_container_depth(n.children);
		const here = n.type === 'Element' || n.type === 'Component' || n.type === 'Link' ? 1 : 0;
		max = Math.max(max, here + inner);
	}
	return max;
};

// The sync parser is the normative reference; these lock its output on the
// adversarial cases where its rewind-and-retokenize backtracking is
// observable. Regenerate the right-hand strings only with a deliberate,
// reviewed semantics change (never to make a refactor "pass").
const BATTERY: Array<[string, string]> = [
	// tags-with-delimiters — the `#max_search_index` re-tokenization: a failed
	// outer tag re-tokenizes its children under the restored wider bound
	['<a>_x<a>y</a>_z', 'Paragraph("<a>_x" Element:a("y") "_z")'],
	['<a>_x<a>y</a>_ z', 'Paragraph("<a>" Italic("x" Element:a("y")) " z")'],
	['<b>`a</b>x`', 'Paragraph(Element:b("`a") "x`")'],
	['<b>x<b>y</b></b>', 'Element:b("x" Element:b("y"))'],
	['<a>**bold<a>inner</a>more**</a>', 'Element:a("**bold" Element:a("inner") "more**")'],
	['<a>_x</a>_', 'Paragraph(Element:a("_x") "_")'],
	['<a>[x</a>](/u)', 'Paragraph("<a>" Link:/u("x</a>"))'],
	['<a><b>x</a></b>', 'Paragraph(Element:a("<b>x") "</b>")'],
	['**a<a>b** c</a>d', 'Paragraph(Bold("a<a>b") " c</a>d")'],
	// links with delimiters / nesting
	['[a `b ] c`](/u)', 'Paragraph(Link:/u("a " `b ] c`))'],
	['[a[b](/u)', 'Paragraph("[a" Link:/u("b"))'],
	['[<a>x</a>](/u)', 'Paragraph(Link:/u(Element:a("x")))'],
	['[[[nested]]](/u)', 'Paragraph("[[[nested]]](/u)")'],
	// mixed link/tag precedence (sync's depth-first, the accepted stream divergence)
	['<a>[b</a>](/u)', 'Paragraph("<a>" Link:/u("b</a>"))'],
	['[<a>b](/u)</a>', 'Paragraph("[" Element:a("b](/u)"))'],
	['`<a>`x</a>', 'Paragraph(`<a>` "x</a>")'],
	// attribute-bearing tags — attributes ride the open tag without perturbing
	// nesting/scoping; a `>` inside a quoted value is content, and a failed tag's
	// attributes survive in the literal-text fallback
	['<a x="1">x<a>y</a></a>', 'Element:a("x" Element:a("y"))'],
	['<a title="a>b">_x_</a>', 'Element:a(Italic("x"))'],
	['<a x="1">_x<a>y</a>_z', 'Paragraph("<a x=\\"1\\">_x" Element:a("y") "_z")'],
	// table cell delegates to the same sync lexer
	[
		'| <a>_x<a>y</a>_z | b |\n| --- | --- |\n| c | d |\n',
		'Table(TableRow(TableCell("<a>_x" Element:a("y") "_z") TableCell("b")) TableRow(TableCell("c") TableCell("d")))'
	]
];

describe('adversarial nesting output is stable (Bug 5 differential battery)', () => {
	for (const [input, expected] of BATTERY) {
		test(JSON.stringify(input), () => {
			assert.strictEqual(summarize(mdz_parse(input)), expected);
		});
	}
});

describe('inline nesting-depth cap', () => {
	const CAP = MAX_INLINE_NESTING_DEPTH;

	test('opens right up to the cap', () => {
		// exactly CAP balanced tags nest fully — the cap is not yet reached
		const input = '<a>'.repeat(CAP) + 'X' + '</a>'.repeat(CAP);
		assert.strictEqual(max_container_depth(mdz_parse(input)), CAP);
	});

	test('the container one past the cap renders literal', () => {
		// CAP+1 balanced tags: the deepest open would be at depth CAP, so it is
		// suppressed and its `<a>` becomes literal text — nesting stops at CAP
		const input = '<a>'.repeat(CAP + 1) + 'X' + '</a>'.repeat(CAP + 1);
		assert.strictEqual(max_container_depth(mdz_parse(input)), CAP);
	});

	test('deep unclosed [ stays literal, no throw', () => {
		// far past the cap and past the old recursion ceiling — must not overflow
		const nodes = mdz_parse('['.repeat(CAP * 5) + 'text');
		assert.isArray(nodes);
		assert.strictEqual(max_container_depth(nodes), 0); // all literal
	});

	test('sync and streaming agree at and beyond the cap (pure nesting)', () => {
		for (const n of [CAP - 1, CAP, CAP + 1, CAP + 2, CAP * 2]) {
			for (const input of [
				'['.repeat(n) + 'text',
				'<a>'.repeat(n) + 'X' + '</a>'.repeat(n),
				'<a>'.repeat(n) + 'X'
			]) {
				assert.strictEqual(
					JSON.stringify(mdz_parse(input)),
					JSON.stringify(stream_parse(input)),
					`parity at n=${n}: ${JSON.stringify(input.slice(0, 12))}…`
				);
			}
		}
	});

	test('attributes do not perturb the nesting-depth cap', () => {
		// attribute-bearing tags nest and cap exactly like bare tags — the cap
		// counts containers, not attribute text (the closer stays attribute-free)
		const open = '<a x="1">';
		assert.strictEqual(
			max_container_depth(mdz_parse(open.repeat(CAP) + 'X' + '</a>'.repeat(CAP))),
			CAP
		);
		assert.strictEqual(
			max_container_depth(mdz_parse(open.repeat(CAP + 1) + 'X' + '</a>'.repeat(CAP + 1))),
			CAP
		);
		// sync/stream parity at and beyond the cap, one-shot and chunked
		for (const n of [CAP - 1, CAP, CAP + 1, CAP * 2]) {
			const input = open.repeat(n) + 'X' + '</a>'.repeat(n);
			const expected = JSON.stringify(mdz_parse(input));
			assert.strictEqual(JSON.stringify(stream_parse(input)), expected, `parity at n=${n}`);
			for (const chunk of [1, 3, 64]) {
				assert.strictEqual(
					JSON.stringify(stream_parse_chunked(input, chunk)),
					expected,
					`chunk=${chunk} n=${n}`
				);
			}
		}
	});

	test('the cap is per-run — a nest past it does not suppress a later run', () => {
		// depth resets when the paragraph closes: the second paragraph's link
		// still forms even though the first blew past the cap
		const input = '['.repeat(CAP + 50) + 'a\n\n[link](/u)';
		const nodes = mdz_parse(input);
		assert.isTrue(contains_type(nodes, 'Link'));
		assert.strictEqual(JSON.stringify(nodes), JSON.stringify(stream_parse(input)));
	});

	test('the cap applies (and resets) in every inline context', () => {
		// heading, list item, table cell, and blockquote all reach inline
		// tokenization through the same cap; a deep nest in each must not throw
		// and must stay in sync/stream parity. The blockquote sub-lexes on a
		// fresh lexer, so its depth is independent of any outer context.
		const deep_bracket = '['.repeat(CAP + 20) + 'x';
		const deep_tag = '<a>'.repeat(CAP + 20) + 'X';
		for (const input of [
			`# ${deep_bracket}`,
			`- ${deep_tag}`,
			`| ${deep_bracket} | b |\n| --- | --- |\n| c | d |\n`,
			`> ${deep_bracket}\n\n[after](/u)`,
			`> ${'<a>'.repeat(CAP)}X${'</a>'.repeat(CAP)}` // exactly-cap nesting inside a quote
		]) {
			const nodes = mdz_parse(input);
			assert.isArray(nodes);
			assert.strictEqual(
				JSON.stringify(nodes),
				JSON.stringify(stream_parse(input)),
				`context parity: ${JSON.stringify(input.slice(0, 16))}…`
			);
		}
	});

	test('sync and streaming agree across the cap under chunked feeding', () => {
		for (const n of [CAP - 1, CAP, CAP + 1, CAP + 2, 150]) {
			for (const input of [
				'['.repeat(n) + 'text',
				'<a>'.repeat(n) + 'X' + '</a>'.repeat(n),
				'[** '.repeat(n) + 'x' // mixed link/delimiter chain (overflowed pre-cap)
			]) {
				const expected = JSON.stringify(mdz_parse(input));
				for (const chunk of [1, 3, 7, 64]) {
					assert.strictEqual(
						JSON.stringify(stream_parse_chunked(input, chunk)),
						expected,
						`chunk=${chunk} n=${n}: ${JSON.stringify(input.slice(0, 12))}…`
					);
				}
			}
		}
	});
});

describe('cap-saturating asymmetric prefix — accepted sync↔stream divergence', () => {
	// The cap counts OPTIMISTIC opens toward the streaming `open_link_tag_depth`,
	// but the sync tag path prechecks for a closer before opening — so a run of
	// CAP+ *unclosed* `<a>` (or a `[**a [b** ` chain) saturates the streaming cap and
	// suppresses a following valid `[x](/u)` that the sync oracle still forms.
	// Adversarial-only (unreachable in real content); streaming can't precheck
	// closers (append-only), so this is documented, not fixed. It refutes the
	// stronger reading that "both parsers agree at the cap" — they agree on
	// pure/symmetric nesting (above), not here. The flip is at exactly the cap.
	const CAP = MAX_INLINE_NESTING_DEPTH;

	// each shape: a depth-saturating prefix of `n` opens, then a valid link
	const shapes: Array<[string, (n: number) => string]> = [
		['unclosed <a> prefix', (n) => '<a>'.repeat(n) + '[x](/u)'],
		// `n` brackets, paired up around bold spans that close across them
		[
			'[**a [b** delimiter chain',
			(n) => '['.repeat(n & 1) + '[**a [b** '.repeat(n >> 1) + '[x](/u)'
		]
	];

	for (const [label, build] of shapes) {
		test(`${label}: agreement flips at exactly the cap`, () => {
			// below the cap both agree (streaming reverts the doomed opens, the
			// trailing link forms in both)
			const below = build(CAP - 1);
			assert.strictEqual(
				JSON.stringify(mdz_parse(below)),
				JSON.stringify(stream_parse(below)),
				`${label}: agree at n=${CAP - 1}`
			);
			// at the cap they diverge (streaming's optimistic opens saturate it)
			const at = build(CAP);
			assert.notStrictEqual(
				JSON.stringify(mdz_parse(at)),
				JSON.stringify(stream_parse(at)),
				`${label}: diverge at n=${CAP}`
			);
		});
	}

	test('unclosed <a> prefix: sync forms the trailing Link, streaming suppresses it', () => {
		// the clean case — the whole prefix is unclosed tags (no internal links),
		// so the only Link either parser could produce is the trailing `[x](/u)`
		const input = '<a>'.repeat(CAP) + '[x](/u)';
		assert.isTrue(contains_type(mdz_parse(input), 'Link'), 'sync (oracle) forms it');
		assert.isFalse(contains_type(stream_parse(input), 'Link'), 'streaming suppresses it');
	});
});
