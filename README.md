# Subquery

A native OpenCode Desktop plugin for messaging subagents, running session commands, and switching models and reasoning levels. The input sits below the subagent status line and spans the conversation column.

![A completed subagent session showing a follow-up and the subagent's reply in OpenCode Desktop](docs/subquery.png)

*Subquery in a completed session. The current version keeps Queue, Steer, and Force visible in place of the single Send button shown here.*

## Install

1. Clone this repo and copy the **`gui` folder** to `~/.config/opencode/plugins/subagent-bar` so `plugin.toml` and `init.ts` sit directly inside `subagent-bar`. Alternatively, add the absolute path of the cloned repository to `plugins` in your global `opencode.json`. Use one method only.
2. With the local server selected, open **Settings → Extensions → Plugins** and enable **Subquery**. Approve `server-write` to allow session updates. Changes to the plugin files can require fresh approval.
3. Open a subagent tab. To also show the bar on ordinary session tabs, run **Subquery: Toggle bar in regular sessions** from the command palette. This affects the current window until toggled again or reloaded.

Desktop loads the TypeScript directly. No build, external service, or API key is required. This targets the experimental GUI contract 1.22 and OpenCode 2.6.7. The plugin keeps the original `subagent-bar` ID for upgrades.

## Use

OpenCode 2.6.7 skips the native composer slot on child tabs. Subquery uses the [native row insets and gap](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/desktop/features/panels/src/width.rs#L253-L261) and the live side panel width. Desktop does not expose the left session list width to plugins. Search Settings for **Subquery: Left sidebar width** to match a resized sidebar, or set it to zero when hidden. The default is Desktop's 240 points; a plugin entry can provide `options.sidebarWidth` in logical points before the first adjustment. Narrow windows skip both insets. On regular tabs the optional bar sits inside the composer area.

- **Steer** or **Ctrl+Enter** (**Cmd+Enter** on macOS) resumes an idle session or delivers before the next model call. Enter inserts a newline. **Queue** waits until the current work finishes. All three actions stay stacked on the right, with **Force** disabled when idle.
- **Force** requires two clicks. The first turns the button red and changes it to **Force?**. Click again within three seconds to interrupt the current run, including running tools. Press Esc, edit the draft, or switch tabs to cancel confirmation. Once confirmed, Force waits up to 30 seconds for the original session to stop, then resumes it with your message as steering input. If OpenCode cannot confirm the stop, the draft and pending model stay in the bar. If delivery fails after the stop, the session may remain idle and the draft stays available.
- Click **/** to list server commands, or type one directly, such as `/review branch-name`. Picking a server command keeps existing text as arguments. Use `//review` to send literal `/review` text. Commands are OpenCode session commands; shell execution and Desktop-only palette actions are outside the bar.
- **`/compact`** requests a summary of the session history. It accepts no arguments.
- **Click the agent name** to switch the active session to another agent, such as `research-worker`. The dropdown loads the project's agents each time it opens, checks the current agent, and shows subagents first on child tabs. Hidden agents and `.opencode-findings/` entries are excluded. The switch takes effect at the next model call without sending your draft or changing global configuration.
- **Click the model name** or use **`/model`** to open the searchable picker. Recent shows the active model, previous Subquery choices, and models from open tabs on this server. Other models are grouped by provider. Select a row or press Enter to use the first match.
- **Reasoning:** the row along the bottom shows the selected model's supported levels. Click a level to select it or click the highlighted level again to use the default. Reopen the picker to adjust a newly selected model.
- **`/model provider/model#variant`** selects the model and reasoning level for your next message, just like the picker. **Next ×** clears the pending selection. Each tab keeps its own choice.

Queue, Steer, Force and Ctrl+Enter apply the selection just before submitting a message or named server command. `/compact` leaves it pending. Force interrupts first. OpenCode uses a session-wide model, so Queue changes the model at submission time and can affect ongoing work before the queued message runs. If the model update fails, sending stops. If the update succeeds but delivery fails, the model may already have changed and the draft stays available.

Drafts stay in memory per window, server, and session. Picking a model or reasoning level leaves your message untouched. If a request fails, check the session before retrying. On hot reload, Subquery restores the session associated with each editor. The first upgrade from a version before 1.4.1 clears unassigned fields to prevent old text from appearing in another tab.

## Development

Use Node.js 24 and npm. Run `npm install`, `npm run check`, and `npm test`. The tests simulate Desktop services and do not send real prompts. For a live check, select a different model in one child tab. Check that the session model stays unchanged until you send and that a second tab keeps its own selection.

[OpenCode GUI plugin documentation](https://opencode.ai/docs/build/plugins/gui)
