---
title: Write a clear prompt: five things to include before you send it
---

A quick test: show your prompt to a friend who knows nothing about what you are doing. If they have to ask questions, the AI will have to guess. Anthropic's documentation suggests this test, and it works for almost any model.

Here are five things to include. Not every prompt needs all of them, but when a result misses the mark, one of them is often missing.

## 1. The task

Name one specific task and start with a verb.

- Vague: `Write something about my café`
- Clear: `Write a description of my café for Google Maps, about 80 words`

## 2. The context

The AI doesn't know who your customers are, what you have tried or why you need this. Tell it, and above all tell it **why**. "Don't use ellipses" is an order. "This will be read aloud by a machine, so don't use ellipses" is a reason, and from that reason the AI can avoid other symbols you forgot to mention.

## 3. Examples

If you want a certain style, show it. Anthropic recommends 3 to 5 examples, different enough that the AI doesn't copy a single mold.

## 4. The shape of the result

A table or paragraphs? How long? In which language? Say what you **want** rather than what you don't: "write three flowing paragraphs" is easier to follow than "no bullet points".

## 5. What to do when something is missing

When a fact is missing, the AI may fill the gap itself. Tell it what to do instead:

`If information is missing, write [TO FILL IN] there. Don't make up numbers.`

## Put together

```text
Write a description of my café for Google Maps.

Context: a small café in an alley. Most customers are students who
come to study in the evening. The reader is choosing between a few
places nearby and needs to see right away if this one is good for
studying.

Facts: open 8:00 to 23:00, a power outlet at every table, a quiet
second floor, milk coffee for 25,000 VND.

Result: one paragraph of about 80 words, friendly, short sentences.
Use only the facts above. If something is missing, write [TO FILL IN].
```

The café is made up for this example. Replace the details with your own and try it.

## With long documents

When you paste a long document, put it at the top and your question at the end. You can wrap each part in tags such as `<document>` and `<question>` so the AI can tell the data from the request.

More: [Prompting best practices](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/be-clear-and-direct) from Anthropic.
