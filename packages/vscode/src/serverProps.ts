/** What the running server says about itself. Undefined = it doesn't say. */
export interface ServerProps {
	/** Context size in tokens. */
	contextWindow?: number;
	acceptsImages?: boolean;
}

/** Reads llama.cpp's /props reply; other servers may answer with anything. */
export function parseServerProps(value: unknown): ServerProps {
	const props = value as {
		default_generation_settings?: { n_ctx?: unknown };
		modalities?: { vision?: unknown };
	} | null;
	const nCtx = props?.default_generation_settings?.n_ctx;
	const vision = props?.modalities?.vision;
	return {
		contextWindow: typeof nCtx === 'number' && nCtx > 0 ? nCtx : undefined,
		acceptsImages: typeof vision === 'boolean' ? vision : undefined,
	};
}

/**
 * Asks the server for its context size, and whether its model can see images.
 * There is no standard way: llama.cpp has /props, while Ollama and LM Studio
 * list the models they have loaded, so their size may only be known once they
 * have replied. Throws if the server can't be reached.
 */
export async function askServerProps(endpoint: string, model: string, doFetch: typeof fetch): Promise<ServerProps> {
	const ask = async (path: string): Promise<unknown> => {
		// All are on the server's root, not under /v1.
		const res = await doFetch(new URL(path, endpoint).toString(), { signal: AbortSignal.timeout(5000) });
		return res.ok ? res.json() : null;
	};
	const props = parseServerProps(await ask('/props'));
	if (props.contextWindow !== undefined) return props;
	const contextWindow =
		ollamaContextWindow(await ask('/api/ps'), model) ?? lmStudioContextWindow(await ask('/api/v1/models'), model);
	return { ...props, contextWindow };
}

/** The context size Ollama loaded the model with, from its /api/ps reply. */
function ollamaContextWindow(value: unknown, model: string): number | undefined {
	const models = (value as { models?: unknown } | null)?.models;
	if (!Array.isArray(models)) return undefined;
	const loaded = models.find((m) => typeof m?.name === 'string' && isSameModel(m.name, model));
	return positive(loaded?.context_length);
}

/**
 * The context size LM Studio loaded the model with, from its /api/v1/models
 * reply. A loaded model can be asked for by the name it was loaded under or by
 * its own. Given neither, LM Studio uses whichever model is loaded.
 */
function lmStudioContextWindow(value: unknown, model: string): number | undefined {
	const models = (value as { models?: unknown } | null)?.models;
	if (!Array.isArray(models)) return undefined;
	const chatModels = models.filter((m) => Array.isArray(m?.loaded_instances) && m.type !== 'embedding');
	const loaded = chatModels.flatMap((m) => m.loaded_instances);
	const byName = loaded.filter((instance) => instance?.id === model);
	const candidates = byName.length > 0 ? byName : chatModels.find((m) => m.key === model)?.loaded_instances ?? loaded;
	// With several loaded, there's no telling which one will answer.
	return candidates.length === 1 ? positive(candidates[0]?.config?.context_length) : undefined;
}

function positive(size: unknown): number | undefined {
	return typeof size === 'number' && size > 0 ? size : undefined;
}

/** Ollama lists "gemma" as "gemma:latest", and accepts either. */
export function isSameModel(listed: string, configured: string): boolean {
	return listed === configured || listed === `${configured}:latest`;
}
