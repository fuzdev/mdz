/**
 * Counts the characters that the parsers scan, for tests of how the work grows with the input.
 * Unlike a timing, the count depends only on the input and the algorithm.
 *
 * Only these scans are counted: the lexer's `#index_of` and `#index_closers`, the streaming parser's `memo_index_of`,
 * the plain-text runs of both, and in the streaming parser the names and spaces of tags and the
 * search for a closing tag's opener, which counts one for each stack frame.
 *
 * It's off until `mdz_debug_work_reset` turns it on. It isn't tied to `DEV`, which would leave it
 * counting in ordinary development.
 *
 * @nodocs
 */
export const mdz_debug_work: { enabled: boolean; total: number } = { enabled: false, total: 0 };

/**
 * Zero the count and turn counting on, or off when `enabled` is `false`.
 *
 * @nodocs
 */
export const mdz_debug_work_reset = (enabled = true): void => {
	mdz_debug_work.enabled = enabled;
	mdz_debug_work.total = 0;
};
