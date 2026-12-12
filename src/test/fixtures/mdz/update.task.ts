import type { Task } from '@fuzdev/gro';
import { fs } from '@fuzdev/gro/fs.ts';

import { mdz_parse } from '#lib/mdz.ts';
import { run_update_task } from '../../test_helpers.ts';

export const task: Task = {
	summary: 'generate expected.json files for mdz fixtures',
	run: async ({ log }) => {
		await run_update_task(
			{
				fixtures_dir: await fs.open_dir(import.meta.dirname),
				input_extension: '.mdz',
				process: (input) => mdz_parse(input)
			},
			log
		);
	}
};
