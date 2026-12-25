# pstack-sync

[pstack](https://github.com/cursor/plugins/tree/main/pstack) is a set of agent skills by Lauren Tan, written for
Cursor. This tool keeps your own, adjusted copy of the skills you like in any git repository. It shows what changed in
pstack since you last looked, and merges the changes you want into your copy.

## Install
It needs git and Node 22.18 or later. [An agent can do this for you](#set-it-up-with-an-agent), or do it yourself: clone
this repository to a folder where it can stay, and run one of these in it:

| With | Command |
| --- | --- |
| npm | `npm link` (with nvm or fnm: again for each version of Node) |
| pnpm | `pnpm link --global` up to version 10, `pnpm add --global .` from version 11 |
| Bun | `bun link` |
| No package manager | `ln -s "$PWD/pstack.ts" ~/.local/bin/pstack-sync`, or another folder on your `PATH` |

`pstack-sync` then works in every repository on your computer. Without installing it, run
`node <this folder>/pstack.ts` instead. Other ways to install it, such as from a git URL, don't work: they copy it to
`node_modules`, where Node doesn't run TypeScript.

## Start in a repository
```sh
pstack-sync init
pstack-sync status
pstack-sync add how why tdd
```

`init` makes `.agents/pstack.json`, and copies the license of pstack next to it, which must stay with your copy of the
skills. `status` lists the skills you can add. Commit the skills before you adjust them, so your own changes are easy to
see, and then edit them as you like.

| Option of `init` | Default | What it is |
| --- | --- | --- |
| `--target` | `.agents/skills` | Your folder of skills. Use `.claude/skills` in a repository that only has Claude Code; the config is then `.claude/pstack.json` |
| `--repository`, `--branch`, `--folder` | `cursor/plugins`, `main`, `pstack/skills` | Where the skills come from: any git repository with a folder per skill |

Claude Code only reads `.claude/skills`. To use `.agents/skills` with it, link the one to the other:
`mkdir -p .claude && ln -s ../.agents/skills .claude/skills`.

## Set it up with an agent
Give your agent this prompt in any new or existing repository:

```text
Clone https://github.com/ThomasBrekelmans/pstack-sync to a permanent folder I choose, run `node <that folder>/pstack.ts setup-with-agent` in this repository, and follow its instructions.
```

If `pstack-sync` is installed already, this is enough:

```text
Run `pstack-sync setup-with-agent` and follow its instructions.
```

The command only prints instructions. With them, the agent asks how to install the tool, runs `init` to fit your existing
`.agents` or `.claude` folder, takes you through the available skills in batches, and suggests which to add and how to
adapt them to your repository. You choose; the agent then adds and adjusts the skills.

## Check for updates
1. `pstack-sync status` lists the skills that changed, and new ones.
2. `pstack-sync diff tdd` shows the change, and `pstack-sync diff tdd --mine` what you adjusted yourself.
3. `pstack-sync accept tdd` merges the change into your copy. `pstack-sync skip tdd` keeps your copy as it is. After
   either, `status` doesn't report the change again.
4. `add` or `omit` the new skills.
5. Read the result with `git diff`: new text can go against your own choices without a conflict. Run
   `pstack-sync check`, and commit the skills together with `pstack.json`.

`accept` refuses a skill with changes that aren't committed. Where both sides changed the same lines, it leaves conflict
markers, with the version you last reviewed in the middle. Files that you deleted stay deleted.

## Other commands

| Command | What it does |
| --- | --- |
| `accept --all`, `skip --all` | Does it for every skill that changed |
| `add <skill> --as <name> --alias <name>` | Starts using a skill under another name, with a second name for its slash command. References to it in your other skills change too |
| `remove <skill>` | Deletes a skill with its aliases, and doesn't report it again |
| `omit <skill>` | Doesn't report a new skill again |
| `check` | Looks for forbidden names, references to files and skills that aren't there, and conflicts, without network access. Fails when it finds any |

The forbidden names are those of Cursor and its tools. To change them, add `forbidden` to `pstack.json`: a list of
regular expressions that replaces the default, or `[]` for none.

## How it works
`pstack.json` has the commit of pstack that you last reviewed for each skill, the skills you renamed, and those you
omitted. The merge is a three-way merge per file: the reviewed commit, your copy, and the latest commit. All
repositories share one small clone of pstack, in `~/.cache/pstack-sync`; you can delete it at any time.

To change the tool, run `npm install` once, then `npm test` and `npm run typecheck`.
