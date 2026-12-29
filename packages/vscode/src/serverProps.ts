/** What llama.cpp's /props says about the running server. Undefined = it doesn't say. */
export interface ServerProps {
	/** Context size in tokens. */
	contextWindow?: number;
	acceptsImages?: boolean;
}

/** Reads a /props reply; other servers may answer with anything. */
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
