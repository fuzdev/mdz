/**
 * Opcode types for the streaming parser. An opcode is a serializable instruction to a renderer:
 * open a container, append text, close the container, or undo opening it.
 *
 * `MdzStreamParser` opens ambiguous syntax before it can know the outcome (`**` is probably bold),
 * and emits a `revert` when the guess was wrong. So content renders as it arrives.
 *
 * Every `start` and `end` is a string index into the whole input, counted across chunks, and `end`
 * is exclusive.
 *
 * @module
 */

import type { MdzAttribute, MdzTableAlign } from './mdz.ts';

/** Identifies a node within one parser's output. Ids count up and are never reused. */
export type MdzNodeId = number;

/**
 * Node types that open as containers.
 *
 * Inline code comes in two forms. When its closer is already buffered, it's one `text` opcode of
 * type `Code`. Otherwise it can open a `Code` container, whose text children are the code, which
 * consumers join into one `content`.
 */
export type MdzNodeTypeContainer =
	| 'Paragraph'
	| 'Bold'
	| 'Italic'
	| 'Strikethrough'
	| 'Link'
	| 'Heading'
	| 'List'
	| 'ListItem'
	| 'Blockquote'
	| 'Element'
	| 'Component'
	| 'Codeblock'
	| 'Code'
	| 'Table'
	| 'TableRow'
	| 'TableCell';

/** Node types for self-contained leaf elements. */
export type MdzNodeTypeVoid = 'Hr';

/** Node types for leaf text. `Code` can also open as a container (see `MdzNodeTypeContainer`). */
export type MdzNodeTypeText = 'Text' | 'Code';

/** Open a container. The nodes that follow are its children, until its `close` or `revert`. */
export interface MdzOpcodeOpen {
	type: 'open';
	id: MdzNodeId;
	node_type: MdzNodeTypeContainer;
	/** Where the opening delimiter begins, or the content of a node without one. */
	start: number;
	/** Heading level. Present when `node_type` is `'Heading'`. */
	level?: 1 | 2 | 3 | 4 | 5 | 6;
	/** Tag name. Present when `node_type` is `'Element'` or `'Component'`. */
	name?: string;
	/** Parsed attributes. Present (possibly empty) when `node_type` is `'Element'` or `'Component'`. */
	attributes?: Array<MdzAttribute>;
	/** The fence's language, or `null`. Present when `node_type` is `'Codeblock'`. */
	lang?: string | null;
	/** Whether the list is ordered. Present when `node_type` is `'List'`. */
	ordered?: boolean;
	/** First item's authored number — the `<ol start>` attribute. Present for ordered `'List'`. */
	start_number?: number;
	/** Authored item number. Present when `node_type` is `'ListItem'` in an ordered list. */
	number?: number;
	/** Per-column alignment from the delimiter row. Present when `node_type` is `'Table'`. */
	align?: Array<MdzTableAlign>;
	/** Whether this is the header row (`thead`/`th`). Present when `node_type` is `'TableRow'`. */
	header?: boolean;
}

/** Close a container, with the metadata that wasn't known when it opened. */
export interface MdzOpcodeClose {
	type: 'close';
	id: MdzNodeId;
	/**
	 * Where the node ends, which is just past its closing delimiter when it has one. For a
	 * `Paragraph`, `List`, `ListItem`, `Blockquote`, or `Table` with children, the last child's
	 * `end` is the accurate one.
	 */
	end: number;
	/** The link's URL or path. Present when closing a `Link`. */
	reference?: string;
	/** Present with `reference`. */
	link_type?: 'external' | 'internal';
	/** Slug of the heading's text. Present when closing a `Heading`. */
	heading_id?: string;
	/**
	 * Whether to drop the node and its descendants. Set on a paragraph that turned out to hold only
	 * whitespace, which gets no node in `mdz_parse`.
	 */
	discard?: boolean;
}

/** Create a text or inline code node in the innermost open container. */
export interface MdzOpcodeText {
	type: 'text';
	id: MdzNodeId;
	content: string;
	text_type: MdzNodeTypeText;
	/** Where the node begins, which for `Code` is the opening backtick. */
	start: number;
	/** Where the node ends, which for `Code` is after the closing backtick. */
	end: number;
}

/** Append to an existing text node. */
export interface MdzOpcodeAppendText {
	type: 'append_text';
	id: MdzNodeId;
	content: string;
	/**
	 * Just past the appended content. When absent, the node's `end` grows by `content.length`. The
	 * two can differ, since the indent of a list's continuation line and the prefix of a quote's
	 * line are stripped from the content.
	 */
	end?: number;
}

/**
 * Remove `count` characters from the end of a text node, and the node itself when that empties it.
 * Its `end` moves back by `count` too.
 * The parser uses this to drop a newline it had already emitted when the block ends there.
 */
export interface MdzOpcodeTrimText {
	type: 'trim_text';
	id: MdzNodeId;
	count: number;
}

/** Create a leaf node in the innermost open container, or at the root. */
export interface MdzOpcodeVoid {
	type: 'void';
	id: MdzNodeId;
	node_type: MdzNodeTypeVoid;
	start: number;
	end: number;
}

/**
 * Undo an optimistic open. The container goes away, `replacement_text` takes its place as literal
 * text, and its children move to its parent, after that text. Only inline containers revert.
 *
 * The container isn't always the innermost. Any others open inside it stay open. No later opcode
 * targets a text node that came before the `revert`.
 */
export interface MdzOpcodeRevert {
	type: 'revert';
	id: MdzNodeId;
	/** The opener's source text, such as `**`, `[`, or a whole tag with its attributes. */
	replacement_text: string;
	start: number;
}

/**
 * Wrap an existing text node in a `Link`. An auto-linked URL or path streams as plain text, and
 * this follows once its end is found.
 *
 * When `trim_end` is set, that many characters move from the end of the text to a new text node
 * after the link, with the id `trim_id`. Later opcodes can append to that node.
 */
export interface MdzOpcodeWrap {
	type: 'wrap';
	/** The id of the new `Link`. */
	id: MdzNodeId;
	node_type: 'Link';
	target_id: MdzNodeId;
	reference: string;
	link_type: 'external' | 'internal';
	start: number;
	/** Just past the link, before any trimmed characters. */
	end: number;
	/** How many trailing characters, like punctuation, to move out of the link. */
	trim_end?: number;
	/** Present when `trim_end` is. */
	trim_id?: MdzNodeId;
}

/** All node types that can appear in the mdz tree. */
export type MdzNodeType = MdzNodeTypeContainer | MdzNodeTypeVoid | MdzNodeTypeText;

/** Discriminated union of all mdz opcodes. */
export type MdzOpcode =
	| MdzOpcodeOpen
	| MdzOpcodeClose
	| MdzOpcodeText
	| MdzOpcodeAppendText
	| MdzOpcodeTrimText
	| MdzOpcodeVoid
	| MdzOpcodeRevert
	| MdzOpcodeWrap;
