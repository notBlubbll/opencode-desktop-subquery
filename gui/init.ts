import plugin from "@opencode/plugin"
import ui from "@opencode/ui"

type Draft = {
  message: Editor
  model: Editor
  editing: boolean
  pending: boolean
}

function modelName(session: Session) {
  if (!session.providerId || !session.modelId) return ""
  return `${session.providerId}/${session.modelId}` + (session.variant ? `#${session.variant}` : "")
}

function parseModel(value: string) {
  const slash = value.indexOf("/")
  const hash = value.indexOf("#")
  const id = value.slice(slash + 1, hash < 0 ? undefined : hash)
  if (slash < 1 || !id || /\s/.test(value) || (hash >= 0 &&
      (hash <= slash || hash === value.length - 1 || hash !== value.lastIndexOf("#")))) return null
  return { providerID: value.slice(0, slash), id,
    ...(hash < 0 ? {} : { variant: value.slice(hash + 1) }) }
}

export default plugin.defineWindow((ctx) => {
  const sessions = ctx.GetService("Sessions")
  const server = ctx.GetService("Server")
  const models = ctx.GetService("Models")
  const menu = ctx.GetService("Menu")
  const layout = ctx.GetService("Layout")
  const leftInset = ctx.GetService("Store").Value("left-inset", 366)
  const toast = ctx.GetService("Toast")
  const changed = ctx.CreateSignal()
  const drafts = new Map<string, Draft>()
  let regular = false

  ctx.AddSetting({
    id: "left-inset",
    title: "Subquery: Left sidebar width",
    description: "Space beside the subagent input in desktop layouts. Set to 0 for a hidden sidebar.",
    render: view => ui.slider({
      key: "left-inset", value: leftInset.Get(), min: 0, max: 600, step: 1, w: 200,
      showValue: true, onChange: view.Handler(event => {
        if (event.numberValue !== undefined) leftInset.Set(event.numberValue)
      }),
    }),
  })

  ctx.AddCommand({
    id: "toggle-regular",
    title: "Subquery: Toggle bar in regular sessions",
    run: () => { regular = !regular; changed.Fire() },
  })

  // Desktop 2.6.7 returns early from composer_dock_with for child sessions.
  // Only ordinary sessions mount composer.before. Keep exactly one input per tab.
  ctx.AddSlot({
    id: "follow-up", at: "window.bottom",
    render: (view, props) => renderBar(view, props, true),
  })
  ctx.AddSlot({
    id: "regular", at: "composer.before",
    render: (view, props) => renderBar(view, props, false),
  })

  function renderBar(view: View, props: WindowEdgeSlotProps | ComposerBeforeSlotProps, childSlot: boolean) {
      const revision = changed.Version()
      const session = sessions.Routed()
      if (!session || !!session.parentId !== childSlot || (!childSlot && !regular) ||
          ("draft" in props && props.draft) ||
          (props.sessionId && props.sessionId !== session.id)) return null
      const { id, serverId, parentId, directory, busy } = session
      const key = `${serverId}:${id}`
      if (!drafts.has(key)) drafts.set(key, {
        message: ctx.CreateEditor(), model: ctx.CreateEditor(), editing: false, pending: false,
      })
      const draft = drafts.get(key)!
      const { message, model } = draft
      const current = modelName(session)
      const name = session.agent || (parentId ? "subagent" : "session")
      const width = "width" in props ? props.width : undefined
      const desktop = childSlot && !!width && !layout.Narrow()
      // The window slot spans both sidebars. Desktop exposes the right pane's
      // width but not the session list width. Keep at least 320pt when possible.
      const right = desktop && layout.RegionOpen(id)
        ? Math.min(Math.max(0, layout.SideWidth()) + 8, Math.max(0, width - 344)) : 0
      const left = desktop ? Math.min(leftInset.Get(), Math.max(0, width - right - 344)) : 0
      const compact = (width ?? 800) - left - right < 600 || layout.Narrow()
      const writable = server.IsLive() && server.CanWrite()
      const version = [key, name, current, directory, busy, compact, left, right, writable,
        message.Version(), model.Version(), revision].join("|")

      function active() {
        const tab = sessions.Routed()
        return tab?.id === id && tab.serverId === serverId && tab.parentId === parentId &&
          tab.directory === directory && (parentId || regular) && server.IsLive() && server.CanWrite()
      }

      // Keep async menus and writes bound to the tab that opened them.
      function run(action: () => Promise<void>) {
        if (draft.pending || !active()) return
        draft.pending = true
        changed.Fire()
        task.spawn(async () => {
          try {
            await action()
          } catch {
            toast.Error("Subquery request failed", "Check the session before retrying. Your draft was kept.")
          } finally {
            draft.pending = false
            changed.Fire()
          }
        })
      }

      async function post(path: string, body: object) {
        if (!active()) return false
        const result = await server.RequestAsync("POST", `/api/session/${id}/${path}`, body, { server: serverId })
        if (!result.ok) toast.Error(`Could not update ${name}`, result.status
          ? `HTTP ${result.status}. Your draft was kept.`
          : "Check the session before retrying. Your draft was kept.")
        return result.ok
      }

      function pickCommand() {
        run(async () => {
          const result = await server.RequestAsync<{data: {name: string}[]}>(
            "GET", "/api/command", undefined, { server: serverId, directory })
          if (!active()) return
          const commands = result.json?.data
          if (!result.ok) toast.Info("Could not load server commands")
          const choice = await menu.OpenAsync({
            anchorKey: "subquery-commands", side: "top", label: "Session commands",
            items: [
              { id: "model", title: "/model", detail: "Edit model" },
              { id: "compact", title: "/compact", detail: "Summarize history" },
              ...(commands ?? []).filter(c => c.name !== "model" && c.name !== "compact")
                .map(c => ({ id: c.name, title: `/${c.name}` })),
            ],
          })
          if (choice && active()) {
            if (choice === "model") {
              editModel()
              return
            }
            if (choice === "compact" && message.Text().trim()) {
              toast.Info("Clear the draft before selecting /compact")
              return
            }
            message.SetText(`/${choice} ` + message.Text().replace(/^\/[\w.:-]*\s*/, ""))
            message.Focus()
          }
        })
      }

      function pickModel() {
        run(async () => {
          const groups = new Map<string, MenuEntry[]>()
          const selected = model.Text().split("#")[0]
          for (const entry of models.List()) {
            const provider = entry.providerId
            const ref = `${provider}/${entry.modelId}`
            if (!groups.has(provider)) groups.set(provider, [])
            groups.get(provider)!.push({ id: ref, title: entry.modelId, checked: ref === selected })
          }
          if (!groups.size) {
            toast.Info("No models listed", "Enter a provider/model ID directly.")
            return
          }
          const choice = await menu.OpenAsync({
            anchorKey: "subquery-models", side: "top", label: "Select model",
            items: Array.from(groups, ([title, children]) => ({ title, children })),
          })
          if (choice && active() && choice !== selected) model.SetText(choice)
        })
      }

      function editModel() {
        if (!active()) return
        model.SetText(modelName(sessions.Routed()!))
        draft.editing = true
        changed.Fire()
      }

      function applyModel(commandText?: string) {
        const ref = commandText ? commandText.slice(6).trim() : model.Text().trim()
        const parsed = parseModel(ref)
        if (!parsed) {
          toast.Info("Use provider/model or provider/model#variant")
          return
        }
        run(async () => {
          if (await post("model", { model: parsed })) {
            if (commandText && message.Text() === commandText) message.SetText("")
            draft.editing = false
            toast.Show({ title: `Model set to ${ref}`, duration: 3 })
          }
        })
      }

      function send(delivery: "steer" | "queue") {
        const text = message.Text()
        if (!text.trim() || draft.editing || draft.pending || !active()) return
        if (text.trimEnd() === "/model") {
          message.SetText("")
          editModel()
          return
        }
        if (/^\/model\s/.test(text)) return applyModel(text)
        run(async () => {
          const command = /^\/([\w.:-]+)(?:\s+|$)/.exec(text)
          let ok: boolean
          if (command?.[1] === "compact") {
            if (text.trimEnd() !== "/compact") {
              toast.Info("/compact takes no arguments")
              return
            }
            ok = await post("compact", { delivery })
          } else if (command) {
            ok = await post("command", { name: command[1], text: text.slice(command[0].length), delivery })
          } else {
            ok = await post("prompt", { text: text.startsWith("//") ? text.slice(1) : text, delivery })
          }
          if (!ok) return
          if (message.Text() === text) message.SetText("")
          toast.Show({ title: `${delivery === "queue" ? "Queued for" : "Sent to"} ${name}`, duration: 2 })
        })
      }

      return view.Memo("follow-up", version, () => {
        const locked = !writable || draft.pending
        const disabled = locked || !message.Text().trim()
        const row = { w: "full", align: "center", gap: 6 } as const
        const bar = ui.frame({
          direction: "col", w: "full", maxW: 720, gap: 6, px: compact ? 6 : 12, py: 8,
          fill: "surface-1", border: "border-weak", borderWidth: 1, radius: 12,
        }, [
          ui.row(row, draft.editing ? [
            ui.button({ key: "subquery-models", text: "Browse", disabled: locked,
              onPress: view.Handler(pickModel) }),
            ui.field({ key: `model:${key}`, editor: model, grow: 1, shrink: true, minW: 0,
              placeholder: "provider/model#variant", readOnly: draft.pending,
              onSubmit: view.Handler(() => applyModel()) }),
            ui.button({ text: "Cancel", disabled: draft.pending, variant: "ghost",
              onPress: view.Handler(() => { draft.editing = false; changed.Fire() }) }),
            ui.button({ text: "Apply", disabled: locked || !model.Text().trim(), variant: "primary",
              onPress: view.Handler(() => applyModel()) }),
          ] : [
            ...compact ? [] : [ui.badge({ text: name, variant: "accent", maxW: 150 })],
            ui.button({ text: current || "Choose model", variant: "ghost", size: "small",
              shrink: true, minW: 0, disabled: locked,
              onPress: view.Handler(() => { if (!draft.pending) editModel() }) }),
          ]),
          ui.row(row, [
            ui.button({ key: "subquery-commands", text: "/", variant: "outline",
              disabled: locked || draft.editing, onPress: view.Handler(pickCommand) }),
            ui.field({ key, editor: message, grow: 1, shrink: true, minW: 0, maxH: 128,
              multiline: true, readOnly: draft.pending,
              placeholder: writable ? `Message ${name} or /command · Ctrl+Enter` : "Server offline or read-only",
              onSubmit: view.Handler(() => send("steer")) }),
            ...busy && !/^\/model(?:\s|$)/.test(message.Text()) ? [ui.button({ text: "Queue", variant: "outline", disabled: disabled || draft.editing,
              onPress: view.Handler(() => send("queue")) })] : [],
            ui.button({ text: /^\/model(?:\s|$)/.test(message.Text()) ? "Model" : busy ? "Steer" : "Send", variant: "primary", disabled: disabled || draft.editing,
              onPress: view.Handler(() => send("steer")) }),
          ]),
        ])
        if (!childSlot) return bar
        return ui.frame({
          direction: "col", w: "full", align: "center",
          pl: left + 12, pr: right + 12, pb: 8,
        }, [bar])
      })
  }
})
