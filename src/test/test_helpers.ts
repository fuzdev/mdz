/**
 * Shared test utilities for vitest tests — generic fixture loading and
 * update task patterns.
 */

import type { FsDir, FsReadDir } from '@fuzdev/gro/fs.ts';

//
// Generic Fixture Loading and Update Task Patterns
//

/**
 * Generic fixture data structure.
 */
export interface GenericFixture<T> {
	name: string;
	input: string;
	expected: T;
}

/**
 * Generic fixture loader configuration.
 */
export interface FixtureLoaderConfig<T> {
	/** Directory containing fixture subdirectories */
	fixtures_dir: FsReadDir;
	/** Input file extension (e.g., '.mdz', '.ts', '.svelte') */
	input_extension: string;
	/**
	 * Transform the parsed expected.json data.
	 * Use this for conversions like Object -> Map.
	 */
	transform_expected?: (parsed: any) => T;
}

/**
 * Load all fixtures from a directory with the specified configuration.
 * Each fixture is a subdirectory containing an input file and expected.json.
 *
 * This generic pattern is used across mdz, tsdoc, ts, and svelte fixture loaders
 * to reduce duplication (~60 LOC saved).
 *
 * @example
 * ```ts
 * const fixtures = await load_fixtures_generic<Array<MdzNode>>({
 *   fixtures_dir: await fs.open_dir(import.meta.dirname),
 *   input_extension: '.mdz',
 * });
 * ```
 */
export const load_fixtures_generic = async <T>(
	config: FixtureLoaderConfig<T>
): Promise<Array<GenericFixture<T>>> => {
	const { fixtures_dir, input_extension, transform_expected } = config;
	const fixture_names = await list_fixture_names(fixtures_dir);

	return await Promise.all(
		fixture_names.map(async (name) => {
			const input = await fixtures_dir.read_text(`${name}/input${input_extension}`);
			const expected_text = await fixtures_dir.read_text(`${name}/expected.json`);
			const expected_json = JSON.parse(expected_text);
			const expected = transform_expected ? transform_expected(expected_json) : expected_json;
			return { name, input, expected };
		})
	);
};

// the fixture subdirectories' names, sorted
const list_fixture_names = async (fixtures_dir: FsReadDir): Promise<Array<string>> => {
	const names: Array<string> = [];
	for await (const entry of fixtures_dir.list()) {
		if (entry.kind === 'directory') names.push(entry.name);
	}
	return names.sort();
};

/**
 * Configuration for the generic update task.
 */
export interface UpdateTaskConfig<TInput, TOutput> {
	/**
	 * Directory containing fixture subdirectories, opened by path so on gro's binary
	 * it's the directory `--allow-write` grants
	 */
	fixtures_dir: FsDir;
	/** Input file extension */
	input_extension: string;
	/**
	 * Process the input to generate output.
	 * This is where the fixture-specific logic goes.
	 */
	process: (input: TInput, name: string) => Promise<TOutput> | TOutput;
	/**
	 * Custom JSON replacer for serialization.
	 * Use this for handling Maps, Sets, etc.
	 */
	json_replacer?: (key: string, value: any) => any;
}

/**
 * Generic update task runner for fixtures.
 * Handles the common pattern of reading fixtures, generating outputs,
 * comparing with existing files, and writing only changed files.
 *
 * This generic pattern is used across mdz, tsdoc, ts, and svelte update tasks
 * to reduce duplication (~240 LOC saved).
 *
 * @example
 * ```ts
 * export const task: Task = {
 *   summary: 'generate expected.json files',
 *   run: async ({log}) => {
 *     await run_update_task({
 *       fixtures_dir: await fs.open_dir(import.meta.dirname),
 *       input_extension: '.mdz',
 *       process: (input) => mdz_parse(input),
 *     }, log);
 *   },
 * };
 * ```
 */
export const run_update_task = async <TInput = string, TOutput = any>(
	config: UpdateTaskConfig<TInput, TOutput>,
	log: { info: (msg: string) => void }
): Promise<{ generated_count: number; skipped_count: number }> => {
	const { fixtures_dir, input_extension, process, json_replacer } = config;

	const fixture_names = await list_fixture_names(fixtures_dir);

	log.info(`found ${fixture_names.length} fixtures`);

	let generated_count = 0;
	let skipped_count = 0;

	await Promise.all(
		fixture_names.map(async (name) => {
			const expected_path = `${name}/expected.json`;

			const input = (await fixtures_dir.read_text(`${name}/input${input_extension}`)) as TInput;
			const result = await process(input, name);
			const output = JSON.stringify(result, json_replacer, '\t') + '\n';

			const existing = await fixtures_dir.read_text_if_exists(expected_path);

			if (existing === output) {
				skipped_count++;
				log.info(`skipped ${name}/expected.json`);
			} else {
				generated_count++;
				await fixtures_dir.write(expected_path, output);
				log.info(`generated ${name}/expected.json`);
			}
		})
	);

	log.info(`done! generated: ${generated_count}, skipped: ${skipped_count}`);
	return { generated_count, skipped_count };
};
