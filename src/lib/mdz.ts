/**
 * The synchronous mdz parser: `mdz_parse` turns a complete string into an `MdzNode` tree.
 *
 * mdz is a small and strict markdown dialect built for streaming, web authoring, docs, and
 * untrusted content. Its syntax is defined in the
 * [formal grammar](https://mdz.fuz.dev/docs/usage/grammar). Invalid syntax is never an error:
 * it parses as literal text.
 *
 * The streaming parser (`mdz_stream_parser.ts`) implements the same grammar for input that
 * arrives in chunks. Parity tests compare the two parsers' trees, and this parser is the
 * reference where they differ.
 *
 * A single newline in a paragraph stays in the text as `\n`, and no node marks the line break.
 * How it displays is up to the renderer (see `MdzWhitespace`).
 *
 * @module
 */

import { MdzLexer } from './mdz_lexer.ts';
import { MdzTokenParser } from './mdz_token_parser.ts';

// TODO design incremental parsing or some system that preserves Svelte components across re-renders when possible

/** Parses mdz text to its top-level nodes. Empty and blank input give an empty array. */
export const mdz_parse = (text: string): Array<MdzNode> =>
	new MdzTokenParser(new MdzLexer(text).tokenize()).parse();

/**
 * Parses table cells for the streaming parser with the sync lexer and parser, so the two
 * pipelines agree on a cell's content. One instance serves a whole table: `rebind` it for each
 * row, then call `parse` for each cell.
 *
 * @nodocs
 */
export class MdzTableCellParser {
	#lexer: MdzLexer;
	#parser: MdzTokenParser = new MdzTokenParser([]);

	/**
	 * @param text - the buffer holding the first row
	 * @param depth - how much of `MAX_NESTING_DEPTH` is used around the table
	 */
	constructor(text: string, depth: number) {
		this.#lexer = new MdzLexer(text, depth);
	}

	/**
	 * Moves to the buffer holding the next row. The lexer's search memo survives when it's the
	 * same string.
	 */
	rebind(text: string): void {
		this.#lexer.rebind(text);
	}

	/**
	 * Parses the cell at `[cell_start, cell_end)` in the buffer to inline nodes, whose offsets
	 * index the buffer.
	 */
	parse(cell_start: number, cell_end: number): Array<MdzNode> {
		this.#parser.reset(this.#lexer.lex_table_cell(cell_start, cell_end));
		return this.#parser.parse_inline_run();
	}
}

export type MdzNode =
	| MdzNodeText
	| MdzNodeCode
	| MdzNodeCodeblock
	| MdzNodeBold
	| MdzNodeItalic
	| MdzNodeStrikethrough
	| MdzNodeLink
	| MdzNodeParagraph
	| MdzNodeHr
	| MdzNodeHeading
	| MdzNodeList
	| MdzNodeListItem
	| MdzNodeBlockquote
	| MdzNodeTable
	| MdzNodeTableRow
	| MdzNodeTableCell
	| MdzNodeElement
	| MdzNodeComponent;

/**
 * The fields of every node. `start` and `end` (exclusive) are string indices into the parsed
 * text. The span can be longer than a node's `content`, which leaves out syntax like delimiters
 * and the `>` prefix of a quote's continued line.
 */
export interface MdzNodeBase {
	type: string;
	start: number;
	end: number;
}

export interface MdzNodeText extends MdzNodeBase {
	type: 'Text';
	content: string;
}

export interface MdzNodeCode extends MdzNodeBase {
	type: 'Code';
	content: string;
}

export interface MdzNodeCodeblock extends MdzNodeBase {
	type: 'Codeblock';
	/** Language hint, if provided. */
	lang: string | null;
	/** The text between the fences, without the newline before the closing one. */
	content: string;
}

export interface MdzNodeBold extends MdzNodeBase {
	type: 'Bold';
	children: Array<MdzNode>;
}

export interface MdzNodeItalic extends MdzNodeBase {
	type: 'Italic';
	children: Array<MdzNode>;
}

export interface MdzNodeStrikethrough extends MdzNodeBase {
	type: 'Strikethrough';
	children: Array<MdzNode>;
}

export interface MdzNodeLink extends MdzNodeBase {
	type: 'Link';
	/** The URL, path, or fragment as written. */
	reference: string;
	/** Display content (can include inline formatting). */
	children: Array<MdzNode>;
	/**
	 * `external` for an `https://` or `http://` URL, `internal` for anything else, like a path
	 * or a `#fragment`.
	 */
	link_type: 'external' | 'internal';
}

export interface MdzNodeParagraph extends MdzNodeBase {
	type: 'Paragraph';
	children: Array<MdzNode>;
}

export interface MdzNodeHr extends MdzNodeBase {
	type: 'Hr';
}

export interface MdzNodeHeading extends MdzNodeBase {
	type: 'Heading';
	level: 1 | 2 | 3 | 4 | 5 | 6;
	/** Slugified heading text for fragment links (see `mdz_heading_id`). */
	id: string;
	children: Array<MdzNode>;
}

export interface MdzNodeList extends MdzNodeBase {
	type: 'List';
	ordered: boolean;
	/** First item's authored number (ordered only) — the `<ol start>` attribute. */
	start_number?: number;
	children: Array<MdzNodeListItem>;
}

export interface MdzNodeListItem extends MdzNodeBase {
	type: 'ListItem';
	/** Authored number (ordered only). The renderers use only the list's `start_number`. */
	number?: number;
	/** The item's inline content first, then its block children, like a nested `List`. */
	children: Array<MdzNode>;
}

export interface MdzNodeBlockquote extends MdzNodeBase {
	type: 'Blockquote';
	/**
	 * Block children. A quote's content is a mini-document, so any top-level node can appear
	 * here.
	 */
	children: Array<MdzNode>;
}

/** Per-column text alignment from the delimiter row's colons; `null` is the default (no alignment). */
export type MdzTableAlign = 'left' | 'center' | 'right' | null;

export interface MdzNodeTable extends MdzNodeBase {
	type: 'Table';
	/**
	 * Per-column alignment, length equal to the delimiter row's column count.
	 * Rendered as `text-align` on each cell; tooling can read it to re-theme
	 * (e.g. a CSP-strict consumer that avoids inline styles).
	 */
	align: Array<MdzTableAlign>;
	/** The header row first, then any body rows. */
	children: Array<MdzNodeTableRow>;
}

export interface MdzNodeTableRow extends MdzNodeBase {
	type: 'TableRow';
	/** `true` for the header row (renders `thead`/`th`); `false` for body rows (`tbody`/`td`). */
	header: boolean;
	/**
	 * The row's authored cells, preserved as written. The renderer normalizes to
	 * the column count: short rows are padded with empty cells, cells past the
	 * column count are ignored (their content survives here for tooling).
	 */
	children: Array<MdzNodeTableCell>;
}

export interface MdzNodeTableCell extends MdzNodeBase {
	type: 'TableCell';
	/** Inline content only. */
	children: Array<MdzNode>;
}

export interface MdzAttribute {
	name: string;
	/** `true` for bare boolean shorthand (`disabled` ≡ `disabled={true}`). */
	value: string | true;
	start: number;
	end: number;
}

export interface MdzNodeElement extends MdzNodeBase {
	type: 'Element';
	/** The tag's name, starting with a lowercase letter. The parser accepts any, registered or not. */
	name: string;
	/** Every attribute as parsed, possibly none. The renderers filter them. */
	attributes: Array<MdzAttribute>;
	children: Array<MdzNode>;
}

export interface MdzNodeComponent extends MdzNodeBase {
	type: 'Component';
	/** The tag's name, starting with an uppercase letter. The parser accepts any, registered or not. */
	name: string;
	/** Every attribute as parsed, possibly none. The renderers filter them. */
	attributes: Array<MdzAttribute>;
	children: Array<MdzNode>;
}
