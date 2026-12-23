import { test, assert, describe } from 'vitest';
import { mdz_from_tsdoc } from '#lib/tsdoc_mdz.ts';
import { mdz_parse } from '#lib/mdz.ts';

describe('mdz_from_tsdoc', () => {
	test('converts {@link url|text} to markdown link', () => {
		assert.equal(mdz_from_tsdoc('{@link https://fuz.dev|Example}'), '[Example](https://fuz.dev)');
	});

	test('converts {@link url} to bare URL', () => {
		assert.equal(mdz_from_tsdoc('{@link https://fuz.dev}'), 'https://fuz.dev');
	});

	test('converts {@link identifier} to backticks', () => {
		assert.equal(mdz_from_tsdoc('{@link SomeType}'), '`SomeType`');
	});

	test('passes through bare URL', () => {
		assert.equal(mdz_from_tsdoc('https://fuz.dev'), 'https://fuz.dev');
	});

	test('wraps bare identifier in backticks', () => {
		assert.equal(mdz_from_tsdoc('SomeType'), '`SomeType`');
	});

	test('handles {@see ...} syntax same as {@link ...}', () => {
		assert.equal(mdz_from_tsdoc('{@see SomeType}'), '`SomeType`');
	});

	test('trims whitespace', () => {
		assert.equal(mdz_from_tsdoc('  {@link Foo}  '), '`Foo`');
	});

	test('handles http:// URLs in {@link}', () => {
		assert.equal(mdz_from_tsdoc('{@link http://fuz.dev}'), 'http://fuz.dev');
	});

	test('handles bare http:// URLs', () => {
		assert.equal(mdz_from_tsdoc('http://fuz.dev'), 'http://fuz.dev');
	});

	test('handles {@link} with http:// URL and text', () => {
		assert.equal(mdz_from_tsdoc('{@link http://fuz.dev|Docs}'), '[Docs](http://fuz.dev)');
	});

	test('handles complex identifiers like Foo<Bar>', () => {
		assert.equal(mdz_from_tsdoc('{@link Foo<Bar>}'), '`Foo<Bar>`');
	});

	test('handles malformed {@link with unclosed brace', () => {
		// Malformed input: unclosed brace splits at first space
		assert.equal(mdz_from_tsdoc('{@link SomeType'), '`{@link` SomeType');
	});

	test('leaves a {@link} that holds a brace unconverted', () => {
		assert.equal(mdz_from_tsdoc('{@link Foo<{a: 1}>} x'), '`{@link` Foo<{a: 1}>} x');
	});

	test('converts a {@link} followed by a description', () => {
		assert.equal(mdz_from_tsdoc('{@link Foo} for x'), '`Foo` for x');
		assert.equal(
			mdz_from_tsdoc('{@link https://fuz.dev|Docs} for x'),
			'[Docs](https://fuz.dev) for x'
		);
		assert.equal(mdz_from_tsdoc('{@link https://fuz.dev} for x'), 'https://fuz.dev for x');
	});

	test('converts several {@link}s and keeps the text between them', () => {
		assert.equal(mdz_from_tsdoc('{@link Foo}, {@see Bar} and baz'), '`Foo`, `Bar` and baz');
		assert.equal(mdz_from_tsdoc('({@link Foo}) for x'), '(`Foo`) for x');
	});

	test('converts a {@link} in the description of another reference', () => {
		assert.equal(mdz_from_tsdoc('foo.ts for {@link Foo}'), '`foo.ts` for `Foo`');
		assert.equal(mdz_from_tsdoc('`a` for {@link Foo}'), '`a` for `Foo`');
		assert.equal(
			mdz_from_tsdoc('[a](https://fuz.dev) for {@link Foo}'),
			'[a](https://fuz.dev) for `Foo`'
		);
		assert.equal(mdz_from_tsdoc('https://fuz.dev for {@link Foo}'), 'https://fuz.dev for `Foo`');
	});

	test('leaves a {@link} in or after an unclosed backtick as written', () => {
		assert.equal(mdz_from_tsdoc('foo for `{@link Foo}`'), '`foo` for `{@link Foo}`');
		assert.equal(mdz_from_tsdoc('`unclosed {@link Foo}'), '`unclosed {@link Foo}');
	});

	test('ends the first word at any whitespace', () => {
		assert.equal(mdz_from_tsdoc('foo\nbar baz'), '`foo`\nbar baz');
		assert.equal(mdz_from_tsdoc('foo\tbar'), '`foo`\tbar');
		assert.equal(mdz_from_tsdoc('foo\n{@link Foo}'), '`foo`\n`Foo`');
		assert.equal(mdz_from_tsdoc('https://fuz.dev\nfor x'), 'https://fuz.dev\nfor x');
	});

	test('leaves a first word that holds a backtick unwrapped', () => {
		assert.equal(mdz_from_tsdoc('a`b`{@link Foo} x'), 'a`b``Foo` x');
		assert.equal(mdz_from_tsdoc('(`a`) for b'), '(`a`) for b');
		assert.equal(mdz_from_tsdoc('a`b for c'), 'a`b for c');
	});

	test('keeps the backticks of a name in a {@link}', () => {
		assert.equal(mdz_from_tsdoc('{@link `Foo`}'), '`Foo`');
		assert.equal(mdz_from_tsdoc('see {@link `Foo` } for x'), '`see` `Foo` for x');
	});

	test('returns empty string for empty input', () => {
		assert.equal(mdz_from_tsdoc(''), '');
	});

	test('returns empty string for whitespace-only input', () => {
		assert.equal(mdz_from_tsdoc('   '), '');
	});

	test('trims whitespace inside {@link}', () => {
		assert.equal(mdz_from_tsdoc('{@link   SomeType   }'), '`SomeType`');
	});

	test('handles spaces around pipe', () => {
		assert.equal(
			mdz_from_tsdoc('{@link https://fuz.dev | Example Site }'),
			'[Example Site](https://fuz.dev)'
		);
	});

	test('handles multiple pipes by using first as separator', () => {
		assert.equal(
			mdz_from_tsdoc('{@link https://fuz.dev|Text|More}'),
			'[Text|More](https://fuz.dev)'
		);
	});

	test('handles identifiers with dots', () => {
		assert.equal(mdz_from_tsdoc('{@link module.function}'), '`module.function`');
	});

	test('handles bare identifiers with dots', () => {
		assert.equal(mdz_from_tsdoc('some_module.some_function'), '`some_module.some_function`');
	});

	test('splits identifier from description text', () => {
		assert.equal(
			mdz_from_tsdoc('tome.ts for the documentation system'),
			'`tome.ts` for the documentation system'
		);
	});

	test('splits module filename from description', () => {
		assert.equal(
			mdz_from_tsdoc('library_pipeline.ts for pipeline helpers'),
			'`library_pipeline.ts` for pipeline helpers'
		);
	});

	test('passes through URL with description as-is', () => {
		assert.equal(mdz_from_tsdoc('https://fuz.dev for more info'), 'https://fuz.dev for more info');
	});

	test('accepts TS-lenient space-separated {@link url text}', () => {
		assert.equal(
			mdz_from_tsdoc('{@link https://example.com Example Site}'),
			'[Example Site](https://example.com)'
		);
	});

	test('separates the text of a {@link} from its URL at any whitespace', () => {
		assert.equal(mdz_from_tsdoc('{@link https://fuz.dev\tDocs}'), '[Docs](https://fuz.dev)');
		assert.equal(
			mdz_from_tsdoc('{@link https://fuz.dev\nthe docs}'),
			'[the docs](https://fuz.dev)'
		);
	});

	test('space-separated {@link} does not split when first token is not a URL', () => {
		// Identifier-style references must stay intact — only URLs split on space.
		assert.equal(mdz_from_tsdoc('{@link module.function rest}'), '`module.function rest`');
	});

	test('passes through bare markdown link', () => {
		assert.equal(
			mdz_from_tsdoc('[Example](https://example.com)'),
			'[Example](https://example.com)'
		);
	});

	test('passes through bare markdown link with description', () => {
		assert.equal(
			mdz_from_tsdoc('[svelte-docinfo](https://github.com/x/y) for the analysis library'),
			'[svelte-docinfo](https://github.com/x/y) for the analysis library'
		);
	});

	test('passes through a backticked reference', () => {
		assert.equal(mdz_from_tsdoc('`SomeType`'), '`SomeType`');
	});

	test('passes through a backticked reference with description', () => {
		assert.equal(mdz_from_tsdoc('`tome.ts` for the `Tome` type'), '`tome.ts` for the `Tome` type');
	});

	test('passes through a backticked reference followed by punctuation', () => {
		assert.equal(mdz_from_tsdoc('`foo`, `bar`'), '`foo`, `bar`');
	});

	test('a backticked reference renders as a code span', () => {
		const nodes = mdz_parse(mdz_from_tsdoc('`each_concurrent` for the side-effect variant'));
		assert.equal(nodes.length, 1);
		const paragraph = nodes[0]!;
		assert(paragraph.type === 'Paragraph');
		assert.deepEqual(
			paragraph.children.map((n) => n.type),
			['Code', 'Text']
		);
		const code = paragraph.children[0]!;
		assert(code.type === 'Code');
		assert.equal(code.content, 'each_concurrent');
	});

	test('passes through a backticked reference that holds spaces', () => {
		assert.equal(mdz_from_tsdoc('`a b` for c'), '`a b` for c');
	});

	test('trims whitespace around a backticked reference', () => {
		assert.equal(mdz_from_tsdoc('  `a` for b  '), '`a` for b');
	});

	test('leaves a {@link} inside a backticked reference as code', () => {
		assert.equal(mdz_from_tsdoc('`{@link Foo}` for bar'), '`{@link Foo}` for bar');
	});

	// no added backtick can close the span, so the text is returned as the author wrote it
	test('passes through an unclosed backtick as written', () => {
		assert.equal(mdz_from_tsdoc('`unclosed for a reason'), '`unclosed for a reason');
	});
});
