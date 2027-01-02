import plugin from "@opencode/plugin"
import ui from "@opencode/ui"

// Desktop v2.6.7: features/panels/src/width.rs (session_row_available,
// side_slot_width) and apps/desktop/src/shell/view/mod.rs (panel_inset_x).
// SideWidth() reports the panel alone. The outer gutter and divider are extra.
const ROW_INSET = 8
const ROW_GAP = 8
const DEFAULT_SIDEBAR = 240 // shell/view/sidebar.rs: SIDEBAR_W
// window.bottom spans the whole window. Rune exposes no session rectangle in
// its plugin API. Read only the native panel bounds and emit changed pixels.
const panelWatcher = `
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$ErrorActionPreference = 'Stop'
function startEvents($frame) {
Add-Type -ReferencedAssemblies UIAutomationClient,UIAutomationTypes,WindowsBase,System.Windows.Forms -TypeDefinition @'
using System;
using System.Threading;
using System.Runtime.InteropServices;
using System.Windows.Automation;
public static class PanelEvents {
  static readonly AutoResetEvent changed = new AutoResetEvent(false);
  public static volatile string Route = "0";
  delegate void Callback(IntPtr hook, uint kind, IntPtr window, int obj, int child, uint thread, uint time);
  static readonly Callback callback = OnEvent;
  static IntPtr target;
  [DllImport("user32.dll")]
  static extern IntPtr SetWinEventHook(uint first, uint last, IntPtr module, Callback cb, uint process, uint thread, uint flags);
  static void OnEvent(IntPtr hook, uint kind, IntPtr window, int obj, int child, uint thread, uint time) {
    if (window == target && (kind != 0x800B || obj == 0)) changed.Set();
  }
  public static void Start(AutomationElement win) {
    target = new IntPtr(win.Current.NativeWindowHandle);
    uint pid = (uint)win.Current.ProcessId;
    // Rune emits structure changes for sidebar toggles but no rectangle events.
    // Cache the source id with notifications so streaming content changes
    // can be discarded without querying Desktop from the event thread.
    var cache = new CacheRequest();
    cache.Add(AutomationElement.AutomationIdProperty);
    using (cache.Activate()) {
      Automation.AddStructureChangedEventHandler(win, TreeScope.Subtree, (s,e) => {
        var source = s as AutomationElement;
        if (source == null) return;
        switch (source.Cached.AutomationId) {
          case "window-column": case "main-content": case "window":
          case "sidebar": case "side-region": case "panel": changed.Set(); break;
        }
      });
    }
    var events = new Thread(() => {
      // Only this Desktop process: capture end, move/resize end and window location.
      foreach (uint kind in new uint[] {9, 11, 0x800B})
        SetWinEventHook(kind, kind, IntPtr.Zero, callback, pid, 0, 0);
      System.Windows.Forms.Application.Run();
    });
    events.IsBackground = true;
    events.Start();
    var input = new Thread(() => {
      string line;
      while ((line = Console.ReadLine()) != null) {
        if (line.StartsWith("route ")) Route = line.Substring(6);
        changed.Set();
      }
    });
    input.IsBackground = true;
    input.Start();
  }
  public static bool Wait(int ms) { return changed.WaitOne(ms); }
  public static void Coalesce() { Thread.Sleep(40); changed.Reset(); }
}
'@
  [PanelEvents]::Start($frame)
}
$element = [System.Windows.Automation.AutomationElement]
$scope = [System.Windows.Automation.TreeScope]
function byId($id) {
  [System.Windows.Automation.PropertyCondition]::new($element::AutomationIdProperty, $id)
}
$panelId = byId 'panel'
$scrollId = byId ('scroll-' + $env:SUBQUERY_SESSION)
$panel = $null
$frame = $null
$last = ''
$started = $false
$retry = 0
$settle = 650
do {
  try {
    $route = if ($started) { [PanelEvents]::Route } else { '0' }
    if (!$panel) {
      if (!$frame) {
        $windows = @(
          foreach ($app in (Get-Process -Name opencode-desktop)) {
            $filter = [System.Windows.Automation.PropertyCondition]::new($element::ProcessIdProperty, $app.Id)
            foreach ($win in $element::RootElement.FindAll($scope::Children, $filter)) {
              if ($win.FindFirst($scope::Descendants, $panelId)) { $win }
            }
          }
        )
        # A single window can be measured before its timeline has mounted.
        foreach ($win in $windows) {
          if ($windows.Count -eq 1 -or $win.FindFirst($scope::Descendants, $scrollId)) {
            $frame = $win
            break
          }
        }
      }
      if ($frame) { $panel = $frame.FindFirst($scope::Descendants, $panelId) }
    }
    if ($panel) {
      $outer = $frame.Current.BoundingRectangle
      $inner = $panel.Current.BoundingRectangle
      if ($outer.Width -gt 0 -and $inner.Width -gt 0) {
        $line = '{0} {1} {2} {3}' -f $outer.Width, ($inner.Left - $outer.Left), ($outer.Right - $inner.Right), $route
        if ($line -ne $last) { [Console]::WriteLine($line); $last = $line }
      }
      $retry = 0
    }
  } catch { $panel = $null }
  # A tab can mount after routing. Bound discovery retries and block indefinitely
  # between events. Take a final sample after Desktop's animated transitions.
  if (!$panel -and ++$retry -le 6) { Start-Sleep -Milliseconds 350; continue }
  # First paint must not wait on C# compilation or event registration.
  if ($panel -and !$started) {
    startEvents $frame
    $started = $true
    continue
  }
  if (!$started) { break }
  if ([PanelEvents]::Wait($settle)) {
    [PanelEvents]::Coalesce()
    if ($route -ne [PanelEvents]::Route) { $panel = $null }
    $settle = 650
  } else { $panel = $null; $settle = -1 }
} while ($true)
`
// Desktop 2.6.7: session-view/src/composer/view.rs and opencode-ui/src/style.rs.
// The standard editor has 16/12/8/16 insets (top/right/bottom/left), one
// 14 pt line on a 21 pt grid, and a 180 pt viewport above the 44 pt toolbar.
// Rune TextArea supplies 8 pt on each side and a fixed 13/17.5 text style.
// Scale just the editor around its vertical center. Its layout box is unscaled,
// so reserve half the missing line height on each side and undo scale in width.
const FIELD_PAD = 8
const FIELD_SCALE = 14 / 13
const LINE_INSET = (21 - 17.5) / 2
const INPUT_LEFT = 16 / FIELD_SCALE - FIELD_PAD
const INPUT_RIGHT = 12 / FIELD_SCALE - FIELD_PAD
const INPUT_TOP = 16 - FIELD_PAD
const FIELD_MAX_H = 180 - INPUT_TOP - 2 * LINE_INSET
// opencode-pickers/src/presets/{view,reorder,tune}.rs, Desktop 2.6.7.
const MENU_W = 480
const LIST_MAX_H = 358
const ROW_H = 31
// Match Desktop's subagent Stop? timeout (features/subagents/src/shells/view.rs).
const FORCE_CONFIRM_MS = 3000

function effortLabel(level: string) {
  if (level === "xhigh") return "XHigh"
  return level.charAt(0).toUpperCase() + level.slice(1)
}

function entryRef(item: ModelEntry) {
  return `${item.providerId}/${item.modelId}`
}

type PickerRow = { heading: string } | { item: ModelEntry; recent: boolean; variant: string }

type Attachment = { uri: string; name: string; path: string }

// OpenCode reads file: URLs on the session's server. Encode each component
// separately so drive letters, slashes, spaces and literal # characters survive.
function attachment(path: string, server: ServerService): Attachment | undefined {
  const normalized = path.replace(/\\/g, "/").replace(/^\/\/\?\/([A-Za-z]:\/)/, "$1")
  const drive = /^[A-Za-z]:\//.test(normalized)
  if ((!drive && !/^\/[^/]/.test(normalized)) || normalized.includes("\0")) return
  const parts = normalized.split("/")
  const name = parts[parts.length - 1]
  if (!name || parts.some(p => p === ".." || p === ".")) return
  const encoded = parts.map((p, i) => drive && i === 0 ? p : server.EncodeUri(p)).join("/")
  return { path, name, uri: (drive ? "file:///" : "file://") + encoded }
}

type Inbox = { data: { id: string; type: string; delivery: string; sessionID: string }[] }

function pendingSteer(inbox: Inbox | undefined, id: string, target?: string) {
  return inbox?.data?.find(item => item.sessionID === id && item.type === "user" &&
    item.delivery === "steer" && (!target || target === item.id))?.id
}

type Draft = {
  message: Editor
  pending: boolean
  nextModel?: string
  files: Attachment[]
  pickFiles?: () => void
  shortcut?: (text: string) => void
  forceShortcut?: () => void
}

type AgentEntry = {
  id: string
  name?: string
  mode: "subagent" | "primary" | "all"
  hidden?: boolean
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
  const servers = ctx.GetService("Servers")
  const models = ctx.GetService("Models")
  const menu = ctx.GetService("Menu")
  const dialog = ctx.GetService("Dialog")
  const workspace = ctx.GetService("Workspace")
  const layout = ctx.GetService("Layout")
  const configured = ctx.options.sidebarWidth
  const initialWidth = typeof configured === "number" && configured >= 0 && configured <= 640
    ? configured : DEFAULT_SIDEBAR
  const sidebar = ctx.GetService("Store").Value("sidebar-width", initialWidth)
  const emptyInsets = { width: 0, side: 0, left: 0, right: 0 }
  const insetStore = ctx.GetService("Store").Value("panel-insets", emptyInsets)
  // Keep this window's measurements independent of other open windows. The
  // persisted copy seeds the first frame after a restart or plugin reload.
  let lastInsets = ctx.GetService("App")?.Platform === "windows" ? insetStore.Get() : emptyInsets
  const bottomToolbar = ctx.GetService("Store").Value("bottom-toolbar", true)
  const popover = ctx.GetService("Popover")
  const filter = ctx.CreateEditor()
  const toast = ctx.GetService("Toast")
  function popup(title: string, variant: "default" | "success" | "error" = "default", description?: string,
    duration = variant === "error" ? 5 : variant === "success" ? 2 : 3) {
    const handle = toast.Show({ title, description, variant, persistent: false, duration })
    // Desktop pauses its own countdown while the toast stack is expanded or hidden.
    // Dismiss is idempotent and only affects this notification.
    setTimeout(() => handle.Dismiss(), duration * 1000)
  }

  const changed = ctx.CreateSignal()
  let measured: { id: string; width: number; left: number; right: number; fresh: boolean } | undefined
  let stopWatcher: (() => void) | undefined
  let routeWatcher: (() => boolean) | undefined
  let liveLeft: { width: number; left: number } | undefined
  let notifyLayout: ((width: number, side: number) => void) | undefined
  function watchPanel() {
    const tab = sessions.Routed()
    if (ctx.GetService("App")?.Platform !== "windows") return
    // The session list belongs to the window. Measure it on the main tab so
    // first-time children can use its current edge before their timeline loads.
    measured = undefined
    if (tab && routeWatcher?.()) return
    stopWatcher?.()
    stopWatcher = undefined
    routeWatcher = undefined
    notifyLayout = undefined
    if (!tab) return
    const id = tab.id
    try {
      const watcher = ctx.GetService("Process").Spawn({
        program: "powershell.exe", args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", panelWatcher],
        env: { SUBQUERY_SESSION: id }, keepStdin: true,
      })
      const stop = () => watcher.Kill()
      stopWatcher = stop
      let previous = ""
      let route = 0
      routeWatcher = () => {
        previous = ""
        return watcher.Write(`route ${++route}\n`)
      }
      notifyLayout = (width, side) => {
        const next = `${width}:${side}`
        if (previous && previous !== next) task.spawn(() => {
          if (stopWatcher === stop) watcher.Write("layout\n")
        })
        previous = next
      }
      watcher.Output.Connect((stream, line) => {
        if (stream !== "stdout" || stopWatcher !== stop) return
        const [width, left, right, generation = 0] = line.trim().split(/\s+/).map(Number)
        const current = sessions.Routed()
        if (!current || generation !== route) return
        if (!(left >= 0 && right >= 0 && width > left + right && Number.isFinite(width))) return
        liveLeft = {width, left}
        if (!current.parentId) return
        measured = { id: current.id, width, left, right, fresh: true }
        changed.Fire()
      })
      watcher.Exited.Connect(() => {
        if (stopWatcher !== stop) return
        stopWatcher = undefined
        routeWatcher = undefined
        notifyLayout = undefined
        measured = undefined
        changed.Fire()
      })
    } catch { /* Manual insets remain available without process access. */ }
  }
  const drafts = new Map<string, Draft>()
  const system = ctx.GetService("System")
  // Only one button can await confirmation in this window. Never restore it on reload.
  let armed: { key: string; text: string; until: number; timer: number; button: "force" | "send" } | undefined

  function disarm() {
    if (!armed) return
    clearTimeout(armed.timer)
    armed = undefined
    changed.Fire()
  }

  function confirmForce(key: string, text: string, button: "force" | "send") {
    const now = system.Now()
    const confirmed = armed?.key === key && armed.button === button && armed.text === text && now < armed.until
    disarm()
    if (confirmed) return true
    const timer = setTimeout(() => {
      if (armed?.timer === timer) disarm()
    }, FORCE_CONFIRM_MS)
    armed = { key, text, button, until: now + FORCE_CONFIRM_MS, timer }
    changed.Fire()
    return false
  }

  function messageEditor(key: string) {
    const editor = ctx.CreateEditor()
    editor.Changed.Connect(text => {
      if (armed?.key === key) disarm()
      if ((text === "!" || /(?:^|\s)@$/.test(text)) && editor.Focused()) drafts.get(key)?.shortcut?.(text)
    })
    editor.KeyPressed.Connect(k => {
      if (k === "Escape" && armed?.key === key) disarm()
      if (k === "Mod+U") drafts.get(key)?.pickFiles?.()
      if (k === "Shift+Enter") drafts.get(key)?.forceShortcut?.()
    })
    return editor
  }

  // Desktop retains native editors by creation index across reloads. Slot 0
  // is the search field. Restore the owners of the subsequent slots in order
  // before the first render, even when a different tab is now active.
  ctx.BindHotState<{ messageOwnersV1: string[]; selections?: (string | null)[]; files?: Attachment[][] }>(
    () => ({
      messageOwnersV1: Array.from(drafts.keys()),
      selections: Array.from(drafts.values(), d => d.nextModel ?? null),
      files: Array.from(drafts.values(), d => d.files),
    }),
    state => {
      state?.messageOwnersV1?.forEach((key, index) => {
        drafts.set(key, { message: messageEditor(key), pending: false,
          nextModel: state.selections?.[index] ?? undefined, files: state.files?.[index] ?? [] })
      })
    },
  )

  function draftFor(key: string): Draft {
    const existing = drafts.get(key)
    if (existing) return existing
    const message = messageEditor(key)
    // An initial value passed to CreateEditor won't overwrite a reused slot.
    // Older builds stored model IDs here. Never adopt text of unknown origin.
    if (message.Text() !== "") message.SetText("")
    const draft = { message, pending: false, files: [] }
    drafts.set(key, draft)
    return draft
  }
  let regular = false
  let picker: { key: string; selected: string; variant: string; width: number; height: number
    recent: string[]; choose: (ref: string) => void } | undefined
  const history = new Map<string, string[]>()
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
  // Only inbox events invalidate the cached read; streaming tokens and editor
  // redraws don't need another request.
  server.OnEvent("session.inbox.", {server: "*"}).Connect(event => {
    const data = event.data?.data ?? event.data
    const id = data?.sessionID ?? data?.item?.sessionID
    if (id) {
      server.Invalidate(`/api/session/${id}/inbox`)
      if (sessions.Routed()?.id === id) changed.Fire()
    }
  })
  sessions.RoutedChanged.Connect(() => {
    const tab = sessions.Routed()
    if (tab?.parentId) server.Invalidate(`/api/session/${tab.id}/inbox`)
    watchPanel()
    disarm()
    if (picker) { picker = undefined; popover.Close() }
    loadLevels()
  })
  sessions.Changed.Connect(tab => {
    const key = `${tab.serverId}:${tab.id}`
    if (armed && !tab.busy && armed.key === key) disarm()
    const draft = drafts.get(key)
    if (draft?.nextModel && draft.nextModel === modelName(tab)) {
      draft.nextModel = undefined
      changed.Fire()
    }
  })
  loadLevels()
  watchPanel()

  ctx.AddPopover({
    id: "models", title: "Select model", width: MENU_W,
    render(view) {
      const state = picker
      if (!state) return null
      const version = `${state.key}:${state.selected}:${filter.Version()}:${changed.Version()}`
      return view.Memo("models", version, () => {
        const query = filter.Text().trim().toLowerCase()
        const catalog = new Map<string, ModelEntry>()
        const providers = new Map<string, ModelEntry[]>()
        for (const item of models.List()) {
          const ref = entryRef(item)
          if (levels.size && !levels.has(ref) && ref !== state.selected) continue
          if (!`${ref} ${item.name} ${item.providerName || ""}`.toLowerCase().includes(query)) continue
          catalog.set(ref, item)
          if (!providers.has(item.providerId)) providers.set(item.providerId, [])
          providers.get(item.providerId)!.push(item)
        }
        const rows: PickerRow[] = []
        const seen = new Set<string>()
        for (const preset of state.recent) {
          const [ref, variant = ""] = preset.split("#")
          const item = catalog.get(ref)
          if (!item || seen.has(ref)) continue
          if (!seen.size) rows.push({ heading: "Recent" })
          rows.push({ item, recent: true, variant })
          seen.add(ref)
          if (seen.size === 3) break
        }
        for (const [provider, items] of providers) {
          const rest = items.filter(item => !seen.has(entryRef(item)))
          if (!rest.length) continue
          rows.push({ heading: items[0].providerName || provider })
          for (const item of rest) rows.push({ item, recent: false, variant: "" })
        }
        const choose = (ref: string, variant: string) => {
          if (picker !== state) return
          picker = undefined
          popover.Close()
          if (ref !== state.selected || variant !== state.variant) {
            state.choose(ref + (variant ? `#${variant}` : ""))
          }
        }
        const variants = (levels.get(state.selected) ?? []).filter(v => v !== "default")
        const width = state.width
        const bodyWidth = width - 14
        const first = rows.find(row => "item" in row)
        // Give the surface and its scrolling child concrete dimensions. A
        // percentage-only root shrinks to the intrinsic size of the clear icon.
        return ui.frame({
          direction: "col", w: width, minW: width, shrink: false, fill: "surface-1",
          radius: 8, shadow: "floating", px: 7, pt: 7, pb: 4, gap: 4,
        }, [
          ui.frame({ direction: "row", w: bodyWidth, h: 32, align: "center",
            px: 10, fill: "surface-2", radius: 6 }, [
            ui.field({ editor: filter, key: "model-search", grow: 1, variant: "bare",
              placeholder: "Search models",
              onSubmit: view.Handler(() => {
                if (first && "item" in first) choose(entryRef(first.item), first.variant)
              }) }),
          ]),
          rows.length ? ui.virtualList({
            key: "model-list", w: bodyWidth, h: Math.min(state.height, rows.length * ROW_H),
            count: rows.length, estimatedRowHeight: ROW_H, version, scrollToIndex: 0,
            renderRow(index) {
              const row = rows[index]
              if ("heading" in row) {
                return ui.frame({ direction: "row", w: bodyWidth, h: ROW_H, px: 8, align: "center" },
                  [ui.text(row.heading, { size: 12, color: "text-weak", weight: "medium" })])
              }
              const { item, variant, recent } = row
              const selected = entryRef(item) === state.selected
              const label = item.name || item.modelId
              return ui.frame({
                key: entryRef(item), direction: "row", w: bodyWidth, h: ROW_H,
                align: "center", justify: "start", px: 8, gap: 6, radius: 5,
                fill: selected ? "surface-selected" : undefined,
                hover: "surface-hover", press: "surface-press", focusable: true,
                label: `${label} · ${item.providerId}`, help: `${item.providerId}/${item.modelId}`,
                onPress: view.Handler(() => choose(entryRef(item), variant)),
              }, [
                ui.icon(selected ? "check" : "models", { size: 14, color: "icon-base" }),
                ui.text(label, { shrink: true, minW: 0, truncate: true, size: 13, color: "text-base" }),
                !!variant && ui.text(effortLabel(variant), { size: 13, color: "text-weak" }),
                recent && ui.text(`·  ${item.providerName || item.providerId}`,
                  { size: 13, color: "text-muted", truncate: true, shrink: true }),
              ])
            },
          }) : ui.text("No matching models", { color: "text-weak" }),
          variants.length > 0 && ui.frame({ w: bodyWidth, h: 1, fill: "border-weak" }),
          variants.length > 0 && ui.frame({
            direction: "row", w: bodyWidth, h: 36, px: 3, gap: 2, align: "center", label: "Reasoning",
          }, variants.map(level => {
            const on = level === state.variant
            const label = effortLabel(level)
            return ui.frame({
              key: `effort:${level}`, direction: "row", grow: 1, shrink: true, minW: 0, h: 24,
              justify: "center", align: "center", radius: 5, focusable: true, label,
              fill: on ? "surface-2" : undefined, hover: "surface-hover", press: "surface-press",
              help: on ? "Reset to default" : `Set ${label} reasoning`,
              onPress: view.Handler(() => choose(state.selected, on ? "" : level)),
            }, [ui.text(label, { size: 12, color: on ? "text-base" : "text-weak", truncate: true })])
          })),
        ])
      })
    },
  })

  ctx.AddSetting({
    id: "sidebar-width",
    title: "Subquery: Left sidebar width",
    description: "Fallback when automatic session sizing is unavailable. Set to 0 for a hidden sidebar.",
    render: view => ui.slider({
      key: "sidebar-width", value: sidebar.Get(), min: 0, max: 640, step: 1, w: 200,
      showValue: true, onChange: view.Handler(event => {
        if (event.numberValue !== undefined) {
          sidebar.Set(event.numberValue)
          lastInsets = emptyInsets
          insetStore.Set(emptyInsets)
        }
      }),
    }),
  })

  ctx.AddCommand({
    id: "toggle-bottom-toolbar",
    title: "Subquery: Toggle bottom toolbar",
    run: () => {
      disarm()
      if (picker) { picker = undefined; popover.Close() }
      bottomToolbar.Set(!bottomToolbar.Get())
      changed.Fire()
    },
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
      const { id, serverId, parentId, directory, busy, agent } = session
      const key = `${serverId}:${id}`
      const draft = draftFor(key)
      const { message } = draft
      const current = modelName(session)
      const selection = draft.nextModel ?? current
      const ref = selection.split("#")[0]
      const selected = parseModel(selection)
      const info = selected ? models.Get(selected.providerID, selected.id) : null
      const providerTitle = info?.providerName || selected?.providerID
      const modelLabel = info?.modelName || selected?.id || "Choose model"
      const modelTitle = providerTitle ? `${providerTitle} / ${modelLabel}` : modelLabel
      const name = agent || (parentId ? "subagent" : "session")
      const width = "width" in props ? props.width : undefined
      const desktop = childSlot && !!width && !layout.Narrow()
      const side = desktop && layout.RegionOpen(id) ? layout.SideWidth() : 0
      if (childSlot && width) notifyLayout?.(width, side)
      // Ratios account for both Windows display scaling and Desktop zoom.
      const bounds = childSlot && width && measured?.id === id ? measured : undefined
      // The left session list is shared; the right pane can differ by tab.
      // Save logical points once per new measurement, never on a chat redraw.
      const cached = desktop && lastInsets.width > 0 ? lastInsets : undefined
      const sameLayout = cached && cached.width === width && cached.side === side
      const right = bounds ? width! * bounds.right / bounds.width :
        sameLayout ? cached.right :
        desktop ? ROW_INSET + (side > 0 ? side + ROW_GAP : 0) : 0
      const left = bounds ? width! * bounds.left / bounds.width :
        desktop && liveLeft ? width * liveLeft.left / liveLeft.width :
        sameLayout ? cached.left :
        desktop ? Math.min(cached?.left ?? ROW_INSET + sidebar.Get(), Math.max(ROW_INSET, width - right - 240)) : 0
      if (bounds?.fresh && desktop) {
        bounds.fresh = false
        if (!sameLayout || cached.left !== left || cached.right !== right) {
          const snapshot = { width, side, left, right }
          lastInsets = snapshot
          task.spawn(() => {
            if (lastInsets === snapshot) insetStore.Set(snapshot)
          })
        }
      }
      const available = (width ?? 800) - left - right
      const compact = available < 600 || layout.Narrow()
      const writable = server.IsLive() && server.CanWrite()
      const bottom = bottomToolbar.Get()
      const empty = !message.Text().trim() && !draft.files.length
      const inbox = parentId && busy && empty && writable && !draft.pending &&
        session.status !== "waiting-question" && session.status !== "waiting-permission"
        ? server.Resource<Inbox>(`/api/session/${id}/inbox`, "steers", {server: serverId}) : undefined
      const waiting = inbox?.status === "ready" ? pendingSteer(inbox.json, id) : undefined
      const version = [key, name, current, selection, modelTitle, directory, busy, compact, left, right, width, writable, bottom,
        message.Version(), waiting, revision].join("|")

      function active() {
        const tab = sessions.Routed()
        return tab?.id === id && tab.serverId === serverId && tab.parentId === parentId &&
          tab.directory === directory && (parentId || regular) && server.IsLive() && server.CanWrite()
      }

      // Keep async menus and writes bound to the tab that opened them.
      function run(action: () => Promise<void>) {
        if (draft.pending || !active()) return
        disarm()
        draft.pending = true
        changed.Fire()
        task.spawn(async () => {
          try {
            await action()
          } catch {
            popup("Subquery request failed", "error", "Check the session before retrying. Your draft was kept.")
          } finally {
            draft.pending = false
            changed.Fire()
          }
        })
      }

      async function post(path: string, body: object, continuing = false, accepted?: (id: string) => void) {
        // Once a send has started, keep every step on the original tab's target.
        if (!continuing && !active()) return false
        const result = await server.RequestAsync<{data?: {id?: string}}>("POST", `/api/session/${id}/${path}`, body, { server: serverId })
        if (result.ok && result.json?.data?.id) accepted?.(result.json.data.id)
        if (!result.ok) popup(`Could not update ${name}`, "error", result.status
          ? `HTTP ${result.status}. Your draft was kept.`
          : "Check the session before retrying. Your draft was kept.")
        return result.ok
      }

      function pickAgent() {
        run(async () => {
          const result = await server.RequestAsync<{data: AgentEntry[]}>(
            "GET", "/api/agent", undefined, { server: serverId, directory })
          if (!active()) return
          if (!result.ok || !result.json?.data) {
            popup("Could not load agents", "error", "The current agent is unchanged.")
            return
          }
          const preferred = parentId ? "subagent" : "primary"
          const rank = (item: AgentEntry) => item.id === agent ? 0 :
            item.mode === preferred || item.mode === "all" ? 1 : 2
          const agents = result.json.data
            .filter(item => item.id && !item.hidden && !item.id.startsWith(".opencode-findings/"))
            .sort((a, b) => rank(a) - rank(b))
          if (!agents.length) {
            popup("No visible agents available for this project")
            return
          }
          const choice = await menu.OpenAsync({
            anchorKey: "subquery-agents", label: "Switch agent", side: "top", align: "start",
            minWidth: 240,
            items: agents.map(item => ({
              id: item.id, title: item.name || item.id, checked: item.id === agent,
              detail: item.mode === "all" ? "All sessions" : item.mode === "primary" ? "Primary" : "Subagent",
            })),
          })
          if (!choice || choice === agent || !active() || sessions.Routed()?.agent !== agent) return
          const selected = agents.find(item => item.id === choice)
          if (selected && await post("agent", { agent: selected.id })) {
            popup(`Agent set to ${selected.name || selected.id}`, "success")
          }
        })
      }

      function addFiles(paths: string[]) {
        if (!active()) return
        let invalid = false
        for (const path of paths) {
          const file = attachment(path, server)
          if (!file) { invalid = true; continue }
          if (!draft.files.some(other => other.uri === file.uri)) draft.files.push(file)
        }
        if (invalid) popup("Some paths could not be attached", "error")
        message.Focus()
        changed.Fire()
      }

      async function pickContext(triggerText?: string) {
        const query = await dialog.PromptAsync({ title: "Context", placeholder: "Search project files by name",
          confirmLabel: "Search" })
        if (!query?.trim() || !active()) return
        const result = await server.RequestAsync<{data: {path: string; type: string}[]}>("GET",
          `/api/fs/find?type=file&limit=100&query=${server.EncodeUri(query.trim())}`, undefined,
          { server: serverId, directory })
        if (!active()) return
        if (!result.ok) { popup("Could not search project files", "error"); return }
        const paths = (result.json?.data ?? []).filter(entry => entry.type === "file").map(entry => entry.path)
        if (!paths.length) { popup("No matching project files"); return }
        const path = await dialog.SelectAsync({ title: "Attach project context", placeholder: "Filter results",
          options: paths.map(value => ({ value, label: value })) })
        if (path && paths.includes(path) && active()) {
          addFiles([`${directory.replace(/[\\/]$/, "")}/${path}`])
          if (triggerText && message.Text() === triggerText) message.SetText(triggerText.slice(0, -1))
        }
      }

      function localFiles() {
        return servers.Endpoint(serverId)?.sameMachine === true
      }

      async function pickFiles() {
        // A file: URI is resolved on the session's server, never transfer local paths to a remote.
        if (!localFiles()) return pickContext()
        const paths = await workspace.PickFileAsync({ title: "Images and files", multiple: true })
        if (paths?.length && active() && localFiles()) addFiles(paths)
      }
      draft.pickFiles = () => run(pickFiles)

      async function shellCommand(triggerText?: string) {
        const command = await dialog.PromptAsync({ title: "Shell command", body: directory,
          placeholder: "Enter a command", confirmLabel: "Review" })
        if (!command?.trim() || !active()) return
        const confirmed = await dialog.ConfirmAsync({ title: "Run shell command?",
          body: `${serverId} · ${directory}\n\n${command}`, confirmLabel: "Run", destructive: true })
        if (!confirmed || !active()) return
        if (await post("shell", { command })) {
          if (triggerText && message.Text() === triggerText) message.SetText("")
          popup("Shell command submitted", "success")
        }
      }
      draft.shortcut = bottom ? text => run(() => text === "!" ? shellCommand(text) : pickContext(text)) : undefined

      function pickCommand() {
        run(async () => {
          if (bottom) {
            const action = await menu.OpenAsync({
              anchorKey: "subquery-commands", side: "top", align: "start", minWidth: 200, label: "Add to prompt",
              items: [
                { id: "files", title: "Images and files", keys: "mod+u" },
                { kind: "separator" },
                { id: "commands", title: "Commands", keys: "/" },
                { id: "context", title: "Context", keys: "@" },
                { id: "shell", title: "Shell command", keys: "!" },
              ],
            })
            if (!active()) return
            if (action === "files") return pickFiles()
            if (action === "context") return pickContext()
            if (action === "shell") return shellCommand()
            if (action !== "commands") return
          }
          const result = await server.RequestAsync<{data: {name: string}[]}>(
            "GET", "/api/command", undefined, { server: serverId, directory })
          if (!active()) return
          const commands = result.json?.data
          if (!result.ok) popup("Could not load server commands", "error")
          const choice = await menu.OpenAsync({
            anchorKey: "subquery-commands", side: "top", label: "Session commands",
            items: [
              { id: "ask", title: "/ask", detail: "Ask in a side thread" },
              { id: "btw", title: "/btw", detail: "Ask in a side thread" },
              { id: "model", title: "/model", detail: "Select model" },
              { id: "compact", title: "/compact", detail: "Summarize history" },
              ...(commands ?? []).filter(c => !["ask", "btw", "model", "compact"].includes(c.name))
                .map(c => ({ id: c.name, title: `/${c.name}` })),
            ],
          })
          if (choice && active()) {
            if (choice === "model") {
              pickModel()
              return
            }
            if (choice === "compact" && (message.Text().trim() || draft.files.length)) {
              popup("Clear the draft before selecting /compact")
              return
            }
            message.SetText(`/${choice} ` + message.Text().replace(/^\/[\w.:-]*\s*/, ""))
            message.Focus()
          }
        })
      }

      function pickModel() {
        if (!active()) return
        disarm()
        if (failed || scope !== `${serverId}:${directory}`) loadLevels(true)
        filter.SetText("")
        const opened = sessions.Open().filter(tab => tab.serverId === serverId)
          .sort((a,b) => (b.updated ?? 0) - (a.updated ?? 0)).map(modelName)
        const viewportHeight = "height" in props ? props.height ?? 800 : 800
        picker = {
          key, selected: ref, variant: selected?.variant || "",
          recent: [selection, current, ...(history.get(serverId) ?? []), ...opened],
          width: Math.min(MENU_W, Math.max(280, (width ?? 800) - 16)),
          height: Math.min(LIST_MAX_H, Math.max(120, viewportHeight / 2)),
          choose: value => {
            if (active() && modelName(sessions.Routed()!) === current) stageModel(value)
          },
        }
        changed.Fire()
        popover.Open({ id: "models", anchorKey: "subquery-models", side: "top", align: "start", gap: 6 })
      }

      function stageModel(value: string, commandText?: string) {
        if (draft.pending || !active()) return
        if (!parseModel(value)) {
          popup("Use provider/model or provider/model#variant")
          return
        }
        draft.nextModel = value === modelName(sessions.Routed()!) ? undefined : value
        if (commandText && message.Text() === commandText) message.SetText("")
        changed.Fire()
      }

      async function applyModel(value: string, before: string, continuing = false) {
        const model = parseModel(value)
        if (!model || !await post("model", { model }, continuing)) return false
        history.set(serverId, Array.from(new Set([value, before, ...(history.get(serverId) ?? [])])).slice(0, 8))
        return true
      }

      function changeModelOnly() {
        if (!active() || draft.nextModel !== selection || selection === current ||
            modelName(sessions.Routed()!) !== current) return
        run(async () => {
          if (!await applyModel(selection, current)) return
          if (draft.nextModel === selection) draft.nextModel = undefined
          popup(`Model changed for ${name}`, "success")
        })
      }

      // Backgrounding tools cannot break a provider retry. Only interrupt on
      // explicit approval, while the same steer is still in this child's inbox.
      async function recoverPending(expected?: string) {
        const options = { server: serverId, timeout: 5 }
        const base = `/api/session/${id}`
        function ready() {
          const tab = sessions.Routed()
          return active() && tab?.busy && tab.status !== "waiting-permission" && tab.status !== "waiting-question"
        }
        async function currentRetry() {
          const latest = await server.RequestAsync<{data: {id: string; retry?: object; time: {completed?: number}}[]}>(
            "GET", `${base}/message?type=assistant&limit=1&order=desc`, undefined, options)
          const assistant = latest.json?.data?.[0]
          return latest.ok && assistant?.retry && assistant.time.completed == null ? assistant.id : undefined
        }
        async function pending(target?: string) {
          const result = await server.RequestAsync<Inbox>(
            "GET", `${base}/inbox`, undefined, options)
          if (!result.ok || !Array.isArray(result.json?.data)) throw Error("Inbox unavailable")
          const found = pendingSteer(result.json, id, target)
          if (!found) server.Invalidate(`${base}/inbox`)
          return found
        }
        let stopping = false
        try {
          if (!ready()) return false
          const retryId = expected ? await currentRetry() : undefined
          if (expected && !retryId) return false
          const target = await pending(expected ?? waiting)
          if (!target || !ready()) {
            if (!expected) popup("No pending steer to restart")
            return false
          }
          const confirmed = await dialog.ConfirmAsync({
            title: retryId ? "Stop the model retry?" : "Restart with pending input?",
            body: `Your message is pending. Restarting ${name} stops the current run and can report “Subagent cancelled” to the parent, which may start duplicate work. OpenCode will resume with pending input on the current model. Cancel to leave it queued.`,
            confirmLabel: "Interrupt and resume", destructive: true,
          })
          if (!confirmed || !ready()) return true
          if (retryId && await currentRetry() !== retryId) {
            popup("Retry changed. Left the run alone.")
            return true
          }
          if (!await pending(target) || !ready()) {
            popup("Pending input changed. Left the run alone.")
            return true
          }
          stopping = true
          const result = await server.RequestAsync<{interrupted:boolean}>(
            "POST", `${base}/interrupt?resume=true`, undefined, options)
          if (!result.ok) throw Error("Restart failed")
          if (result.json?.interrupted) popup("Restart requested with pending input", "success")
          else popup("No active run was interrupted", "default", "Check the pending message before retrying.")
          return true
        } catch {
          if (stopping || !expected) popup(stopping ? "Could not confirm restart" : "Could not check pending input",
            "error", "Check the session before retrying. No message was resent.")
          return stopping || !expected
        }
      }

      function recoverEmptyDraft() {
        if (!parentId || !sessions.Routed()?.busy || message.Text().trim() || draft.files.length) return false
        if (draft.nextModel && selection !== current) changeModelOnly()
        else if (waiting) run(async () => { await recoverPending() })
        return true
      }

      draft.forceShortcut = () => {
        if (recoverEmptyDraft()) return
        const force = !parentId && sessions.Routed()?.busy && !/^\/model(?:\s|$)/.test(message.Text())
        send(force ? "force" : "steer", true)
      }

      function forceAction() {
        if (recoverEmptyDraft()) return
        if (parentId) send("steer", true)
        else send("force")
      }

      function send(mode: "steer" | "force", fromShortcut = false, button: "force" | "send" = "force") {
        const text = message.Text()
        if ((!text.trim() && !draft.files.length) || draft.pending || !active()) return
        // Interrupt settles the parent's tracked job as cancelled, even if we
        // immediately resume the same child. Keep every child send in that job.
        if (parentId) mode = "steer"
        if (mode !== "force") disarm()
        if (mode === "force" && ((!fromShortcut && !busy) || !sessions.Routed()?.busy)) return
        if (mode !== "steer" && /^\/model(?:\s|$)/.test(text)) return
        if (text.trimEnd() === "/model") {
          message.SetText("")
          pickModel()
          return
        }
        if (/^\/model\s/.test(text)) return stageModel(text.slice(6).trim(), text)
        const command = /^\/([\w.:-]+)(?:\s+|$)/.exec(text)
        if (command && (command[1] === "ask" || command[1] === "btw")) {
          if (draft.files.length) return popup("Remove attachments before asking a side question")
          const question = text.slice(command[0].length).trim()
          run(async () => {
            const path = `/api/experimental/session/${id}/side`
            let instance = "threads"
            if (question) {
              const result = await server.RequestAsync<{data: {id: string}, message?: string}>(
                "POST", path, { question }, { server: serverId })
              const thread = result.json?.data?.id
              if (!result.ok || !thread?.startsWith("ses_")) {
                popup("Could not create side thread", "error", result.json?.message || "Check side-thread history before retrying. Your draft was kept.")
                return
              }
              instance = thread
              server.Invalidate(path)
            }
            if (active()) layout.OpenPanel("btw:main", { sessionId: id, instance, pane: "side" })
            if (message.Text() === text) message.SetText("")
          })
          return
        }
        const delivery = "steer"
        let path: string
        let body: object
        if (command?.[1] === "compact") {
          if (draft.files.length) {
            popup("Remove attachments before using /compact")
            return
          }
          if (text.trimEnd() !== "/compact") {
            popup("/compact takes no arguments")
            return
          }
          path = "compact"
          body = { delivery }
        } else if (command) {
          path = "command"
          body = { name: command[1], text: text.slice(command[0].length), delivery }
        } else {
          path = "prompt"
          body = { text: text.startsWith("//") ? text.slice(1) : text, delivery,
            ...(mode === "force" ? { resume: true } : {}) }
        }
        if (draft.files.length) body = { ...body, files: draft.files.map(({ uri, name }) => ({ uri, name })) }
        if (mode === "force" && !fromShortcut && !confirmForce(key, text, button)) return
        const nextModel = path === "compact" ? undefined : draft.nextModel
        const backgroundTools = parentId && fromShortcut && path !== "compact" && sessions.Routed()?.busy
        const before = modelName(sessions.Routed()!)
        run(async () => {
          if (!active()) return
          if (mode === "force") {
            if (!sessions.Routed()?.busy) return
            const stop = await server.RequestAsync("POST", `/api/session/${id}/interrupt?resume=false`,
              undefined, { server: serverId })
            if (!stop.ok) {
              popup(`Could not interrupt ${name}`, "error", "Nothing was sent. Your draft was kept.")
              return
            }
            // Interrupt acknowledges the request before the old run finishes cleanup.
            // Wait for settlement on the original server before starting the new run.
            const idle = await server.RequestAsync("POST", `/api/experimental/session/${id}/wait`,
              undefined, { server: serverId, timeout: 30 })
            if (!idle.ok) {
              popup(`Could not confirm ${name} stopped`, "error", "Nothing was sent. Your draft was kept.")
              return
            }
          }
          if (nextModel && nextModel !== before && !await applyModel(nextModel, before, true)) return
          let acceptedId: string | undefined
          if (!await post(path, body, true, value => { acceptedId = value })) return
          if (parentId) server.Invalidate(`/api/session/${id}/inbox`)
          draft.files = []
          if (nextModel && draft.nextModel === nextModel) draft.nextModel = undefined
          if (message.Text() === text) message.SetText("")
          // Delivery already succeeded. Never retry it or restore the draft if
          // the server can't move blocking tools into the background.
          if (backgroundTools) {
            let ok = false
            try {
              const result = await server.RequestAsync("POST", `/api/session/${id}/background`,
                undefined, { server: serverId, timeout: 5 })
              ok = result.ok
            } catch { /* The steer still stands on transport failure. */ }
            if (path === "prompt" && acceptedId && await recoverPending(acceptedId)) return
            if (!ok) {
              popup(`Sent to ${name}`, "default", "Couldn’t confirm backgrounding. Your message is already queued.", 10)
              return
            }
          }
          popup(`Sent to ${name}`, "success", undefined, 10)
        })
      }

      return view.Memo("follow-up", version, () => {
        const locked = !writable || draft.pending
        const disabled = locked || empty
        const settingsOnly = parentId && empty && selection !== current
        const modelCommand = /^\/model(?:\s|$)/.test(message.Text())
        const side = /^\/(?:ask|btw)(?:\s|$)/.test(message.Text())
        const showQueue = busy && !modelCommand && !side
        const forceSend = showQueue && !parentId
        const confirming = armed?.key === key && forceSend && !disabled
        const confirmButton = confirming && armed?.button === "force"
        const trigger = { key: "subquery-commands", disabled: locked, onPress: view.Handler(pickCommand) }
        const commands = bottom
          ? ui.iconButton({ ...trigger, icon: "plus", variant: "ghost-muted", mr: 2, menuTrigger: true,
              label: "Add to prompt", help: "Files, commands and context" })
          : ui.button({ ...trigger, text: "/", label: "Session commands", variant: "outline" })
        const sideHelp = /^\/(?:ask|btw)\s*$/.test(message.Text()) ? "Open side-thread history" : "Ask in a side thread"
        const confirmHelp = "Click again to interrupt and send. Esc cancels."
        const forceHelp = "Click twice within 3 seconds or press Shift+Enter to interrupt and send"
        const backgroundHelp = "Steer and move eligible blocking tools to the background without interrupting"
        const steerHelp = "Steer before the next model call without interrupting"
        const actions = bottom ? ui.frame({ key: "delivery", direction: "row",
          h: 28, align: "center", gap: 4, shrink: false }, [
          ...(showQueue ? [
            ui.button({ key: "force", text: confirmButton ? "Force?" : "Force", size: "small",
              variant: confirmButton ? "danger" : "outline", disabled: locked || (empty && !settingsOnly && !waiting),
              help: confirmButton ? confirmHelp : settingsOnly ? "Apply the model and reasoning level without sending" :
                empty && waiting ? "Review restart with pending input" : parentId ? backgroundHelp : forceHelp,
              onPress: view.Handler(forceAction) }),
            ui.button({ key: "queue", text: "Queue", size: "small",
              variant: "outline", disabled, help: steerHelp,
              onPress: view.Handler(() => send("steer")) }),
          ] : []),
          confirming && !confirmButton ? ui.button({ key: "send", w: 68, h: 28, text: "Force?", variant: "danger",
            label: "Confirm force send", help: confirmHelp, onPress: view.Handler(() => send("force", false, "send")) })
          // ui.button reserves a gap after a leading icon even without a label.
          : ui.frame({ key: "send", role: "button", focusable: !disabled, center: true, w: 28, h: 28,
            shrink: false, radius: 6, fill: "surface-inverse", shadow: "raised",
            hover: disabled ? undefined : "text-strong", opacity: disabled ? 0.4 : 1,
            label: forceSend ? "Force send" : side ? sideHelp : "Send", disabled,
            help: forceSend ? forceHelp : showQueue ? steerHelp : modelCommand ? "Select model for the next send" : side ? sideHelp : "Send",
            onPress: view.Handler(() => send(forceSend ? "force" : "steer", false, "send")) }, [
              ui.icon("arrow-up", { size: 16, color: "bg-base" }),
            ]),
        ]) : ui.frame({ key: "delivery", direction: "col", w: 84, minW: 84, gap: 4 }, [
          ui.button({ key: "steer", w: "full", grow: 1, size: "small", icon: "arrow-up", text: "Steer",
            variant: "primary", disabled,
            help: side ? sideHelp : modelCommand ? "Select model for the next send" : busy ? "Steer before the next model call" : "Send and resume this session",
            onPress: view.Handler(() => send("steer")) }),
          ...(!parentId ? [ui.button({ key: "force", w: "full", grow: 1, size: "small",
            text: confirming ? "Force?" : "Force", variant: confirming ? "danger" : "outline",
            disabled: disabled || !busy || modelCommand || side,
            help: confirming ? confirmHelp : busy ? forceHelp : "No running task to interrupt",
            onPress: view.Handler(() => send("force")) })] : []),
        ])
        const modelButtons = selection !== current ? [
          ui.button({ key: "clear-model", text: "Cancel", size: "small", variant: "outline", disabled: locked,
            help: "Discard the pending model and reasoning change. Keep the draft and current run.",
            onPress: view.Handler(() => {
              if (!draft.pending && active() && draft.nextModel === selection) {
                disarm()
                draft.nextModel = undefined
                changed.Fire()
              }
            }) }),
          ui.button({ key: "change-model", text: "Change model", size: "small", variant: "outline", disabled: locked,
            help: "Apply the model and reasoning level without sending a message or interrupting the run.",
            onPress: view.Handler(changeModelOnly) }),
        ] : []
        // Keep both actions together when the pickers and delivery controls need the full row.
        const separate = modelButtons.length > 0 && available < (bottom ? 510 : 390)
        // Desktop 2.6.7: session-view/src/composer/view.rs, toolbar_frame.
        // add_menu::trigger and opencode-pickers/src/chrome.rs::ghost_with.
        const chevron = () => ui.icon("chevron-down", { size: bottom ? 16 : 12, color: bottom ? "icon-weak" : "icon-base" })
        const toolbar = ui.row({ key: "toolbar", w: "full", align: "center",
          h: bottom ? 44 : undefined, px: bottom ? 8 : 0, gap: bottom ? 2 : 6 }, [
            ...(bottom ? [commands] : []),
            ui.frame({ key: "subquery-agents", direction: "row", align: "center",
              h: 28, maxW: compact ? 116 : 180, shrink: bottom, minW: 0,
              pl: bottom ? 11 : 6, pr: bottom ? 7 : 6, gap: 4, radius: 6,
              fill: bottom ? undefined : "surface-2", hover: "surface-hover", press: "surface-press",
              label: `Switch agent: ${name}`, help: `Switch agent (${name})`,
              focusable: true, disabled: locked, onPress: view.Handler(pickAgent) }, [
              ui.text(bottom ? name.charAt(0).toUpperCase() + name.slice(1) : name,
                { size: 13, weight: "medium", color: bottom ? "text-base" : "text-strong", truncate: true,
                 minW: 0, shrink: true }),
              chevron(),
            ]),
            ui.frame({ key: "subquery-models", direction: "row", h: 28, gap: bottom ? 4 : 6,
              pl: bottom ? 11 : 10, pr: bottom ? 7 : 10,
              align: "center", shrink: true, minW: 0, disabled: locked, radius: 6, label: modelTitle,
              hover: "surface-hover", press: "surface-press", focusable: true,
              onPress: view.Handler(pickModel) }, [
              ...(providerTitle ? [
                ui.text(providerTitle, { size: 13, color: "text-weak", shrink: true, minW: 0, truncate: true }),
                ui.text("/", { size: 13, color: "icon-weaker", mx: 1 }),
              ] : []),
              ui.text(modelLabel, { size: 13, color: "text-strong", shrink: true, minW: 0, truncate: true }),
              !!selected?.variant && !(bottom && compact) && ui.text(effortLabel(selected.variant), { color: "text-weak", size: 13 }),
              chevron(),
            ]),
            ...(separate ? [] : modelButtons),
            ...(bottom ? [ui.frame({ grow: 1, minW: 0 }), actions] : []),
        ])
        const controls = separate ? [toolbar, ui.row({ key: "model-actions", align: "center",
          gap: 4, px: bottom ? 8 : 0, pb: bottom ? 8 : 0 }, modelButtons)] : [toolbar]
        const files = draft.files.length ? [ui.frame({ key: "files", direction: "row", w: "full",
          px: bottom ? 10 : 0, gap: 4, scrollX: true, pb: 4 }, draft.files.map(file =>
          ui.frame({ key: file.uri, direction: "row", align: "center", maxW: 208, gap: 5, h: 26,
            px: 7, fill: "surface-2", hover: "surface-hover", radius: 6, role: "button", focusable: true,
            disabled: locked, label: `Remove ${file.name}`, help: `Remove ${file.path}`,
            onPress: view.Handler(() => {
              if (!active() || draft.pending) return
              disarm()
              draft.files = draft.files.filter(item => item !== file)
              changed.Fire()
            }) }, [
              ui.icon("file-document", { size: 14 }),
              ui.text(file.name, { size: 12, truncate: true, shrink: true, minW: 0 }),
              ui.icon("close", { size: 12 }),
            ])))] : []
        // Desktop's bare field is single-line. Mask only the native TextArea's
        // inset ring, keeping the editor, caret and multiline shortcuts intact.
        const input = ui.frame({ key: "input", direction: "row", align: "stretch",
          w: bottom ? `${100 / FIELD_SCALE}%` : "full", scale: bottom ? FIELD_SCALE : 1,
          origin: { x: 0, y: 0.5 }, pl: bottom ? INPUT_LEFT : 0, pr: bottom ? INPUT_RIGHT : 0,
          my: bottom ? LINE_INSET : 0, gap: 6, clip: bottom }, [
            ...(bottom ? [] : [ui.col({ justify: "center" }, [commands])]),
            ui.field({ key, editor: message, grow: 1, shrink: true, minW: 0, maxH: bottom ? FIELD_MAX_H : 128,
              // Desktop code_field.rs reads these even though the SDK omits them.
              // Scroll at the last full line so the viewport never clips the caret.
              ...(bottom ? { minRows: 1, maxRows: Math.floor((FIELD_MAX_H - 2 * FIELD_PAD) / 17.5) } : {}),
              keys: confirming ? ["Escape", "Mod+U", "Shift+Enter"] : ["Mod+U", "Shift+Enter"],
              multiline: true, readOnly: draft.pending,
              placeholder: !writable ? "Server offline or read-only" :
                bottom ? "Add follow-up, / for commands, @ for context…" : `Message ${name} or /command · Ctrl+Enter`,
              onSubmit: view.Handler(() => send("steer")) }),
            ...(bottom ? [
              ui.frame({ pin: { top: 0, bottom: 0, left: 0 }, w: INPUT_LEFT + 4, fill: "bg-base" }),
              ui.frame({ pin: { top: 0, bottom: 0, right: 0 }, w: INPUT_RIGHT + 4, fill: "bg-base" }),
              ui.frame({ pin: { top: 0, left: 0, right: 0 }, h: 4, fill: "bg-base" }),
              ui.frame({ pin: { bottom: 0, left: 0, right: 0 }, h: 4, fill: "bg-base" }),
            ] : [actions]),
        ])
        const bar = ui.frame({
          direction: "col", w: "full", maxW: childSlot ? undefined : 720,
          keys: confirming ? ["Escape"] : undefined, onKey: view.Handler(disarm),
          onFileDrop: view.Handler(event => {
            if (!event.paths?.length || !active() || draft.pending) return
            if (!localFiles()) { popup("Use Context to attach files on a remote server"); return }
            disarm()
            addFiles(event.paths)
          }),
          gap: bottom ? 0 : 6, px: bottom ? 0 : compact ? 6 : 12, pt: bottom ? INPUT_TOP : 8, pb: bottom ? 0 : 8,
          fill: "bg-base", radius: 10, shadow: "raised",
        }, bottom ? [...files, input, ...controls] : [...controls, ...files, input])
        if (!childSlot) return bar
        return ui.frame({
          direction: "col", w: "full", align: "center",
          pl: left, pr: right, pb: 8,
        }, [bar])
      })
  }
})
