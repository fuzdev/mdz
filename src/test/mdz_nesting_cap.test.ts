/**
 * Guards for the nesting budget and the adversarial backtracking cases it sits
 * alongside (Bug 5's follow-up).
 *
 * Two concerns:
 *
 * 1. **Differential battery** — the sync lexer's link/tag failure paths still
 *    rewind and re-tokenize (the `#max_search_index` re-tokenization the memo
 *    kept), and its output on nested/mismatched `[`/`<` is load-bearing (it is
 *    the normative reference the streaming parser is checked against, and it
 *    diverges from the streaming parser on exactly these adversarial inputs).
 *    These summaries pin that output so a lexer refactor can't silently move it.
 *    None of these reach the cap.
 *
 * 2. **Nesting budget** — quotes, list levels, links, and tags share
 *    `MAX_NESTING_DEPTH`. Past it a further `>`, marker, `[`, or `<tag>` is
 *    literal text in both parsers. The renderers recurse, so without the cap a
 *    small input overflows the stack, and it keeps the sync lexer linear on
 *    pathological `[`/`<tag>` nesting (see `mdz_scaling.test.ts`).
 */

import { test, assert, describe } from 'vitest';
import { render } from 'svelte/server';
import type { Component } from 'svelte';

import { mdz_parse, type MdzNode } from '#lib/mdz.ts';
import MdzComponent from '#lib/Mdz.svelte';
import { MAX_NESTING_DEPTH } from '#lib/mdz_helpers.ts';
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
	const CAP = MAX_NESTING_DEPTH;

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
		// and must stay in sync/stream parity
		const deep_bracket = '['.repeat(CAP + 20) + 'x';
		const deep_tag = '<a>'.repeat(CAP + 20) + 'X';
		for (const input of [
			`# ${deep_bracket}`,
			`- ${deep_tag}`,
			`| ${deep_bracket} | b |\n| --- | --- |\n| c | d |\n`,
			`> ${deep_bracket}\n\n[after](/u)`,
			`> ${'<a>'.repeat(CAP)}X${'</a>'.repeat(CAP)}` // the quote takes one level, so one tag is literal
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
	const CAP = MAX_NESTING_DEPTH;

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

const BUDGETED: ReadonlySet<MdzNode['type']> = new Set([
	'Blockquote',
	'List',
	'Link',
	'Element',
	'Component'
]);

/** How many levels of the nesting budget the deepest path of a tree uses. */
const nesting_depth = (nodes: Array<MdzNode>): number => {
	let max = 0;
	for (const n of nodes) {
		if (!('children' in n)) continue;
		max = Math.max(max, (BUDGETED.has(n.type) ? 1 : 0) + nesting_depth(n.children));
	}
	return max;
};

/** The children of the innermost `Blockquote` or `ListItem`, following the last child down. */
const innermost_block_children = (nodes: Array<MdzNode>): Array<MdzNode> => {
	let children = nodes;
	let found = nodes;
	while (true) {
		const last = children.at(-1);
		if (last === undefined || !('children' in last)) return found;
		children = last.children;
		if (last.type === 'Blockquote' || last.type === 'ListItem') found = children;
	}
};

/** Asserts that every way of feeding `input` builds the tree `mdz_parse` gives. */
const assert_stream_parity = (label: string, input: string): void => {
	const expected = JSON.stringify(mdz_parse(input));
	assert.strictEqual(JSON.stringify(stream_parse(input)), expected, `${label}: one feed`);
	for (const chunk of [1, 2, 3, 7, 64]) {
		assert.strictEqual(
			JSON.stringify(stream_parse_chunked(input, chunk)),
			expected,
			`${label}: chunk=${chunk}`
		);
	}
	for (let cut = 1; cut < input.length; cut++) {
		const p = new MdzStreamParser();
		p.feed(input.slice(0, cut));
		p.feed(input.slice(cut));
		p.finish();
		assert.strictEqual(
			JSON.stringify(mdz_opcodes_to_nodes(p.take_opcodes())),
			expected,
			`${label}: cut at ${cut}`
		);
	}
};

describe('one nesting budget over quotes, lists, links, and tags', () => {
	const CAP = MAX_NESTING_DEPTH;

	/** `n` list levels, each a column deeper, with `a` in each item. */
	const list_levels = (n: number): string =>
		Array.from({ length: n }, (_, i) => `${' '.repeat(i)}- a\n`).join('');

	test('deep quotes do not overflow the stack', () => {
		for (const input of ['>'.repeat(3000) + ' a', '> '.repeat(3000) + 'a']) {
			assert.strictEqual(nesting_depth(mdz_parse(input)), CAP);
			assert.strictEqual(nesting_depth(stream_parse(input)), CAP);
			assert.strictEqual(nesting_depth(stream_parse_chunked(input, 64)), CAP);
		}
	});

	test('deep lists do not overflow the stack of a render', () => {
		const Mdz = MdzComponent as unknown as Component<{ content: string }>;
		const { body } = render(Mdz, { props: { content: list_levels(2000) } });
		assert.strictEqual(body.match(/<ul/g)?.length, CAP);
		// the deeper markers are text
		assert.strictEqual(body.match(/- a/g)?.length, 2000 - CAP);
	});

	test('quotes open right up to the cap, and a deeper `>` is literal', () => {
		const at = mdz_parse('>'.repeat(CAP) + ' a');
		assert.strictEqual(nesting_depth(at), CAP);
		assert.strictEqual(summarize(innermost_block_children(at)), 'Paragraph("a")');

		for (const over of [1, 2, 50]) {
			const past = mdz_parse('>'.repeat(CAP + over) + ' a');
			assert.strictEqual(nesting_depth(past), CAP);
			assert.strictEqual(
				summarize(innermost_block_children(past)),
				`Paragraph("${'>'.repeat(over)} a")`
			);
		}
	});

	test('list levels open right up to the cap, and a deeper marker starts a paragraph', () => {
		assert.strictEqual(summarize(innermost_block_children(mdz_parse(list_levels(CAP)))), '"a"');
		const indent = ' '.repeat(CAP);
		const past = mdz_parse(
			`${list_levels(CAP)}${indent}- b\n${indent}  still b\n${indent}  1. c\n${indent}- d\n`
		);
		assert.strictEqual(nesting_depth(past), CAP);
		assert.strictEqual(
			summarize(innermost_block_children(past)),
			'"a" Paragraph("- b\nstill b") Paragraph("1. c") Paragraph("- d")'.replace('\n', '\\n')
		);
	});

	test('in a list item, a `>` past the cap starts a paragraph', () => {
		const prefix = '>'.repeat(CAP - 1) + ' ';
		const nodes = mdz_parse(`${prefix}- a\n${prefix}  > b\n${prefix}  > c\n`);
		assert.strictEqual(
			summarize(innermost_block_children(nodes)),
			'"a" Paragraph("> b") Paragraph("> c")'
		);
	});

	// each builds `n` levels, with the last ones made by the construct it names
	const mixes: Array<[label: string, build: (n: number) => string]> = [
		['tags in a quote', (n) => `${'>'.repeat(n - 2)} <a><b>x</b></a>\n`],
		['a link in a tag in a quote', (n) => `${'>'.repeat(n - 2)} <a>[x](/u)</a>\n`],
		['a tag in a link in a quote', (n) => `${'>'.repeat(n - 2)} [<a>x</a>](/u)\n`],
		['a heading', (n) => `${'>'.repeat(n - 2)} # <a>[x](/u)</a>\n`],
		[
			'a table cell',
			(n) => {
				const q = '>'.repeat(n - 2);
				return `${q} | <a>[x](/u)</a> | b |\n${q} | --- | --- |\n${q} | c | [<a>d</a>](/u) |\n`;
			}
		],
		[
			'a table in a list item',
			(n) => {
				const q = '>'.repeat(n - 3);
				return `${q} - a\n${q}   | <a>[x](/u)</a> |\n${q}   | --- |\n${q}   | [<a>d</a>](/u) |\n`;
			}
		],
		[
			'tags in a list item and its paragraph',
			(n) => {
				const q = '>'.repeat(n - 3);
				return `${q} - <a>[x](/u)</a>\n${q}\n${q}   <a>[y](/u)</a>\n`;
			}
		],
		[
			'a list in a quote in an item',
			(n) => {
				const q = '>'.repeat(n - 4);
				return `${q} - a\n${q}   > - b\n${q}   >   > c\n${q}   > d\n`;
			}
		],
		[
			'a quote and a list in a nested item',
			(n) => {
				const q = '>'.repeat(n - 3);
				return `${q} - a\n${q}   - b\n${q}     > c\n${q}     - d\n${q}       e\n${q}   > f\n`;
			}
		],
		// the quote belongs to the outer item, so the nested level is closed before it counts
		[
			'a quote after a dedent',
			(n) => {
				const q = '>'.repeat(n - 2);
				return `${q} - a\n${q}   - b\n${q}  > c\n${q} - d\n`;
			}
		],
		['tags alone', (n) => `${'<a>'.repeat(n)}x${'</a>'.repeat(n)}\n`]
	];

	test.each(mixes)('%s: never past the cap, and the parsers agree', (label, build) => {
		// up to three levels past
		for (const n of [CAP - 1, CAP, CAP + 1, CAP + 2, CAP + 3]) {
			const input = build(n);
			assert.strictEqual(nesting_depth(mdz_parse(input)), Math.min(n, CAP), `n=${n}`);
			assert_stream_parity(`${label}, n=${n}`, input);
		}
	});

	test('unclosed tags before a block do not count against it', () => {
		// they are inline, and gone once the block starts
		assert_stream_parity('quote', `${'<a>'.repeat(CAP + 1)}\n> b\n`);
		assert_stream_parity(
			'list',
			`${'['.repeat(CAP + 1)}\n- b\n  - ${'<a>'.repeat(CAP)}\n    - c\n`
		);
	});

	test('sync and streaming agree at and past the cap, however the input is cut', () => {
		for (const n of [CAP - 1, CAP, CAP + 1, CAP + 2, CAP * 2]) {
			const tight = '>'.repeat(n);
			const spaced = '> '.repeat(n);
			for (const [label, input] of [
				['tight', `${tight} a`],
				['spaced', `${spaced}a\n`],
				['no content', `${tight}\n`],
				['no marker space', `${tight}a\n`],
				['a second line', `${tight} a\n${tight} b\n`],
				['a bare line between', `${tight} a\n${tight}\n${tight} b\n`],
				['shallower, then deep again', `${tight} a\n> b\n${tight} c\n`],
				['deep after a paragraph', `${'>'.repeat(CAP)} a\n${tight} b\n`],
				['span over the lines', `${tight} **a\n${tight} b**\n`],
				['other blocks', `${tight} # h\n${tight} - i\n${tight}   - j\n${tight} ---\n`]
			] as const) {
				assert_stream_parity(`${label}, n=${n}`, input);
			}
		}
	});

	test('sync and streaming agree on lists past the cap', () => {
		for (const n of [CAP - 1, CAP, CAP + 1, CAP + 2]) {
			const input = `${list_levels(n)}\n${' '.repeat(n)}- b\n - c\n\n${' '.repeat(n)}> d\n`;
			const expected = JSON.stringify(mdz_parse(input));
			for (const chunk of [1, 2, 7, 64, input.length]) {
				assert.strictEqual(
					JSON.stringify(stream_parse_chunked(input, chunk)),
					expected,
					`chunk=${chunk} n=${n}`
				);
			}
		}
	});

	test('the budget is per nest: a later quote or list opens again', () => {
		for (const [input, expected] of [
			[`${'>'.repeat(CAP + 5)} a\n\n> b\n`, 'Blockquote(Paragraph("b"))'],
			[`${'>'.repeat(CAP + 5)} a\n\n- b\n  - c\n`, 'List(ListItem("b" List(ListItem("c"))))']
		] as const) {
			assert.strictEqual(summarize(mdz_parse(input).slice(1)), expected);
			assert_stream_parity(expected, input);
		}
	});
});
