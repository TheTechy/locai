/**
 * Worker-thread entry for grep (see searchInWorker in grep.ts). Running the
 * model's regex here means a pathologically slow pattern can be terminated
 * instead of freezing the extension host.
 */

import { parentPort, workerData } from 'worker_threads';
import { compileGrepPattern, searchFiles, SearchLimits } from './grep';

const { root, target, pattern, limits } = workerData as {
	root: string;
	target: string;
	pattern: string;
	limits: SearchLimits;
};

searchFiles(root, target, compileGrepPattern(pattern), limits).then(
	(result) => parentPort!.postMessage({ ok: true, result }),
	(err) => parentPort!.postMessage({ ok: false, message: err instanceof Error ? err.message : String(err) })
);
