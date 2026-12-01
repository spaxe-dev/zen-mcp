# Surface reference

The public surface now has 60 MCP tools, 6 resources, 4
prompts, 29 fixed bridge operations, 17 configuration keys, 28 onboarding
clients and 5 persisted file types.

This file is a reference, not a product manual. The agent-facing wording lives
in the tool descriptions and in the MCP server instructions. Public user docs
live under `docs/`.

## 1. Counts

| Surface | Count |
| --- | --- |
| MCP tools | 60 |
| Mutating tools | 35 |
| Read-only-safe tools | 25 |
| Tools allowed while paused | 4 |
| MCP resources | 6 |
| MCP prompts | 4 |
| Bridge operations | 29 |
| Config keys | 17 |
| Onboarding clients | 28 |
| Persisted file types | 5, plus the config file |

Every tool returns a readable JSON text block plus `structuredContent` that
matches its output schema. A failure is a normal tool result with a JSON
error shape, not a protocol error. The client keeps the conversation alive.

## 2. Tools

Columns:

- **Mutating**: blocked by `readOnly`.
- **Paused**: whether the tool runs while the user has pressed Pause.
- **Path**: the layer that does the work.

Annotations such as `readOnlyHint`, `destructiveHint` and `openWorldHint` are
hints for clients. They are not the enforcement. The sets in
`src/mcp/guard.ts` and `src/mcp/server.ts` are the enforcement.

### 2.1 Browser and launch

| Tool | Purpose | Mutating | Paused | Path |
| --- | --- | --- | --- | --- |
| `zen_status` | Connection, version, active space and tab, per-space counts. | No | Blocked | Runtime status and bridge status |
| `zen_launch` | Launch an owned Zen, prove ownership, lock down, attach the bridge, show consent. | Yes | Blocked | Launcher, Marionette, bridge hub |

### 2.2 Spaces

| Tool | Purpose | Mutating | Paused | Path |
| --- | --- | --- | --- | --- |
| `zen_spaces_list` | List spaces with id, name, icon and counts. | No | Blocked | `spaces.list` |
| `zen_space_create` | Create a space without switching by default. | Yes | Blocked | `spaces.create` |
| `zen_space_switch` | Change the space the user sees. | Yes | Blocked | `spaces.switch` |
| `zen_space_delete` | Delete a space and its tabs. Resolves the stable id first, reports `completed`, `absent_after_timeout`, `pending_unknown`, `unknown`, `not_found` or `failed_before_commit`, verifies a timeout with one read-only list and never retries. | Yes | Blocked | `spaces.delete` |

### 2.3 Tabs

| Tool | Purpose | Mutating | Paused | Path |
| --- | --- | --- | --- | --- |
| `zen_tabs_list` | List tabs across all spaces. Filter by space, text, pinned or foldered. | No | Blocked | `tabs.list` |
| `zen_tabs_open` | Open up to 30 URLs, background by default. Optional folder or container. | Yes | Blocked | `tabs.open` |
| `zen_tabs_close` | Close up to 100 tabs by id. | Yes | Blocked | `tabs.close` |
| `zen_tab_select` | Bring a tab into view, changing space and optionally focusing the window. | Yes | Blocked | `tabs.select` |

### 2.4 View and layout

| Tool | Purpose | Mutating | Paused | Path |
| --- | --- | --- | --- | --- |
| `zen_glance` | Open or update the Glance overlay for a URL or tab. | Yes | Blocked | `glance.open` |
| `zen_split_view` | Show 2 to 4 tabs in a split view. | Yes | Blocked | `split.open` |
| `zen_split_close` | Unsplit a group without closing tabs. | Yes | Blocked | `split.close` |

### 2.5 Pins, essentials and organization

| Tool | Purpose | Mutating | Paused | Path |
| --- | --- | --- | --- | --- |
| `zen_pin_tabs` | Pin or unpin normal tabs. | Yes | Blocked | `tabs.pin` |
| `zen_essentials` | Add or remove essentials, which appear above every space. | Yes | Blocked | `essentials.add`, `essentials.remove` |
| `zen_containers_list` | List Firefox containers in this profile. | No | Blocked | `containers.list` |
| `zen_folders_list` | List tab folders with space, label, collapsed state and tab ids. | No | Blocked | `folders.list` |
| `zen_folder_create` | Create a folder around existing tabs. | Yes | Blocked | `folders.create` |
| `zen_folder_add_tabs` | Move existing tabs into a folder. | Yes | Blocked | `folders.addTabs` |

### 2.6 History and bookmarks

| Tool | Purpose | Mutating | Paused | Path |
| --- | --- | --- | --- | --- |
| `zen_history_search` | Search history by title or URL, optionally by domain or grouped by domain. | No | Blocked | `history.search` |
| `zen_history_recently_closed` | List recently closed tabs. | No | Blocked | `history.recentlyClosed` |
| `zen_bookmarks_search` | Search bookmarks by title or URL. | No | Blocked | `bookmarks.search` |

History and bookmark names are not filtered by the domain allowlist. They are
metadata, not page reads. Treat them as untrusted user data.

### 2.7 Reading and search

| Tool | Purpose | Mutating | Paused | Path |
| --- | --- | --- | --- | --- |
| `zen_read_page` | Read one tab in 9 formats, with optional selector, offset, frame path, character cap and control cap. | No | Blocked | `tabs.read` |
| `zen_read_pages` | Read up to 10 tabs, 3 at a time, in 7 formats. Independent results. | No | Blocked | `tabs.read` per tab |
| `zen_find_text` | Find literal text in one tab, with offsets and excerpts. No scroll or highlight. | No | Blocked | `tabs.findText` |
| `zen_search_tabs` | Find literal text across up to 30 tabs, 2 at a time. | No | Blocked | `tabs.findText` per tab |

Read formats:

| Format | Notes |
| --- | --- |
| `text` | Visible text, 200,000 character cap, offset paging. |
| `markdown` | Converted prose, 200,000 character cap, offset paging. |
| `links` | Up to 300 links, 8,000 chars per URL. |
| `tables` | Up to 20 tables, 100 rows, 12 columns, 300 chars per cell. |
| `metadata` | Title, URL, language, description and a small snapshot. |
| `outline` | Up to 200 headings. |
| `interactive` | Up to 200 controls across frames, with refs. |
| `snapshot` | `zen_read_page` only. Up to 100 controls (max 200), 80 outline headings, a 4,000-char text preview, no values, plus completeness and truncation flags. |
| `semantic` | `zen_read_page` only. Top-document landmarks, heading hierarchy, sections, collections, forms, tables, dialogs and a confidence-labelled page classification, with shared refs and coverage flags. Caps: 40 regions, 40 headings, 12 collections, 5 dialogs, 120 controls. |

Reads check the final page URL against the allowlist and filter frames by the
same policy. A page that redirects off-list is rejected when its result comes
back. The navigation itself is not intercepted. The `maxChars` input caps at
60,000. `framePath` has at most 3 indexes.

Semantic reads model the top document only. Child frames are listed and
reported as a limitation; read one with `framePath` for its own model. Open
shadow roots are traversed and composed ancestry is used for landmarks, while
`aria-hidden` subtrees are omitted. `coverage.complete` is false when an
element, region, heading or collection cap was hit, when the element scan was
truncated, when a child frame exists, or when the frame list itself was
truncated. Ref values are shared with snapshot and interactive reads.

`zen_read_pages` accepts 1 to 10 tab ids, shares one format, selector and
offset across the batch, and uses concurrency 3. Each tab can fail
independently. `semantic` is not part of the batch surface.

`zen_search_tabs` accepts up to 30 tabs, defaults to 20, caps matches per tab
at 20 and total matches at 200, and uses concurrency 2 with a 12 second
per-tab timeout.

### 2.8 Page actions and waits

| Tool | Purpose | Mutating | Paused | Path |
| --- | --- | --- | --- | --- |
| `zen_click` | Click one control by ref, semantic target, or top-document CSS selector. | Yes | Blocked | `tabs.click` |
| `zen_type` | Type up to 10,000 chars into one field found by ref, semantic target, or selector. | Yes | Blocked | `tabs.type` |
| `zen_wait_for` | Poll for exactly one selector, text, URL, title, document, new-tab, tab-closed or dialog condition. Read-only. | No | Blocked | `tabs.waitFor` |

`zen_click` and `zen_type` require a tab id and exactly one target: a `target`
object with one strategy (ref, role+name, text, label, placeholder, or
selector) or the top-level `ref`/`selector` shortcuts. One resolver handles all
of them; semantic matches are strict and never pick the first of two, and the
resolved element is re-validated immediately before input. Refs are server-side
Marionette handles; a new read replaces the refs of its document (tab plus
frame path). Through the shortcuts a removed, replaced or navigated node
returns `element_not_found`; through `target.ref` it returns `stale_reference`.
File inputs are refused. Sensitive field values are not read back, and snapshot
reads return no values. The typed text is not returned; `observed` reports only
`compared`, `matchesInput` and `sensitive`. Both results include an `effect`
signature with a bounded `delta` of control, heading, alert and text changes.

`zen_wait_for` defaults to 5,000 ms and caps at 30,000 ms. The poll interval is
100 to 2,000 ms, default 250. `until` is `present` or `absent` and applies to
selector, text, URL and title conditions. Document identity waits use
`document_changed` or `document_id` and never match an empty identity or a
disconnected tab; `framePath` is rejected with them. `new_tab` matches a tab
opened after the wait started. `tab_closed` matches only a tab this session
knew and that is gone. `dialog` matches a dialog observed after the wait
started; dialog text is never read. A timeout returns `matched: false`, not an
exception. The top-document allowlist is rechecked every poll; if the page
leaves it, the wait ends unmatched and reports no URL or title.

### 2.9 Evidence

| Tool | Purpose | Mutating | Paused | Path |
| --- | --- | --- | --- | --- |
| `zen_show_evidence` | Verify one quote, scroll to it and mark it. Background by default. | Yes | Blocked | `tabs.evidence` |
| `zen_show_evidence_batch` | Verify up to 20 citations, 2 at a time, grouped by source. | Yes | Blocked | `tabs.evidence` per citation |
| `zen_clear_evidence` | Remove overlays created by this bridge session. | Yes | Blocked | `tabs.evidenceClear` |

Evidence outcomes are explicit. `QUOTE_NOT_FOUND`, `AMBIGUOUS_MATCH` and
`LOW_MATCH_CONFIDENCE` mean the passage is not supported. A fuzzy match is
never counted as verified. Batch input caps at 20 citations, 5 quotes per
source, concurrency 2 by default (maximum 3), and one summary card with at
most 3 failures listed.
All source URLs are checked before anything opens.

### 2.10 Audit, grouping and clipboard

| Tool | Purpose | Mutating | Paused | Path |
| --- | --- | --- | --- | --- |
| `zen_tabs_audit` | Report duplicates, stale tabs and domain clusters. | No | Blocked | `tabs.list` plus local analysis |
| `zen_tabs_group` | Create one folder per domain for eligible tabs. | Yes | Blocked | `tabs.list` plus `folders.create` |
| `zen_clipboard_write` | Put text on the user's clipboard. | Yes | Blocked | `clipboard.write` |

### 2.11 Live UI and server state

| Tool | Purpose | Mutating | Paused | Path |
| --- | --- | --- | --- | --- |
| `zen_progress` | Show or clear the progress card with a Stop button. | Yes | Blocked | Bridge UI |
| `zen_events` | Collect Stop, Pause, Resume, watch and answer events plus observed tab, navigation, document and dialog transitions, long-poll up to 25 seconds. | No | Allowed | Host event queue |
| `zen_watch_add` | Watch a tab for text change or selector appearance, up to 50 watches. | Yes | Blocked | Runtime polling plus reads |
| `zen_watch_list` | List active watches. | No | Blocked | Runtime |
| `zen_watch_remove` | Stop and remove a watch. | Yes | Blocked | Runtime |
| `zen_config` | Show effective safety and storage policy and session state. | No | Allowed | Local |
| `zen_audit_tail` | Show the latest audit entries, up to 200, default 50. | No | Allowed | Local |
| `zen_ask` | Show a question card and wait up to 600 seconds. | Yes | Blocked | Bridge UI and host question store |
| `zen_answers` | List open and recently answered questions. | No | Allowed | Host question store |
| `zen_workflows` | List or read bounded declarative workflow checkpoints; interrupted work is marked for recovery. | No | Blocked | Local owner-only store |
| `zen_workflow_save` | Create or update an agent-reported workflow checkpoint with DAG and revision validation. | Yes | Blocked | Local owner-only store |
| `zen_notify` | Show a small activity card, optionally with a space action. | Yes | Blocked | Bridge UI |

Events: sequence ids are the only cursor. Browser observations (tab,
navigation, document, dialog) use phases such as `opened`, `committed`,
`replaced`, `shown`. The buffer caps at 200, browser kinds expire after 10
minutes, and control events (stop, pause, resume, watch, question) are exempt
from expiry but share the cap. Dedupe keys suppress repeats for 2 seconds.
`missed` counts issued ids the cursor can no longer read; `filtered` counts
navigation and document events dropped by the domain allowlist. Pause drops
new browser observations and hides buffered ones from `zen_events`; only
control events such as pause and resume are served. A transition is evidence that something happened, not proof of what
caused it.

Watches: default interval 60 seconds, subject to the server minimum, default
minimum 15 seconds. Default lifetime 120 minutes, cap 1,440. Text sampling
caps at 60,000 chars. A watch fires an event and optionally a card.

Questions: 1 to 6 options, each label up to 120 chars, optional value up to
500, context up to 600, freeform allowed by default, multi-select off by
default. Question and answer text are digested in the audit log.

### 2.12 Sessions

| Tool | Purpose | Mutating | Paused | Path |
| --- | --- | --- | --- | --- |
| `zen_session_save` | Snapshot spaces, tabs, folders, pins and essentials. | Yes | Blocked | Local store plus bridge listings |
| `zen_session_list` | List saved sessions with counts and creation time. | No | Blocked | Local store |
| `zen_session_restore` | Reopen a session, matching spaces by name. | Yes | Blocked | `spaces.create`, `tabs.open`, `folders.create`, `essentials.add` |
| `zen_session_delete` | Delete a saved snapshot without closing tabs. | Yes | Blocked | Local store |

Session limits: 100 snapshots, 50 spaces each, 2,000 tabs each, 200 folders
per space, 4,096 characters per URL. Restore opens tabs in the background,
checks cancellation and a 40 s deadline before each Space, tab batch, folder
and essential, and defaults to 16 Spaces, 100 tabs in 15-tab batches, 50
folders and 20 essentials. A stopped restore returns `outcome` (`completed`,
`partial`, `cancelled` or `budget_exhausted`), `partial`, `stopReason`,
`skipped`, `inFlight`, `createdSpaceIds` and `rollback: "none"`; it never
reports a partial restore as complete and never deletes on rollback.

### 2.13 Templates

| Tool | Purpose | Mutating | Paused | Path |
| --- | --- | --- | --- | --- |
| `zen_space_templates` | List built-ins and user templates. | No | Blocked | Local store |
| `zen_template_apply` | Create a space from a template with background tabs and folders. | Yes | Blocked | `spaces.create`, `tabs.open`, `folders.create` |
| `zen_template_save` | Save a live space's tabs and folders as a user template. | Yes | Blocked | Local store plus bridge listings |
| `zen_template_delete` | Delete a user template. Built-ins are protected. | Yes | Blocked | Local store |

Template limits: 100 user templates, 100 folders per template, 2,000 URLs per
template, 4,096 chars per URL. Built-ins: `research`, `github-triage`, `news`,
`docs`.

### 2.14 The 32 mutating tools

```
zen_launch
zen_space_create
zen_space_switch
zen_space_delete
zen_tabs_open
zen_tabs_close
zen_tab_select
zen_folder_create
zen_folder_add_tabs
zen_pin_tabs
zen_essentials
zen_glance
zen_split_view
zen_split_close
zen_clipboard_write
zen_watch_add
zen_watch_remove
zen_session_save
zen_session_restore
zen_session_delete
zen_template_save
zen_template_delete
zen_template_apply
zen_tabs_group
zen_click
zen_type
zen_show_evidence
zen_show_evidence_batch
zen_clear_evidence
zen_progress
zen_ask
zen_notify
```

### 2.15 The 23 read-only-safe tools

```
zen_status
zen_spaces_list
zen_tabs_list
zen_tools_search
zen_tools_use
zen_containers_list
zen_folders_list
zen_history_search
zen_history_recently_closed
zen_bookmarks_search
zen_read_page
zen_read_pages
zen_wait_for
zen_find_text
zen_search_tabs
zen_tabs_audit
zen_events
zen_watch_list
zen_config
zen_audit_tail
zen_answers
zen_session_list
zen_space_templates
```

Read-only does not mean "no side effects at all". A read loads a page, a wait
polls one, and history and bookmark queries touch the profile database. It
means the tool does not intentionally change browser, server, persisted or
on-screen state. `zen_tools_use` enforces the invoked tool's own set, so it
cannot bypass read-only mode or Pause.

### 2.16 The 4 tools allowed while paused

```
zen_events
zen_answers
zen_config
zen_audit_tail
```

Everything else returns `paused`, including reads. Do not retry in a loop.

## 3. Resources

| URI | Returns | Notes |
| --- | --- | --- |
| `zen://status` | Status JSON | Same shape area as `zen_status`. |
| `zen://spaces` | Spaces JSON | Calls the bridge on read. |
| `zen://tabs` | Tabs JSON | Calls the bridge on read. |
| `zen://questions` | Open and recent questions | Explicitly allowed while paused. |
| `zen://watches` | Watches and minimum interval | Local runtime state. |
| `zen://capabilities` | Every tool's name, surface, categories and input schema | Machine-readable catalogue behind `zen_tools_search`. |

Resource reads bypass the tool guard by design. They are audited as
`resource:<uri>`. A failed read returns JSON with an `error` field instead of
breaking the client. There are no resource subscriptions and no dynamic
resource templates.

## 4. Prompts

| Prompt | Arguments | Purpose |
| --- | --- | --- |
| `zen_github_triage` | `repos` optional | Open GitHub notifications, PRs and issues in a background space, group them, read the urgent ones and report. |
| `zen_research_brief` | `topic` required, `depth` optional | Research across sources in a background space and hand back a cited brief. |
| `zen_clean_tabs` | `staleDays` optional | Audit duplicates and stale tabs, group domains, and ask before closing anything. |

Prompts produce user-role text messages. They do not touch the browser by
themselves. The agent still calls tools.

## 5. Bridge operations

| Operation | Inputs, in brief | Notes |
| --- | --- | --- |
| `spaces.list` | none | Space id, name, icon, counts. |
| `spaces.create` | name, icon, switchTo | Creates without stealing focus by default. |
| `spaces.switch` | id or name | Changes what the user sees. |
| `spaces.delete` | id or name | Deletes tabs with the space. |
| `tabs.list` | space, query, pinnedOnly, limit | Includes inactive spaces. |
| `tabs.open` | urls, space, background, switchTo, folderId, container | http(s) and `about:` only at the bridge. |
| `tabs.close` | tabIds | Stale ids are reported. |
| `tabs.select` | tabId, focusWindow | Can change space and focus. |
| `tabs.pin` | tabIds, pinned | Normal pins only. |
| `tabs.read` | tabId, format, selector, offset, maxChars, framePath | Paged text and markdown. |
| `tabs.click` | tabId, ref, selector, or target | Native input, target re-validation, effect signature and delta. |
| `tabs.type` | tabId, ref, selector, or target, text, clear | Native input, target re-validation, effect, observed comparison. |
| `tabs.waitFor` | one condition, until, timeout, poll, framePath | Fixed script polling. |
| `tabs.findText` | tabId, query, caseSensitive, framePath, caps | Offsets and excerpts. |
| `tabs.evidence` | source URL, quote, context, confidence | Locates and marks a passage. |
| `tabs.evidenceClear` | tabId optional | Removes only bridge-owned overlays. |
| `folders.list` | none | Window folders. |
| `folders.create` | label, tabIds, space, collapsed | Tabs must be eligible. |
| `folders.addTabs` | folderId, tabIds | Same space, not already grouped. |
| `essentials.add` | tabIds | Essentials appear above every space. |
| `essentials.remove` | tabIds | Also unpins. |
| `containers.list` | none | Containers in this profile. |
| `glance.open` | url or tabId, container, width, height | Overlay, not a tab. |
| `split.open` | tabIds 2 to 4, gridType, activate | Active space. |
| `split.close` | tabId optional | Tabs stay open. |
| `history.search` | query, domain, groupByDomain, limit | Profile history. |
| `bookmarks.search` | query, limit | Profile bookmarks. |
| `history.recentlyClosed` | limit | Session store. |
| `clipboard.write` | text | User clipboard. |

The bridge operation map is fixed in `src/bridge/ops.ts`. There is no dynamic
method name, no script body and no page-supplied JavaScript.

## 6. Configuration

Config file: `config.json` in the config directory. Environment overrides
apply at runtime and are never written back.

| Key | Type | Default | Environment |
| --- | --- | --- | --- |
| `zenPath` | string path | unset, auto-detect | `ZEN_MCP_ZEN_PATH` |
| `profilePath` | string path | unset, dedicated path | `ZEN_MCP_PROFILE` |
| `dataDir` | string path | `data` beside config | `ZEN_MCP_DATA_DIR` |
| `useDefaultProfile` | boolean | `false` | `ZEN_MCP_USE_DEFAULT_PROFILE` |
| `requireConsent` | boolean | `true` | `ZEN_MCP_REQUIRE_CONSENT` |
| `consentTimeoutSeconds` | integer | `90` | `ZEN_MCP_CONSENT_TIMEOUT_SECONDS` |
| `autoLaunch` | boolean | `true` | none |
| `autoAttachWindows` | boolean | `true` | none |
| `launchTimeoutMs` | integer | `45000` | none |
| `askTimeoutSeconds` | integer | `120` | none |
| `marionettePort` | integer | `2828` | `ZEN_MCP_MARIONETTE_PORT` |
| `readOnly` | boolean | `false` | `ZEN_MCP_READ_ONLY` |
| `allowedDomains` | string array | `[]` | `ZEN_MCP_ALLOWED_DOMAINS` comma-separated |
| `auditLog` | boolean | `true` | `ZEN_MCP_AUDIT_LOG` |
| `watchMinIntervalSeconds` | integer | `15` | `ZEN_MCP_WATCH_MIN_INTERVAL_SECONDS` |
| `toolSurface` | enum `research`/`core`/`full` | `research` | `ZEN_MCP_TOOL_SURFACE` |
| `launchArgs` | string array | `[]` | `ZEN_MCP_LAUNCH_ARGS` |

Other environment variables: `ZEN_MCP_CONFIG` for the config path,
`ZEN_MCP_LOG` for log level, `ZEN_MCP_NO_UPDATE_CHECK=1` to skip the npm
check.

Boolean semantics:

- Empty `allowedDomains` allows every domain.
- A non-empty allowlist that normalizes to nothing denies every domain.
- With an allowlist set, only http(s) URLs are accepted.
- Safety booleans in the file fail closed. A malformed value stops startup
  rather than weakening policy.
- Read-only blocks `zen_launch`, so a read cannot start a browser as a side
  effect.

## 7. Persisted files

| File | Location | Purpose | Limits |
| --- | --- | --- | --- |
| `config.json` | Config directory | User configuration | Atomic write, mode 0600 |
| `sessions.json` | Data directory | Saved window snapshots | 8 MB read cap |
| `templates.json` | Data directory | User templates | 8 MB read cap |
| `update.json` | Data directory | Last version prompted in the banner | Small state file |
| `audit.jsonl` | Data directory | Append-only audit | 16 KB line cap, 5 MB rotation |
| `audit.jsonl.1` | Data directory | One rotated backup | Tail cap 4 MB |

Files are written owner-only where the platform supports it: directory 0700,
file 0600, random temp name with exclusive create, fsync, rename. Target
symlinks and special files are refused. Parent-directory symlinks are not
checked.

Audit redaction digests these keys: `answer`, `citations`, `claim`, `context`,
`freeform`, `options`, `query`, `question`, `quote`, `sourceTitle`,
`source_title`, `text`. URLs keep scheme, host and path. Query and fragment
are removed. A bounded preview of summarized arguments remains, so the audit
file is not a secrecy guarantee for arbitrary text.

## 8. Limits

| Area | Limit |
| --- | --- |
| URLs per `zen_tabs_open` | 30 |
| Tab ids per close, folder create, folder add | 100 |
| Tabs per `zen_read_pages` | 10, concurrency 3 |
| Tabs per `zen_search_tabs` | 30, default 20, concurrency 2 |
| Search matches per tab | 20 |
| Search matches total | 200 |
| Search per-tab timeout | 12 seconds |
| Evidence citations per batch | 20, concurrency 2 by default, maximum 3 |
| Quotes per source in a batch | 5 |
| Failures listed on a batch card | 3 |
| Interactive controls per read | 200 across frames |
| Snapshot controls | 100 default, 200 with `maxElements` |
| Semantic model | 40 regions, 40 headings, 12 collections, 5 dialogs, 6 signals, 120 controls, 3 samples per collection |
| Semantic scan | 6,000 nodes, 40 shadow roots, depth 10, top document only |
| Event buffer | 200 events, 10-minute TTL for browser kinds, 500 dedupe keys, 2-second dedupe window |
| Text and markdown read | 200,000 chars server-side, 60,000 `maxChars` input |
| Links per read | 300 |
| Tables per read | 20 |
| Table rows and columns | 100 rows, 12 columns, 300 chars per cell |
| Outline headings | 200 |
| Selected text | 4,000 chars |
| Type text | 10,000 chars |
| Wait timeout and poll | 30,000 ms, 100 to 2,000 ms |
| Watches | 50 |
| Watch text sample | 60,000 chars |
| Watch interval and lifetime | Minimum configured 15 seconds, lifetime 1,440 minutes |
| Questions options and wait | 6 options, 600 seconds |
| Audit tail | 200 entries |
| Sessions | 100 snapshots, 50 spaces, 2,000 tabs, 200 folders per space |
| Templates | 100 user templates, 100 folders, 2,000 URLs |

## 9. Onboarding clients

28 client ids. JSON writers also handle JSONC comments and trailing commas
where the client format allows them.

| Format | Clients |
| --- | --- |
| JSON / JSONC (23) | `claude-code` Claude Code, `claude-desktop` Claude Desktop, `cursor` Cursor, `vscode` VS Code, `gemini-cli` Gemini CLI, `windsurf` Windsurf, `cline` Cline, `zed` Zed, `opencode` OpenCode, `omp` oh-my-pi, `zcode` ZCode, `roo-code` Roo Code, `kilo-code` Kilo Code, `amp` Amp, `qwen-code` Qwen Code, `kiro` Kiro, `warp` Warp, `copilot-cli` Copilot CLI, `droid` Factory Droid, `amazon-q` Amazon Q, `lm-studio` LM Studio, `junie` Junie, `pi` Pi |
| TOML (1) | `codex` Codex CLI |
| YAML (3) | `dsh` DeepSeek Harness, `continue` Continue, `goose` Goose |
| Shell rc (1) | `crush` Crush |

Onboarding merges only the `zen-mcp` entry. It does not create automatic
backups. The `other` choice prints a setup prompt, and the `--command` text is
interpolated raw into that prompt (residual F12).

## 10. CLI

| Command | Purpose |
| --- | --- |
| `zen-mcp` or `zen-mcp serve` | Run the stdio MCP server. |
| `zen-mcp launch` | Launch owned Zen, verify lockdown, quit. |
| `zen-mcp status` | Print resolved config and port state. |
| `zen-mcp doctor` | Static diagnostics, never starts a session. |
| `zen-mcp update [--check] [--manager <name>]` | Check or install a newer package. |
| `zen-mcp setup` | Detect Zen, write config, print a client snippet. |
| `zen-mcp onboard [--clients <ids>] [--command <cmd>] [--other]` | Add Zen MCP to client configs. |
| `zen-mcp config show` | Show the config path and resolved values. |
| `zen-mcp config set <key> <value>` | Change one saved key. |

## 11. Return and error shapes

Success: a text content block containing pretty JSON and `structuredContent`
matching the output schema.

Failure: a text content block with a JSON object carrying an error code and
message. MCP-layer codes are lowercase, for example `paused`, `read_only`,
`domain_not_allowed`, `cancelled`. Bridge operation codes are uppercase, for
example `PAGE_NOT_FOUND`, `PAGE_STILL_LOADING`, `ACTOR_UNAVAILABLE`,
`QUOTE_NOT_FOUND`, `AMBIGUOUS_MATCH`, `LOW_MATCH_CONFIDENCE`,
`HIGHLIGHT_FAILED`.

`zen_click` and `zen_type` additionally return `structuredContent.error` on
`isError`, with `code`, `message`, `category`, `retryable`, `stateChanged`,
`recovery` and bounded `details`. Their target codes are `invalid_target`,
`stale_reference`, `document_changed`, `target_not_found`, `target_ambiguous`,
`target_not_actionable` and `unsupported_operation`; the legacy
`element_not_found`, `element_disabled`, `element_readonly` and
`unsupported_target` remain for the top-level `ref`/`selector` shortcuts. No
other tool advertises an error variant in its output schema, so their
structuredContent contract is unchanged.

Resources: JSON text with `application/json`. A resource read failure returns
`{ "error": "..." }` rather than throwing.

The audit log records success, partial and failed outcomes, with citations
verified for evidence batches. Each guarded call writes a durable `started`
record and a terminal record with the same `operationId`, an `execution` state
(`completed`, `partial`, `failed`, `cancelled_before_mutation`,
`cancelled_after_mutation`, `timed_out_running`, `outcome_unknown`,
`connection_lost`, `committed_unconfirmed` or `rejected_before_execution`) and
a `mutation` state (`none`, `committed`, `partial` or `unknown`). A started
operation never gets a terminal `executed:false`; work that outlives a
cancelled request appends a `settled` record with the original `operationId`
instead of rewriting the earlier record. It records blocked calls and calls
rejected by schema validation before the handler; a schema rejection is
written as `invalid_args` with `executed: false`, including when the target
call was routed through `zen_tools_use`. Summarized arguments follow the same
sensitive field redaction as any other entry.

Agent-facing outputs replace absolute storage locations with placeholders:
`zen_status` and `zen://status` return `<profile>`, `zen_launch` and
`zen_config` return `<profile>` in the session, and `zen_config` and
`zen_audit_tail` return `<data>` and `<data>/audit.jsonl`. `zen-mcp status`
and `zen-mcp doctor` keep the real paths for the operator.

## 12. Documentation drift

The public docs are not the authority for this surface. At the snapshot:

- `docs/tools.md` should be checked against this file after every tool change.
- `docs/architecture.md` and `docs/configuration.md` omit `update.json` from
  their file tables.

When in doubt, read `src/mcp/server.ts`, `src/mcp/guard.ts`,
`src/bridge/ops.ts`, `src/config.ts` and `src/onboard/clients.ts`.
