/**
 * The streaming parser's state, and the operations that its handlers share. The state is a plain
 * object and the handlers are free functions, since a class's `#` fields can't be read from another
 * module.
 *
 * Two rules hold across the handlers:
 *
 * - A handler that can't decide yet holds: it returns a value such as `false`, `'need_more'`, or
 *   `'pending'`, and leaves the input in the buffer to be tried again with the next chunk. `forced`
 *   means the input has ended, so the handler decides from what the buffer has.
 * - A local position is an index into `buffer`. A global offset counts from the start of the input,
 *   as the offsets in opcodes do. `offset` converts the first to the second.
 *
 * @module
 */

import type { MdzNodeTypeContainer, MdzNodeId, MdzOpcode } from './mdz_opcodes.ts';
import type { MdzTableCellParser } from './mdz.ts';
import {
	NEWLINE,
	RIGHT_ANGLE,
	SPACE,
	has_non_whitespace,
	is_line_whitespace,
	mdz_heading_id_from_text
} from './mdz_helpers.ts';
import { mdz_debug_work } from './mdz_debug_work.ts';

/**
 * The result of a `try_*` handler.
 *
 * - `'consumed'`: the handler advanced the parser
 * - `'need_more'`: it can't decide without more input. When the input has ended, this counts as
 *   `'not_match'`
 * - `'not_match'`: nothing was consumed, so the caller tries the next handler
 *
 * @nodocs
 */
export type TryResult = 'consumed' | 'need_more' | 'not_match';

/** @nodocs */
export interface StackEntry {
	id: MdzNodeId;
	node_type: MdzNodeTypeContainer;
	/**
	 * The opener's source text, which becomes `replacement_text` on a revert. Empty for frames that
	 * never revert: blocks, and anything in a table cell.
	 */
	delimiter: string;
	/** Set for `Element` and `Component` only. */
	tag_name: string | undefined;
	/**
	 * Whether anything was emitted inside. Accumulated text counts only after `flush_text`, and a
	 * `Paragraph` only once it closes, since it can be discarded.
	 */
	has_children: boolean;
	/** Tracked for `Paragraph` only, which is discarded at its close when this is `false`. */
	has_non_whitespace_content: boolean;
	/** Global offset. */
	start: number;
}

/**
 * The last search for one needle by `memo_index_of`. The offsets are global, so they stay valid
 * when parsed text is dropped from the front of the buffer.
 *
 * @nodocs
 */
export interface BufferSearchMemo {
	/** The position searched from. */
	from: number;
	/** Where the needle was found, or `-1`. */
	result: number;
	/** Where the buffer ended at the time, which is as far as a `-1` holds. */
	searched_to: number;
}

/** @nodocs */
export interface CodeblockState {
	id: MdzNodeId;
	backtick_count: number;
	text_id: MdzNodeId | null;
	/**
	 * The indent of the opener line, 0 at the top level. A closer may be indented up to this much,
	 * and content lines lose up to this much of their indent.
	 */
	fence_indent: number;
	/** Global offset of the opening fence. */
	start: number;
}

/**
 * An open list level.
 *
 * @nodocs
 */
export interface MdzListLevel {
	/** The column of the level's first marker. A later one can be at another column. */
	indent: number;
	ordered: boolean;
}

/**
 * An open blockquote. Its content is a mini-document with its own parser state, `inner`. Each
 * quoted line loses one prefix level, and the rest of it, newline included, is fed to `inner`. The
 * opcodes that come out are forwarded with their offsets mapped to this state's.
 *
 * A deeper quote is opened by `inner`, so a state has at most one quote open. Ids need no mapping,
 * since `inner` counts on from this state's `next_id`. This state takes the count back when the
 * quote closes.
 *
 * @nodocs
 */
export interface MdzBlockquoteState {
	id: MdzNodeId;
	inner: MdzStreamParserState;
	/**
	 * Maps offsets in `inner`'s document to global ones, with a segment for each quoted line (see
	 * `mdz_remap_segments`).
	 */
	segments: Array<{ inner_start: number; source_start: number }>;
	/** Length of the text fed to `inner` so far. */
	inner_len: number;
	/**
	 * Where text nodes end in `inner`'s document, by their `text`, `append_text`, and `trim_text`
	 * opcodes. A `wrap` doesn't update it. An `append_text` with no `end` is forwarded with one
	 * computed from this, since the default ignores the prefixes that were stripped.
	 */
	text_inner_ends: Map<MdzNodeId, number>;
	/** The `indent` of the list level holding the quote, or `-1` at the top level. */
	item_indent: number;
}

/**
 * How many frames of each type are open, so `find_open` can skip walking the stack when there are
 * none.
 *
 * The end of an inline run reverts every span still open in it, so all of the counted frames belong
 * to the current run (see `is_run_boundary`).
 *
 * @nodocs
 */
export interface OpenInlineCounts {
	Bold: number;
	Italic: number;
	Strikethrough: number;
	Link: number;
}

/**
 * An auto-link being scanned. Its characters stream as plain text, and `complete_pending_url` wraps
 * that text in a link at the end.
 *
 * A path starts out confirmed, since its prefix is checked first. A URL scan can start
 * at an `h` that isn't a URL, and is confirmed once the whole `http://` or `https://` has matched.
 *
 * @nodocs
 */
export interface PendingUrl {
	url_text: string;
	/** Global offset. */
	start: number;
	link_type: 'external' | 'internal';
	confirmed: boolean;
	/** Whether `https://` can still match. Not used once `confirmed`. */
	viable_https: boolean;
	/** Whether `http://` can still match. Not used once `confirmed`. */
	viable_http: boolean;
	/**
	 * How many `(` are open inside a path that itself follows a `(`. Such a path ends at the `)`
	 * that would take this below zero. `-1` for every other link.
	 */
	paren_depth: number;
}

/**
 * A held line at the end of the buffer that some input leaves undecided: another `>` of an unbroken
 * marker run, and line whitespace. With `markers_only`, the only whitespace that does is one space
 * after a `>`.
 *
 * @nodocs
 */
export interface LineStartHold {
	markers_only: boolean;
	/** The last chars held, two at most, which say what a next `>` or space means. */
	tail: string;
}

/**
 * The mutable state of the streaming parser for one document. Each open blockquote has a state of
 * its own.
 *
 * @nodocs
 */
export interface MdzStreamParserState {
	buffer: string;
	pos: number;
	opcodes: Array<MdzOpcode>;
	next_id: MdzNodeId;
	stack: Array<StackEntry>;
	column: number;
	prev_char: number;
	/**
	 * The char before `prev_char`, for `is_path_boundary`. Only `consume_text_run` updates it, so
	 * it can be stale. That's enough, since it matters only after a `(`, and a `(` that comes right
	 * before a path is always consumed as text.
	 */
	before_prev_char: number;
	active_text_id: MdzNodeId | null;
	accumulated_text: string;
	/** Global offset. */
	accumulated_text_start: number;
	/**
	 * Global offset just past the accumulated text's source. The source is longer than the text
	 * when the indent of a list continuation line was stripped.
	 */
	accumulated_text_end: number;
	codeblock: CodeblockState | null;
	/**
	 * Open list levels, deepest last. While there are any, the main loop passes each newline
	 * outside a code block, quote, or table to `process_list_line`.
	 */
	list_levels: Array<MdzListLevel>;
	/** The open blockquote, or `null`. While it's set, all input goes through it. */
	blockquote: MdzBlockquoteState | null;
	/**
	 * How many quotes and list levels are around this document, plus the list levels open in it. The
	 * open `blockquote` counts only in its `inner`. Links and tags use the rest of
	 * `MAX_NESTING_DEPTH` (see `open_link_tag_depth`).
	 */
	block_depth: number;
	/**
	 * The open table, or `null`. While it's set, `process_table_line` takes each line as a body row
	 * or closes the table. `item_indent` is the `indent` of the list level holding the table,
	 * or `null` at the top level.
	 */
	table: { id: MdzNodeId; item_indent: number | null; cell_parser: MdzTableCellParser } | null;
	/**
	 * Whether the innermost list item's first inline run is open. The run's nodes go directly in
	 * the item, so `ensure_paragraph` does nothing. Later runs in the item get paragraphs.
	 */
	in_list_item_run: boolean;
	/**
	 * Global offset just past the marker of the last empty list item opened. An item that closes
	 * with no children uses this as its `end`, and only that item can.
	 */
	last_empty_item_end: number;
	/** Global offset of the start of `buffer`. */
	base_offset: number;
	/** The memos of `buffer_index_of` by needle, or `null` before the first search. */
	search_memo: Map<string, BufferSearchMemo> | null;
	open_counts: OpenInlineCounts;
	/**
	 * How many `Link`, `Element`, and `Component` frames are open. With `block_depth` it's capped at
	 * `MAX_NESTING_DEPTH`. This counts a tag as soon as it opens, while the lexer's `#depth` leaves
	 * out a tag that has no closer.
	 */
	open_link_tag_depth: number;
	/**
	 * Open `Element` and `Component` frames by tag name, so `try_close_tag` can skip walking the
	 * stack for a name that isn't open. `null` before the first tag.
	 */
	open_tag_counts: Map<string, number> | null;
	in_heading: boolean;
	/** Whether we're inside an optimistic inline Code container. */
	in_code: boolean;
	in_paragraph: boolean;
	pending_url: PendingUrl | null;
	/**
	 * Stack of text segments for heading ID computation.
	 * Each open container inside a heading pushes a new segment.
	 * On close: pop and append to parent (children's text is part of heading).
	 * On revert: pop, prepend replacement_text, append to parent
	 * (document order: delimiter text comes before children's text).
	 */
	heading_text_parts: Array<string>;
	/**
	 * Whether to drop blank lines at the current position, such as those at the start of the input
	 * or after a heading. It stays set across chunks until a line has content (see
	 * `skip_blank_region`).
	 */
	skip_blank_lines: boolean;
	/** Stack index of the open `Paragraph`, or `-1`. */
	paragraph_stack_idx: number;
	/**
	 * The last text node emitted or appended to, which `trim_trailing_newline` can still trim after
	 * `take_opcodes` has drained the queue. `null` once an open, close, or revert follows it.
	 */
	last_text_id: MdzNodeId | null;
	/** The hold recorded by `hold_line_start`, for `extend_line_start_hold`. `null` for any other. */
	line_start_hold: LineStartHold | null;
	/**
	 * Which chars leave the held end of the buffer undecided, for `extend_run_hold`. `null` when
	 * that isn't known.
	 */
	run_hold: ((char_code: number) => boolean) | null;
	/** Whether the text of `last_text_id` ends in a newline that can still be trimmed. */
	last_text_ended_with_newline: boolean;
	/**
	 * When `true`, the newline of `last_text_ended_with_newline` is the node's whole text, so
	 * trimming it empties the node.
	 */
	last_text_was_singleton_newline: boolean;
}

/**
 * @param block_depth - how many quotes and list levels are around the document
 * @nodocs
 */
export const create_state = (block_depth: number = 0): MdzStreamParserState => ({
	buffer: '',
	pos: 0,
	opcodes: [],
	next_id: 0,
	stack: [],
	column: 0,
	prev_char: -1,
	before_prev_char: -1,
	active_text_id: null,
	accumulated_text: '',
	accumulated_text_start: 0,
	accumulated_text_end: 0,
	codeblock: null,
	list_levels: [],
	blockquote: null,
	block_depth,
	table: null,
	in_list_item_run: false,
	last_empty_item_end: 0,
	base_offset: 0,
	search_memo: null,
	open_counts: { Bold: 0, Italic: 0, Strikethrough: 0, Link: 0 },
	open_link_tag_depth: 0,
	open_tag_counts: null,
	in_heading: false,
	in_code: false,
	in_paragraph: false,
	pending_url: null,
	heading_text_parts: [],
	skip_blank_lines: true,
	paragraph_stack_idx: -1,
	last_text_id: null,
	line_start_hold: null,
	run_hold: null,
	last_text_ended_with_newline: false,
	last_text_was_singleton_newline: false
});

/**
 * Records that the text from `pos` on is held as the start of a line. Call it only where
 * the line stays undecided through all the input that `LineStartHold` allows.
 *
 * @nodocs
 */
export const hold_line_start = (
	state: MdzStreamParserState,
	markers_only: boolean = false
): void => {
	const { buffer } = state;
	state.line_start_hold = {
		markers_only,
		tail: buffer.slice(Math.max(state.pos, buffer.length - 2))
	};
};

/**
 * Like `hold_line_start`, for a line that begins with a marker such as `-` or `#`. Does nothing
 * unless the buffer ends in line whitespace, since the marker itself has a bounded length.
 *
 * @nodocs
 */
export const hold_marker = (state: MdzStreamParserState): void => {
	if (is_line_whitespace(state.buffer.charCodeAt(state.buffer.length - 1))) hold_line_start(state);
};

/**
 * Adds `chunk` to the buffer when it can't end the current `line_start_hold`, and returns whether
 * it did. This saves scanning the held text again on every chunk, which is quadratic in a long run
 * of `>` or whitespace that arrives in small ones.
 *
 * @nodocs
 */
export const extend_line_start_hold = (state: MdzStreamParserState, chunk: string): boolean => {
	const hold = state.line_start_hold;
	if (hold === null) return false;
	let before = hold.tail.length > 1 ? hold.tail.charCodeAt(0) : -1;
	let last = hold.tail.charCodeAt(hold.tail.length - 1);
	for (let i = 0; i < chunk.length; i++) {
		const c = chunk.charCodeAt(i);
		const extends_hold =
			c === RIGHT_ANGLE
				? last === RIGHT_ANGLE || (last === SPACE && before === RIGHT_ANGLE)
				: hold.markers_only
					? c === SPACE && last === RIGHT_ANGLE
					: is_line_whitespace(c);
		if (!extends_hold) return false;
		before = last;
		last = c;
	}
	hold.tail = (hold.tail + chunk).slice(-2);
	state.buffer += chunk;
	return true;
};

/**
 * Adds `chunk` to the buffer when every char of it extends the current `run_hold`, and returns
 * whether it did. Like `extend_line_start_hold`, for a tag held inside a name or a run of spaces.
 *
 * @nodocs
 */
export const extend_run_hold = (state: MdzStreamParserState, chunk: string): boolean => {
	const extends_run = state.run_hold;
	if (extends_run === null) return false;
	for (let i = 0; i < chunk.length; i++) {
		if (!extends_run(chunk.charCodeAt(i))) return false;
	}
	state.buffer += chunk;
	return true;
};

/** @nodocs */
export const alloc_id = (state: MdzStreamParserState): MdzNodeId => state.next_id++;

/**
 * Push a frame and count it. Emit its `open` first, since `emit` takes the top frame as the parent.
 *
 * @nodocs
 */
export const push_stack_entry = (
	state: MdzStreamParserState,
	id: MdzNodeId,
	node_type: MdzNodeTypeContainer,
	start: number,
	delimiter: string = '',
	tag_name?: string
): void => {
	state.stack.push({
		id,
		node_type,
		delimiter,
		tag_name,
		has_children: false,
		has_non_whitespace_content: false,
		start
	});
	if (node_type === 'Paragraph') {
		state.paragraph_stack_idx = state.stack.length - 1;
	} else {
		bump_open_count(state, node_type, 1);
	}
	if (tag_name !== undefined) {
		const counts = (state.open_tag_counts ??= new Map());
		counts.set(tag_name, (counts.get(tag_name) ?? 0) + 1);
	}
	// Link/Element/Component contribute to the nesting-depth cap (tag_name is
	// set for Element/Component only, so `Link || tag_name` is exactly the three)
	if (node_type === 'Link' || tag_name !== undefined) state.open_link_tag_depth++;
};

/**
 * Adjusts `open_counts` for the types that it counts. The static keys are deliberate, for speed.
 */
const bump_open_count = (
	state: MdzStreamParserState,
	node_type: MdzNodeTypeContainer,
	delta: number
): void => {
	const counts = state.open_counts;
	if (node_type === 'Bold') counts.Bold += delta;
	else if (node_type === 'Italic') counts.Italic += delta;
	else if (node_type === 'Strikethrough') counts.Strikethrough += delta;
	else if (node_type === 'Link') counts.Link += delta;
};

/**
 * Pop the top frame and uncount it. Only `revert_failed_close` removes a frame any other way.
 *
 * @nodocs
 */
export const pop_stack_entry = (state: MdzStreamParserState): StackEntry => {
	const entry = state.stack.pop()!;
	bump_open_count(state, entry.node_type, -1);
	if (entry.tag_name !== undefined) {
		const counts = state.open_tag_counts!;
		// drop zero-count keys so a long stream of many distinct tag names can't
		// grow the map unboundedly — the `!counts.get(name)` bail in `try_close_tag`
		// treats a missing key and a 0 count identically, so this is behavior-neutral
		const remaining = counts.get(entry.tag_name)! - 1;
		if (remaining === 0) counts.delete(entry.tag_name);
		else counts.set(entry.tag_name, remaining);
	}
	if (entry.node_type === 'Link' || entry.tag_name !== undefined) state.open_link_tag_depth--;
	return entry;
};

/** Marks the open `Paragraph`, if there is one, as having content, so that it isn't discarded. */
const mark_paragraph_non_whitespace = (state: MdzStreamParserState): void => {
	if (state.paragraph_stack_idx === -1) return;
	state.stack[state.paragraph_stack_idx]!.has_non_whitespace_content = true;
};

/**
 * The global offset of a local position.
 *
 * @nodocs
 */
export const offset = (state: MdzStreamParserState, pos: number = state.pos): number =>
	state.base_offset + pos;

/** Seals the last text run, so that `trim_trailing_newline` can't target it. */
const seal_text_run = (state: MdzStreamParserState): void => {
	state.last_text_id = null;
	state.last_text_ended_with_newline = false;
	state.last_text_was_singleton_newline = false;
};

/**
 * `String#indexOf` over `state.buffer`, memoized in `memo`, with local positions. The twin of the
 * lexer's `#index_of`, for a buffer that grows.
 *
 * A held candidate searches for its closer again on every chunk. When the last search for the needle
 * started no later than `from` and found nothing, only the text appended since is scanned, starting
 * `needle.length - 1` back to catch a needle split between chunks. When it started after `from`,
 * the text before its start is scanned first, and a needle found there leaves the memo as it is.
 */
const memo_index_of = (
	state: MdzStreamParserState,
	memo: BufferSearchMemo,
	needle: string,
	from: number
): number => {
	const global_from = state.base_offset + from;
	const global_end = state.base_offset + state.buffer.length;
	if (memo.from <= global_from) {
		if (memo.result >= global_from) return memo.result - state.base_offset;
		if (memo.result === -1) {
			if (memo.searched_to >= global_end) return -1; // nothing appended since
			const rescan_from = Math.max(global_from, memo.searched_to - (needle.length - 1));
			const local_from = rescan_from - state.base_offset;
			const result = state.buffer.indexOf(needle, local_from);
			if (mdz_debug_work.enabled) {
				mdz_debug_work.total += (result === -1 ? state.buffer.length : result) - local_from;
			}
			memo.from = global_from;
			memo.result = result === -1 ? -1 : state.base_offset + result;
			memo.searched_to = global_end;
			return result;
		}
		// found result already behind `from` — fall through to a fresh scan
	} else {
		const memo_from = memo.from - state.base_offset;
		// the slice ends where a match would have to start at or after `memo_from`
		const early = state.buffer.slice(from, memo_from + needle.length - 1).indexOf(needle);
		if (mdz_debug_work.enabled) {
			mdz_debug_work.total += early === -1 ? memo_from - from : early;
		}
		return early === -1 ? memo_index_of(state, memo, needle, memo_from) : from + early;
	}
	const result = state.buffer.indexOf(needle, from);
	if (mdz_debug_work.enabled) {
		mdz_debug_work.total += (result === -1 ? state.buffer.length : result) - from;
	}
	memo.from = global_from;
	memo.result = result === -1 ? -1 : state.base_offset + result;
	memo.searched_to = global_end;
	return result;
};

/**
 * Search the buffer from the local position `from`, with a memo for each needle (see
 * `memo_index_of`). Returns a local position, or `-1`.
 *
 * @nodocs
 */
export const buffer_index_of = (
	state: MdzStreamParserState,
	needle: string,
	from: number
): number => {
	const map = (state.search_memo ??= new Map());
	let memo = map.get(needle);
	if (memo === undefined) {
		// "scanned [0, 0), found nothing" — memo_index_of handles the full scan
		memo = { from: 0, result: -1, searched_to: 0 };
		map.set(needle, memo);
	}
	return memo_index_of(state, memo, needle, from);
};

/**
 * Queue an opcode, and update what depends on it: the parent frame's content flags, the last text
 * run, and the heading's text for its id.
 *
 * @nodocs
 */
export const emit = (state: MdzStreamParserState, op: MdzOpcode): void => {
	state.opcodes.push(op);
	// mark the innermost container as having children
	if (op.type === 'text' || op.type === 'append_text' || op.type === 'void') {
		const top = state.stack[state.stack.length - 1];
		if (top) {
			top.has_children = true;
			// propagate non-whitespace marker to the nearest Paragraph so
			// whitespace-only paragraphs can be discarded at close — the O(1)
			// no-paragraph check runs first so codeblock/table-cell emissions
			// (never inside a Paragraph) skip the content scan entirely. Inline
			// code counts even when blank, as in the sync parser
			if (
				op.type === 'void' ||
				(op.type === 'text' && op.text_type === 'Code') ||
				(state.paragraph_stack_idx !== -1 && has_non_whitespace(op.content))
			) {
				mark_paragraph_non_whitespace(state);
			}
		}
	} else if (op.type === 'open') {
		// opening a child container counts as content for the parent
		const parent = state.stack[state.stack.length - 1];
		if (parent) {
			// `close_paragraph` marks the parent of a paragraph that isn't discarded
			if (op.node_type !== 'Paragraph') parent.has_children = true;
			mark_paragraph_non_whitespace(state);
		}
	} else if (op.type === 'wrap') {
		// retroactive Link wrap of a text node — the resulting Link is non-whitespace
		mark_paragraph_non_whitespace(state);
	}
	if (op.type === 'text') {
		state.last_text_id = op.id;
		state.last_text_ended_with_newline = op.content.endsWith('\n');
		state.last_text_was_singleton_newline = op.content === '\n';
	} else if (op.type === 'append_text') {
		state.last_text_id = op.id;
		state.last_text_ended_with_newline = op.content.endsWith('\n');
		// the node already had text, except maybe in a list item's fence, whose text is never trimmed
		state.last_text_was_singleton_newline = false;
	} else if (op.type === 'open' || op.type === 'close' || op.type === 'revert') {
		seal_text_run(state);
	}
	// track text content for heading ID computation
	if (state.in_heading && state.heading_text_parts.length > 0) {
		if (op.type === 'text' || op.type === 'append_text') {
			state.heading_text_parts[state.heading_text_parts.length - 1] += op.content;
		} else if (op.type === 'open') {
			state.heading_text_parts.push('');
		} else if (op.type === 'close') {
			if (state.heading_text_parts.length > 1) {
				const child_text = state.heading_text_parts.pop()!;
				state.heading_text_parts[state.heading_text_parts.length - 1] += child_text;
			}
		} else if (op.type === 'revert') {
			if (state.heading_text_parts.length > 1) {
				const child_text = state.heading_text_parts.pop()!;
				state.heading_text_parts[state.heading_text_parts.length - 1] +=
					(op.replacement_text || '') + child_text;
			}
		}
	}
};

/**
 * Add to the text that `flush_text` will emit.
 *
 * @param start_offset - global offset of `text`
 * @nodocs
 */
export const accumulate_text = (
	state: MdzStreamParserState,
	text: string,
	start_offset: number
): void => {
	if (state.accumulated_text.length === 0) {
		state.accumulated_text_start = start_offset;
	}
	state.accumulated_text += text;
	state.accumulated_text_end = start_offset + text.length;
};

/**
 * Extend the accumulated text's source span to the global offset `end`, past an indent that was
 * stripped. The sync parser also counts such an indent in the text before it.
 *
 * @nodocs
 */
export const extend_accumulated_end = (state: MdzStreamParserState, end: number): void => {
	state.accumulated_text_end = end;
};

/**
 * Emit the accumulated text. It joins the active text node when there is one, and otherwise starts
 * a new node, opening a paragraph if it needs one.
 *
 * @nodocs
 */
export const flush_text = (state: MdzStreamParserState): void => {
	if (state.accumulated_text.length === 0) return;
	if (state.active_text_id !== null) {
		emit(state, {
			type: 'append_text',
			id: state.active_text_id,
			content: state.accumulated_text,
			end: state.accumulated_text_end
		});
	} else {
		ensure_paragraph(state);
		const id = alloc_id(state);
		const start = state.accumulated_text_start;
		emit(state, {
			type: 'text',
			id,
			content: state.accumulated_text,
			text_type: 'Text',
			start,
			end: state.accumulated_text_end
		});
		state.active_text_id = id;
	}
	state.accumulated_text = '';
};

/**
 * Open a `Paragraph`, unless inline content already has a place to go: an open paragraph or
 * heading, or a list item's first run.
 *
 * @nodocs
 */
export const ensure_paragraph = (state: MdzStreamParserState): void => {
	if (state.in_heading || state.in_paragraph || state.in_list_item_run) return;
	const id = alloc_id(state);
	const start = offset(state);
	emit(state, { type: 'open', id, node_type: 'Paragraph', start });
	push_stack_entry(state, id, 'Paragraph', start);
	state.in_paragraph = true;
};

/**
 * Whether a frame bounds an inline run, which no span crosses. A list item does, since its first
 * run has no paragraph around it.
 *
 * @nodocs
 */
export const is_run_boundary = (node_type: MdzNodeTypeContainer): boolean =>
	node_type === 'Paragraph' || node_type === 'Heading' || node_type === 'ListItem';

/**
 * The stack index of the innermost open frame of a type in the current run, or `-1`.
 *
 * @nodocs
 */
export const find_open = (state: MdzStreamParserState, type: keyof OpenInlineCounts): number => {
	const counts = state.open_counts;
	const count =
		type === 'Bold'
			? counts.Bold
			: type === 'Italic'
				? counts.Italic
				: type === 'Strikethrough'
					? counts.Strikethrough
					: counts.Link;
	if (count === 0) return -1;
	for (let i = state.stack.length - 1; i >= 0; i--) {
		const entry = state.stack[i]!;
		if (entry.node_type === type) return i;
		if (is_run_boundary(entry.node_type)) return -1;
	}
	return -1;
};

/**
 * Revert every frame above `target_idx`, all of which must be inline. Call `flush_text` first.
 *
 * @nodocs
 */
export const revert_above = (state: MdzStreamParserState, target_idx: number): void => {
	while (state.stack.length - 1 > target_idx) {
		const entry = pop_stack_entry(state);
		if (entry.node_type === 'Code') state.in_code = false;
		emit(state, {
			type: 'revert',
			id: entry.id,
			replacement_text: entry.delimiter,
			start: entry.start
		});
	}
	state.active_text_id = null;
};

/**
 * Revert one open inline frame that may not be the innermost. The frames above it stay open.
 *
 * This is how a span is dropped as soon as it's known to fail, such as at a first closer candidate
 * that can't close it. `mdz_parse` never opens such a span, so leaving it open would let it affect
 * how the text after it parses.
 *
 * It queues the opcode without `emit`, whose heading bookkeeping assumes that the innermost frame
 * reverts.
 *
 * @nodocs
 */
export const revert_failed_close = (state: MdzStreamParserState, stack_idx: number): void => {
	flush_text(state);
	const entry = state.stack[stack_idx]!;
	const frames_above = state.stack.length - 1 - stack_idx;
	state.stack.splice(stack_idx, 1);
	bump_open_count(state, entry.node_type, -1);
	if (entry.tag_name !== undefined) {
		const counts = state.open_tag_counts!;
		// as in `pop_stack_entry`
		const remaining = counts.get(entry.tag_name)! - 1;
		if (remaining === 0) counts.delete(entry.tag_name);
		else counts.set(entry.tag_name, remaining);
	}
	// no caller passes a `Link`, but the count stays right if one does
	if (entry.node_type === 'Link' || entry.tag_name !== undefined) state.open_link_tag_depth--;
	state.opcodes.push({
		type: 'revert',
		id: entry.id,
		replacement_text: entry.delimiter,
		start: entry.start
	});
	// structural opcode seals the prior text run (mirrors `emit`)
	seal_text_run(state);
	// heading slug bookkeeping: fold the reverted frame's segment into its
	// parent segment, delimiter text first (document order)
	if (state.in_heading && state.heading_text_parts.length > 1) {
		const seg_idx = state.heading_text_parts.length - 1 - frames_above;
		if (seg_idx >= 1) {
			const seg = state.heading_text_parts.splice(seg_idx, 1)[0]!;
			state.heading_text_parts[seg_idx - 1] += entry.delimiter + seg;
		}
	}
	state.active_text_id = null;
};

/**
 * Drop one trailing newline from the current block's text, with a `trim_text` when it was already
 * emitted.
 *
 * @nodocs
 */
export const trim_trailing_newline = (state: MdzStreamParserState): void => {
	if (state.accumulated_text.endsWith('\n')) {
		state.accumulated_text = state.accumulated_text.slice(0, -1);
		return;
	}
	if (state.last_text_id === null || !state.last_text_ended_with_newline) return;
	emit(state, { type: 'trim_text', id: state.last_text_id, count: 1 });
	// if this trim empties a singleton text node, clear active_text_id so
	// subsequent content doesn't merge into a deleted node via append_text
	if (state.last_text_was_singleton_newline) {
		state.active_text_id = null;
	}
	// after trim, the prior text no longer ends in \n — guard against re-trim
	state.last_text_ended_with_newline = false;
	state.last_text_was_singleton_newline = false;
};

/**
 * Close the open paragraph, if there is one, and revert the spans still open in it. Call
 * `flush_text` first.
 *
 * @nodocs
 */
export const close_paragraph = (state: MdzStreamParserState): void => {
	// find and close the paragraph on the stack
	for (let i = state.stack.length - 1; i >= 0; i--) {
		if (state.stack[i]!.node_type === 'Paragraph') {
			// before the reverts, which would seal the text run
			trim_trailing_newline(state);
			revert_above(state, i);
			const entry = pop_stack_entry(state);
			const discard = !entry.has_non_whitespace_content;
			const parent = state.stack[state.stack.length - 1];
			if (parent && !discard) parent.has_children = true;
			emit(
				state,
				discard
					? { type: 'close', id: entry.id, end: offset(state), discard: true }
					: { type: 'close', id: entry.id, end: offset(state) }
			);
			state.active_text_id = null;
			state.in_paragraph = false;
			state.paragraph_stack_idx = -1;
			return;
		}
	}
};

/**
 * Close the open heading with the id made from its text, and revert the spans still open in it.
 * Call `flush_text` first.
 *
 * @nodocs
 */
export const close_heading = (state: MdzStreamParserState): void => {
	// find the heading frame and revert the open inlines above it (before
	// clearing in_heading, so revert replacement text is captured in
	// heading_text_parts)
	let heading_idx = -1;
	for (let i = state.stack.length - 1; i >= 0; i--) {
		if (state.stack[i]!.node_type === 'Heading') {
			heading_idx = i;
			break;
		}
	}
	if (heading_idx !== -1) {
		revert_above(state, heading_idx);
	}
	// compute heading ID from accumulated text before clearing heading state
	const heading_text = state.heading_text_parts.join('');
	state.heading_text_parts = [];
	state.in_heading = false;
	if (heading_idx === -1) return;
	const heading_id = mdz_heading_id_from_text(heading_text);
	// the heading is now the top of the stack
	const entry = pop_stack_entry(state);
	emit(state, { type: 'close', id: entry.id, end: offset(state), heading_id });
	state.active_text_id = null;
};

/**
 * Close a fence that is still open at the end of the input. At the top level its content loses one
 * trailing newline, as it does before a closer.
 *
 * @nodocs
 */
export const close_codeblock_at_eof = (state: MdzStreamParserState): void => {
	if (!state.codeblock) return;
	// in an item, `process_codeblock_in_item` has already left out the last line's newline
	if (state.codeblock.fence_indent === 0) {
		trim_trailing_newline(state);
	}
	emit(state, { type: 'close', id: state.codeblock.id, end: offset(state) });
	state.codeblock = null;
};

/**
 * End the innermost list item's first inline run, if it's open, and revert the spans still open in
 * it. The item stays open for block children.
 *
 * @nodocs
 */
export const seal_list_item_run = (state: MdzStreamParserState): void => {
	if (!state.in_list_item_run) return;
	flush_text(state);
	for (let i = state.stack.length - 1; i >= 0; i--) {
		if (state.stack[i]!.node_type === 'ListItem') {
			revert_above(state, i);
			break;
		}
	}
	state.in_list_item_run = false;
	state.active_text_id = null;
};

/**
 * End the current inline run in a list, if there is one, whether it's in a paragraph or is the
 * item's first.
 *
 * @nodocs
 */
export const close_list_run = (state: MdzStreamParserState): void => {
	if (state.in_paragraph) {
		flush_text(state);
		close_paragraph(state);
	} else {
		seal_list_item_run(state);
	}
};

/**
 * Close the innermost list item. Its inline run must be closed already (`close_list_run`).
 *
 * @nodocs
 */
export const close_list_item = (state: MdzStreamParserState): void => {
	const entry = pop_stack_entry(state);
	emit(state, {
		type: 'close',
		id: entry.id,
		end: entry.has_children ? offset(state) : state.last_empty_item_end
	});
	state.active_text_id = null;
};

/**
 * Close the deepest list level: its open item, whose inline run must be closed already, and then
 * the list.
 *
 * @nodocs
 */
export const close_list_level = (state: MdzStreamParserState): void => {
	close_list_item(state);
	const entry = pop_stack_entry(state);
	emit(state, { type: 'close', id: entry.id, end: offset(state) });
	state.list_levels.pop();
	state.block_depth--;
};

/**
 * Close every open list level. An open paragraph in the innermost item must be closed first.
 *
 * @nodocs
 */
export const close_all_list_levels = (state: MdzStreamParserState): void => {
	if (state.list_levels.length === 0) return;
	seal_list_item_run(state);
	while (state.list_levels.length > 0) {
		close_list_level(state);
	}
};

/**
 * Close the paragraph before a blank line. `pos` stays on the newline, which the main loop drops
 * with the blank lines (`skip_blank_lines`).
 *
 * @nodocs
 */
export const handle_paragraph_break = (state: MdzStreamParserState): void => {
	flush_text(state);
	close_paragraph(state);
	state.skip_blank_lines = true;
	state.column = 0;
	state.prev_char = NEWLINE;
};
