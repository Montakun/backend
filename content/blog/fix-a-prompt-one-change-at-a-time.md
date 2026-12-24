---
title: Fix a prompt by changing one thing at a time
lang: en
tags: prompt, beginners
---

The result is wrong, so you rewrite the whole prompt. The new result is wrong in a different way, and now you can't tell which words helped. A slower method usually gets there sooner.

## 1. Name the problem in one sentence

"It's bad" gives you nothing to fix. "The email is twice as long as I need" does. Most problems fall into one of these:

| What you see                   | What is probably missing                      |
| ------------------------------ | --------------------------------------------- |
| Generic, could be about anyone | Context: who it's for and why                 |
| Right content, wrong shape     | The format: length, structure, language       |
| Right shape, wrong tone        | An example of the tone you want               |
| Made-up facts                  | The facts, and what to do when one is missing |
| Ignores part of the request    | Too many tasks in one prompt                  |

## 2. Run the same prompt again first

Models don't give the same answer every time. Run it two or three times before you change anything. If the problem appears once in three runs, you are looking at chance. If it appears every time, the prompt is the cause.

## 3. Change one thing

Pick the row that matches and change only that. Take a prompt like this:

```text
Write an email to a customer about their late order.
```

Say the problem is that it reads like a template. The missing piece is context:

```text
Write an email to a customer about their late order.

The order was due on Monday and will arrive on Thursday. It's a
birthday gift, and the birthday is on Friday. She has written to us
twice, so she needs the new date in the first sentence.
```

If the email is now right but too long, add one line about length. Leave the rest alone.

## 4. Say what you want, with the reason

"Don't be formal" leaves many options open. "Write the way you'd text a colleague" picks one. A short reason helps too: "she will read this on her phone, so keep it under 80 words" tells the model what the limit is for.

## 5. Keep the versions

Save each prompt next to its result, even in a plain text file. When version four turns out worse than version two, you can go back, and the pair shows you what that one change did.

With image and video models, keep the seed and other settings fixed if the tool lets you. Otherwise a new seed can look like the effect of a new word.

## When to start over

If you have added five corrections and the prompt now argues with itself, write a new one from what you learned. Put the most important need first and leave out the patches.

More: [Prompting best practices](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/be-clear-and-direct) from Anthropic.
