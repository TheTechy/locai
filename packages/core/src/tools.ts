/**
 * Tool registry: lets adapters advertise function tools to the model.
 * Pure TypeScript — execution lives in the adapter; core only carries
 * schemas and parsed call results.
 */

import type { ToolSchema } from './transport';
import type { ToolCall, ToolResult } from './types';

export interface ToolDefinition {
	/** OpenAI-compatible schema sent to the model. */
	schema: ToolSchema;
}

/**
 * Executes a tool call and returns its result. Implemented by adapters
 * (they own fs/IDE access); core only orchestrates the loop around it.
 * `signal` aborts when the request is cancelled: an executor waiting on the
 * user (approval card, question) should settle promptly when it fires.
 */
export type ToolExecutor = (call: ToolCall, signal: AbortSignal) => Promise<ToolResult>;

export class ToolRegistry {
	private readonly tools = new Map<string, ToolDefinition>();

	register(tool: ToolDefinition): void {
		this.tools.set(tool.schema.function.name, tool);
	}

	unregister(name: string): void {
		this.tools.delete(name);
	}

	/** Schemas to include in chat completion requests (empty when none). */
	getSchemas(): ToolSchema[] {
		return [...this.tools.values()].map((t) => t.schema);
	}

	has(name: string): boolean {
		return this.tools.has(name);
	}

	get(name: string): ToolDefinition | undefined {
		return this.tools.get(name);
	}
}

/** Most one read_file call returns, so that a single read can't fill a small context. */
export const READ_FILE_MAX_LINES = 500;
export const READ_FILE_MAX_CHARS = 20_000;

/** Largest file (bytes) read_file will open; it is loaded whole to find its lines. */
export const READ_FILE_MAX_BYTES = 10 * 1024 * 1024;

/**
 * Reads a text file from the workspace. Read-only, so no confirmation
 * prompt is needed; the adapter enforces the limits and rejects
 * binaries and out-of-workspace paths.
 */
export const READ_FILE_TOOL: ToolDefinition = {
	schema: {
		type: 'function',
		function: {
			name: 'read_file',
			description:
				'Read the text content of a file inside the current workspace. ' +
				'Use when the user asks what a file contains or to inspect code. ' +
				`Returns up to ${READ_FILE_MAX_LINES} lines; if there are more, the end of the result ` +
				'says how to continue. In a long file, find the right lines with ' +
				'grep, then read only those.',
			parameters: {
				type: 'object',
				properties: {
					path: {
						type: 'string',
						description:
							'File path relative to the workspace root.',
					},
					start_line: {
						type: 'integer',
						description: 'First line to read, counting from 1. Defaults to the first line.',
					},
					end_line: {
						type: 'integer',
						description: 'Last line to read, included. Defaults to as many as fit.',
					},
				},
				required: ['path'],
			},
		},
	},
};


/**
 * Lists the entries of a directory inside the workspace. Read-only, so no
 * confirmation prompt is needed; the adapter enforces the entry cap and
 * filters out noisy entries (node_modules, .git, dotfiles).
 */
export const LIST_DIRECTORY_TOOL: ToolDefinition = {
	schema: {
		type: 'function',
		function: {
			name: 'list_directory',
			description:
				'List the files and subdirectories inside a directory of the ' +
				'current workspace. Use when the user asks what is in a folder ' +
				'or to discover files they did not name explicitly. Omit the ' +
				'path to list the workspace root.',
			parameters: {
				type: 'object',
				properties: {
					path: {
						type: 'string',
						description:
							'Directory path relative to the workspace root. ' +
							'Defaults to the workspace root when omitted.',
					},
				},
				required: [],
			},
		},
	},
};

/** Maximum number of entries the list_directory tool will return. */
export const LIST_DIRECTORY_MAX_ENTRIES = 200;

/**
 * Finds files whose paths match a glob pattern, relative to the workspace.
 * Read-only, so no confirmation prompt is needed; the adapter enforces the
 * result cap and filters out noisy paths.
 */
export const FIND_PATH_TOOL: ToolDefinition = {
	schema: {
		type: 'function',
		function: {
			name: 'find_path',
			description:
				'Find files in the workspace whose path matches a glob pattern. ' +
				'Use when the user asks where something is, or to locate files ' +
				'by name or extension. Example patterns: "**/*.ts", "src/**/*.md", ' +
				'"**/*.{ts,tsx}", ' +
				'"**/package.json".',
			parameters: {
				type: 'object',
				properties: {
					pattern: {
						type: 'string',
						description:
							'Glob pattern to match against file paths relative ' +
							'to the workspace root.',
					},
				},
				required: ['pattern'],
			},
		},
	},
};

/** Maximum number of matches the find_path tool will return. */
export const FIND_PATH_MAX_MATCHES = 200;

/**
 * Searches file contents for a regex pattern. Read-only, so no
 * confirmation prompt is needed; the adapter enforces the result cap,
 * skips binary files, and filters out noisy paths.
 */
export const GREP_TOOL: ToolDefinition = {
	schema: {
		type: 'function',
		function: {
			name: 'grep',
			description:
				'Search file contents in the workspace for lines matching a ' +
				'regex pattern. Use when the user asks where something is used ' +
				'or defined, or to find code by content. Returns matches as ' +
				'"path:line: content".',
			parameters: {
				type: 'object',
				properties: {
					pattern: {
						type: 'string',
						description:
							'Regular expression to search for in file contents.',
					},
					path: {
						type: 'string',
						description:
							'Directory or file to search within, relative to the ' +
							'workspace root. Defaults to the workspace root.',
					},
				},
				required: ['pattern'],
			},
		},
	},
};

/** Maximum number of matching lines the grep tool will return. */
export const GREP_MAX_MATCHES = 200;

/** Longer matching lines are cut to this many characters around the match. */
export const GREP_MAX_LINE_CHARS = 300;

/** Maximum characters of matching lines the grep tool will return in all. */
export const GREP_MAX_TOTAL_CHARS = 20_000;

/** Maximum file size (bytes) grep will scan. Larger files are skipped. */
export const GREP_MAX_FILE_BYTES = 1024 * 1024;

/** How long a grep may run before it is abandoned (guards against slow regexes). */
export const GREP_TIMEOUT_MS = 10_000;

/**
 * Reports IDE diagnostics (compiler/linter errors and warnings) for a
 * file, or every file the IDE has checked. Read-only, so no confirmation prompt is
 * needed; the adapter enforces the entry cap and formats severities.
 */
export const DIAGNOSTICS_TOOL: ToolDefinition = {
	schema: {
		type: 'function',
		function: {
			name: 'diagnostics',
			description:
				'Report IDE diagnostics (errors, warnings, hints) for a file, or ' +
				'for every file the IDE has checked if the path is omitted. Use ' +
				'when the user asks what is wrong with the code, or to check for ' +
				'compile/lint errors. Files that are not open may not have been ' +
				'checked, so finding none does not prove the code is correct.',
			parameters: {
				type: 'object',
				properties: {
					path: {
						type: 'string',
						description:
							'File path relative to the workspace root. ' +
							'Defaults to every file the IDE has checked when omitted.',
					},
				},
				required: [],
			},
		},
	},
};

/** Maximum number of diagnostic entries the diagnostics tool will return. */
export const DIAGNOSTICS_MAX_ENTRIES = 200;

/**
 * Edits a file in the workspace by replacing a unique occurrence of
 * old_string with new_string. The adapter enforces uniqueness (refuses
 * ambiguous edits), shows a diff for user approval, and only writes on
 * explicit accept. This is the first mutating tool with in-chat review.
 */
export const EDIT_FILE_TOOL: ToolDefinition = {
	schema: {
		type: 'function',
		function: {
			name: 'edit_file',
			description:
				'Edit a file in the workspace by replacing a unique occurrence of ' +
				'old_string with new_string. The old_string must appear exactly ' +
				'once in the file; if it appears zero or multiple times the edit ' +
				'is refused. A diff is shown to the user for approval before any ' +
				'change is written. Use when the user asks to change, fix, or ' +
				'rename something in an existing file.',
			parameters: {
				type: 'object',
				properties: {
					path: {
						type: 'string',
						description:
							'File path relative to the workspace root.',
					},
					old_string: {
						type: 'string',
						description:
							'The exact text to find and replace. Must appear ' +
							'exactly once in the file. Include surrounding ' +
							'context to make it unique if needed.',
					},
					new_string: {
						type: 'string',
						description:
							'The replacement text. May be empty to delete the ' +
							'matched text.',
					},
				},
				required: ['path', 'old_string', 'new_string'],
			},
		},
	},
};

/** Maximum number of diff lines the edit_file diff card will display. */
export const EDIT_FILE_MAX_DIFF_LINES = 200;

/**
 * Writes full content to a file, creating it if it does not exist or
 * overwriting it if it does. The adapter shows a diff for user approval
 * (against the current content, or empty for new files) and only writes on
 * explicit accept.
 */
export const WRITE_FILE_TOOL: ToolDefinition = {
	schema: {
		type: 'function',
		function: {
			name: 'write_file',
			description:
				'Write full text content to a file in the workspace, creating it ' +
				'if it does not exist or replacing its contents if it does. A diff ' +
				'is shown to the user for approval before any change is written. ' +
				'Prefer edit_file for small changes to an existing file; use ' +
				'write_file for new files or full rewrites. Never use it on a file ' +
				'you have only read part of, as the rest would be lost.',
			parameters: {
				type: 'object',
				properties: {
					path: {
						type: 'string',
						description:
							'File path relative to the workspace root.',
					},
					content: {
						type: 'string',
						description:
							'The full text content to write. This replaces any ' +
							'existing content in the file.',
					},
				},
				required: ['path', 'content'],
			},
		},
	},
};

/** Maximum file size (bytes) the write_file tool will accept. */
export const WRITE_FILE_MAX_BYTES = 256 * 1024;

/**
 * Creates a directory (and any missing parents) in the workspace. If the
 * directory already exists, returns an informational error so the model
 * knows no action was taken. No confirmation prompt is needed — creating
 * a directory is non-destructive.
 */
export const CREATE_DIRECTORY_TOOL: ToolDefinition = {
	schema: {
		type: 'function',
		function: {
			name: 'create_directory',
			description:
				'Create a new directory in the workspace, including any missing ' +
				'parent directories. If the directory already exists, an ' +
				'informational message is returned. Use when the user asks to ' +
				'create a folder or organize files into a new directory.',
			parameters: {
				type: 'object',
				properties: {
					path: {
						type: 'string',
						description:
							'Directory path relative to the workspace root.',
					},
				},
				required: ['path'],
			},
		},
	},
};

/**
 * Moves or renames a file or directory within the workspace. Refuses to
 * overwrite an existing destination. The adapter shows a before -> after
 * card and only moves on explicit accept.
 */
export const MOVE_PATH_TOOL: ToolDefinition = {
	schema: {
		type: 'function',
		function: {
			name: 'move_path',
			description:
				'Move or rename a file or directory within the workspace. The ' +
				'source must exist and the destination must not already exist. ' +
				'The move is shown to the user for approval before anything is ' +
				'moved; nothing happens unless the user accepts. ' +
				'Use when the user asks to rename, relocate, or reorganize files ' +
				'or folders.',
			parameters: {
				type: 'object',
				properties: {
					source: {
						type: 'string',
						description:
							'Source path relative to the workspace root.',
					},
					destination: {
						type: 'string',
						description:
							'Destination path relative to the workspace root. ' +
							'Must not already exist.',
					},
				},
				required: ['source', 'destination'],
			},
		},
	},
};

/** Maximum file size (bytes) the delete_path confirmation card will preview. */
export const DELETE_PATH_MAX_PREVIEW_BYTES = 256 * 1024;

/**
 * Copies a workspace path to the system clipboard so the user can paste it
 * elsewhere. Read-only / non-destructive, so no confirmation prompt is
 * needed. The adapter enforces that the path exists and is inside the
 * workspace.
 */
export const COPY_PATH_TOOL: ToolDefinition = {
	schema: {
		type: 'function',
		function: {
			name: 'copy_path',
			description:
				'Copy a file or directory path to the system clipboard, so the ' +
				'user can paste it elsewhere. Use when the user asks for the ' +
				'path to a file or folder, or to copy a path. The path must ' +
				'exist inside the workspace.',
			parameters: {
				type: 'object',
				properties: {
					path: {
						type: 'string',
						description:
							'File or directory path relative to the workspace root.',
					},
				},
				required: ['path'],
			},
		},
	},
};

/** Maximum number of option buttons the ask_user prompt card will render. */
export const ASK_USER_MAX_OPTIONS = 8;

/**
 * Pauses the tool loop and asks the user a question in the chat panel.
 * The adapter renders an inline prompt card with the question, optional
 * option buttons, and a free-text input; the user's answer is fed back to
 * the model as the tool result. Use when the model needs human input to
 * proceed (ambiguity, confirmation, choices) rather than guessing.
 */
export const ASK_USER_TOOL: ToolDefinition = {
	schema: {
		type: 'function',
		function: {
			name: 'ask_user',
			description:
				'Ask the user a question and wait for their answer before ' +
				'continuing. The question is shown as an inline prompt card in ' +
				'the chat with optional answer buttons and a free-text input. ' +
				'Use when a decision is ambiguous, when you need the user to ' +
				'choose between options, or when you would otherwise have to ' +
				'guess. Do not use for questions you can answer yourself from ' +
				'the codebase.',
			parameters: {
				type: 'object',
				properties: {
					question: {
						type: 'string',
						description:
							'The question to show the user. Phrase it so a ' +
							'short answer is actionable.',
					},
					options: {
						type: 'array',
						items: { type: 'string' },
						description:
							'Optional list of answer choices shown as buttons. ' +
							'Include 2-8 short options when the question has a ' +
							'clear set of choices; omit otherwise.',
					},
				},
				required: ['question'],
			},
		},
	},
};

/**
 * Deletes a file in the workspace by moving it to the system trash
 * (recoverable, not permanently unlinked). This is the first destructive
 * tool: the adapter shows an all-deletion diff card and only acts on
 * explicit accept. Files only — directories are refused for now.
 */
export const DELETE_PATH_TOOL: ToolDefinition = {
	schema: {
		type: 'function',
		function: {
			name: 'delete_path',
			description:
				'Delete a file in the workspace by moving it to the system trash, ' +
				'so it can be recovered. A diff of the file is shown to the user ' +
				'for approval before anything is deleted; nothing happens unless ' +
				'the user accepts. Only files can be deleted — directories are ' +
				'refused. Use when the user asks to delete, remove, or trash a ' +
				'file.',
			parameters: {
				type: 'object',
				properties: {
					path: {
						type: 'string',
						description:
							'File path relative to the workspace root. Must be ' +
							'an existing file, not a directory.',
					},
				},
				required: ['path'],
			},
		},
	},
};
/**
 * Most of a command's output the model is given (about 2,000 tokens), so one
 * noisy command can't fill a small context.
 */
export const TERMINAL_MAX_OUTPUT_CHARS = 8000;

/**
 * Runs a shell command. The adapter shows the exact command and runs it only
 * once the user approves, with a time limit and capped output.
 */
export const TERMINAL_TOOL: ToolDefinition = {
	schema: {
		type: 'function',
		function: {
			name: 'terminal',
			description:
				'Run a shell command in the workspace folder and get its exit ' +
				'code and output. Use it to run the project\'s tests, build or ' +
				'linter, for example after changing code, and for git. The user ' +
				'approves each command before it runs. Each command starts in ' +
				'the workspace folder in a new shell. It gets no keyboard input, ' +
				'has a time limit, and anything left running in the background ' +
				'is stopped when it ends, so do not start servers or watchers. ' +
				'To read, search or edit files, use the other tools instead.',
			parameters: {
				type: 'object',
				properties: {
					command: {
						type: 'string',
						description:
							'The command, e.g. "npm test". Runs in sh on macOS and ' +
							'Linux, and in cmd.exe on Windows.',
					},
				},
				required: ['command'],
			},
		},
	},
};
