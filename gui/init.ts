import plugin from "@opencode/plugin"
import ui from "@opencode/ui"

// Desktop v2.6.7: features/panels/src/width.rs (session_row_available,
// side_slot_width) and apps/desktop/src/shell/view/mod.rs (panel_inset_x).
// SideWidth() reports the panel alone. The outer gutter and divider are extra.
const ROW_INSET = 8
const ROW_GAP = 8
const DEFAULT_SIDEBAR = 240 // shell/view/sidebar.rs: SIDEBAR_W

type Draft = {
  message: Editor
  pending: boolean
}

type CatalogModel = {
  id: string
  providerID: string
  type?: string
  enabled?: boolean
  variants?: { id: string }[]
  capabilities?: { reasoning?: { effort?: string[] } }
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
  const configured = ctx.options.sidebarWidth
  const initialWidth = typeof configured === "number" && configured >= 0 && configured <= 640
    ? configured : DEFAULT_SIDEBAR
  const sidebar = ctx.GetService("Store").Value("sidebar-width", initialWidth)
  const popover = ctx.GetService("Popover")
  const filter = ctx.CreateEditor()
  const toast = ctx.GetService("Toast")
  const changed = ctx.CreateSignal()
  const drafts = new Map<string, Draft>()
  let regular = false
  let picker: { key: string; selected: string; choose: (ref: string) => void } | undefined
  let scope = ""
  let attempt = 0
  let levels = new Map<string, string[]>()
  let loading = false
  let failed = false

  function loadLevels(refresh = false) {
    const tab = sessions.Routed()
    if (!tab) return
    const next = `${tab.serverId}:${tab.directory}`
    if (scope === next && (!refresh || loading)) return
    if (scope !== next) levels.clear()
    scope = next
    const token = ++attempt
    loading = true
    failed = false
    changed.Fire()
    task.spawn(async () => {
      try {
        const result = await server.RequestAsync<{data: CatalogModel[]}>("GET", "/api/model", undefined,
          { server: tab.serverId, directory: tab.directory })
        if (token !== attempt) return
        if (!result.ok || !result.json?.data) { failed = true; return }
        const catalog = new Map<string, string[]>()
        for (const item of result.json.data) {
          if (item.enabled === false || (item.type && item.type !== "chat")) continue
          const variants = (item.variants ?? []).map(v => v.id)
          catalog.set(`${item.providerID}/${item.id}`, variants.length ? variants :
            (item.capabilities?.reasoning?.effort ?? []))
        }
        levels = catalog
      } catch {
        if (token === attempt) failed = true
      } finally {
        if (token === attempt) { loading = false; changed.Fire() }
      }
    })
  }
  sessions.RoutedChanged.Connect(() => {
    if (picker) { picker = undefined; popover.Close() }
    loadLevels()
  })
  loadLevels()

  ctx.AddPopover({
    id: "models", title: "Select model", width: 316,
    render(view) {
      const state = picker
      if (!state) return null
      const version = `${state.key}:${state.selected}:${filter.Version()}:${changed.Version()}`
      return view.Memo("models", version, () => {
        const query = filter.Text().trim().toLowerCase()
        const choices = models.List().filter(item => {
          const ref = `${item.providerId}/${item.modelId}`
          return (!levels.size || levels.has(ref)) &&
            `${ref} ${item.name} ${item.providerName || ""}`.toLowerCase().includes(query)
        })
        choices.sort((a, b) => {
          const rank = (item: ModelEntry) => `${item.providerId}/${item.modelId}` === state.selected
            ? 0 : state.selected.startsWith(`${item.providerId}/`) ? 1 : 2
          return rank(a) - rank(b)
        })
        const choose = (item: ModelEntry) => {
          if (picker !== state) return
          picker = undefined
          popover.Close()
          const ref = `${item.providerId}/${item.modelId}`
          if (ref !== state.selected) state.choose(ref)
        }
        return ui.frame({
          direction: "col", w: "full", pad: 8, gap: 6, fill: "bg-base",
          border: "border-weak", borderWidth: 1, radius: 10, shadow: "floating", clip: true,
        }, [
          ui.field({ editor: filter, key: "model-search", w: "full", clearable: true,
            placeholder: "Search models or providers",
            onSubmit: view.Handler(() => { if (choices.length) choose(choices[0]) }) }),
          choices.length ? ui.virtualList({
            key: "model-list", w: "full", h: Math.min(288, choices.length * 44),
            count: choices.length, estimatedRowHeight: 44, version, scrollToIndex: 0,
            renderRow(index) {
              const item = choices[index]
              const selected = `${item.providerId}/${item.modelId}` === state.selected
              const label = item.name || item.modelId
              return ui.frame({
                key: `${item.providerId}/${item.modelId}`, direction: "row", w: "full", h: 44,
                align: "center", justify: "start", px: 8, gap: 6, radius: 6,
                fill: selected ? "surface-selected" : "bg-base",
                hover: "surface-hover", press: "surface-press", focusable: true,
                label: `${label} · ${item.providerId}`, help: `${item.providerId}/${item.modelId}`,
                onPress: view.Handler(() => choose(item)),
              }, [
                ui.col({ grow: 1, shrink: true, minW: 0, align: "start", gap: 1 }, [
                  ui.text(label, { w: "full", truncate: true, size: 13, color: "text-strong" }),
                  ui.text(item.providerId, { w: "full", truncate: true, size: 11, color: "text-weak" }),
                ]),
                selected && ui.icon("check", { size: 14, color: "icon-strong" }),
              ])
            },
          }) : ui.text("No matching models", { color: "text-weak" }),
        ])
      })
    },
  })

  ctx.AddSetting({
    id: "sidebar-width",
    title: "Subquery: Left sidebar width",
    description: "Space beside the subagent input in desktop layouts. Set to 0 for a hidden sidebar.",
    render: view => ui.slider({
      key: "sidebar-width", value: sidebar.Get(), min: 0, max: 640, step: 1, w: 200,
      showValue: true, onChange: view.Handler(event => {
        if (event.numberValue !== undefined) sidebar.Set(event.numberValue)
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
        message: ctx.CreateEditor(), pending: false,
      })
      const draft = drafts.get(key)!
      const { message } = draft
      const current = modelName(session)
      const ref = current.split("#")[0]
      const variants = scope === `${serverId}:${directory}` ? levels.get(ref) ?? [] : []
      const name = session.agent || (parentId ? "subagent" : "session")
      const width = "width" in props ? props.width : undefined
      const desktop = childSlot && !!width && !layout.Narrow()
      const side = desktop && layout.RegionOpen(id) ? layout.SideWidth() : 0
      const right = desktop ? ROW_INSET + (side > 0 ? side + ROW_GAP : 0) : 0
      const left = desktop ? ROW_INSET + Math.min(sidebar.Get(), Math.max(0, width - right - ROW_INSET - 240)) : 0
      const compact = (width ?? 800) - left - right < 600 || layout.Narrow()
      const writable = server.IsLive() && server.CanWrite()
      const version = [key, name, current, directory, busy, compact, left, right, writable,
        message.Version(), revision].join("|")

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
              { id: "model", title: "/model", detail: "Select model" },
              { id: "compact", title: "/compact", detail: "Summarize history" },
              ...(commands ?? []).filter(c => c.name !== "model" && c.name !== "compact")
                .map(c => ({ id: c.name, title: `/${c.name}` })),
            ],
          })
          if (choice && active()) {
            if (choice === "model") {
              pickModel()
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
        if (!active()) return
        if (failed || scope !== `${serverId}:${directory}`) loadLevels(true)
        filter.SetText("")
        picker = { key, selected: ref, choose: value => applyModel(value) }
        changed.Fire()
        popover.Open({ id: "models", anchorKey: "subquery-models", side: "top", align: "start", gap: 6 })
      }

      function applyModel(ref: string, commandText?: string) {
        const parsed = parseModel(ref)
        if (!parsed) {
          toast.Info("Use provider/model or provider/model#variant")
          return
        }
        run(async () => {
          if (await post("model", { model: parsed })) {
            if (commandText && message.Text() === commandText) message.SetText("")
            toast.Show({ title: `Model set to ${ref}`, duration: 3 })
          }
        })
      }

      function send(delivery: "steer" | "queue") {
        const text = message.Text()
        if (!text.trim() || draft.pending || !active()) return
        if (text.trimEnd() === "/model") {
          message.SetText("")
          pickModel()
          return
        }
        if (/^\/model\s/.test(text)) return applyModel(text.slice(6).trim(), text)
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
          direction: "col", w: "full", maxW: childSlot ? undefined : 720, gap: 6, px: compact ? 6 : 12, py: 8,
          fill: "bg-base", radius: 10, shadow: "raised",
        }, [
          ui.row(row, [
            ...compact ? [] : [ui.badge({ text: name, variant: "accent", maxW: 150 })],
            ui.button({ key: "subquery-models", text: ref || "Choose model", icon: "chevron-down",
              variant: "ghost", size: "small", shrink: true, minW: 0, disabled: locked,
              onPress: view.Handler(pickModel) }),
            ui.select({ key: `reasoning:${key}:${ref}`, w: 132, value: session.variant || "default",
              disabled: locked || !ref || (!variants.length && !session.variant),
              options: [
                { value: "default", label: variants.length || session.variant ? "Default" :
                  loading ? "Loading…" : failed ? "Unavailable" : "No reasoning" },
                ...Array.from(new Set([...variants, ...(session.variant ? [session.variant] : [])]))
                  .filter(v => v !== "default")
                  .map(value => ({ value, label: value.charAt(0).toUpperCase() + value.slice(1) })),
              ],
              onChange: view.Handler(({value}) => {
                if (!value || !active() || modelName(sessions.Routed()!) !== current) return
                if (value !== "default" && !variants.includes(value)) return
                const next = value === "default" ? ref : `${ref}#${value}`
                if (next !== current) applyModel(next)
              }) }),
          ]),
          ui.row(row, [
            ui.button({ key: "subquery-commands", text: "/", variant: "outline",
              disabled: locked, onPress: view.Handler(pickCommand) }),
            ui.field({ key, editor: message, grow: 1, shrink: true, minW: 0, maxH: 128,
              multiline: true, readOnly: draft.pending,
              placeholder: writable ? `Message ${name} or /command · Ctrl+Enter` : "Server offline or read-only",
              onSubmit: view.Handler(() => send("steer")) }),
            ...busy && !/^\/model(?:\s|$)/.test(message.Text()) ? [ui.button({ text: "Queue", variant: "outline", disabled,
              onPress: view.Handler(() => send("queue")) })] : [],
            ui.button({ text: /^\/model(?:\s|$)/.test(message.Text()) ? "Model" : busy ? "Steer" : "Send", variant: "primary", disabled,
              onPress: view.Handler(() => send("steer")) }),
          ]),
        ])
        if (!childSlot) return bar
        return ui.frame({
          direction: "col", w: "full", align: "center",
          pl: left, pr: right, pb: 8,
        }, [bar])
      })
  }
})
