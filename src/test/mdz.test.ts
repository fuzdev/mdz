import { test, assert, describe, beforeAll } from 'vitest';

import { mdz_parse, type MdzNode } from '#lib/mdz.ts';
import {
	stream_parse,
	load_fixtures,
	validate_positions,
	type MdzFixture
} from './fixtures/mdz/mdz_test_helpers.ts';

let fixtures: Array<MdzFixture> = [];

beforeAll(async () => {
	fixtures = await load_fixtures();
});

// -- Both parsers compared with full positions --

const all_parsers = [
	{ name: 'sync', parse: mdz_parse },
	{ name: 'streaming', parse: stream_parse }
];

for (const { name, parse } of all_parsers) {
	describe(`mdz parser (${name})`, () => {
		test('all fixtures parse correctly', () => {
			for (const fixture of fixtures) {
				const result = parse(fixture.input);
				assert.deepEqual(result, fixture.expected, `Fixture "${fixture.name}" failed`);
			}
		});

		test('all fixtures have valid positions', () => {
			for (const fixture of fixtures) {
				const result = parse(fixture.input);
				validate_positions(result);
			}
		});
	});
}

describe('mdz parsers agree', () => {
	test('sync and streaming parsers produce identical output on all fixtures', () => {
		for (const fixture of fixtures) {
			const sync = mdz_parse(fixture.input);
			const streaming = stream_parse(fixture.input);
			assert.deepEqual(streaming, sync, `Fixture "${fixture.name}": streaming differs from sync`);
		}
	});
});

describe('link text that runs past the closer of a span around it', () => {
	// the `_` before the `[` finds its closer inside the link's text
	const link_text = (nodes: Array<MdzNode>): string => {
		for (const node of nodes) {
			if (node.type === 'Link') return JSON.stringify(node.children);
			if ('children' in node) {
				const found = link_text(node.children);
				if (found) return found;
			}
		}
		return '';
	};

	test('drops the indent of a list continuation line', () => {
		const text = link_text(mdz_parse('- _[a_\n  b](/u) c'));
		assert.include(text, '\\nb"');
	});

	test('unescapes a pipe in a table cell', () => {
		const input = '| _[a_ x \\| b](/u) |\n| - |\n| _[a_ x \\| b](/u) |';
		for (const parse of [mdz_parse, stream_parse]) {
			const [table] = parse(input);
			assert(table?.type === 'Table');
			assert.lengthOf(table.children, 2);
			for (const row of table.children) assert.include(link_text(row.children), ' x | b"');
		}
	});
});
