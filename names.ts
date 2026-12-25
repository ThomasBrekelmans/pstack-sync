// Finds and replaces the names of skills in the text of other skills.

// A name with a dash, such as poteto-mode, is only ever the name of a skill. A
// single word, such as how, is one only after /, `, ** or `name: `.
function namePattern(name: string): RegExp {
	const before = name.includes('-') ? '(?<![\\w-])' : '(?<=[/`]|\\*\\*|^name: )';
	return new RegExp(`${before}${name}(?![\\w-])`, 'gm');
}

export function mentions(text: string, name: string): boolean {
	return namePattern(name).test(text);
}

export function renameSkills(text: string, renames: Map<string, string>): string {
	for (const [from, to] of renames) {
		text = text.replace(namePattern(from), to);
	}
	return text;
}
