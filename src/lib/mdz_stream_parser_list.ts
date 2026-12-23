/**
 * List handlers for the streaming mdz parser. `try_list_start` opens a list at column 0, and
 * `process_list_line` then decides what each new line does to it. Together they are the twin of the
 * lexer's `#tokenize_list`.
 *
 * @module
 */

import {
	BACKTICK,
	HYPHEN,
	MAX_LIST_NUMBER_DIGITS,
	MAX_NESTING_DEPTH,
	MIN_CODEBLOCK_BACKTICKS,
	NEWLINE,
	NINE,
	PERIOD,
	PIPE,
	RIGHT_ANGLE,
	SPACE,
	ZERO,
	is_line_whitespace,
	mdz_match_blockquote_prefix,
	mdz_blockquote_line_has_content
} from './mdz_helpers.ts';
import { match_table_in_item_head, open_table_in_item } from './mdz_stream_parser_table.ts';
import {
	type MdzStreamParserState,
	type TryResult,
	accumulate_text,
	alloc_id,
	close_all_list_levels,
	close_list_item,
	close_list_level,
	close_list_run,
	close_paragraph,
	emit,
	extend_accumulated_end,
	flush_text,
	hold_line_start,
	hold_marker,
	offset,
	push_stack_entry
} from './mdz_stream_parser_state.ts';

/**
 * A matched list marker: `- ` (unordered) or `N. ` (ordered). An `empty` one has only whitespace
 * after it, which is valid as an item in an open list but never starts one.
 *
 * @nodocs
 */
export interface MdzStreamListMarker {
	ordered: boolean;
	/** Parsed integer for ordered markers (`007.` → 7); `0` for unordered. */
	number: number;
	/** Local buffer position of the marker character. */
	start: number;
	/** Index just past the marker chars (`-` or `N.`), before the space. */
	marker_end: number;
	/** Index just past the marker space — the inline run's content. */
	content_start: number;
	empty: boolean;
}

/**
 * Whether only line whitespace remains between `from` and the line's end —
 * `'pending'` when the buffer ends inside the run while streaming (the line
 * hasn't resolved); in forced mode EOF is a line end.
 */
const rest_is_blank = (
	state: MdzStreamParserState,
	from: number,
	forced: boolean
): boolean | 'pending' => {
	let i = from;
	while (i < state.buffer.length && is_line_whitespace(state.buffer.charCodeAt(i))) {
		i++;
	}
	if (i >= state.buffer.length) return forced ? true : 'pending';
	return state.buffer.charCodeAt(i) === NEWLINE;
};

/**
 * Match a list marker at `i`. Returns `'pending'` while the buffer ends too soon to tell, which
 * includes whether the marker is empty. The twin of the lexer's `#match_list_marker`.
 *
 * @nodocs
 */
export const match_list_marker = (
	state: MdzStreamParserState,
	i: number,
	forced: boolean
): MdzStreamListMarker | 'pending' | null => {
	const { buffer } = state;
	const c = buffer.charCodeAt(i);
	if (c === HYPHEN) {
		const after = i + 1;
		const blank = rest_is_blank(state, after, forced);
		if (blank === 'pending') return 'pending';
		if (blank) {
			return {
				ordered: false,
				number: 0,
				start: i,
				marker_end: after,
				content_start: after,
				empty: true
			};
		}
		// in bounds: `blank === false` means the scan found a char at or past `after`
		if (buffer.charCodeAt(after) !== SPACE) return null;
		const content_start = after + 1;
		const empty = rest_is_blank(state, content_start, forced);
		if (empty === 'pending') return 'pending';
		return { ordered: false, number: 0, start: i, marker_end: after, content_start, empty };
	}
	if (c >= ZERO && c <= NINE) {
		let j = i + 1;
		while (j < buffer.length && buffer.charCodeAt(j) >= ZERO && buffer.charCodeAt(j) <= NINE) {
			j++;
		}
		if (j - i > MAX_LIST_NUMBER_DIGITS) return null;
		if (j >= buffer.length) return forced ? null : 'pending'; // digits could grow, `.` could follow
		if (buffer.charCodeAt(j) !== PERIOD) return null;
		const number = Number(buffer.slice(i, j));
		const after = j + 1;
		const blank = rest_is_blank(state, after, forced);
		if (blank === 'pending') return 'pending';
		if (blank) {
			return {
				ordered: true,
				number,
				start: i,
				marker_end: after,
				content_start: after,
				empty: true
			};
		}
		// in bounds: `blank === false` means the scan found a char at or past `after`
		if (buffer.charCodeAt(after) !== SPACE) return null;
		const content_start = after + 1;
		const empty = rest_is_blank(state, content_start, forced);
		if (empty === 'pending') return 'pending';
		return { ordered: true, number, start: i, marker_end: after, content_start, empty };
	}
	return null;
};

/**
 * A matched fence opener line (see `match_fence_opener`).
 *
 * @nodocs
 */
export interface MdzStreamFenceOpener {
	backtick_count: number;
	lang: string | null;
	/** Local position just past the opener's newline. */
	content_start: number;
}

/**
 * Match a complete fence opener line at `i`: >=3 backticks, an optional
 * language word, only whitespace to a terminating newline. `'pending'` while
 * the line could still become one; null when it definitely isn't — including
 * an opener cut off at EOF without its newline (forced), which stays text,
 * matching the sync parser's opener rule.
 *
 * @nodocs
 */
export const match_fence_opener = (
	state: MdzStreamParserState,
	i: number,
	forced: boolean
): MdzStreamFenceOpener | 'pending' | null => {
	const { buffer } = state;
	let j = i;
	let count = 0;
	while (j < buffer.length && buffer.charCodeAt(j) === BACKTICK) {
		count++;
		j++;
	}
	if (j >= buffer.length && !forced) return 'pending'; // run could still grow
	if (count < MIN_CODEBLOCK_BACKTICKS) return null;
	const lang_start = j;
	while (j < buffer.length) {
		const c = buffer.charCodeAt(j);
		if (c === NEWLINE || is_line_whitespace(c)) break;
		j++;
	}
	const lang = j > lang_start ? buffer.slice(lang_start, j) : null;
	while (j < buffer.length && is_line_whitespace(buffer.charCodeAt(j))) {
		j++;
	}
	if (j >= buffer.length) return forced ? null : 'pending'; // the opener needs its newline
	if (buffer.charCodeAt(j) !== NEWLINE) return null;
	return { backtick_count: count, lang, content_start: j + 1 };
};

/** Emit a `ListItem` open for `marker` and push its frame. */
const open_list_item = (state: MdzStreamParserState, marker: MdzStreamListMarker): void => {
	const id = alloc_id(state);
	const start = offset(state, marker.start);
	if (marker.ordered) {
		emit(state, { type: 'open', id, node_type: 'ListItem', start, number: marker.number });
	} else {
		emit(state, { type: 'open', id, node_type: 'ListItem', start });
	}
	push_stack_entry(state, id, 'ListItem', start);
	if (marker.empty) {
		// a childless close uses this as the item's end (sync's `open.end`)
		state.last_empty_item_end = offset(state, marker.marker_end);
	}
	state.active_text_id = null;
};

/** Open a new list level — its `List` frame and first item — at `indent`. */
const open_list_level = (
	state: MdzStreamParserState,
	indent: number,
	marker: MdzStreamListMarker
): void => {
	const id = alloc_id(state);
	const start = offset(state, marker.start);
	if (marker.ordered) {
		emit(state, {
			type: 'open',
			id,
			node_type: 'List',
			start,
			ordered: true,
			start_number: marker.number
		});
	} else {
		emit(state, { type: 'open', id, node_type: 'List', start, ordered: false });
	}
	push_stack_entry(state, id, 'List', start);
	open_list_item(state, marker);
	state.list_levels.push({ indent, ordered: marker.ordered });
	state.block_depth++;
};

/**
 * Begin a non-empty item's inline run at the marker line's content. Extra
 * whitespace after the marker space is content-leading slop, trimmed like
 * the sync lexer's `#list_run` — the marker guaranteed a non-whitespace char
 * before the line end, so the scan can't hit the buffer end.
 */
const begin_item_run = (
	state: MdzStreamParserState,
	marker: MdzStreamListMarker,
	line_start: number
): void => {
	let i = marker.content_start;
	while (i < state.buffer.length && is_line_whitespace(state.buffer.charCodeAt(i))) {
		i++;
	}
	state.in_list_item_run = true;
	state.pos = i;
	state.column = i - line_start;
	state.prev_char = SPACE;
};

/**
 * The level index of the deepest open item a line at `indent` can attach to —
 * the deepest level with marker indent strictly less than `indent` — or -1.
 * Levels above it get popped by the caller.
 */
const list_continuation_target = (state: MdzStreamParserState, indent: number): number => {
	for (let i = state.list_levels.length - 1; i >= 0; i--) {
		if (state.list_levels[i]!.indent < indent) return i;
	}
	return -1;
};

/**
 * Continue the current run across a soft break: the newline joins the run's
 * text, the continuation line's structural indent strips (its span folds
 * into the preceding text's source end, matching the sync lexer's
 * `#list_run_strip`), and inline processing resumes at the line's content.
 */
const continue_run = (
	state: MdzStreamParserState,
	nl_pos: number,
	content_pos: number
): boolean => {
	accumulate_text(state, '\n', offset(state, nl_pos));
	extend_accumulated_end(state, offset(state, content_pos));
	state.pos = content_pos;
	state.column = content_pos - (nl_pos + 1);
	state.prev_char = NEWLINE;
	return true;
};

/**
 * Try to start a list at a column-0 marker, after `try_hr` has rejected a `-` line. An empty marker
 * never starts one. A number other than 1 doesn't interrupt a paragraph, so a hard-wrapped line
 * that begins with `2024.` stays text. At `MAX_NESTING_DEPTH` every marker does.
 *
 * @nodocs
 */
export const try_list_start = (state: MdzStreamParserState, forced: boolean): TryResult => {
	if (state.block_depth >= MAX_NESTING_DEPTH) return 'not_match';
	const line_start = state.pos;
	const marker = match_list_marker(state, line_start, forced);
	if (marker === 'pending') return 'need_more';
	if (marker === null || marker.empty) return 'not_match';
	if (marker.ordered && marker.number !== 1 && state.in_paragraph) return 'not_match';

	flush_text(state);
	close_paragraph(state);
	open_list_level(state, 0, marker);
	begin_item_run(state, marker, line_start);
	return 'consumed';
};

/**
 * Classify the line after the newline at `pos`, inside an open list, and act on it. In order of
 * precedence:
 *
 * - A blank line ends the inline run. The line after the blanks decides whether the list goes on.
 * - A marker deeper than the deepest level opens a nested list. Any other marker closes the levels
 *   deeper than it and adds an item, or starts a new list when the marker type differs.
 * - A deeper line that opens a fence, a quote, or a table adds that block to the item it's indented
 *   under.
 * - A line deeper than the deepest level's `indent` continues the inline run, if one is open.
 * - Any other line deeper than some marker starts a paragraph in that marker's item.
 * - Anything else ends the list, and the main loop handles the line.
 *
 * At `MAX_NESTING_DEPTH` a line that would open a nested list or a quote starts a paragraph, with
 * the marker or the `>` as text.
 *
 * Two kinds of marker are treated as ordinary text. One is a deeper number other than 1 while a run
 * is open, as in `try_list_start`. The other is an empty marker, unless its indent and type match
 * an open level exactly.
 *
 * @returns `false` to hold, which it never does when `forced`, or `'blockquote'` when the caller
 *   must open a quote at `pos`
 * @nodocs
 */
export const process_list_line = (
	state: MdzStreamParserState,
	forced: boolean
): boolean | 'blockquote' => {
	const { buffer } = state;
	const nl_pos = state.pos;
	const line_start = nl_pos + 1;
	let j = line_start;
	while (j < buffer.length && is_line_whitespace(buffer.charCodeAt(j))) {
		j++;
	}
	if (j >= buffer.length && !forced) {
		hold_line_start(state);
		return false; // unresolved line — hold
	}

	if (j >= buffer.length || buffer.charCodeAt(j) === NEWLINE) {
		// blank line (or blank to EOF): the current run is over either way
		close_list_run(state);
		if (j >= buffer.length) {
			// forced: blank to EOF — the list closes
			close_all_list_levels(state);
		}
		state.pos = j; // at the next newline (re-enter here) or EOF
		state.column = 0;
		state.prev_char = NEWLINE;
		return true;
	}

	const indent = j - line_start;
	const run_current = state.in_list_item_run || state.in_paragraph;
	const deepest = state.list_levels[state.list_levels.length - 1]!;

	const marker = match_list_marker(state, j, forced);
	if (marker === 'pending') {
		hold_marker(state);
		return false;
	}

	if (marker !== null && !marker.empty) {
		if (indent > deepest.indent) {
			// deeper marker nests — except a non-`1.` ordered marker against a
			// current run, which is hard-wrapped continuation text (the `2024.`
			// guard, applied uniformly to item runs)
			if (run_current && marker.ordered && marker.number !== 1) {
				return continue_run(state, nl_pos, j);
			}
			close_list_run(state);
			if (state.block_depth >= MAX_NESTING_DEPTH) {
				// past the nesting cap the marker is text in a new Paragraph block child,
				// which opens lazily at the first emit (`ensure_paragraph`)
				state.pos = j;
				state.column = indent;
				state.prev_char = NEWLINE;
				return true;
			}
			open_list_level(state, indent, marker);
		} else {
			// dedent snaps to the nearest surviving level
			close_list_run(state);
			while (
				state.list_levels.length > 1 &&
				state.list_levels[state.list_levels.length - 1]!.indent > indent
			) {
				close_list_level(state);
			}
			if (state.list_levels[state.list_levels.length - 1]!.ordered === marker.ordered) {
				// sibling item
				close_list_item(state);
				open_list_item(state, marker);
			} else {
				// marker-type switch: close the list, open a new one at this indent
				close_list_level(state);
				open_list_level(state, indent, marker);
			}
		}
		begin_item_run(state, marker, line_start);
		return true;
	}

	if (marker !== null && marker.empty) {
		// empty item: only at an indent exactly matching an open level of the
		// same marker type — anything else degrades below (manual loop like
		// `list_continuation_target` — no per-line closure allocation)
		let level_idx = -1;
		for (let li = 0; li < state.list_levels.length; li++) {
			const l = state.list_levels[li]!;
			if (l.indent === indent && l.ordered === marker.ordered) {
				level_idx = li;
				break;
			}
		}
		if (level_idx !== -1) {
			close_list_run(state);
			while (state.list_levels.length - 1 > level_idx) {
				close_list_level(state);
			}
			close_list_item(state);
			open_list_item(state, marker);
			// consume the marker and trailing whitespace, leaving pos at the
			// line's newline (or EOF)
			let k = marker.marker_end;
			while (k < buffer.length && is_line_whitespace(buffer.charCodeAt(k))) {
				k++;
			}
			state.pos = k;
			state.column = k - line_start;
			state.prev_char = NEWLINE;
			return true;
		}
	}

	// a deeper fence opener line becomes a code block child of the item it
	// would otherwise continue
	if (indent > 0 && buffer.charCodeAt(j) === BACKTICK) {
		const target_idx = list_continuation_target(state, indent);
		if (target_idx !== -1) {
			const fence = match_fence_opener(state, j, forced);
			if (fence === 'pending') return false;
			if (fence !== null) {
				close_list_run(state);
				while (state.list_levels.length - 1 > target_idx) {
					close_list_level(state);
				}
				const id = alloc_id(state);
				const cb_start = offset(state, j);
				emit(state, {
					type: 'open',
					id,
					node_type: 'Codeblock',
					start: cb_start,
					lang: fence.lang
				});
				state.codeblock = {
					id,
					backtick_count: fence.backtick_count,
					text_id: null,
					fence_indent: indent,
					start: cb_start
				};
				state.active_text_id = null;
				state.pos = fence.content_start;
				state.column = 0;
				state.prev_char = NEWLINE;
				return true;
			}
		}
	}

	// a deeper quote opener line (prefix with content) becomes a blockquote
	// child of the item it would otherwise continue — the fence precedent
	if (indent > 0 && buffer.charCodeAt(j) === RIGHT_ANGLE) {
		const target_idx = list_continuation_target(state, indent);
		if (target_idx !== -1) {
			const prefix = mdz_match_blockquote_prefix(buffer, j, forced);
			if (prefix !== null) {
				const has_content =
					prefix === 'pending'
						? prefix
						: mdz_blockquote_line_has_content(buffer, prefix.content_start, forced);
				if (has_content === 'pending') {
					hold_line_start(state);
					return false;
				}
				if (has_content) {
					close_list_run(state);
					while (state.list_levels.length - 1 > target_idx) {
						close_list_level(state);
					}
					state.pos = j;
					state.column = indent;
					state.prev_char = NEWLINE;
					// at the cap the `>` is text, the first of a paragraph in the item
					return state.block_depth < MAX_NESTING_DEPTH ? 'blockquote' : true;
				}
			}
		}
	}

	// a deeper pipe-row line whose next line is a delimiter becomes a table
	// child of the item it would otherwise continue (the fence/quote precedent,
	// a two-line lookahead held until the delimiter line arrives)
	if (indent > 0 && buffer.charCodeAt(j) === PIPE) {
		const target_idx = list_continuation_target(state, indent);
		if (target_idx !== -1) {
			const marker_indent = state.list_levels[target_idx]!.indent;
			const head = match_table_in_item_head(state, j, marker_indent, forced);
			if (head === 'pending') return false;
			if (head !== null) {
				close_list_run(state);
				while (state.list_levels.length - 1 > target_idx) {
					close_list_level(state);
				}
				open_table_in_item(state, j, marker_indent, head);
				return true;
			}
		}
	}

	if (run_current && indent > deepest.indent) {
		// continuation line: soft break, structural indent stripped
		return continue_run(state, nl_pos, j);
	}

	// the run (if any) is over: a deeper line opens a new Paragraph block
	// child of the item it attaches to; anything else ends the list
	close_list_run(state);
	const target_idx = indent > 0 ? list_continuation_target(state, indent) : -1;
	if (target_idx !== -1) {
		while (state.list_levels.length - 1 > target_idx) {
			close_list_level(state);
		}
		// the Paragraph opens lazily at the first emit (`ensure_paragraph`)
		state.pos = j;
		state.column = indent;
		state.prev_char = NEWLINE;
		return true;
	}

	// nothing list-shaped — the list ends; the main loop re-dispatches this
	// line (paragraph, heading, HR, fence, or a fresh list)
	close_all_list_levels(state);
	state.pos = line_start;
	state.column = 0;
	state.prev_char = NEWLINE;
	return true;
};
