/**
 * Turns a connection test result into the message shown to the user, and
 * a model to suggest when locai.model doesn't match what the server has
 * loaded. No vscode import, so it can be tested outside the IDE.
 */

import type { ConnectionTestResult } from '@locai/core';

export interface ConnectionReport {
	ok: boolean;
	message: string;
	/** A loaded model to offer as the new locai.model value. */
	suggestedModel?: string;
}

export function describeConnection(result: ConnectionTestResult, configuredModel: string): ConnectionReport {
	const server = hostOf(result.url);
	if (!result.ok) {
		return { ok: false, message: `locai could not connect to ${server}: ${result.error}` };
	}
	if (result.models.length === 0) {
		return { ok: true, message: `locai is connected to ${server}, but the server lists no models.` };
	}
	if (result.models.includes(configuredModel)) {
		return { ok: true, message: `locai is connected to ${server}, model ${configuredModel}.` };
	}
	const loaded = result.models.join(', ');
	const configured = configuredModel ? `locai.model is "${configuredModel}"` : 'locai.model is not set';
	return {
		ok: true,
		message: `locai is connected to ${server}. The server has ${loaded} loaded, but ${configured}.`,
		suggestedModel: result.models[0],
	};
}

/** "host:port" for display; the text as typed if it isn't a URL. */
function hostOf(url: string): string {
	try {
		return new URL(url).host;
	} catch {
		return url;
	}
}
