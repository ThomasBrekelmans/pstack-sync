// What setup-with-agent prints: instructions for an agent, not for a person.
// The folder is that of this tool.
export const agentGuide = (folder: string): string => `Set up pstack-sync in this repository, together with the user. It keeps an adjusted copy of the agent skills of pstack
here. The tool is in ${folder}. Run \`pstack-sync --help\` for all commands.

1. Install
   - If \`pstack-sync --help\` works already, skip to step 2.
   - The tool needs git and Node 22.18 or later. Check both.
   - It must stay in its folder, with a link to it on the PATH. A copy in node_modules, such as from
     \`npm install --global\` with a git URL or \`bun add --global\`, doesn't work: Node doesn't run TypeScript there.
   - Check which of these the user has, and ask which to use. Suggest the package manager they use already:
     - npm: \`npm link\`. With nvm or fnm, this is only for the current version of Node.
     - pnpm 10 or earlier: \`pnpm link --global\`. pnpm 11 or later: \`pnpm add --global .\`
     - Bun: \`bun link\`. Node is still needed to run the tool.
     - No package manager, on macOS or Linux: \`ln -s "${folder}/pstack.ts" ~/.local/bin/pstack-sync\`, or another folder of
       the user that is on the PATH.
   - Run the command in ${folder}, and then check that \`pstack-sync --help\` works in this repository. If it isn't found, the
     folder with global commands isn't on the PATH: ask the user before you change their shell configuration.

2. Initialize
   - If this isn't a git repository yet, ask the user whether to run \`git init\`.
   - If .agents/pstack.json or .claude/pstack.json exists, skip to step 3.
   - Look for existing skills in .agents/skills and .claude/skills, and run \`pstack-sync init --target <folder>\` with the
     folder that has them. If one is a link to the other, use the real folder. If both have their own skills, ask the user.
   - If neither exists, use .claude/skills if the user only uses Claude Code, and .agents/skills otherwise. Claude Code
     doesn't read .agents/skills: if they use it too, offer to link .claude/skills to it.

3. Learn what there is
   - \`pstack-sync status\` lists the skills that can be added.
   - Read the SKILL.md of each. They are in a clone in ~/.cache/pstack-sync (or $XDG_CACHE_HOME/pstack-sync) without a
     working tree: \`git -C <clone> show origin/main:pstack/skills/<skill>/SKILL.md\`. If pstack.json has another
     repository, branch or folder, use those.
   - Read the existing skills, agent instructions and conventions of this repository, if any.

4. Choose with the user
   - Go through all available skills in batches of at most 10 related ones. For each skill, say in a line or two what it
     does, whether you suggest to add or omit it, and how to adapt it to this repository: its name, overlap with existing
     skills, and the tools and conventions used here.
   - Wait for the choices of the user before the next batch. Don't choose for them.

5. Apply
   - \`pstack-sync add <skill>...\` and \`pstack-sync omit <skill>...\`, as the user chose. To rename a skill, use
     \`pstack-sync add <skill> --as <name>\`.
   - Ask the user to approve a commit of the unchanged skills with pstack.json and PSTACK-LICENSE, so that later changes
     are easy to see. Then adapt the skills as agreed.

6. Finish
   - Run \`pstack-sync check\`, and fix what it finds.
   - Summarize the result, and let the user review \`git diff\` before you commit it.`;
