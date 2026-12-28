# Subquery

A native OpenCode Desktop plugin for messaging subagents, running session commands, and switching models. The input sits below the subagent status line and uses the normal composer's 720-point maximum width.

## Install

1. Clone this repo and copy the **`gui` folder** to `~/.config/opencode/plugins/subagent-bar` so `plugin.toml` and `init.ts` sit directly inside `subagent-bar`. Alternatively, add the absolute path of the cloned repository to `plugins` in your global `opencode.json`. Use one method only.
2. With the local server selected, open **Settings → Extensions → Plugins** and enable **Subquery**. Approve `server-write` to allow session updates. Changes to the plugin files can require fresh approval.
3. Open a subagent tab. To also show the bar on ordinary session tabs, run **Subquery: Toggle bar in regular sessions** from the command palette. This affects the current window until toggled again or reloaded.

Desktop loads the TypeScript directly. No build, external service, or API key is required. This targets the experimental GUI contract 1.22 and OpenCode 2.6.7. The plugin keeps the original `subagent-bar` ID for upgrades.

## Use

OpenCode 2.6.7 skips the native composer slot on child tabs. Subquery centers its input below the conversation, allowing for the open side panel. Desktop does not report the left session list width. Search Settings for **Subquery: Left sidebar width** to adjust the 366-point default, or set it to zero when the sidebar is hidden. Narrow windows skip both insets. On regular tabs the optional bar sits inside the composer area.

- **Send** or **Ctrl+Enter** (**Cmd+Enter** on macOS) submits the message. Enter inserts a newline. **Steer** delivers before the next model call; **Queue** waits until the current work finishes.
- Click **/** to list server commands, or type one directly, such as `/review branch-name`. Picking a server command keeps existing text as arguments. Use `//review` to send literal `/review` text. Commands are OpenCode session commands; shell execution and Desktop-only palette actions are outside the bar.
- **`/compact`** requests a summary of the session history. It accepts no arguments.
- **Click the model name** or use **`/model`** to edit the tab's current `provider/model#variant`. Browse by provider or type the ID directly. **Apply** or Enter changes the model for the next model call without sending a prompt. **Cancel** discards the edit. A different model starts without a variant; append `#variant` if needed.
- **`/model provider/model#variant`** applies the change directly. Model changes are immediate, even while the agent is busy. An in-flight model call continues on its original model.

Drafts stay in memory per window, server, and session. Applying a model from the editor leaves your message untouched. Sending is disabled during model edits. If a request fails, check the session before retrying. Reloading the plugin clears drafts.

## Development

Use Node.js 24 and npm. Run `npm install`, `npm run check`, and `npm test`. The tests simulate the Desktop services and check routing, command payloads, model changes, and draft handling. They do not send real prompts. For a live check, open two child tabs, leave a draft in one, change its model, and verify that the draft remains and the other tab's model is unchanged.

[OpenCode GUI plugin documentation](https://opencode.ai/docs/build/plugins/gui)
