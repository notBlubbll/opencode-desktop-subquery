# Subquery

A native OpenCode Desktop plugin for messaging subagents, running session commands, and switching models and reasoning levels. The input sits below the subagent status line and spans the conversation column.

[Install](#install) · [Send a follow-up](#send-a-follow-up) · [Change the model or reasoning level](#change-the-model-or-reasoning-level) · [File and command menu](#native-file-and-command-menu) · [Switch agents](#switch-agents) · [Layout](#layout)

## Install

1. Clone this repo and copy the **`gui` folder** to `~/.config/opencode/plugins/subagent-bar` so `plugin.toml` and `init.ts` sit directly inside `subagent-bar`. Alternatively, add the absolute path of the cloned repository to `plugins` in your global `opencode.json`. Use one method only.
2. With the local server selected, open **Settings → Extensions → Plugins** and enable **Subquery**. The plugin requests `server-write` for session updates and `process` for automatic sizing on Windows. Changes to the plugin files can require fresh approval.
3. Open a subagent tab. To also show the bar on ordinary session tabs, run **Subquery: Toggle bar in regular sessions** from the command palette. This affects the current window until toggled again or reloaded.

Desktop loads the TypeScript directly. No build, external service, or API key is required. This targets the experimental GUI contract 1.22 and OpenCode 2.6.7. The plugin keeps the original `subagent-bar` ID for upgrades.

## Send a follow-up

Open the subagent’s tab and type in the field below its status line. If the tab says **Done**, click **↑ Send** to resume the conversation. The arrows in this example trace `Test` from the input to the message in the conversation.

![Subquery’s default toolbar in a completed subagent tab, with red arrows connecting the Test draft and Send button to the posted message](docs/send-follow-up.png)

While a subagent is running, **Queue**, **↑ Send** and **Ctrl+Enter** (**Cmd+Enter** on macOS) steer it before the next model call. **Enter** alone inserts a newline.

**Force** stays disabled until you enter text, attach a file, stage a model or reasoning change, or have a steering message waiting for delivery. With only a staged change, it applies the selection without sending a blank message.

With a draft, click **Force** to the left of **Queue** or press **Shift+Enter** to steer the subagent and move eligible blocking tools into the background. This keeps the parent’s tracked job active. Backgrounded tools can still edit files. If backgrounding fails, the message is still queued. Idle subagents receive a normal send.

**Stuck on “retrying” with a Pending message?** Click **Force** with the draft empty. Subquery checks for pending steering input and offers **Interrupt and resume**. It also offers this when a new Force message is pending behind a detected model retry. The restart uses the existing input without resending it. OpenCode can report the interrupted job as cancelled to the parent, which may launch duplicate work. Choose **Cancel** to keep waiting without interrupting.

**In regular sessions**, Force interrupts the current run. While busy, **Shift+Enter** interrupts immediately and **↑ Send** asks for confirmation. **Queue** and **Ctrl+Enter** still steer.

To confirm an interruption, click the red **Force?** button within three seconds. Press **Esc**, edit the draft, or switch tabs to cancel confirmation. Subquery waits up to 30 seconds for the run to stop. If it cannot confirm the stop, it keeps your draft and pending model. If delivery fails after the stop, the session may remain idle.

## Change the model or reasoning level

### 1. Pick a model

Click the model name or submit `/model`. Search by provider or model name, then click a result or press **Enter** to choose the first match. **Recent** includes the current selection, previous choices and models from open tabs on this server. Other models are grouped by provider.

![Model picker with a search field, recent models, OpenRouter results and reasoning levels from Minimal to Max](docs/model-picker.png)

The bottom row shows the selected model’s supported reasoning levels. Reopen the picker after choosing a model to adjust its level. Click the highlighted level again to restore the default. You can also submit `/model provider/model#variant` to select both at once.

### 2. Apply, cancel or send

Choosing a different model or reasoning level gives you two buttons beside the picker. Each tab keeps its own selection.

![Pending selection with the Change model tooltip explaining that the action sends no message and leaves the run active](docs/change-model.png)

*The button labeled **Next ×** in this screenshot is now **Cancel**.*

- **Cancel** discards the pending selection. Your draft, attachments and running task stay intact.
- **Change model** updates the session for its next model call. You can use it with an empty draft. It sends no message and leaves the current run in progress.
- **Send with the pending selection** by using the usual send controls. Subquery applies the change just before submitting your message or named command. In regular sessions, Force interrupts first. `/compact` leaves the choice pending.

Both buttons disappear when you apply the change, cancel it or pick the current settings again. If the model update fails, Subquery keeps your draft and stops the send. If the update succeeds but delivery fails, the session may already use the new model.

### 3. Check the switch

![OpenCode timeline marker reading Switched to SubQ Savant 1.4](docs/model-switched.png)

OpenCode records the switch in the conversation. In the [follow-up example](#send-a-follow-up), the **Switched to SubQ Savant 1.4** marker appears before `Test`. The status line also shows **SubQ Savant 1.4**. Use these indicators to check the session model, since the agent’s reply can name an older model.

## Native file and command menu

Click **+** at the left of the default toolbar to open Subquery’s menu. It uses OpenCode Desktop’s native menu controls.

![OpenCode’s native menu above the plus button, showing Images and files, Commands, Context and Shell command with their shortcuts](docs/add-menu.png)

| Menu item | Shortcut in the input | What it does |
| --- | --- | --- |
| **Images and files** | **Ctrl+U** (**Cmd+U** on macOS) | Opens the system file picker for one or more attachments. Local sessions also accept files dropped onto the bar. Remote sessions search the server’s project files instead. |
| **Commands** | `/` followed by a command name | Lists session commands. Picking one keeps the existing draft as its arguments. You can also type `/review branch-name` directly. |
| **Context** | A standalone `@` at the end of the draft | Searches the current project by filename. Select a result to attach it to the draft. |
| **Shell command** | `!` in an empty field | Opens a separate prompt. Review the command, server and directory before clicking **Run**. Your draft, attachments and pending model stay intact. |

Click an attachment to remove it. OpenCode reads the selected files on the session’s server when you send a message or named command. Failed sends keep the attachments with the draft.

Type `/ask What is still running?` or `/btw What is still running?` to open a native side thread with this tab’s context. Either command alone opens side-thread history. Questions leave the running agent and pending model selection alone. Remove attachments first: OpenCode’s experimental side-thread API accepts text only. This requires Desktop’s built-in BTW panel and a server with side-thread support.

Send confirmations such as **Sent to general** close after about 10 seconds.

Use `//review` to send literal `/review` text. Use `/compact` to summarize the session history; it accepts no arguments or attachments.

## Switch agents

Click the agent name to switch the active session to another agent, such as `research-worker`. The dropdown reloads the project’s agents each time, checks the current agent and lists subagents first on child tabs. Hidden agents and `.opencode-findings/` entries are excluded. The switch applies to the next model call without sending your draft or changing global settings.

## Layout

The default layout places the input below the subagent’s status line. The toolbar beneath it has the **+** menu, agent and model selectors, and **↑ Send**. While the subagent is running, the controls on the right are **Force**, **Queue**, and **↑ Send**, in that order.

![Completed subagent tab with the follow-up field and default toolbar below the Done status line](docs/subquery.png)

Run **Subquery: Toggle bottom toolbar** from the command palette to switch to the stacked layout. It places **↑ Steer** beside the input, adds **Force** in regular sessions, and opens the command list directly with **/**. Run the command again to restore the default layout. Subquery remembers your choice.

OpenCode 2.6.7 [skips its composer on child tabs](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/desktop/apps/desktop/src/shell/view/composer/dock.rs#L664-L681). The bottom toolbar follows [Desktop's composer layout](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/desktop/crates/session-view/src/composer/view.rs#L315-L405) using the plugin API's native multiline field. Desktop's full composer, including its attachment tray and inline mentions, cannot be mounted by a plugin.

On Windows, Subquery follows both edges of the session box. A local PowerShell helper measures the sidebar while the main session is open so the first subagent can use its current width immediately. The same helper handles tab switches within the window. It waits for layout and accessibility events, checks again after animations settle, and stops when the window leaves session views.

Subquery remembers the last measured spacing across tab changes and restarts. It uses that spacing immediately while Windows checks the current layout. If the right panel changed, Subquery uses its current width.

On other platforms or before the first measurement, Subquery uses the live side panel width and a fallback left inset. Search Settings for **Subquery: Left sidebar width** to adjust it, or set it to zero when hidden. Changing this setting clears the saved measurement. The default is 240 logical points; `options.sidebarWidth` sets the initial fallback. On regular tabs the optional bar sits inside the composer area.

## Drafts

Drafts stay in memory per window, server, and session. Picking a model or reasoning level leaves your message untouched. If a request fails, check the session before retrying. On hot reload, Subquery restores the session associated with each editor. The first upgrade from a version before 1.4.1 clears unassigned fields to prevent old text from appearing in another tab.

## Development

Use Node.js 24 and npm. Run `npm install`, `npm run check`, and `npm test`. The tests simulate Desktop services and do not send real prompts. For a live check, select a different model in one child tab. Check that the session model stays unchanged until you send or click **Change model** and that a second tab keeps its own selection.

[OpenCode GUI plugin documentation](https://opencode.ai/docs/build/plugins/gui)
