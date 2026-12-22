/**
 * Inline-formatting handlers (bold, italic, strikethrough, inline code)
 * for the streaming mdz parser.
 *
 * @module
 */

import {
	BACKTICK,
	NEWLINE,
	RIGHT_ANGLE,
	UNDERSCORE,
	is_delimiter_inner_blocker,
	is_delimiter_outer_blocker,
	is_line_whitespace,
	mdz_blockquote_line_has_content,
	mdz_match_blockquote_prefix
} from './mdz_helpers.ts';
import {
	type MdzStreamParserState,
	accumulate_text,
	alloc_id,
	buffer_index_of,
	emit,
	ensure_paragraph,
	flush_text,
	is_run_boundary,
	offset,
	pop_stack_entry,
	push_stack_entry,
	revert_above
} from './mdz_stream_parser_state.ts';
import { match_fence_opener, match_list_marker } from './mdz_stream_parser_list.ts';
import { consume_delimiter_as_text } from './mdz_stream_parser_text.ts';

/**
 * Whether a paragraph break lies in `[from, to)`: a newline, optional whitespace, and another
 * newline. The twin of the lexer's `#has_paragraph_break_between`.
 *
 * @param to - the position of a char that isn't whitespace, so a break can't extend past it
 */
const has_paragraph_break_between = (buffer: string, from: number, to: number): boolean => {
	for (let i = from; i < to - 1; i++) {
		if (buffer.charCodeAt(i) === NEWLINE) {
			let j = i + 1;
			while (j < to && is_line_whitespace(buffer.charCodeAt(j))) {
				j++;
			}
			if (j < to && buffer.charCodeAt(j) === NEWLINE) {
				return true;
			}
			i = j - 1; // skip the scanned whitespace run (loop increment lands on j)
		}
	}
	return false;
};

/**
 * The index of the first newline in `[from, to)`, or -1. An `indexOf` would scan to the end of the
 * line for every candidate, which is quadratic on a long line of them.
 */
const index_of_newline_before = (buffer: string, from: number, to: number): number => {
	for (let i = from; i < to; i++) {
		if (buffer.charCodeAt(i) === NEWLINE) return i;
	}
	return -1;
};

/**
 * Whether the current inline run ends in `[from, to)`, so that a closer at `to` is out of reach.
 * Outside a list, a paragraph break ends it. In a list, so does a line that isn't a continuation,
 * such as one that starts an item, a fence, or a quote.
 *
 * A line cut off by the end of the buffer counts as no boundary. That can let a span open that
 * shouldn't, and the end of the run reverts it. The same goes for a table in a list item, and for
 * any block that interrupts a paragraph outside a list: neither is checked.
 *
 * @param to - the position of a delimiter. Looking no further than the first one keeps the scans
 *   for successive openers from overlapping
 */
const has_run_boundary_between = (
	state: MdzStreamParserState,
	from: number,
	to: number,
	forced: boolean
): boolean => {
	const { buffer } = state;
	if (state.list_levels.length === 0) {
		return has_paragraph_break_between(buffer, from, to);
	}
	const deepest_indent = state.list_levels[state.list_levels.length - 1]!.indent;
	let i = index_of_newline_before(buffer, from, to);
	while (i !== -1) {
		const line_start = i + 1;
		let j = line_start;
		while (j < buffer.length && is_line_whitespace(buffer.charCodeAt(j))) {
			j++;
		}
		if (j >= buffer.length) return false; // unresolved line (only reachable while streaming)
		if (buffer.charCodeAt(j) === NEWLINE) return true; // blank line ends the run
		if (j - line_start <= deepest_indent) return true; // sibling, dedent, or list end
		const marker = match_list_marker(state, j, forced);
		if (marker === 'pending') return false;
		if (marker !== null && !marker.empty && (!marker.ordered || marker.number === 1)) {
			return true; // a nested list opens
		}
		if (buffer.charCodeAt(j) === BACKTICK) {
			const fence = match_fence_opener(state, j, forced);
			if (fence === 'pending') return false;
			if (fence !== null) return true; // a fence opener interrupts the run
		}
		if (buffer.charCodeAt(j) === RIGHT_ANGLE) {
			const prefix = mdz_match_blockquote_prefix(buffer, j, forced);
			if (prefix === 'pending') return false;
			if (prefix !== null) {
				const has_content = mdz_blockquote_line_has_content(buffer, prefix.content_start, forced);
				if (has_content === 'pending') return false;
				if (has_content) return true; // a quote opener interrupts the run
			}
		}
		i = index_of_newline_before(buffer, j, to); // continuation — classify the next line
	}
	return false;
};

// -- Emphasis delimiters (`**` bold, `_` italic, `~~` strikethrough) --

/**
 * Whether the emphasis delimiter at `pos` may open a span. The twin of the lexer's
 * `#can_open_delimiter`. The chars on each side decide first (`is_delimiter_outer_blocker`,
 * `is_delimiter_inner_blocker`), and then `scan_closer_boundary`. When that is `'pending'` the span
 * opens anyway, unless `forced`.
 *
 * @returns `null` to hold for the char after the delimiter
 */
const can_open_delimiter = (
	state: MdzStreamParserState,
	delimiter: '**' | '~~' | '_',
	forced: boolean
): boolean | null => {
	if (state.prev_char !== -1 && is_delimiter_outer_blocker(state.prev_char, delimiter)) {
		return false;
	}
	const after = state.pos + delimiter.length;
	// at EOF with only the delimiter left it can never close; while streaming
	// the next char decides the inner boundary
	if (after >= state.buffer.length) return forced ? false : null;
	if (is_delimiter_inner_blocker(state.buffer.charCodeAt(after))) return false;
	const closer = scan_closer_boundary(state, delimiter, forced);
	return !(closer === 'rejected' || (forced && closer === 'pending'));
};

// -- Bold / strikethrough (doubled-delimiter inlines) --

/**
 * Open a `**` or `~~` span, or consume the delimiter as text when it can't open one. Returns
 * `false` to hold. Call this only when no span of the same type is open.
 *
 * @nodocs
 */
export const try_double_delimiter = (
	state: MdzStreamParserState,
	delimiter: '**' | '~~',
	node_type: 'Bold' | 'Strikethrough',
	forced = false
): boolean => {
	// we know we're at the doubled delimiter (the caller checked both chars)
	// and there's no matching open container
	const can_open = can_open_delimiter(state, delimiter, forced);
	if (can_open === null) return false; // hold for the char after the delimiter
	if (!can_open) {
		consume_delimiter_as_text(state, delimiter);
		return true;
	}

	flush_text(state);
	ensure_paragraph(state);

	const id = alloc_id(state);
	const start = offset(state);
	emit(state, { type: 'open', id, node_type, start });
	push_stack_entry(state, id, node_type, start, delimiter);
	state.active_text_id = null;
	state.pos += 2;
	state.column += 2;
	state.prev_char = delimiter.charCodeAt(1);
	return true;
};

// -- Italic (single-delimiter inline) --

/**
 * The `_` counterpart of `try_double_delimiter`.
 *
 * @nodocs
 */
export const try_italic = (state: MdzStreamParserState, forced = false): boolean => {
	const can_open = can_open_delimiter(state, '_', forced);
	if (can_open === null) return false; // hold for the char after the delimiter
	if (!can_open) {
		consume_delimiter_as_text(state, '_');
		return true;
	}

	flush_text(state);
	ensure_paragraph(state);

	const id = alloc_id(state);
	const start = offset(state);
	emit(state, { type: 'open', id, node_type: 'Italic', start });
	push_stack_entry(state, id, 'Italic', start, '_');
	state.active_text_id = null;
	state.pos++;
	state.column++;
	state.prev_char = UNDERSCORE;
	return true;
};

// -- Delimiter close (bold/italic/strikethrough) --

/**
 * Whether the delimiter at `pos` may close its span. The twin of the lexer's
 * `#can_close_delimiter`. The end of the buffer counts as a valid boundary, so before the input has
 * ended, call this only once the next char is there.
 *
 * @nodocs
 */
export const check_close_boundary = (state: MdzStreamParserState, delimiter: string): boolean => {
	if (is_delimiter_inner_blocker(state.prev_char)) return false;
	const next_pos = state.pos + delimiter.length;
	return (
		next_pos >= state.buffer.length ||
		!is_delimiter_outer_blocker(state.buffer.charCodeAt(next_pos), delimiter)
	);
};

/**
 * Close the emphasis span at `stack_idx` with the delimiter at `pos`, reverting any span still open
 * inside it. A span with nothing in it, like `****`, becomes text.
 *
 * @nodocs
 */
export const close_delimiter = (state: MdzStreamParserState, stack_idx: number): boolean => {
	flush_text(state);
	// revert anything between the container and the top of the stack
	revert_above(state, stack_idx);
	const entry = pop_stack_entry(state);
	const { delimiter } = entry;
	// check for empty container — revert to literal text instead of closing
	if (!entry.has_children) {
		emit(state, {
			type: 'revert',
			id: entry.id,
			replacement_text: delimiter,
			start: entry.start
		});
		accumulate_text(state, delimiter, offset(state));
	} else {
		emit(state, { type: 'close', id: entry.id, end: offset(state) + delimiter.length });
	}
	state.active_text_id = null;
	state.pos += delimiter.length;
	state.column += delimiter.length;
	state.prev_char = delimiter.charCodeAt(delimiter.length - 1);
	return true;
};

/**
 * Check the first possible closer of the emphasis delimiter at `pos`.
 *
 * - `'confirmed'`: it can close a span
 * - `'rejected'`: a char beside it blocks it, and the opener is text, since only the first closer
 *   counts
 * - `'pending'`: the buffer has none, or the inline run ends before it
 *
 * The search needs no memo. Each one stops at the next occurrence of the delimiter, which is where
 * the next search would start.
 *
 * @nodocs
 */
export const scan_closer_boundary = (
	state: MdzStreamParserState,
	delimiter: string,
	forced = false
): 'confirmed' | 'rejected' | 'pending' => {
	const search_start = state.pos + delimiter.length;
	const buffer = state.buffer;
	const delim_pos = buffer.indexOf(delimiter, search_start);
	if (delim_pos === -1) return 'pending'; // no closer in buffer
	// check for a run boundary before the delimiter (delimiters are never \n,
	// so a relevant boundary lies entirely within [search_start, delim_pos))
	if (has_run_boundary_between(state, search_start, delim_pos, forced)) {
		return 'pending'; // the run ends first
	}
	// inner boundary: a closer can't follow whitespace
	if (is_delimiter_inner_blocker(buffer.charCodeAt(delim_pos - 1))) return 'rejected';
	// outer boundary: the char after the closer
	const after_pos = delim_pos + delimiter.length;
	if (after_pos < buffer.length) {
		return is_delimiter_outer_blocker(buffer.charCodeAt(after_pos), delimiter)
			? 'rejected'
			: 'confirmed';
	}
	// closer at end of buffer — treat as confirmed, consistent with
	// check_close_boundary which also assumes a boundary at buffer end
	return 'confirmed';
};

// -- Inline code --

/** @nodocs */
export const try_code = (state: MdzStreamParserState, forced = false): boolean => {
	const start = state.pos;
	const search_start = start + 1; // past opening backtick

	// compute search boundary: don't scan past open formatting delimiters
	const search_limit = code_search_limit(state, search_start);

	// find the first closing backtick or newline (memoized — a candidate that
	// holds under open formatting re-enters here on every feed, and a raw scan
	// would re-cover the same growing region each time, going quadratic on a
	// single long line)
	const close_pos = buffer_index_of(state, '`', search_start);
	const newline_pos = buffer_index_of(state, '\n', search_start);
	const terminator =
		close_pos !== -1 && (newline_pos === -1 || close_pos < newline_pos) ? close_pos : newline_pos;

	if (terminator !== -1 && terminator < search_limit) {
		if (terminator === close_pos) {
			// found close
			const content = state.buffer.slice(search_start, terminator);
			if (content.length === 0) {
				// empty code — treat as text
				consume_delimiter_as_text(state, '``');
				return true;
			}
			flush_text(state);
			ensure_paragraph(state);
			const id = alloc_id(state);
			emit(state, {
				type: 'text',
				id,
				content,
				text_type: 'Code',
				start: offset(state, start),
				end: offset(state, terminator + 1)
			});
			state.active_text_id = null;
			state.pos = terminator + 1;
			state.column += terminator + 1 - start;
			state.prev_char = BACKTICK;
			return true;
		}
		// newline before any close — inline code can't span lines
		consume_delimiter_as_text(state, '`');
		return true;
	}

	// hit search limit (open formatting delimiter boundary) — treat backtick as
	// text. This is the documented divergence of code after an unclosed span: when the
	// bounding frame is a wrongly-optimistic span (its failed closer not yet
	// processed), the one-shot parse rejects that span and scans unbounded —
	// see the `MdzStreamParser` TSDoc and the parity suite's expected-divergence
	// battery
	if (search_limit < state.buffer.length) {
		consume_delimiter_as_text(state, '`');
		return true;
	}

	// buffer ended without close or newline.
	// At EOF the buffer is complete, so no closer can ever arrive — the
	// backtick is literal text, matching the one-shot parse's unclosed
	// fallback (an optimistic open here would strand an unclosable Code).
	if (forced) {
		consume_delimiter_as_text(state, '`');
		return true;
	}
	// If formatting is on the stack, hold — the formatting delimiter might appear
	// in the next chunk between the backtick and its closer, and going optimistic
	// would make the code span consume the formatting closer as raw text.
	if (has_inline_formatting_on_stack(state)) {
		return false; // hold for more input
	}

	// no formatting on stack — open Code optimistically.
	// Content streams via text/append_text inside the container.
	// Closes on matching backtick, reverts on newline.
	flush_text(state);
	ensure_paragraph(state);
	const id = alloc_id(state);
	const code_start = offset(state, start);
	emit(state, { type: 'open', id, node_type: 'Code', start: code_start });
	push_stack_entry(state, id, 'Code', code_start, '`');
	state.in_code = true;
	state.active_text_id = null;
	state.pos = start + 1; // past opening backtick
	state.column++;
	state.prev_char = BACKTICK;
	return true;
};

/**
 * Where the search for a code span's closer has to stop: at the nearest closer of an open emphasis
 * span or tag, or at the end of the buffer. An open link doesn't limit it.
 *
 * @nodocs
 */
export const code_search_limit = (state: MdzStreamParserState, from: number): number => {
	let limit = state.buffer.length;
	for (let s = state.stack.length - 1; s >= 0; s--) {
		const entry = state.stack[s]!;
		if (is_run_boundary(entry.node_type)) break;
		const delimiter = entry.delimiter;
		if (!delimiter) continue;
		// an open Link contributes no bound: the sync lexer never narrows its
		// scan bound to a link's `]` (the link children loop checks `]` only
		// between children), so a code span may swallow `]` and the link still
		// completes on a later one — in "[a `b ] c`](/u)" the `]` sits inside
		// the code span in both parsers
		if (entry.node_type === 'Link') continue;
		// for tags the stored delimiter is the opening form (kept for revert
		// replacement text) — the scan must stop at the closing form, so the
		// code span can't swallow the enclosing tag's closer (parity with the
		// sync lexer's per-iteration `#max_search_index` narrowing)
		const needle = entry.tag_name === undefined ? delimiter : `</${entry.tag_name}>`;
		// find the closing delimiter in the buffer (memoized — see `buffer_index_of`)
		const idx = buffer_index_of(state, needle, from);
		if (idx !== -1 && idx < limit) {
			limit = idx;
		}
	}
	return limit;
};

/**
 * Whether any inline span is open in the current run, links and tags included.
 *
 * @nodocs
 */
export const has_inline_formatting_on_stack = (state: MdzStreamParserState): boolean => {
	for (let s = state.stack.length - 1; s >= 0; s--) {
		const entry = state.stack[s]!;
		if (is_run_boundary(entry.node_type)) return false;
		if (entry.delimiter) return true;
	}
	return false;
};

/**
 * Process input in an optimistic `Code` container. A backtick closes it. A newline reverts it, and
 * so does a backtick right after the opener.
 *
 * @nodocs
 */
export const process_code_content = (state: MdzStreamParserState): void => {
	const char_code = state.buffer.charCodeAt(state.pos);

	if (char_code === BACKTICK) {
		flush_text(state);
		const entry = pop_stack_entry(state);
		if (!entry.has_children) {
			// empty code `` — revert opener, accumulate closer as text
			emit(state, { type: 'revert', id: entry.id, replacement_text: '`', start: entry.start });
			accumulate_text(state, '`', offset(state));
		} else {
			emit(state, { type: 'close', id: entry.id, end: offset(state) + 1 });
		}
		state.in_code = false;
		state.active_text_id = null;
		state.pos++;
		state.column++;
		state.prev_char = BACKTICK;
		return;
	}

	if (char_code === NEWLINE) {
		// code spans can't cross lines — revert
		flush_text(state);
		const entry = pop_stack_entry(state);
		emit(state, { type: 'revert', id: entry.id, replacement_text: '`', start: entry.start });
		state.in_code = false;
		state.active_text_id = null;
		// don't consume newline — outer loop handles it
		return;
	}

	// scan raw text until backtick or newline (paragraph already ensured at code open)
	const start = state.pos;
	state.pos++;
	while (state.pos < state.buffer.length) {
		const c = state.buffer.charCodeAt(state.pos);
		if (c === BACKTICK || c === NEWLINE) break;
		state.pos++;
	}
	accumulate_text(state, state.buffer.slice(start, state.pos), offset(state, start));
	state.prev_char = state.buffer.charCodeAt(state.pos - 1);
	state.column += state.pos - start;
};
