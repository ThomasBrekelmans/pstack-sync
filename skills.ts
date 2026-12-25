import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';

import { git, gitLines, tryGit, UserError } from './git.ts';
import { mentions, renameSkills } from './names.ts';

type Skill = {
	// The upstream commit we last reviewed.
	reviewed: string;
	// Our name, when it differs from the one upstream.
	name?: string;
	// Other names that start the skill.
	aliases?: string[];
};

type Config = {
	repository: string;
	branch: string;
	// The folder of the skills upstream.
	folder: string;
	// Our folder of skills, relative to the root of the repository.
	target?: string;
	// What check reports, instead of the default; [] for nothing.
	forbidden?: string[];
	// By their name upstream.
	skills: Record<string, Skill>;
	omitted: string[];
};

type UpstreamFile = { content: Buffer; executable: boolean };
type FileOutcome = 'updated' | 'added' | 'deleted' | 'conflict' | 'kept';
export type FileChange = { path: string; outcome: FileOutcome; note?: string };
export type SkillUpdate = { skill: string; files: string[]; commits: string[] };

// What check reports by default: names of Cursor, its tools and other products.
// Regular expressions, without a difference between upper and lower case.
const FORBIDDEN = [
	'\\bcursor\\b',
	'\\.mdc\\b',
	'\\bbugbot\\b',
	'generalPurpose',
	'AskQuestion',
	'subagent_type',
	'\\bgemini\\b',
	'\\bgrok\\b',
	'poteto-agent',
	'comment-sicko',
	'/deslop\\b',
	'\\bcontrol-(?:ui|cli)\\b',
	'\\bclaude-(?:opus|fable|sonnet)-\\d',
	'\\borigin pr\\b',
	'\\bTask (?:tool|call|subagent)',
];

const DEFAULTS = {
	repository: 'https://github.com/cursor/plugins.git',
	branch: 'main',
	folder: 'pstack/skills',
	target: '.agents/skills',
};
export type InitOptions = Partial<typeof DEFAULTS>;

// Where the config can be. The last is that of the script this tool comes from.
const CONFIGS = ['.agents/pstack.json', '.claude/pstack.json', 'scripts/pstack/pstack.json'];

const findConfig = (root: string): string | undefined => CONFIGS.find((path) => existsSync(join(root, path)));

const isBinary = (content: Buffer): boolean => content.includes(0);
const isMarkdown = (path: string): boolean => path.endsWith('.md');

function listFiles(folder: string): string[] {
	if (!existsSync(folder)) {
		return [];
	}
	return readdirSync(folder, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile() && entry.name !== '.DS_Store')
		.map((entry) => relative(folder, join(entry.parentPath, entry.name)))
		.sort();
}

function write(path: string, { content, executable }: UpstreamFile): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content);
	chmodSync(path, executable ? 0o755 : 0o644);
}

export class Pstack {
	readonly #root: string;
	readonly #configPath: string;
	readonly #config: Config;
	readonly #target: string;
	readonly #forbidden: RegExp | undefined;
	readonly #cache: string;

	constructor(root: string) {
		const path = findConfig(root);
		if (path === undefined) {
			throw new UserError(`there's no pstack.json in ${root}; start with init`);
		}
		this.#root = root;
		this.#configPath = join(root, path);
		this.#config = JSON.parse(readFileSync(this.#configPath, 'utf8')) as Config;
		this.#target = this.#config.target ?? DEFAULTS.target;
		const forbidden = this.#config.forbidden ?? FORBIDDEN;
		this.#forbidden = forbidden.length > 0 ? new RegExp(forbidden.join('|'), 'i') : undefined;
		// One clone per upstream repository, for all repositories that use it.
		const hash = createHash('sha256').update(this.#config.repository).digest('hex').slice(0, 12);
		this.#cache = join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'pstack-sync', hash);
	}

	// Starts using pstack in a repository, without any skills yet.
	static init(root: string, options: InitOptions = {}): string {
		const existing = findConfig(root);
		if (existing !== undefined) {
			throw new UserError(`${existing} exists already`);
		}
		const { repository, branch, folder, target } = { ...DEFAULTS, ...options };
		if (lstatSync(join(root, target), { throwIfNoEntry: false })?.isSymbolicLink()) {
			throw new UserError(`${target} is a link; use the folder it links to as --target`);
		}
		const path = target.startsWith('.claude/') ? '.claude/pstack.json' : '.agents/pstack.json';
		const config: Config = { repository, branch, folder, target, skills: {}, omitted: [] };
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), `${JSON.stringify(config, null, '\t')}\n`);
		try {
			const pstack = new Pstack(root);
			pstack.fetch();
			pstack.#upstreamSkills(pstack.#latest());
			pstack.#copyLicense();
		} catch (error) {
			rmSync(join(root, path));
			throw error;
		}
		return path;
	}

	// A copy of the skills must come with their license.
	#copyLicense(): void {
		for (let folder = dirname(this.#config.folder); ; folder = dirname(folder)) {
			const { status, stdout } = tryGit(this.#cache, ['show', `${this.#latest()}:${folder === '.' ? '' : `${folder}/`}LICENSE`]);
			if (status === 0) {
				writeFileSync(join(dirname(this.#configPath), 'PSTACK-LICENSE'), stdout);
				return;
			}
			if (folder === '.') {
				return;
			}
		}
	}

	get skills(): string[] {
		return Object.keys(this.#config.skills);
	}

	// Accepts both names, as people will use either.
	#find(name: string): string {
		const found = this.skills.find((skill) => skill === name || this.nameOf(skill) === name);
		if (found === undefined) {
			throw new UserError(`${name} isn't a skill we use from pstack (see pstack.json)`);
		}
		return found;
	}

	nameOf(skill: string): string {
		return this.#config.skills[skill]?.name ?? skill;
	}

	#dir(name: string): string {
		return join(this.#root, this.#target, name);
	}

	#save(): void {
		const { skills, omitted } = this.#config;
		const sorted = Object.fromEntries(Object.entries(skills).sort(([a], [b]) => a.localeCompare(b)));
		const config = { ...this.#config, skills: sorted, omitted: [...omitted].sort() };
		writeFileSync(this.#configPath, `${JSON.stringify(config, null, '\t')}\n`);
	}

	#refuseUncommitted(name: string): void {
		if (gitLines(this.#root, ['status', '--porcelain', '--', this.#dir(name)]).length > 0) {
			throw new UserError(`${this.#target}/${name} has uncommitted changes; commit or undo them first`);
		}
	}

	// Gets the latest version of pstack. Large files, such as images, are left out
	// until something reads them.
	fetch(): void {
		const { repository, branch } = this.#config;
		if (existsSync(this.#cache)) {
			git(this.#cache, ['fetch', '--quiet', 'origin', branch]);
		} else {
			mkdirSync(dirname(this.#cache), { recursive: true });
			git(this.#root, ['clone', '--quiet', '--no-checkout', '--filter=blob:limit=100k', '--branch', branch, repository, this.#cache]);
		}
	}

	#latest(): string {
		return git(this.#cache, ['rev-parse', `origin/${this.#config.branch}`]).toString().trim();
	}

	#upstreamSkills(commit: string): string[] {
		return gitLines(this.#cache, ['ls-tree', '-d', '--name-only', `${commit}:${this.#config.folder}`]);
	}

	// The files of a skill upstream, with our names of the skills in them.
	#upstream(skill: string, commit: string): Map<string, UpstreamFile> {
		const renames = new Map(this.skills.filter((key) => this.nameOf(key) !== key).map((key) => [key, this.nameOf(key)]));
		const folder = `${this.#config.folder}/${skill}/`;
		const files = new Map<string, UpstreamFile>();
		for (const line of git(this.#cache, ['ls-tree', '-r', '-z', commit, '--', folder]).toString().split('\0').filter(Boolean)) {
			const [, mode, hash, path] = /^(\d+) blob (\w+)\t(.*)$/s.exec(line) ?? [];
			if (path === undefined) {
				throw new UserError(`can't use ${line}: it isn't a file`);
			}
			let content = git(this.#cache, ['cat-file', 'blob', hash]);
			if (!isBinary(content)) {
				content = Buffer.from(renameSkills(content.toString(), renames));
			}
			files.set(path.slice(folder.length), { content, executable: mode === '100755' });
		}
		return files;
	}

	#ours(skill: string, path: string): Buffer | undefined {
		const file = join(this.#dir(this.nameOf(skill)), path);
		return existsSync(file) ? readFileSync(file) : undefined;
	}

	// The skills with changes upstream since we last reviewed them. Leaves out
	// changes to files that we deleted from our copy.
	updates(): SkillUpdate[] {
		const latest = this.#latest();
		const updates: SkillUpdate[] = [];
		for (const skill of this.skills) {
			const { reviewed } = this.#config.skills[skill];
			const folder = `${this.#config.folder}/${skill}`;
			const files = gitLines(this.#cache, ['diff', '--name-only', '--no-renames', `--relative=${folder}/`, reviewed, latest]).filter(
				(path) => this.#ours(skill, path) !== undefined || tryGit(this.#cache, ['cat-file', '-e', `${reviewed}:${folder}/${path}`]).status !== 0,
			);
			if (files.length > 0) {
				const commits = gitLines(this.#cache, ['log', '--format=%h %as %s', `${reviewed}..${latest}`, '--', folder]);
				updates.push({ skill, files, commits });
			}
		}
		return updates;
	}

	newSkills(): string[] {
		const known = new Set([...this.skills, ...this.#config.omitted]);
		return this.#upstreamSkills(this.#latest()).filter((skill) => !known.has(skill));
	}

	// What changed upstream since we last reviewed the skill, or what we changed.
	diff(name: string, which: 'upstream' | 'mine'): string {
		const skill = this.#find(name);
		const { reviewed } = this.#config.skills[skill];
		const dir = mkdtempSync(join(tmpdir(), 'pstack-'));
		try {
			const writeAll = (folder: string, files: Map<string, UpstreamFile>): void => {
				mkdirSync(join(dir, folder));
				files.forEach((file, path) => write(join(dir, folder, path), file));
			};
			writeAll('reviewed', this.#upstream(skill, reviewed));
			if (which === 'upstream') {
				writeAll('latest', this.#upstream(skill, this.#latest()));
			} else {
				const ours = this.#dir(this.nameOf(skill));
				mkdirSync(join(dir, 'mine'));
				listFiles(ours).forEach((path) => write(join(dir, 'mine', path), { content: readFileSync(join(ours, path)), executable: false }));
			}
			// Our copy of the mode isn't compared: only the content matters here.
			return tryGit(dir, ['-c', 'core.fileMode=false', 'diff', '--no-index', 'reviewed', which === 'upstream' ? 'latest' : 'mine']).stdout.toString();
		} finally {
			rmSync(dir, { recursive: true });
		}
	}

	// Merges the changes upstream into our version.
	accept(name: string): FileChange[] {
		const skill = this.#find(name);
		const ourName = this.nameOf(skill);
		this.#refuseUncommitted(ourName);
		const latest = this.#latest();
		const base = this.#upstream(skill, this.#config.skills[skill].reviewed);
		const theirs = this.#upstream(skill, latest);
		if (theirs.size === 0) {
			throw new UserError(`${skill} doesn't exist upstream anymore; keep it with skip, or remove it`);
		}
		const changes: FileChange[] = [];
		for (const path of [...new Set([...base.keys(), ...theirs.keys()])].sort()) {
			const change = this.#mergeFile(skill, path, base.get(path), theirs.get(path));
			if (change !== undefined) {
				changes.push(change);
			}
		}
		this.#config.skills[skill].reviewed = latest;
		this.#save();
		return changes;
	}

	#mergeFile(skill: string, path: string, base: UpstreamFile | undefined, theirs: UpstreamFile | undefined): FileChange | undefined {
		const target = join(this.#dir(this.nameOf(skill)), path);
		const ours = this.#ours(skill, path);
		if (base && theirs && base.content.equals(theirs.content) && base.executable === theirs.executable) {
			return undefined;
		}
		if (ours === undefined) {
			if (base) {
				return theirs && { path, outcome: 'kept', note: 'we deleted it; it changed upstream' };
			}
			write(target, theirs!);
			return { path, outcome: 'added' };
		}
		if (theirs === undefined) {
			if (!ours.equals(base!.content)) {
				return { path, outcome: 'kept', note: 'deleted upstream, but we changed it' };
			}
			rmSync(target);
			return { path, outcome: 'deleted' };
		}
		if (ours.equals(theirs.content)) {
			write(target, theirs);
			return { path, outcome: 'updated' };
		}
		if (base && ours.equals(base.content)) {
			write(target, theirs);
			return { path, outcome: 'updated' };
		}
		if ([ours, theirs.content, base?.content].some((content) => content && isBinary(content))) {
			return { path, outcome: 'kept', note: 'a binary file that changed on both sides' };
		}
		const dir = mkdtempSync(join(tmpdir(), 'pstack-'));
		try {
			writeFileSync(join(dir, 'ours'), ours);
			writeFileSync(join(dir, 'base'), base?.content ?? '');
			writeFileSync(join(dir, 'theirs'), theirs.content);
			const result = tryGit(dir, ['merge-file', '-p', '--diff3', '-L', 'ours', '-L', 'reviewed', '-L', 'pstack', 'ours', 'base', 'theirs']);
			// The exit code is the number of conflicts, at most 127; higher is an error.
			if (result.status > 127) {
				throw new UserError(`git merge-file failed on ${path}: ${result.stderr}`);
			}
			write(target, { content: result.stdout, executable: theirs.executable });
			return { path, outcome: result.status === 0 ? 'updated' : 'conflict' };
		} finally {
			rmSync(dir, { recursive: true });
		}
	}

	skip(name: string): void {
		this.#config.skills[this.#find(name)].reviewed = this.#latest();
		this.#save();
	}

	add(skill: string, options: { name?: string; aliases?: string[] } = {}): void {
		const latest = this.#latest();
		if (this.skills.includes(skill)) {
			throw new UserError(`we already use ${skill}`);
		}
		if (!this.#upstreamSkills(latest).includes(skill)) {
			throw new UserError(`${skill} isn't a skill of pstack`);
		}
		const name = options.name ?? skill;
		const aliases = options.aliases ?? [];
		for (const target of [name, ...aliases]) {
			if (existsSync(this.#dir(target))) {
				throw new UserError(`${this.#target}/${target} exists already; choose another name with --as`);
			}
		}
		this.#config.skills[skill] = { reviewed: latest, ...(name !== skill && { name }), ...(aliases.length > 0 && { aliases }) };
		this.#config.omitted = this.#config.omitted.filter((omitted) => omitted !== skill);
		this.#upstream(skill, latest).forEach((file, path) => write(join(this.#dir(name), path), file));
		for (const alias of aliases) {
			const text = `---\nname: ${alias}\ndescription: Another name for /${name}.\ndisable-model-invocation: true\n---\n\nRead [${name}](../${name}/SKILL.md) and follow it.\n`;
			write(join(this.#dir(alias), 'SKILL.md'), { content: Buffer.from(text), executable: false });
		}
		if (name !== skill) {
			this.#renameInOurSkills(new Map([[skill, name]]));
		}
		this.#save();
	}

	#renameInOurSkills(renames: Map<string, string>): void {
		for (const { path, text } of this.#ourTexts()) {
			const renamed = renameSkills(text, renames);
			if (renamed !== text) {
				writeFileSync(path, renamed);
			}
		}
	}

	*#ourTexts(): Generator<{ name: string; path: string; text: string }> {
		for (const skill of this.skills) {
			const dir = this.#dir(this.nameOf(skill));
			for (const file of listFiles(dir)) {
				const content = readFileSync(join(dir, file));
				if (!isBinary(content)) {
					yield { name: this.nameOf(skill), path: join(dir, file), text: content.toString() };
				}
			}
		}
	}

	remove(name: string): void {
		const skill = this.#find(name);
		const dirs = [this.nameOf(skill), ...(this.#config.skills[skill].aliases ?? [])];
		dirs.forEach((dir) => this.#refuseUncommitted(dir));
		dirs.forEach((dir) => rmSync(this.#dir(dir), { recursive: true, force: true }));
		delete this.#config.skills[skill];
		this.#config.omitted.push(skill);
		this.#save();
	}

	omit(skill: string): void {
		if (!this.skills.includes(skill) && !this.#config.omitted.includes(skill)) {
			this.#config.omitted.push(skill);
			this.#save();
		}
	}

	// Problems in our copy: forbidden names, skills we omitted or renamed, links
	// that lead nowhere, and conflicts that aren't resolved.
	check(): string[] {
		const problems: string[] = [];
		const gone = [...this.#config.omitted, ...this.skills.filter((skill) => this.nameOf(skill) !== skill)];
		for (const { name, path, text } of this.#ourTexts()) {
			text.split('\n').forEach((line, index) => {
				const at = `${relative(this.#root, path)}:${index + 1}`;
				const foreign = this.#forbidden?.exec(line);
				if (foreign) {
					problems.push(`${at}: names ${foreign[0]}`);
				}
				for (const skill of gone) {
					if (mentions(line, skill)) {
						problems.push(`${at}: refers to ${skill}, which we ${this.#config.omitted.includes(skill) ? 'omitted' : 'renamed'}`);
					}
				}
				if (/^(<{7}|>{7}) /.test(line)) {
					problems.push(`${at}: has a merge conflict`);
				}
				if (!isMarkdown(path)) {
					return;
				}
				for (const [, link] of line.matchAll(/\]\((?!\w+:|#)([^)\s#]+)/g)) {
					if (!existsSync(join(dirname(path), link))) {
						problems.push(`${at}: links to ${link}, which doesn't exist`);
					}
				}
				for (const [, file] of line.matchAll(/`((?:playbooks|scripts|references)\/[\w./-]+)/g)) {
					if (!existsSync(join(this.#dir(name), file)) && !existsSync(join(this.#root, file))) {
						problems.push(`${at}: names ${file}, which doesn't exist`);
					}
				}
			});
		}
		return problems;
	}
}
