import * as fs from 'fs';
import * as vscode from 'vscode';
import { ToolCall, ToolResult } from '@locai/core';
import { diagnosticsReport } from '../diagnosticsReport';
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
			// Every file VS Code has diagnostics for, which may not be the whole workspace.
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
		for (const [uri, diagnostics] of entries) {
			const rel = vscode.workspace.asRelativePath(uri, false);
			for (const d of diagnostics) {
				const { line, character } = d.range.start;
				lines.push(
					`${severityLabel(d.severity)} ${rel}:${line + 1}:${character + 1}: ${d.message}`
				);
			}
		}

		return ok(call, diagnosticsReport(lines));
	} catch (err) {
		const message = describeError(err);
		return fail(call, `Failed to collect diagnostics: ${message}`);
	}
}
