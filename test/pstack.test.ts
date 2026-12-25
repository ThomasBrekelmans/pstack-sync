import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { git, UserError } from '../git.ts';
import { Pstack } from '../skills.ts';

let dir: string;
let upstream: string;
let root: string;

function put(repository: string, files: Record<string, string | null>): void {
	for (const [path, content] of Object.entries(files)) {
		const file = join(repository, path);
		if (content === null) {
			rmSync(file);
		} else {
			mkdirSync(dirname(file), { recursive: true });
			writeFileSync(file, content);
		}
	}
}

function commit(repository: string, files: Record<string, string | null>, message = 'Change'): void {
	put(repository, files);
	git(repository, ['add', '--all']);
	git(repository, ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '-m', message]);
}

const read = (path: string): string => readFileSync(join(root, '.agents/skills', path), 'utf8');
const has = (path: string): boolean => existsSync(join(root, '.agents/skills', path));

// A new instance, as each run of the script is.
function open(): Pstack {
	const pstack = new Pstack(root);
	pstack.fetch();
	return pstack;
}

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'pstack-test-'));
	upstream = join(dir, 'upstream');
	root = join(dir, 'root');
	process.env.XDG_CACHE_HOME = join(dir, 'cache');
	for (const repository of [upstream, root]) {
		mkdirSync(repository);
		git(repository, ['init', '--quiet', '--initial-branch=main']);
	}
	put(upstream, { 'pstack/skills/mode/run.sh': 'echo hi\n', 'pstack/LICENSE': 'MIT\n', LICENSE: 'other\n' });
	chmodSync(join(upstream, 'pstack/skills/mode/run.sh'), 0o755);
	commit(upstream, {
		'pstack/skills/mode/SKILL.md': '---\nname: mode\n---\n\none\ntwo\nthree\nfour\nfive\n',
		'pstack/skills/mode/extra.md': 'extra\n',
		'pstack/skills/bro/SKILL.md': '---\nname: bro\n---\n\nTalk, bro.\n',
		'pstack/skills/user/SKILL.md': 'Use `/bro` and [bro](../bro/SKILL.md), my bro.\n',
	});
	Pstack.init(root, { repository: upstream });
	commit(root, {});
});

afterEach(() => rmSync(dir, { recursive: true }));

test('adds a skill, with executable files', () => {
	open().add('mode');
	assert.match(read('mode/SKILL.md'), /three/);
	assert.ok(statSync(join(root, '.agents/skills/mode/run.sh')).mode & 0o100);
	assert.deepEqual(open().newSkills(), ['bro', 'user']);
	assert.deepEqual(open().updates(), []);
});

test('refuses to replace a skill of our own', () => {
	commit(root, { '.agents/skills/mode/SKILL.md': 'ours\n' });
	assert.throws(() => open().add('mode'), /exists already/);
	assert.equal(read('mode/SKILL.md'), 'ours\n');
});

test('merges changes upstream with ours', () => {
	open().add('mode');
	commit(root, { '.agents/skills/mode/SKILL.md': read('mode/SKILL.md').replace('one', 'ONE') });
	commit(upstream, { 'pstack/skills/mode/SKILL.md': '---\nname: mode\n---\n\none\ntwo\nthree\nfour\nFIVE\n', 'pstack/skills/mode/new.md': 'new\n' }, 'Better five');
	const [update] = open().updates();
	assert.deepEqual(update.files, ['SKILL.md', 'new.md']);
	assert.match(update.commits[0], /Better five$/);
	assert.deepEqual(open().accept('mode'), [
		{ path: 'SKILL.md', outcome: 'updated' },
		{ path: 'new.md', outcome: 'added' },
	]);
	assert.match(read('mode/SKILL.md'), /ONE\ntwo\nthree\nfour\nFIVE/);
	assert.deepEqual(open().updates(), []);
});

test("doesn't report changes to a skill whose name starts with that of ours", () => {
	commit(upstream, { 'pstack/skills/mode-video/SKILL.md': 'video\n' });
	open().add('mode');
	commit(upstream, { 'pstack/skills/mode-video/SKILL.md': 'changed\n' });
	assert.deepEqual(open().updates(), []);
});

test('marks conflicts, and check reports them', () => {
	open().add('mode');
	commit(root, { '.agents/skills/mode/SKILL.md': read('mode/SKILL.md').replace('three', 'ours') });
	commit(upstream, { 'pstack/skills/mode/SKILL.md': '---\nname: mode\n---\n\none\ntwo\ntheirs\nfour\nfive\n' });
	assert.equal(open().accept('mode')[0].outcome, 'conflict');
	assert.match(read('mode/SKILL.md'), /<<<<<<< ours\nours\n[^]*theirs\n>>>>>>> pstack/);
	assert.ok(open().check().some((problem) => problem.includes('merge conflict')));
});

test('skip keeps our version, and later changes still merge', () => {
	open().add('mode');
	commit(root, {});
	commit(upstream, { 'pstack/skills/mode/SKILL.md': '---\nname: mode\n---\n\nONE\ntwo\nthree\nfour\nfive\n' });
	open().skip('mode');
	assert.deepEqual(open().updates(), []);
	commit(root, {});
	commit(upstream, { 'pstack/skills/mode/SKILL.md': '---\nname: mode\n---\n\nONE\ntwo\nthree\nfour\nFIVE\n' });
	assert.equal(open().accept('mode')[0].outcome, 'updated');
	assert.match(read('mode/SKILL.md'), /one\ntwo\nthree\nfour\nFIVE/);
});

test('a file we deleted stays deleted, and its changes are not reported', () => {
	open().add('mode');
	commit(root, { '.agents/skills/mode/extra.md': null });
	commit(upstream, { 'pstack/skills/mode/extra.md': 'changed\n' });
	assert.deepEqual(open().updates(), []);
	assert.equal(open().accept('mode')[0].outcome, 'kept');
	assert.ok(!has('mode/extra.md'));
});

test('a file deleted upstream goes, unless we changed it', () => {
	open().add('mode');
	commit(root, { '.agents/skills/mode/run.sh': 'ours\n' });
	commit(upstream, { 'pstack/skills/mode/extra.md': null, 'pstack/skills/mode/run.sh': null });
	assert.deepEqual(open().accept('mode').map(({ outcome }) => outcome), ['deleted', 'kept']);
	assert.ok(!has('mode/extra.md'));
	assert.equal(read('mode/run.sh'), 'ours\n');
});

test('refuses to merge into uncommitted changes', () => {
	open().add('mode');
	assert.throws(() => open().accept('mode'), /uncommitted changes/);
	assert.throws(() => open().remove('mode'), /uncommitted changes/);
});

test('renames a skill in every skill, also in those added before and after', () => {
	open().add('user');
	open().add('bro', { name: 'plainly', aliases: ['bro'] });
	assert.match(read('plainly/SKILL.md'), /^name: plainly$/m);
	assert.match(read('plainly/SKILL.md'), /Talk, bro\./);
	assert.equal(read('user/SKILL.md'), 'Use `/plainly` and [bro](../plainly/SKILL.md), my bro.\n');
	assert.match(read('bro/SKILL.md'), /^name: bro$/m);
	assert.match(read('bro/SKILL.md'), /\.\.\/plainly\/SKILL\.md/);
	commit(root, {});
	commit(upstream, { 'pstack/skills/user/SKILL.md': 'Always use `/bro` and [bro](../bro/SKILL.md), my bro.\n' });
	assert.equal(open().accept('user')[0].outcome, 'updated');
	assert.match(read('user/SKILL.md'), /^Always use `\/plainly`/);
	assert.equal(open().diff('plainly', 'mine'), '');
});

test('diff shows the changes upstream, or ours', () => {
	open().add('mode');
	commit(root, { '.agents/skills/mode/extra.md': 'mine\n' });
	commit(upstream, { 'pstack/skills/mode/extra.md': 'theirs\n' });
	assert.match(open().diff('mode', 'upstream'), /-extra\n\+theirs/);
	assert.match(open().diff('mode', 'mine'), /-extra\n\+mine/);
});

test('removes a skill with its aliases', () => {
	open().add('bro', { name: 'plainly', aliases: ['bro'] });
	commit(root, {});
	open().remove('plainly');
	assert.ok(!has('plainly') && !has('bro'));
	assert.ok(!open().newSkills().includes('bro'));
});

test('check finds Cursor names, omitted skills and dead links', () => {
	open().add('user');
	open().omit('bro');
	put(root, { '.agents/skills/user/SKILL.md': 'Use Cursor.\nRun `/bro`, bro.\n[x](missing.md) [y](https://example.com)\nSee `playbooks/gone.md`.\n' });
	assert.deepEqual(
		open()
			.check()
			.map((problem) => problem.replace('.agents/skills/user/SKILL.md:', '')),
		['1: names Cursor', '2: refers to bro, which we omitted', "3: links to missing.md, which doesn't exist", "4: names playbooks/gone.md, which doesn't exist"],
	);
});

test('init copies the closest license, and refuses to run twice', () => {
	assert.equal(readFileSync(join(root, '.agents/PSTACK-LICENSE'), 'utf8'), 'MIT\n');
	assert.throws(() => Pstack.init(root), /exists already/);
});

test('init leaves nothing behind when the folder upstream is wrong', () => {
	rmSync(join(root, '.agents'), { recursive: true });
	assert.throws(() => Pstack.init(root, { repository: upstream, folder: 'nope' }), UserError);
	assert.throws(() => new Pstack(root), /start with init/);
});

test('uses another folder for the skills', () => {
	rmSync(join(root, '.agents'), { recursive: true });
	assert.equal(Pstack.init(root, { repository: upstream, target: '.claude/skills' }), '.claude/pstack.json');
	open().add('mode');
	assert.ok(existsSync(join(root, '.claude/skills/mode/SKILL.md')));
	assert.throws(() => open().remove('mode'), /^Error: \.claude\/skills\/mode has uncommitted changes/);
});

test('refuses a target that is a link', () => {
	rmSync(join(root, '.agents'), { recursive: true });
	mkdirSync(join(root, '.claude'));
	symlinkSync('../skills', join(root, '.claude/skills'));
	assert.throws(() => Pstack.init(root, { repository: upstream, target: '.claude/skills' }), /is a link/);
});

test('check uses the forbidden names of the config', () => {
	open().add('mode');
	put(root, { '.agents/skills/mode/extra.md': 'Use Cursor and Emacs.\n' });
	const path = join(root, '.agents/pstack.json');
	const config = JSON.parse(readFileSync(path, 'utf8'));
	for (const [forbidden, problems] of [[['emacs'], ['.agents/skills/mode/extra.md:1: names Emacs']], [[], []]]) {
		writeFileSync(path, JSON.stringify({ ...config, forbidden }));
		assert.deepEqual(new Pstack(root).check(), problems);
	}
});

test('setup-with-agent prints instructions, also outside a repository', () => {
	const script = join(import.meta.dirname, '../pstack.ts');
	const { status, stdout } = spawnSync(process.execPath, [script, 'setup-with-agent'], { cwd: dir, encoding: 'utf8' });
	assert.equal(status, 0);
	assert.match(stdout, /pstack-sync init --target/);
	assert.ok(stdout.includes(`The tool is in ${join(import.meta.dirname, '..')}.`));
	assert.equal(existsSync(join(dir, '.agents')), false);
});
