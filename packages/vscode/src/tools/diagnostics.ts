import * as fs from 'fs';
import * as vscode from 'vscode';
import { DIAGNOSTICS_MAX_ENTRIES, ToolCall, ToolResult } from '@locai/core';
import { describeError, fail, ok, parseArgs, resolveWorkspacePath } from './common';

export async function executeDiagnostics(call: ToolCall): Promise<ToolResult> {
	const args = parseArgs<{ path?: string }>(call);
	if (args === null) return fail(call, 'Invalid JSON arguments for diagnostics.');

	const folder = vscode.workspace.workspaceFolders?.[0];
	if (!folder) {
		return fail(call, 'No workspace folder is open; cannot report diagnostics.');
	}

	// Omitted or empty path means the whole workspace.
	const rawPath = typeof args.path === 'string' && args.path.trim() ? args.path : '';

	try {
		let entries: [vscode.Uri, vscode.Diagnostic[]][];

		if (rawPath) {
			const { target, error } = resolveWorkspacePath(call, rawPath);
			if (error) return error;
			// Distinguish "file has no problems" from "file doesn't exist" —
			// otherwise the model can't tell a clean file from a wrong path and
			// keeps retrying.
			if (!fs.existsSync(target!)) {
				return fail(call, `No such file: ${rawPath}. Use find_path to locate the correct path.`);
			}
			const uri = vscode.Uri.file(target!);
			entries = [[uri, vscode.languages.getDiagnostics(uri)]];
		} else {
			// Whole workspace: gather diagnostics for every open/known file.
			entries = vscode.languages.getDiagnostics();
		}

		const severityLabel = (severity: vscode.DiagnosticSeverity): string => {
			switch (severity) {
				case vscode.DiagnosticSeverity.Error:
					return 'error';
				case vscode.DiagnosticSeverity.Warning:
					return 'warning';
				case vscode.DiagnosticSeverity.Information:
					return 'info';
				case vscode.DiagnosticSeverity.Hint:
					return 'hint';
				default:
					return 'diag';
			}
		};

		const lines: string[] = [];
		let total = 0;
		for (const [uri, diagnostics] of entries) {
			if (diagnostics.length === 0) continue;
			const rel = vscode.workspace.asRelativePath(uri, false);
			for (const d of diagnostics) {
				if (lines.length >= DIAGNOSTICS_MAX_ENTRIES) break;
				const { line, character } = d.range.start;
				lines.push(
					`${severityLabel(d.severity)} ${rel}:${line + 1}:${character + 1}: ${d.message}`
				);
				total++;
			}
			if (lines.length >= DIAGNOSTICS_MAX_ENTRIES) break;
		}

		if (lines.length === 0) {
			lines.push('(no diagnostics)');
		} else if (total >= DIAGNOSTICS_MAX_ENTRIES) {
			lines.push(`... capped at ${DIAGNOSTICS_MAX_ENTRIES} entries.`);
		}

		return ok(call, lines.join('\n'));
	} catch (err) {
		const message = describeError(err);
		return fail(call, `Failed to collect diagnostics: ${message}`);
	}
}
