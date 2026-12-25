#!/usr/bin/env node
// Keeps the copy of the skills of pstack in a repository up to date. See README.md.
import { parseArgs } from 'node:util';

import { agentGuide } from './agent.ts';
import { git, UserError } from './git.ts';
import { Pstack } from './skills.ts';

const USAGE = `Usage: pstack-sync <command>, in the repository with your skills

  init                   Start using pstack here; see README.md for --target, --repository, --branch and --folder
  setup-with-agent       Print instructions for an agent, to install this and set up pstack here together with you
  status                 What changed upstream since we last reviewed it, and the problems of check
  diff <skill>           What changed upstream; with --mine, what we changed
  accept <skill>...      Merge the changes upstream into our version (or --all)
  skip <skill>...        Keep our version, and don't report these changes again (or --all)
  add <skill>...         Start using a skill; for one skill also --as <name> and --alias <name>
  remove <skill>...      Stop using a skill
  omit <skill>...        Don't report a new skill again
  check                  Look for forbidden names, dead references and conflicts in our copy (offline)`;

function printProblems(problems: string[]): void {
	console.log(problems.length === 0 ? 'No problems in our copy.' : `Problems in our copy:\n${problems.map((problem) => `  ${problem}`).join('\n')}`);
}

function printStatus(pstack: Pstack): void {
	const updates = pstack.updates();
	console.log(updates.length === 0 ? 'No changes upstream since we last reviewed our skills.' : 'Changed upstream:');
	for (const { skill, files, commits } of updates) {
		console.log(`\n  ${pstack.nameOf(skill)}: ${files.join(', ')}`);
		commits.forEach((commit) => console.log(`    ${commit}`));
	}
	const added = pstack.newSkills();
	if (added.length > 0) {
		console.log(`\nNew upstream (add or omit them): ${added.join(', ')}`);
	}
	console.log('');
	printProblems(pstack.check());
}

function printAccepted(pstack: Pstack, skill: string): void {
	const changes = pstack.accept(skill);
	console.log(`${skill}: ${changes.length === 0 ? 'nothing to merge' : ''}`);
	for (const { path, outcome, note } of changes) {
		console.log(`  ${outcome} ${path}${note ? ` (${note})` : ''}`);
	}
}

function main(): void {
	const { values, positionals } = parseArgs({
		allowPositionals: true,
		options: {
			help: { type: 'boolean', short: 'h' },
			mine: { type: 'boolean' },
			all: { type: 'boolean' },
			as: { type: 'string' },
			alias: { type: 'string', multiple: true },
			target: { type: 'string' },
			repository: { type: 'string' },
			branch: { type: 'string' },
			folder: { type: 'string' },
		},
	});
	const [command, ...names] = positionals;
	if (values.help || command === undefined) {
		console.log(USAGE);
		return;
	}
	// Before anything that needs a repository: the agent can still have to make it.
	if (command === 'setup-with-agent') {
		console.log(agentGuide(import.meta.dirname));
		return;
	}
	const root = git(process.cwd(), ['rev-parse', '--show-toplevel']).toString().trimEnd();
	const { target, repository, branch, folder } = values;
	const initOptions = Object.fromEntries(Object.entries({ target, repository, branch, folder }).filter(([, value]) => value !== undefined));
	if (command === 'init') {
		console.log(`Made ${Pstack.init(root, initOptions)}. See the skills you can add with status.`);
		return;
	}
	if (Object.keys(initOptions).length > 0) {
		throw new UserError(`--${Object.keys(initOptions)[0]} is only for init; change it in pstack.json`);
	}
	const pstack = new Pstack(root);
	const selected = (): string[] => {
		const skills = values.all ? pstack.updates().map(({ skill }) => skill) : names;
		if (skills.length === 0 && !values.all) {
			throw new UserError(`${command} needs the name of a skill`);
		}
		return skills;
	};
	if (command !== 'check') {
		pstack.fetch();
	}
	switch (command) {
		case 'status':
			return printStatus(pstack);
		case 'diff':
			return selected().forEach((skill) => process.stdout.write(pstack.diff(skill, values.mine ? 'mine' : 'upstream')));
		case 'accept':
			return selected().forEach((skill) => printAccepted(pstack, skill));
		case 'skip':
			return selected().forEach((skill) => pstack.skip(skill));
		case 'add':
			if (names.length > 1 && (values.as || values.alias)) {
				throw new UserError('--as and --alias are for one skill at a time');
			}
			return selected().forEach((skill) => pstack.add(skill, { name: values.as, aliases: values.alias }));
		case 'remove':
			return selected().forEach((skill) => pstack.remove(skill));
		case 'omit':
			return selected().forEach((skill) => pstack.omit(skill));
		case 'check': {
			const problems = pstack.check();
			printProblems(problems);
			process.exitCode = problems.length > 0 ? 1 : 0;
			return;
		}
		default:
			throw new UserError(`unknown command ${command}\n\n${USAGE}`);
	}
}

try {
	main();
} catch (error) {
	if (!(error instanceof UserError) && !(error instanceof TypeError && 'code' in error)) {
		throw error;
	}
	console.error(`error: ${error.message}`);
	process.exitCode = 1;
}
