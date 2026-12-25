import type { ProjectInstructions } from './types';

/**
 * The full system message: the user's prompt, then the project's own
 * instructions if it has any, then what plan mode asks for if it is on.
 */
export function buildSystemPrompt(base: string, project?: ProjectInstructions, planMode = false): string {
	const parts = [base];
	const text = project?.text.trim();
	if (project && text) parts.push(projectSection(project.source, text));
	if (planMode) parts.push(PLAN_SECTION);
	return parts.join('\n\n');
}

const PLAN_SECTION = `Plan mode is on: the user wants to see a plan before anything is changed. Your tools can only look, not change files or run commands. Explore as much as you need, then reply with a short numbered plan: which files to change, what to change in each, and how to check the result. Do not say you have made any changes. The user will turn plan mode off when they want the plan carried out.`;

function projectSection(source: string, text: string): string {
	return `The project's instructions, from its ${source}, are below. Follow them when working in this project. If they conflict with what the user asks in the chat, the user comes first.

<project_instructions>
${text}
</project_instructions>`;
}
