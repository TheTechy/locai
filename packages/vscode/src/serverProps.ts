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
 * There is no standard way: llama.cpp has /props, and Ollama lists the models
 * it has loaded, so its size is only known once it has replied. Throws if the
 * server can't be reached.
 */
export async function askServerProps(endpoint: string, model: string, doFetch: typeof fetch): Promise<ServerProps> {
	const ask = async (path: string): Promise<unknown> => {
		// Both are on the server's root, not under /v1.
		const res = await doFetch(new URL(path, endpoint).toString(), { signal: AbortSignal.timeout(5000) });
		return res.ok ? res.json() : null;
	};
	const props = parseServerProps(await ask('/props'));
	if (props.contextWindow !== undefined) return props;
	return { ...props, contextWindow: loadedContextWindow(await ask('/api/ps'), model) };
}

/** The context size Ollama loaded the model with, from its /api/ps reply. */
function loadedContextWindow(value: unknown, model: string): number | undefined {
	const models = (value as { models?: unknown } | null)?.models;
	if (!Array.isArray(models)) return undefined;
	const loaded = models.find((m) => typeof m?.name === 'string' && isSameModel(m.name, model));
	const size = loaded?.context_length;
	return typeof size === 'number' && size > 0 ? size : undefined;
}

/** Ollama lists "gemma" as "gemma:latest", and accepts either. */
export function isSameModel(listed: string, configured: string): boolean {
	return listed === configured || listed === `${configured}:latest`;
}
