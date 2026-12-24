---
title: Install a skill from Montakun in Claude Code
---

A skill is a folder with a `SKILL.md` file that teaches an AI to do one job a certain way: write commit messages, check documents, find out why a piece of code exists. When you ask for that job, Claude opens the skill and reads it.

## Step 1: pick a skill and open its source

For example, [Commit archaeologist](https://montakun.com/en/p/commit-archaeologist-630) digs into the history of a piece of code. Its page shows the `SKILL.md` and links to the original on GitHub.

Open that link. Many skills are more than one file: this one also calls a script in a `scripts/` folder. If you copy only `SKILL.md`, it will complain that a file is missing.

## Step 2: read it before you install it

A skill is a set of instructions an AI will follow on your computer. Read `SKILL.md` and the scripts that come with it. Look out for commands that delete files, anything that sends data elsewhere, and an `allowed-tools` line that allows too much.

## Step 3: copy it to the right folder

- `~/.claude/skills/<skill-name>/`: works in all your projects
- `.claude/skills/<skill-name>/`: works in one project

Download the original repository, then copy the skill's **whole folder**:

```bash
git clone --depth 1 https://github.com/Shubhamsaboo/awesome-llm-apps
mkdir -p ~/.claude/skills
cp -r awesome-llm-apps/agent_skills/commit-archaeologist ~/.claude/skills/
```

Check the result. You should see a `SKILL.md`:

```bash
ls ~/.claude/skills/commit-archaeologist
```

If a skill is a single file, create the folder and paste the text into `SKILL.md`.

## Step 4: try it

Open Claude Code in a project that uses Git and type:

```text
/commit-archaeologist
```

Or just ask, for example "Why is this function written this way?". Claude picks the skill by itself when your question matches its description.

## If Claude doesn't use the skill

1. Ask "What skills are available?" and see whether it is on the list.
2. If it isn't, type `/reload-skills`, then check the path. A common mistake is one folder too many.
3. If it is listed but Claude never picks it, call it with `/skill-name`, or change `description` to sound more like the way you ask.
4. If it runs when you don't want it, add `disable-model-invocation: true` to the top of the file. It then runs only when you call it.

More: [Skills](https://code.claude.com/docs/en/skills) in the Claude Code documentation.
