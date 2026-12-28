# Antigravity question forms over ACP

Observed with Antigravity CLI `agy acp` 1.6.4 on Linux x64 (`agentInfo`: `Antigravity ACP Server`, 1.6.4) on 2026-12-28, in an owned session with no Google account: `AGY_LLM_GATEWAY_URL` pointed the CLI at a loopback stand-in model that called `ask_question`. The CLI and its ACP server are real; the model is not. A turn with a signed-in account has not been observed ([#3571](https://github.com/mihazs/lazysh/issues/3571)).

## Capabilities

`initialize` advertised protocol version 1; `loadSession`; prompt `image`, `audio` and `embeddedContext`; session `resume`, `close`, `load`, `list`, `additionalDirectories` and `fork`; MCP `http`; auth `logout`; and the vendor `_meta.antigravity` block (`tier`, `systemPrompt.append`, `autoReview`, `turnUsage`). Elicitation is a client capability, so the agent advertises nothing for it.

## Question channel

A client that sends `clientCapabilities.elicitation.form` receives standard ACP `elicitation/create` requests. `ask_question` asked for no `session/request_permission` first. Redacted request:

```json
{"jsonrpc":"2.0","id":"1","method":"elicitation/create","params":{"sessionId":"…","toolCallId":"…","mode":"form","message":"The agent has 2 questions.","requestedSchema":{"type":"object","properties":{"q1":{"type":"string","title":"…","oneOf":[{"const":"1","title":"…"},{"const":"2","title":"…"}]},"q1_other":{"type":"string","title":"Other","description":"Optional free-form answer to: …"},"q2":{"type":"array","title":"…","items":{"anyOf":[{"const":"1","title":"…"},{"const":"2","title":"…"}]}},"q2_other":{"type":"string","title":"Other","description":"Optional free-form answer to: …"}}}}}}
```

No field is required. A single-select question is a string with titled `oneOf` choices, a multi-select one an array with titled `anyOf` items, and each has a free-form `qN_other`.

## Replies

| Client reply | What the model received |
| --- | --- |
| `accept` with `{"q1":"2","q1_other":"teal","q2":["1","2"]}` | `A1: Blue, teal` and `A2: Small, Large` (option titles) |
| `accept` with `{}`, `decline` or `cancel` | `User Skipped` for every question |
| JSON-RPC error `-32602` | the CLI wrote the questions as `agent_message_chunk` text and ended the turn |
| no `elicitation` client capability | the same chat text, with no request |

The turn ended with `end_turn` in every case. The companion answers `-32602` for a form it cannot show (for example a question containing a line break), so such a question stays readable in chat.
