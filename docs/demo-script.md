# 60–90 second demo

This is a live walkthrough, not a prerecorded claim about speed or success. Use a
machine with Zen Browser and an MCP client already configured. Results depend on
the pages that load and the agent's MCP client. Do not stage fake output.

## Before recording

- Install Node.js 22+, Zen Browser, and `@spaxe-dev/zen-mcp`.
- Run `zen-mcp setup`, then `zen-mcp onboard` and select the client being used.
- Start a fresh agent session. Confirm Zen MCP is connected and choose a
  low-risk public documentation topic with stable pages.
- Keep the dedicated profile. Do not sign in to a personal account for this demo.
- Have the URLs ready, and ensure each source actually contains material to
  compare. Do not claim a citation is verified unless the tool reports it as
  verified.

## Timed walkthrough

**0:00–0:12 — Establish the boundary**  
Show the project name and run `zen-mcp doctor` in a terminal. Say: “Zen MCP is
an MCP server for Zen Browser. It starts and owns a separate browser profile;
it does not attach to my everyday Zen window.”

**0:12–0:25 — Connect and consent**  
Show the configured MCP server in the client. Make the first browser-backed
request and show the real Zen approval card. Approve the session. Say: “The
first browser call waits for my approval. This approval lasts for this server
process.”

**0:25–0:48 — Background research**  
Ask the agent: “Create a space named ‘MCP docs comparison’. Open these three
public documentation URLs in background tabs, compare how each explains
tool/server setup, and keep the current tab selected: [provide three URLs].”
Show the actual space and tabs in Zen, then the live comparison. If the client
or server selects a tab, do not claim it remained selected.

**0:48–1:08 — Check a claim**  
Ask: “Pick one concrete claim from each page, quote the exact text you read,
and verify those quotes with Zen MCP evidence. Mark anything that does not
verify as unresolved.” Show the actual evidence result and any confidence or
failure status. Explain that matching confirms the page contains the passage;
it does not prove that the statement is true or current.

**1:08–1:22 — Leave control visible**  
Show the Pause control in the Zen banner and say: “I can pause subsequent
browser work here.” End with the real comparison and its sources, including
any missing or unverified evidence. Do not imply that Pause cancels a command
already running in Zen.

## If something goes wrong

- If the approval card times out, approve it in Zen and retry the request once.
- If Zen cannot launch, stop the walkthrough and use `zen-mcp doctor`; do not
  splice in fabricated successful output.
- If a source is unavailable or a quote fails verification, report that result
  and continue only with claims that were actually read and verified.
- If the demo takes longer than 90 seconds, shorten the narration; do not hide
  waits or edit a failed result into a successful one.
