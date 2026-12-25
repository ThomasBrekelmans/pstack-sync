import { spawnSync } from 'node:child_process';

// An error to show without a stack trace.
export class UserError extends Error {}

export type GitResult = { status: number; stdout: Buffer; stderr: string };

// Runs git, and returns the result whatever the exit code is.
export function tryGit(cwd: string, args: string[]): GitResult {
	const { error, status, stdout, stderr } = spawnSync('git', args, { cwd, maxBuffer: 256 * 1024 * 1024 });
	if (error) {
		throw error;
	}
	return { status: status ?? 1, stdout, stderr: stderr.toString().trim() };
}

export function git(cwd: string, args: string[]): Buffer {
	const result = tryGit(cwd, args);
	if (result.status !== 0) {
		throw new UserError(`git ${args.join(' ')} failed: ${result.stderr}`);
	}
	return result.stdout;
}

export function gitLines(cwd: string, args: string[]): string[] {
	return git(cwd, args).toString().split('\n').filter(Boolean);
}
