/**
 * Turns a connection test result into the message shown to the user, and
 * the models to suggest when locai.model isn't one the server has. No vscode import, so it can be tested outside the IDE.
 */

import type { ConnectionTestResult } from '@locai/core';
import { isSameModel } from './serverProps';

export interface ConnectionReport {
	ok: boolean;
	message: string;
	/** The server's models, to offer as the new locai.model value. */
	suggestedModels?: string[];
}

export function describeConnection(result: ConnectionTestResult, configuredModel: string): ConnectionReport {
	const server = hostOf(result.url);
	if (!result.ok) {
		return { ok: false, message: `locai could not connect to ${server}: ${result.error}` };
	}
	if (result.models.length === 0) {
		return { ok: true, message: `locai is connected to ${server}, but the server lists no models.` };
	}
	if (result.models.some((model) => isSameModel(model, configuredModel))) {
		return { ok: true, message: `locai is connected to ${server}, model ${configuredModel}.` };
	}
	const configured = configuredModel ? `locai.model is "${configuredModel}"` : 'locai.model is not set';
	return {
		ok: true,
		message: `locai is connected to ${server}. The server has ${result.models.join(', ')}, but ${configured}.`,
		suggestedModels: result.models,
	};
}

/**
 * What to tell the user when the server refused a request over the model's
 * name, going by its error message; null if it failed for another reason.
 */
export function modelNameProblem(error: string, configuredModel: string): string | null {
	if (!/returned 4\d\d: .*(\bmodel\b.{0,100}(is required|not found|does not exist)|specify a model)/is.test(error)) return null;
	const problem = configuredModel
		? `The server doesn't have a model called "${configuredModel}".`
		: 'This server needs a model name, and none is set.';
	return `${problem} Choose one from the notification, or click the settings icon below and fill in Model. Then press ↑ to bring your message back.`;
}

/** "host:port" for display; the text as typed if it isn't a URL. */
function hostOf(url: string): string {
	try {
		return new URL(url).host;
	} catch {
		return url;
	}
}
