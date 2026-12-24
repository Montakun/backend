---
title: Install an agent in Claude Code in five minutes
---

In Claude Code, a subagent is an assistant with a job of its own: one reviews code, another runs the tests. Each agent is a Markdown file, so installing one means putting a file in the right place.

You need Claude Code first. If you don't have it yet, follow the [official quickstart](https://code.claude.com/docs/en/quickstart).

## Step 1: choose where the file goes

| Folder                         | Where the agent works                                          |
| ------------------------------ | -------------------------------------------------------------- |
| `.claude/agents/` in a project | That project only. Commit it to Git and your whole team has it |
| `~/.claude/agents/`            | Every project on your computer                                 |

If both places have an agent with the same name, the one in the project is used.

## Step 2: create the file

The example below is a code review agent. In your project folder, run:

```bash
mkdir -p .claude/agents
```

Then create `.claude/agents/code-reviewer.md`:

```markdown
---
name: code-reviewer
description: Reviews recent code changes for bugs and security risks. Use after finishing a code change.
tools: Read, Glob, Grep
model: sonnet
---

You review code. Read the files you are given and the places that call
them, then list the problems in order of severity.

For each problem give the file and line, what will break, and a short fix.
If there are no problems, say so.
```

The part between the two `---` lines is the configuration:

- `name` and `description` are required. Claude reads `description` to decide when to hand work over, so say clearly **when to use it**.
- `tools` lists what the agent may use. This one can read files but not change them. Without this line the agent gets every tool available to subagents, so set it yourself for an agent you got from someone else.
- `model` can be `sonnet`, `opus`, `haiku` and so on. Leave it out and the agent normally runs on the model you are using.

The text below that is what the agent is told to do.

Don't want to write it by hand? Ask Claude Code: "Create a code review agent for me and save it in this project."

## Step 3: try it

Claude Code picks up the new file within a few seconds. Type:

```text
Use the code-reviewer agent to look at the files I just changed
```

You can also type `@` and pick the agent from the list.

## If it doesn't work

- **Claude can't find the agent:** check that the file ends in `.md`, is in the right folder and has both `name` and `description`. If all of that is right, restart Claude Code.
- **Claude never hands work to it:** make `description` more specific, or ask for the agent by name.
- **`/agents` doesn't open a screen for creating agents:** in recent versions the command only reminds you to ask Claude or edit the files yourself.

More: [Subagents](https://code.claude.com/docs/en/sub-agents) in the Claude Code documentation.
