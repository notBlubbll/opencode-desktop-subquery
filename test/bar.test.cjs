const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const ts = require("typescript")
const source = fs.readFileSync(`${__dirname}/../gui/init.ts`, "utf8")
const code = ts.transpile(source, { target: ts.ScriptTarget.ES2021, module: ts.ModuleKind.CommonJS })

// Most regression tests exercise the original stacked layout explicitly.
function setup(options = {}, editors = [], hotState, settings = new Map([["bottom-toolbar",false]])) {
  let editorIndex = 0
  const ui = { frame: (style, rows = []) => Object.assign(rows, {style}), row: (style, items) => Object.assign(items,{style}),
    field: x => x, button: x => x, iconButton: x => x, badge: x => x, select:x=>x,
    col:(style,items)=>({style,items}), virtualList:x=>x, text:(text,style)=>({text,...style}), icon:(icon,style)=>({icon,...style}) }
  const h = {
    now: 0, toasts: [], dismissed: [],
    session: { id: "ses_a", parentId: "ses_main", serverId: "remote", directory: "/project",
      providerId: "first", modelId: "org/example", variant: "high", agent: "general", busy: true },
    calls: [], ok: true, live: true, choice: null, slots: {}, right: 0, width: 1200,
  }
  const timers = new Map()
  let nextTimer = 0
  const schedule = (fn, ms) => {
    timers.set(++nextTimer, {fn, at:h.now+ms})
    return nextTimer
  }
  h.advance = ms => {
    h.now += ms
    for (const [id,timer] of timers) {
      if (timer.at > h.now) continue
      timers.delete(id)
      timer.fn()
    }
  }
  const services = {
    App: {Platform:options.platform},
    Process: {Spawn(spec) {
      const watcher = { spec, writes:[], Write:text=>{watcher.writes.push(text);return true}, Kill:()=>watcher.killed=true, Output:{Connect:fn=>watcher.output=fn},
        Exited:{Connect:fn=>watcher.exit=fn} }
      h.watcher = watcher
      return watcher
    }},
    System: { Now: () => h.now },
    Layout: { OpenPanel: (...args) => h.panel = args, Narrow: () => h.width < 768, RegionOpen: () => h.right > 0, SideWidth: () => h.right },
    Store: { Value: (key,initial) => ({Get:()=>settings.get(key) ?? initial, Set:v=>settings.set(key,v)}) },
    Sessions: { Routed: () => h.session, Open: () => [h.session], RoutedChanged: {Connect: fn=>h.routeChanged=fn},
      Changed: {Connect: fn=>h.sessionChanged=fn} },
    Popover: { Open: spec=>h.open=spec, Close: ()=>h.open=null },
    Servers: { Endpoint: key => ({sameMachine:key==="local"}) },
    Workspace: { PickFileAsync: async spec => { h.fileDialog = spec; return h.pick?.() } },
    Dialog: {
      PromptAsync: async spec => { h.prompt = spec; return h.answer },
      SelectAsync: async spec => { h.select = spec; return h.selected },
      ConfirmAsync: async spec => { h.confirm = spec; return h.approve?.() },
    },
    Server: { OnEvent: () => ({Connect:fn=>h.inboxEvent=fn}),
      Resource: () => ({status:h.inboxStatus ?? "ready",json:{data:h.inbox ?? []}}),
      Invalidate: path => h.invalidated = path, IsLive: () => h.live, CanWrite: () => true, EncodeUri:encodeURIComponent, RequestAsync: async (...args) => {
      if (args[1] === "/api/model") return {ok:true,json:{data:[
        {providerID:"first",id:"org/example",variants:[{id:"low"},{id:"high"}]},
        {providerID:"second",id:"org/next",variants:[{id:"max"}]},
      ]}}
      h.calls.push(args)
      if (args[1].endsWith("/prompt") && h.accepted) return {ok:true,json:{data:h.accepted}}
      if (args[1].includes("/message?type=assistant")) return {ok:true,json:{data:h.latest ? [h.latest] : []}}
      if (args[1].endsWith("/inbox")) return {ok:true,json:{data:h.inbox}}
      if (args[1].endsWith("/interrupt?resume=true")) return {ok:true,json:{interrupted:true}}
      if (args[1].startsWith("/api/fs/find?")) return {ok:h.ok,json:{data:h.results}}
      if (args[1] === "/api/agent") return {ok:true,json:{data:[
        {id:"build",name:"Build",mode:"primary"},
        {id:"title",mode:"subagent",hidden:true},
        {id:".opencode-findings/notes",mode:"primary"},
        {id:"research-worker",name:"Research worker",mode:"subagent"},
        {id:"general",name:"General",mode:"subagent"},
        {id:"Execution",mode:"subagent"},
      ]}}
      if (args[1].endsWith("/interrupt?resume=false") && h.interrupt) return h.interrupt()
      if (args[1].endsWith("/wait")) return h.waitIdle ? h.waitIdle() : {ok:true}
      if (args[1].endsWith("/model") && h.updateModel) return h.updateModel()
      if (args[1].endsWith("/side")) return {ok:h.ok,json:{data:{id:"ses_side"}}}
      if (args[1].endsWith("/background") && h.background) return h.background()
      return { ok: h.ok, status: h.ok ? 204 : 409, json: { data: [{name:"review"}] } }
    } },
    Menu: { OpenAsync: async spec => { h.menu = spec; return h.choices?.shift() ?? h.choice } },
    Models: { Get: () => ({}), List: () => [{providerId:"second",modelId:"org/next"}, {providerId:"first",modelId:"org/example"}] },
    Toast: { Show(spec) {
      h.toasts.push(spec)
      if (spec.variant === "error") h.error = spec.title
      return { Dismiss: () => h.dismissed.push(spec) }
    } },
  }
  const ctx = {
    options,
    GetService: k => services[k], AddSlot: s => h.slots[s.at] = s,
    AddCommand: c => h[c.id==="toggle-regular" ? "toggle" : c.id] = c.run,
    AddSetting: s => h.setting = s, AddPopover: spec=>h.popup=spec,
    BindHotState(save, load) { h.save = save; if (hotState) load(hotState) },
    CreateSignal: () => ({Fire(){}, Version:()=>1}),
    CreateEditor() {
      const i = editorIndex++
      editors[i] ??= ""
      let changed, key
      return { Text: () => editors[i], SetText(v) { editors[i] = v; changed?.(v) }, Version: () => 1, Focus() {}, Focused:()=>true,
        Changed: {Connect: fn=>changed=fn}, KeyPressed: {Connect: fn=>key=fn}, press: k=>key(k) }
    },
  }
  new Function("require","exports","task","setTimeout","clearTimeout",code)(
    k => ({default:k.endsWith("ui") ? ui : {defineWindow: fn => fn(ctx)}}),
    {}, {spawn:fn => h.done = fn()},schedule,id=>timers.delete(id))
  h.render = (slot = h.session.parentId ? "window.bottom" : "composer.before") =>
    h.slots[slot].render({Memo:(_,v,fn)=>fn(), Handler:fn=>fn},{width:h.width})
  h.bar = () => h.session.parentId ? h.render()[0] : h.render()
  h.toolbar = () => h.bar().find(x=>x.style.key==="toolbar")
  h.input = () => h.bar().find(x=>x.style.key==="input")
  h.files = () => h.bar().find(x=>x.style.key==="files") ?? []
  h.plus = async (...choices) => {
    h.choices = choices
    h.toolbar()[0].onPress()
    await h.done
  }
  h.button = label => {
    const row = h.input(), toolbar = h.toolbar()
    const actions = [...row,...toolbar].find(x=>x?.style?.key==="delivery")
    const modelActions = h.bar().find(x=>x.style.key==="model-actions") ?? []
    return [...actions,...(row[0].items ?? []),...toolbar,...modelActions].find(x=>x?.text===label)
  }
  h.openModels = () => h.toolbar().find(x=>x?.style?.key==="subquery-models").style.onPress()
  h.agent = () => h.toolbar().find(x=>x?.style?.key==="subquery-agents").style
  h.field = () => h.input().find(x=>x.multiline)
  h.picker = () => h.popup.render({Memo:(_,v,fn)=>fn(), Handler:fn=>fn})
  h.reasoning = () => h.picker()[3].map(x=>x.style)
  return h
}

function regular(...args) {
  const h = setup(...args)
  h.session.parentId = undefined
  h.toggle()
  return h
}

for (const bottom of [true,false]) test(`busy child stays on the tracked job for every send control (bottom=${bottom})`, async () => {
  const h = setup({},[],undefined,new Map([["bottom-toolbar",bottom]]))
  assert.equal(!!h.button("Force"),bottom)
  const controls = [
    () => h.field().editor.press("Shift+Enter"),
    () => h.field().onSubmit(),
    () => h.button(bottom ? "Queue" : "Steer").onPress(),
  ]
  if (bottom) controls.push(
    () => h.button("Force").onPress(),
    () => h.toolbar().at(-1).at(-1).style.onPress())
  for (const [i,press] of controls.entries()) {
    h.field().editor.SetText(`nudge ${i}`)
    press()
    await h.done
    assert.deepEqual(h.calls.splice(0),[
      ["POST","/api/session/ses_a/prompt",{text:`nudge ${i}`,delivery:"steer"},{server:"remote"}],
      ...(i===0 || (bottom && i===3) ? [["POST","/api/session/ses_a/background",undefined,{server:"remote",timeout:5}]] : []),
    ])
  }
})

test("Shift+Enter skips backgrounding on idle, compact and failed child sends", async () => {
  const h = setup()
  const {editor} = h.field()
  h.session.busy = false
  editor.SetText("idle")
  editor.press("Shift+Enter")
  await h.done
  h.session.busy = true
  editor.SetText("/compact")
  editor.press("Shift+Enter")
  await h.done
  h.ok = false
  editor.SetText("retry")
  editor.press("Shift+Enter")
  await h.done
  assert.equal(editor.Text(),"retry")
  assert.deepEqual(h.calls.map(x=>x[1].split("/").pop()),["prompt","compact","prompt"])
})

test("background failures never repeat a delivered steer or restore its draft", async () => {
  for (const background of [async()=>({ok:false,status:404}),async()=>{throw Error("offline")}]) {
    const h = setup()
    h.background = background
    const {editor} = h.field()
    editor.SetText("/review local")
    editor.press("Shift+Enter")
    await h.done
    assert.deepEqual(h.calls.map(x=>x[1].split("/").pop()),["command","background"])
    assert.equal(editor.Text(),"")
    assert.equal(h.toasts.at(-1).title,"Sent to general")
    assert.match(h.toasts.at(-1).description,/already queued/)
  }
})

for (const bottom of [true,false]) test(`regular Shift+Enter forces immediately when busy and sends normally when idle (bottom=${bottom})`, async () => {
  const h = regular({},[],undefined,new Map([["bottom-toolbar",bottom]]))
  const {editor,keys} = h.field()
  assert.ok(keys.includes("Shift+Enter"))
  editor.SetText("interrupt")
  editor.press("Shift+Enter")
  await h.done
  assert.deepEqual(h.calls.map(x=>x[1].split("/").pop()),["interrupt?resume=false","wait","prompt"])
  assert.deepEqual(h.calls.at(-1)[2],{text:"interrupt",delivery:"steer",resume:true})
  h.session.busy = false
  editor.SetText("idle")
  editor.press("Shift+Enter")
  await h.done
  assert.equal(h.calls.length,4)
  assert.deepEqual(h.calls.at(-1)[2],{text:"idle",delivery:"steer"})
})

test("Shift+Enter leaves the current run alone for model and side commands", async () => {
  const h = setup()
  const {editor} = h.field()
  editor.SetText("/model first/org/example#low")
  editor.press("Shift+Enter")
  assert.deepEqual(h.calls,[])
  editor.SetText("/btw status?")
  editor.press("Shift+Enter")
  await h.done
  assert.deepEqual(h.calls.map(x=>x[1]),["/api/experimental/session/ses_a/side"])
})

test("bottom toolbar follows Desktop spacing and preserves the draft and staged model", async () => {
  const settings = new Map([["bottom-toolbar",false]]), editors = []
  const h = setup({},editors,undefined,settings)
  assert.deepEqual(h.bar().map(x=>x.style.key),["toolbar","input"])
  h.field().editor.SetText("/model second/org/next#max")
  h.field().onSubmit()
  h.field().editor.SetText("first\nsecond")
  assert.equal(h.button("Force"),undefined)
  h["toggle-bottom-toolbar"]()
  const [input,toolbar] = h.bar()
  assert.equal(input[0].multiline,true)
  assert.equal(input[0].minRows,1)
  assert.match(input[0].placeholder,/@ for context/)
  assert.equal(input[0].maxRows,8)
  assert.equal(input.style.clip,true)
  assert.equal(input.slice(1).filter(x=>x.style.pin && x.style.fill==="bg-base").length,4)
  assert.deepEqual(toolbar.at(-1).map(x=>x.key ?? x.style.key),["force","queue","send"])
  assert.deepEqual([toolbar.style.h,toolbar.style.px,toolbar.style.gap],[44,8,2])
  assert.equal(toolbar[0].icon,"plus")
  assert.deepEqual([toolbar[0].variant,toolbar[0].mr],["ghost-muted",2])
  assert.equal(toolbar[0].label,"Add to prompt")
  assert.equal(toolbar[1].style.key,"subquery-agents")
  assert.deepEqual([toolbar[1].style.pl,toolbar[1].style.pr,toolbar[1][1].size],[11,7,16])
  assert.equal(toolbar[1][0].color,"text-base")
  assert.equal(toolbar[2].style.key,"subquery-models")
  assert.deepEqual(toolbar[2].slice(0,3).map(x=>[x.text,x.color]),[
    ["second","text-weak"],["/","icon-weaker"],["org/next","text-strong"],
  ])
  assert.equal(toolbar[2].style.label,"second / org/next")
  h.width = 410
  assert.equal(h.input().filter(x=>x.multiline).length,1)
  assert.equal(h.toolbar().at(-1).style.direction,"row")
  assert.deepEqual(h.calls,[])
  const reload = setup({},editors,h.save(),settings)
  assert.equal(reload.bar()[0].style.key,"input")
  assert.equal(reload.field().editor.Text(),"first\nsecond")
  assert.ok(reload.button("Cancel"))
  reload.toolbar()[0].onPress()
  await reload.done
  assert.equal(reload.menu.anchorKey,"subquery-commands")
  reload.button("Queue").onPress()
  await reload.done
  assert.deepEqual(reload.calls.filter(x=>x[0]==="POST").map(x=>x[2]),[
    {model:{providerID:"second",id:"org/next",variant:"max"}},
    {text:"first\nsecond",delivery:"steer"},
  ])
  reload["toggle-bottom-toolbar"]()
  assert.equal(reload.bar()[0].style.key,"toolbar")
})

test("bottom input matches Desktop's 45 pt single-line box above a 44 pt toolbar", () => {
  const h = setup({},[],undefined,new Map())
  for (const width of [410,710,1200]) {
    h.width = width
    const bar = h.bar()
    const [input,toolbar] = bar
    const {w,scale,origin,pl,pr,my} = input.style
    const field = input[0]
    // TextArea's own insets and line metrics, before the frame transform.
    const pad = 8, line = 17.5, oneLine = line + 2 * pad
    assert.deepEqual(origin,{x:0,y:0.5})
    assert.ok(Math.abs(parseFloat(w) * scale - 100) < 1e-6)
    assert.equal(13 * scale,14)
    assert.equal((pl + pad) * scale,16)
    assert.equal((pr + pad) * scale,12)
    assert.equal(bar.style.pt + my + oneLine/2,16 + 21/2)
    const height = bar.style.pt + 2 * my + oneLine
    assert.equal(height,45)
    assert.equal(height + toolbar.style.h,89)
    assert.equal(bar.style.pt + 2 * my + field.maxH,180)
    assert.ok(field.maxRows * line + 2 * pad <= field.maxH)
  }
})

test("default toolbar: Queue steers, arrow confirms Force, idle arrow sends normally", async () => {
  const h = regular({},[],undefined,new Map())
  const actions = () => h.toolbar().at(-1)
  const arrow = () => actions().at(-1).style ?? actions().at(-1)
  assert.equal(h.bar()[0].style.key,"input")
  assert.equal(actions().at(-1)[0].icon,"arrow-up")
  assert.deepEqual([arrow().center,arrow().w,arrow().h],[true,28,28])
  assert.equal(arrow().fill,"surface-inverse")
  assert.equal(arrow().opacity,0.4)
  assert.equal(actions().at(-1)[0].color,"bg-base")
  assert.equal(arrow().disabled,true)
  h.field().editor.SetText("follow up")
  assert.equal(arrow().opacity,1)
  assert.equal(arrow().fill,"surface-inverse")
  arrow().onPress()
  assert.equal(arrow().text,"Force?")
  assert.deepEqual(h.calls,[])
  h.button("Queue").onPress()
  await h.done
  assert.deepEqual(h.calls.map(x=>x[2]),[{text:"follow up",delivery:"steer"}])
  h.field().editor.SetText("interrupt")
  arrow().onPress()
  assert.equal(h.calls.length,1)
  arrow().onPress()
  await h.done
  assert.deepEqual(h.calls.slice(1).map(x=>x[1]),[
    "/api/session/ses_a/interrupt?resume=false","/api/experimental/session/ses_a/wait","/api/session/ses_a/prompt",
  ])
  assert.deepEqual(h.calls.at(-1)[2],{text:"interrupt",delivery:"steer",resume:true})
  h.field().editor.SetText("/model first/org/example#low")
  assert.equal(actions().length,1)
  arrow().onPress()
  assert.equal(h.calls.length,4)
  h.session.busy = false
  h.field().editor.SetText("idle")
  assert.equal(actions().length,1)
  assert.equal(arrow().label,"Send")
  arrow().onPress()
  await h.done
  assert.deepEqual(h.calls.slice(4).map(x=>x[1]),["/api/session/ses_a/model","/api/session/ses_a/prompt"])
  assert.deepEqual(h.calls.at(-1)[2],{text:"idle",delivery:"steer"})
})

function retryingChild() {
  const h = setup({},[],undefined,new Map())
  h.accepted = {id:"msg_a",type:"user",sessionID:"ses_a",delivery:"steer"}
  h.inbox = [h.accepted]
  h.latest = {id:"msg_retry",time:{created:10},retry:{attempt:2,error:"ECONNRESET"}}
  return h
}

test("Force during a retry confirms before resuming the original pending steer once", async () => {
  const h = retryingChild()
  h.approve = () => {
    assert.match(h.confirm.body,/Subagent cancelled/)
    assert.ok(!h.calls.some(x=>x[1].includes("interrupt")))
    return true
  }
  h.field().editor.SetText("continue")
  h.button("Force").onPress()
  await h.done
  assert.equal(h.field().editor.Text(),"")
  assert.deepEqual(h.calls.filter(x=>x[0]==="POST").map(x=>x[1]),[
    "/api/session/ses_a/prompt","/api/session/ses_a/background","/api/session/ses_a/interrupt?resume=true",
  ])
})

test("busy child Force requires actionable input or a pending selection", async () => {
  const h = setup({},[],undefined,new Map())
  h.field().editor.SetText("  ")
  assert.equal(h.button("Force").disabled,true)
  h.field().editor.press("Shift+Enter")
  assert.deepEqual(h.calls,[])
  h.field().editor.SetText("continue")
  assert.equal(h.button("Force").disabled,false)
  h.field().editor.SetText("")
  assert.equal(h.button("Force").disabled,true)
  h.session.serverId = "local"
  h.bar().style.onFileDrop({paths:["/project/example.txt"]})
  assert.equal(h.button("Force").disabled,false)
  h.files()[0].style.onPress()
  assert.equal(h.button("Force").disabled,true)
})

for (const model of ["first/org/example#low","second/org/next#max"]) test(`Force applies only ${model} with an empty draft`, async () => {
  const h = setup({},[],undefined,new Map())
  h.field().editor.SetText(`/model ${model}`)
  h.field().onSubmit()
  assert.equal(h.button("Force").disabled,false)
  h.button("Force").onPress()
  await h.done
  assert.deepEqual(h.calls.map(x=>x[1]),["/api/session/ses_a/model"])
  assert.equal(h.button("Force").disabled,true)
})

test("Force ignores unrelated inbox entries and disables after delivery", () => {
  const h = retryingChild()
  h.inboxStatus = "loading"
  assert.equal(h.button("Force").disabled,true)
  h.inboxStatus = "ready"
  assert.equal(h.button("Force").disabled,false)
  h.inbox = [{...h.accepted,delivery:"queue"},{...h.accepted,sessionID:"ses_b"},{...h.accepted,type:"synthetic"}]
  h.inboxEvent({data:{sessionID:"ses_a"}})
  assert.equal(h.invalidated,"/api/session/ses_a/inbox")
  assert.equal(h.button("Force").disabled,true)
})

test("empty Force can recover an existing pending steer without submitting another message", async () => {
  const h = retryingChild()
  h.approve = () => true
  assert.equal(h.button("Force").disabled,false)
  h.button("Force").onPress()
  await h.done
  assert.deepEqual(h.calls.map(x=>x[1].split("/").pop()),["inbox","inbox","interrupt?resume=true"])
})

test("Force leaves cancelled, stale or already delivered retry requests alone", async () => {
  for (const change of ["cancel","delivered","completed","changed tab","other message","not retrying"]) {
    const h = retryingChild()
    if (change==="other message") h.inbox = [{...h.accepted,id:"msg_other"}]
    if (change==="not retrying") delete h.latest.retry
    h.approve = () => {
      if (change==="delivered") h.inbox=[]
      if (change==="completed") h.latest.time.completed=50
      if (change==="changed tab") h.session.id="ses_b"
      return change!=="cancel"
    }
    h.field().editor.SetText("continue")
    h.field().editor.press("Shift+Enter")
    await h.done
    assert.deepEqual(h.calls.filter(x=>x[0]==="POST").map(x=>x[1].split("/").pop()),["prompt","background"])
    assert.equal(!!h.confirm, !["other message","not retrying"].includes(change))
  }
})

test("bottom toolbar Force sits left of Queue, restores regular confirmation and backgrounds child tools", async () => {
  const h = regular({},[],undefined,new Map())
  assert.equal(h.bar()[0].style.key,"input")
  assert.deepEqual(h.toolbar().at(-1).map(x=>x.key ?? x.style.key),["force","queue","send"])
  assert.equal(h.button("Force").size,"small")
  h.field().editor.SetText("change direction")
  h.button("Force").onPress()
  assert.equal(h.toolbar().at(-1).filter(x=>x.text==="Force?").length,1)
  assert.equal(h.button("Force?").variant,"danger")
  assert.deepEqual(h.calls,[])
  h.button("Queue").onPress()
  await h.done
  assert.deepEqual(h.calls.map(x=>x[2]),[{text:"change direction",delivery:"steer"}])
  h.field().editor.SetText("interrupt")
  h.button("Force").onPress()
  h.button("Force?").onPress()
  await h.done
  assert.deepEqual(h.calls.slice(1).map(x=>x[1]),[
    "/api/session/ses_a/interrupt?resume=false","/api/experimental/session/ses_a/wait","/api/session/ses_a/prompt",
  ])
  assert.deepEqual(h.calls.at(-1)[2],{text:"interrupt",delivery:"steer",resume:true})
  h.session.busy = false
  h.sessionChanged(h.session)
  assert.equal(h.button("Force"),undefined)
  assert.equal(h.button("Queue"),undefined)
  const child = setup({},[],undefined,new Map())
  assert.deepEqual(child.toolbar().at(-1).map(x=>x.key ?? x.style.key),["force","queue","send"])
  child.field().editor.SetText("nudge")
  child.button("Force").onPress()
  await child.done
  assert.deepEqual(child.calls,[
    ["POST","/api/session/ses_a/prompt",{text:"nudge",delivery:"steer"},{server:"remote"}],
    ["POST","/api/session/ses_a/background",undefined,{server:"remote",timeout:5}],
  ])
})

test("plus offers Desktop actions; commands keep arguments and accept file attachments", async () => {
  const h = setup({},[],undefined,new Map())
  h.session.serverId = "local"
  h.field().editor.SetText("my branch")
  await h.plus()
  assert.deepEqual(h.menu.items.map(x=>x.title ?? x.kind),[
    "Images and files","separator","Commands","Context","Shell command",
  ])
  assert.deepEqual(h.calls,[])
  h.pick = () => ["C:\\work\\a #1.png","C:\\work\\a #1.png","C:\\work\\notes.txt"]
  await h.plus("files")
  assert.equal(h.fileDialog.multiple,true)
  assert.equal(h.files().length,2)
  h.files()[1].style.onPress()
  await h.plus("commands","review")
  assert.equal(h.field().editor.Text(),"/review my branch")
  h.button("Queue").onPress()
  await h.done
  assert.deepEqual(h.calls.at(-1),["POST","/api/session/ses_a/command",{
    name:"review",text:"my branch",delivery:"steer",files:[{uri:"file:///C:/work/a%20%231.png",name:"a #1.png"}],
  },{server:"local"}])
  assert.equal(h.files().length,0)
})

test("file-only drafts survive failed sends and reload, stay isolated, and disarm Force on removal", async () => {
  const settings = new Map(), editors = []
  const h = regular({},editors,undefined,settings)
  h.session.serverId = "local"
  h.pick = () => ["/work/café.png"]
  assert.ok(h.field().keys.includes("Mod+U"))
  h.field().editor.press("Mod+U")
  await h.done
  h.bar().style.onFileDrop({paths:["/work/notes.txt"]})
  h.toolbar().at(-1).at(-1).style.onPress()
  assert.ok(h.button("Force?"))
  h.files()[1].style.onPress()
  assert.equal(h.button("Force?"),undefined)
  h.ok = false
  h.button("Queue").onPress()
  await h.done
  assert.equal(h.files().length,1)
  const reload = regular({},editors,h.save(),settings)
  assert.equal(reload.files().length,0)
  reload.session.serverId = "local"
  reload.field().editor.SetText("/compact")
  reload.field().onSubmit()
  assert.deepEqual(reload.calls,[])
  reload.field().editor.SetText("")
  reload.field().onSubmit()
  await reload.done
  assert.deepEqual(reload.calls[0][2],{text:"",delivery:"steer",files:[
    {name:"café.png",uri:"file:///work/caf%C3%A9.png"},
  ]})
  assert.equal(reload.files().length,0)
})

test("Context searches the session project and remote tabs never send local paths", async () => {
  const h = setup({},[],undefined,new Map())
  h.bar().style.onFileDrop({paths:["C:\\local\\photo.jpg"]})
  assert.equal(h.files().length,0)
  h.answer = "bar #1"
  h.selected = "test/bar #1.ts"
  h.results = [{type:"file",path:h.selected},{type:"directory",path:"test"}]
  await h.plus("files")
  assert.equal(h.fileDialog,undefined)
  assert.deepEqual(h.calls[0],["GET","/api/fs/find?type=file&limit=100&query=bar%20%231",undefined,
    {server:"remote",directory:"/project"}])
  assert.equal(h.select.options.length,1)
  await h.plus("context")
  assert.equal(h.files().length,1)
  h.field().editor.SetText("check this")
  h.toolbar().at(-1).at(-1).style.onPress()
  await h.done
  assert.deepEqual(h.calls.at(-1)[2],{text:"check this",delivery:"steer",
    files:[{uri:"file:///project/test/bar%20%231.ts",name:h.selected.slice(5)}]})
})

test("standalone @ searches context and ! asks for confirmation without running draft text", async () => {
  const h = setup({},[],undefined,new Map())
  h.answer = "test"
  h.selected = "test.ts"
  h.results = [{type:"file",path:h.selected}]
  h.field().editor.SetText("email@")
  assert.equal(h.prompt,undefined)
  h.field().editor.SetText("consider @")
  await h.done
  assert.equal(h.prompt.title,"Context")
  assert.equal(h.field().editor.Text(),"consider ")
  assert.equal(h.files().length,1)
  h.field().editor.SetText("!")
  await h.done
  assert.equal(h.prompt.title,"Shell command")
  assert.equal(h.calls.filter(x=>x[0]==="POST").length,0)
  assert.equal(h.files().length,1)
})

test("shell requires separate confirmation and leaves the draft and staged model alone", async () => {
  const h = setup({},[],undefined,new Map())
  h.field().editor.SetText("/model first/org/example#low")
  h.field().onSubmit()
  h.field().editor.SetText("pending")
  h.answer = "git status"
  h.approve = () => false
  await h.plus("shell")
  assert.match(h.confirm.body,/remote.*\/project\n\ngit status/)
  assert.deepEqual(h.calls,[])
  h.approve = () => true
  await h.plus("shell")
  assert.deepEqual(h.calls,[["POST","/api/session/ses_a/shell",{command:"git status"},{server:"remote"}]])
  assert.equal(h.field().editor.Text(),"pending")
  assert.ok(h.button("Cancel"))
  h.approve = () => { h.session = {...h.session,id:"other"}; return true }
  await h.plus("shell")
  assert.equal(h.calls.length,1)
})

test("cancelled and stale file pickers leave both drafts unchanged", async () => {
  const h = setup({},[],undefined,new Map())
  h.session.serverId = "local"
  await h.plus("files")
  assert.equal(h.files().length,0)
  h.pick = () => { h.session = {...h.session,id:"other"}; return ["C:\\work\\photo.jpg"] }
  await h.plus("files")
  assert.equal(h.files().length,0)
  h.session.id = "ses_a"
  assert.equal(h.files().length,0)
  assert.deepEqual(h.calls,[])
})

test("agent dropdown uses live project IDs and keeps the model and unsent message", async () => {
  const h = setup()
  h.width = 410
  h.field().editor.SetText("unsent")
  h.choice = "research-worker"
  h.agent().onPress()
  await h.done
  assert.equal(h.menu.anchorKey,"subquery-agents")
  assert.deepEqual(h.menu.items.map(x=>x.id),["general","research-worker","Execution","build"])
  assert.equal(h.menu.items[0].checked,true)
  assert.deepEqual(h.calls,[
    ["GET","/api/agent",undefined,{server:"remote",directory:"/project"}],
    ["POST","/api/session/ses_a/agent",{agent:"research-worker"},{server:"remote"}],
  ])
  h.session.agent = "research-worker"
  assert.equal(h.agent().label,"Switch agent: research-worker")
  assert.equal(h.field().editor.Text(),"unsent")
})

test("cancelled, hidden and stale agent choices cannot update a session", async () => {
  const h = setup()
  for (const choice of [null,"title","general","missing"]) {
    h.choice = choice
    h.agent().onPress()
    await h.done
  }
  h.choice = "Execution"
  h.agent().onPress()
  h.session = {...h.session,id:"ses_other"}
  await h.done
  assert.ok(h.calls.every(call=>call[0]==="GET"))
})

test("the button stack shares the editor's height before, during and after a run", async () => {
  const h = regular()
  const checkStack = () => {
    const row = h.bar()[1]
    assert.equal(row.style.direction,"row")
    assert.equal(row.style.align,"stretch")
    const [commands,field,stack] = row
    assert.equal(commands.style.justify,"center")
    assert.equal(field.multiline,true)
    assert.equal(stack.style.h,undefined)
    assert.ok(stack.every(button=>button.grow===1 && button.h===undefined))
    assert.equal(stack.style.direction,"col")
    assert.deepEqual(stack.map(x=>x.text),["Steer","Force"])
    assert.equal(stack[0].icon,"arrow-up")
  }
  checkStack()
  assert.equal(h.button("Force").disabled,true)
  h.button("Force").onPress()
  assert.equal(h.calls.length,0)
  h.field().editor.SetText("resume")
  const staleForce = h.button("Force")
  h.session.busy = false
  checkStack()
  assert.equal(h.button("Force").disabled,true)
  staleForce.onPress()
  h.button("Force").onPress()
  assert.equal(h.calls.length,0)
  assert.equal(h.button("Steer").disabled,false)
  h.button("Steer").onPress()
  await h.done
  assert.equal(h.calls[0][2].delivery,"steer")
  h.session.busy = true
  checkStack()
})

test("Force expires after three seconds even when the timer callback is late", () => {
  const h = regular()
  h.field().editor.SetText("change direction")
  h.button("Force").onPress()
  assert.equal(h.button("Force?").variant,"danger")
  h.advance(2999)
  assert.ok(h.button("Force?"))
  h.advance(1)
  assert.ok(h.button("Force"))
  h.button("Force").onPress()
  h.now += 3000
  h.button("Force?").onPress()
  assert.deepEqual(h.calls,[])
  h.advance(3000)
  assert.ok(h.button("Force"))
  assert.equal(h.field().editor.Text(),"change direction")
})

test("Escape, edits, tab changes and the end of a run disarm Force", () => {
  const h = regular()
  h.field().editor.SetText("draft")
  for (const cancel of [
    () => h.bar().style.onKey({keyName:"Escape"}),
    () => h.field().editor.press("Escape"),
    () => h.field().editor.SetText("edited draft"),
    () => h.routeChanged(),
    () => h.sessionChanged({...h.session,busy:false}),
    () => h.openModels(),
  ]) {
    h.button("Force").onPress()
    assert.ok(h.button("Force?"))
    cancel()
    assert.ok(h.button("Force"))
    assert.deepEqual(h.calls,[])
  }
})

test("Force awaits confirmation and stop, ignores extra clicks and steers the original session", async () => {
  const h = regular()
  let finish
  h.interrupt = () => new Promise(resolve=>finish=resolve)
  h.field().editor.SetText("change direction")
  h.button("Force").onPress()
  assert.deepEqual(h.calls,[])
  h.advance(2999)
  const confirm = h.button("Force?")
  confirm.onPress()
  confirm.onPress()
  assert.deepEqual(h.calls,[["POST","/api/session/ses_a/interrupt?resume=false",undefined,{server:"remote"}]])
  const original = h.session
  h.session = {...original,id:"ses_other",serverId:"local"}
  h.field().editor.SetText("different draft")
  finish({ok:true})
  await h.done
  assert.deepEqual(h.calls.slice(1),[
    ["POST","/api/experimental/session/ses_a/wait",undefined,{server:"remote",timeout:30}],
    ["POST","/api/session/ses_a/prompt",{text:"change direction",delivery:"steer",resume:true},{server:"remote"}],
  ])
  assert.equal(h.field().editor.Text(),"different draft")
  h.session = original
  assert.equal(h.field().editor.Text(),"")
})

test("Force stops on interrupt failure and keeps the message on send failure", async () => {
  const h = regular()
  h.field().editor.SetText("/review local")
  h.ok = false
  h.button("Force").onPress()
  h.button("Force?").onPress()
  await h.done
  assert.equal(h.calls.length,1)
  assert.equal(h.field().editor.Text(),"/review local")
  h.interrupt = async () => ({ok:true})
  h.button("Force").onPress()
  h.button("Force?").onPress()
  await h.done
  assert.deepEqual(h.calls[3],["POST","/api/session/ses_a/command",
    {name:"review",text:"local",delivery:"steer"},{server:"remote"}])
  assert.equal(h.field().editor.Text(),"/review local")
})

test("legacy editor slots start empty; legitimate model-like text is never stripped", () => {
  const oldModel = "opencode-go/deepseek-v4.1-flash"
  const editors = ["prior search", oldModel, "another tab's message"]
  const h = setup({},editors)
  assert.equal(h.field().editor.Text(),"")
  assert.equal(h.button("Steer").disabled,true)
  h.field().onSubmit()
  assert.deepEqual(h.calls,[])
  h.field().editor.SetText(oldModel)
  h.session = {...h.session,id:"ses_b"}
  assert.equal(h.field().editor.Text(),"")
  h.session = {...h.session,id:"ses_a"}
  assert.equal(h.field().editor.Text(),oldModel)
})

test("hot reload restores native fields by owner even if the tab order changes", () => {
  const editors = []
  const h = setup({},editors)
  h.field().editor.SetText("first")
  h.session = {...h.session,id:"ses_b"}
  h.field().editor.SetText("second")
  const state = h.save()
  assert.deepEqual(state.messageOwnersV1,["remote:ses_a","remote:ses_b"])
  const reloaded = setup({},editors,state)
  reloaded.session = {...h.session}
  assert.equal(reloaded.field().editor.Text(),"second")
  reloaded.session = {...h.session,serverId:"local"}
  assert.equal(reloaded.field().editor.Text(),"")
  reloaded.session = {...h.session,id:"ses_a"}
  assert.equal(reloaded.field().editor.Text(),"first")
})

test("one bar per tab; reserve side panels and reclaim insets on narrow windows", () => {
  const h = setup()
  h.width = 1608
  h.right = 496
  assert.equal(h.render("composer.before"),null)
  assert.equal(h.render().style.pl,248)
  assert.equal(h.render().style.pr,512)
  h.right = 0
  assert.equal(h.render().style.pr,8)
  h.width = 600
  assert.equal(h.render().style.pl,0)
  h.session.parentId = undefined
  h.toggle()
  assert.equal(h.render("window.bottom"),null)
  assert.equal(h.render("composer.before").style.maxW,720)
})

test("Windows follows both session edges through zoom, sidebar resize and panel changes", () => {
  const h = setup({platform:"windows"})
  h.width = 1528.39599609375
  assert.equal(h.watcher.spec.env.SUBQUERY_SESSION,"ses_a")
  for (const [width,left,right] of [[1608,194,9],[1608,389,9],[1608,354,624],[1608,8,8]]) {
    h.watcher.output("stdout",`${width} ${left} ${right}\r\n`)
    const bar = h.render().style
    assert.ok(Math.abs(bar.pl*width/h.width-left)<0.001)
    assert.ok(Math.abs(bar.pr*width/h.width-right)<0.001)
  }
  h.watcher.output("stdout","0 0 0")
  assert.equal(h.render().style.pl,h.width*8/1608)
  h.watcher.exit()
  assert.equal(h.render().style.pl,h.width*8/1608)
})

test("Windows reopens at the measured insets before the helper responds, even after restart", () => {
  const settings = new Map()
  const options = {platform:"windows", sidebarWidth:329}
  const h = setup(options,[],undefined,settings)
  const edges = h => {
    const {pl,pr} = h.render().style
    return [pl,pr]
  }
  h.right = 300
  assert.deepEqual(edges(h),[337,316])
  h.watcher.output("stdout","1500 250 396")
  const measured = [200,316.8]
  assert.deepEqual(edges(h),measured)
  h.session.parentId = undefined
  h.routeChanged()
  h.session.parentId = "ses_main"
  h.routeChanged()
  assert.deepEqual(edges(h),measured)
  const reopened = setup(options,[],undefined,settings)
  reopened.right = 300
  assert.deepEqual(edges(reopened),measured)
  reopened.right = 0
  assert.deepEqual(edges(reopened),[200,8])
  reopened.width = 1000
  assert.deepEqual(edges(reopened),[200,8])
  reopened.width = 600
  assert.deepEqual(edges(reopened),[0,0])
  reopened.width = 1000
  reopened.watcher.output("stdout","1000 185 8")
  assert.deepEqual(edges(reopened),[185,8])
  assert.deepEqual(edges(setup(options,[],undefined,settings)),[185,8])
})

test("Windows only signals the helper when window or side dimensions change", () => {
  const h = setup({platform:"windows"})
  assert.equal(h.watcher.spec.keepStdin,true)
  h.render()
  h.watcher.output("stdout","1200 230 8")
  h.field().editor.SetText("typing")
  h.session.busy = false
  h.render()
  assert.deepEqual(h.watcher.writes,[])
  h.right = 300
  h.render()
  h.render()
  h.width = 1240
  h.render()
  assert.deepEqual(h.watcher.writes,["layout\n","layout\n"])
})

test("first child render inherits the live main sidebar and uses the child's own right pane", () => {
  const h = setup({platform:"windows", sidebarWidth:329})
  h.session.parentId = undefined
  h.routeChanged()
  h.watcher.output("stdout","1500 250 12 1")
  h.session = {...h.session,id:"ses_new",parentId:"ses_a"}
  h.right = 300
  h.routeChanged()
  assert.equal(h.render().style.pl,200)
  assert.equal(h.render().style.pr,316)
  h.watcher.output("stdout","1500 300 12 1")
  assert.equal(h.render().style.pl,200)
  h.watcher.output("stdout","1500 250 396 2")
  assert.equal(h.render().style.pr,316.8)
})

test("Windows reuses its window watcher, drops stale events and releases it on leaving sessions", () => {
  const h = setup({platform:"windows"})
  const first = h.watcher
  h.session.id = "ses_b"
  h.routeChanged()
  assert.deepEqual(first.writes,["route 1\n"])
  const second = h.watcher
  assert.equal(first,second)
  second.output("stdout","1200 190 12 1")
  first.output("stdout","1200 100 8")
  assert.equal(h.render().style.pl,190)
  h.session = undefined
  h.routeChanged()
  assert.equal(second.killed,true)
  assert.equal(h.watcher,second)
})

test("native window-main, side-column and timeline-area rectangles align to subpixel precision", () => {
  const h = setup({sidebarWidth:341.30694580078125})
  h.width = 1528.39599609375
  h.right = 502.49530029296875
  const {pl,pr} = h.render().style
  assert.equal(pl,349.30694580078125)
  assert.equal(h.width - pl - pr,660.59375)
  h.right -= 75
  assert.equal(h.width - h.render().style.pl - h.render().style.pr,735.59375)
})

test("regular tabs opt in, drafts are isolated, stale handlers cannot send", () => {
  const h = setup()
  const field = h.field()
  field.editor.SetText("draft")
  h.session = {...h.session, id:"ses_b", parentId:undefined}
  assert.equal(h.render(),null)
  h.toggle()
  assert.equal(h.field().editor.Text(),"")
  field.onSubmit()
  assert.equal(h.calls.length,0)
  h.live = false
  assert.ok(h.button("Steer").disabled)
})

test("command picker keeps arguments and the up arrow sends exactly once", async () => {
  const h = setup()
  h.field().editor.SetText("one\ntwo")
  h.choice = "review"
  h.button("/").onPress()
  await h.done
  assert.equal(h.field().editor.Text(),"/review one\ntwo")
  h.button("Steer").onPress()
  h.field().onSubmit()
  await h.done
  assert.deepEqual(h.calls, [
    ["GET","/api/command",undefined,{server:"remote", directory:"/project"}],
    ["POST","/api/session/ses_a/command",{name:"review",text:"one\ntwo",delivery:"steer"},{server:"remote"}],
  ])
  assert.equal(h.field().editor.Text(),"")
})

for (const alias of ["ask","btw"]) test(`/${alias} opens a native side thread while busy`, async () => {
  const h = setup({},[],undefined,new Map())
  h.field().editor.SetText("What is running?\nInclude status.")
  await h.plus("commands",alias)
  assert.ok(h.menu.items.some(item=>item.title==="/"+alias))
  assert.equal(h.field().editor.Text(),`/${alias} What is running?\nInclude status.`)
  h.toolbar().at(-1).at(-1).style.onPress()
  await h.done
  assert.deepEqual(h.calls.slice(1),[
    ["POST","/api/experimental/session/ses_a/side",{question:"What is running?\nInclude status."},{server:"remote"}],
  ])
  assert.equal(h.invalidated,"/api/experimental/session/ses_a/side")
  assert.deepEqual(h.panel,["btw:main",{sessionId:"ses_a",instance:"ses_side",pane:"side"}])
  assert.equal(h.field().editor.Text(),"")
})

test("bare /ask opens history and //ask stays literal", async () => {
  const h = setup({},[],undefined,new Map())
  h.field().editor.SetText("/ask")
  h.toolbar().at(-1).at(-1).style.onPress()
  await h.done
  assert.deepEqual(h.calls,[])
  assert.deepEqual(h.panel,["btw:main",{sessionId:"ses_a",instance:"threads",pane:"side"}])
  assert.equal(h.field().editor.Text(),"")
  h.session.busy = false
  h.field().editor.SetText("//ask literal")
  h.field().onSubmit()
  await h.done
  assert.equal(h.calls[0][2].text,"/ask literal")
})

test("side questions reject attachments and preserve the draft on errors", async () => {
  const h = setup()
  h.session.serverId = "local"
  h.field().editor.SetText("/model first/org/example#low")
  h.field().onSubmit()
  h.bar().style.onFileDrop({paths:["/project/example.txt"]})
  h.field().editor.SetText("/ask /review does what?")
  assert.equal(h.button("Force"),undefined)
  h.field().onSubmit()
  assert.deepEqual(h.calls,[])
  assert.match(h.toasts.at(-1).title,/attachments/)
  const failed = setup()
  failed.ok = false
  failed.field().editor.SetText("/btw /review does what?")
  failed.field().onSubmit()
  await failed.done
  assert.equal(failed.calls[0][2].question,"/review does what?")
  assert.equal(failed.panel,undefined)
  assert.equal(failed.field().editor.Text(),"/btw /review does what?")
})

test("Subquery popups automatically close, including delivery errors", async () => {
  const h = setup()
  h.field().editor.SetText("/compact invalid")
  h.field().onSubmit()
  h.field().editor.SetText("try again")
  h.ok = false
  h.field().onSubmit()
  await h.done
  assert.match(h.toasts[1].description,/draft was kept/)
  h.ok = true
  h.field().onSubmit()
  await h.done
  assert.deepEqual(h.toasts.map(t=>[t.variant,t.persistent,t.duration]),[
    ["default",false,3],["error",false,5],["success",false,10],
  ])
  assert.equal(h.toasts[2].title,"Sent to general")
  h.advance(9999)
  assert.deepEqual(h.dismissed,h.toasts.slice(0,2))
  h.advance(1)
  assert.deepEqual(h.dismissed,h.toasts)
})

test("literal slash and failed delivery preserve the original draft", async () => {
  const h = setup()
  h.ok = false
  h.field().editor.SetText("//review")
  h.field().onSubmit()
  await h.done
  assert.equal(h.calls[0][1],"/api/session/ses_a/prompt")
  assert.deepEqual(h.calls[0][2],{text:"/review",delivery:"steer"})
  assert.ok(h.error)
  assert.equal(h.field().editor.Text(),"//review")
})

test("Change model applies a reasoning-only change on a busy tab with an empty draft", async () => {
  const h = setup({},[],undefined,new Map())
  await h.done
  assert.equal(h.button("Change model"),undefined)
  h.openModels()
  h.reasoning()[0].onPress()
  assert.deepEqual(h.calls,[])
  assert.deepEqual(h.toolbar().slice(3,5).map(x=>x.text),["Cancel","Change model"])
  assert.equal(h.button("Queue").disabled,true)
  const change = h.button("Change model")
  assert.equal(change.disabled,false)
  change.onPress()
  await h.done
  change.onPress()
  assert.deepEqual(h.calls,[
    ["POST","/api/session/ses_a/model",{model:{providerID:"first",id:"org/example",variant:"low"}},{server:"remote"}],
  ])
  assert.equal(h.button("Change model"),undefined)
  assert.equal(h.button("Cancel"),undefined)
})

test("Change model keeps the draft and files, blocks double clicks and allows retry", async () => {
  const h = setup()
  await h.done
  h.session.serverId = "local"
  h.session.busy = false
  h.field().editor.SetText("do not send")
  h.bar().style.onFileDrop({paths:["C:\\work\\notes.txt"]})
  h.openModels()
  h.picker()[1].renderRow(3).style.onPress()
  let finish
  h.updateModel = () => new Promise(resolve=>finish=resolve)
  const change = h.button("Change model")
  change.onPress()
  change.onPress()
  assert.equal(h.button("Change model").disabled,true)
  assert.equal(h.button("Cancel").disabled,true)
  assert.equal(h.calls.length,1)
  finish({ok:false,status:409})
  await h.done
  assert.equal(h.button("Change model").disabled,false)
  assert.ok(h.button("Cancel"))
  assert.ok(h.error)
  h.updateModel = async () => ({ok:true})
  h.button("Change model").onPress()
  await h.done
  assert.equal(h.field().editor.Text(),"do not send")
  assert.equal(h.files().length,1)
  assert.equal(h.button("Change model"),undefined)
  assert.equal(h.button("Cancel"),undefined)
  assert.deepEqual(h.calls,Array(2).fill([
    "POST","/api/session/ses_a/model",{model:{providerID:"second",id:"org/next"}},{server:"local"},
  ]))
  h.field().onSubmit()
  await h.done
  assert.deepEqual(h.calls.slice(2).map(x=>x[1]),["/api/session/ses_a/prompt"])
})

test("Cancel, reselecting the original effort and external updates remove both model actions", async () => {
  const h = setup({},[],undefined,new Map())
  await h.done
  h.width = 390
  for (const reset of [
    () => h.button("Cancel").onPress(),
    () => { h.openModels(); h.reasoning()[1].onPress() },
    () => { h.session.variant = "low"; h.sessionChanged(h.session) },
  ]) {
    h.openModels()
    h.reasoning()[0].onPress()
    const change = h.button("Change model")
    assert.deepEqual(h.bar().at(-1).map(x=>x.text),["Cancel","Change model"])
    h.session = {...h.session,id:"other"}
    change.onPress()
    assert.equal(h.button("Change model"),undefined)
    h.session.id = "ses_a"
    reset()
    change.onPress()
    assert.equal(h.button("Change model"),undefined)
    assert.equal(h.button("Cancel"),undefined)
    assert.deepEqual(h.calls,[])
  }
})

test("model dropdown searches and stages a selection until Steer", async () => {
  const h = setup()
  await h.done
  h.field().editor.SetText("unsent")
  h.openModels()
  assert.equal(h.open.side,"top")
  assert.equal(h.picker().style.fill,"surface-1")
  assert.equal(h.popup.width,480)
  assert.equal(h.picker().style.minW,480)
  assert.equal(h.picker()[0].style.fill,"surface-2")
  assert.equal(h.picker()[1].w,466)
  assert.equal(h.picker()[1].renderRow(0)[0].text,"Recent")
  const selected = h.picker()[1].renderRow(1)
  assert.equal(selected.style.justify,"start")
  assert.equal(selected[1].text,"org/example")
  assert.equal(selected[0].icon,"check")
  assert.equal(selected[2].text,"High")
  h.picker()[0][0].editor.SetText("second")
  assert.equal(h.picker()[1].count,2)
  assert.equal(h.picker()[1].renderRow(0)[0].text,"second")
  assert.equal(h.calls.length,0)
  h.picker()[1].renderRow(1).style.onPress()
  assert.deepEqual(h.calls,[])
  assert.equal(h.field().editor.Text(),"unsent")
  assert.ok(h.button("Cancel"))
  h.openModels()
  assert.deepEqual(h.reasoning().map(x=>x.label),["Max"])
  h.reasoning()[0].onPress()
  assert.deepEqual(h.calls,[])
  h.button("Steer").onPress()
  await h.done
  assert.deepEqual(h.calls,[
    ["POST","/api/session/ses_a/model",{model:{providerID:"second",id:"org/next",variant:"max"}},{server:"remote"}],
    ["POST","/api/session/ses_a/prompt",{text:"unsent",delivery:"steer"},{server:"remote"}],
  ])
  assert.equal(h.button("Cancel"),undefined)
})

test("reasoning picker follows the active model, rejects stale choices and supports reset", async () => {
  const h = setup()
  await h.done
  h.openModels()
  const first = h.reasoning()
  assert.equal(first[1].fill,"surface-2")
  assert.deepEqual(first.map(x=>x.label),["Low","High"])
  assert.equal(h.calls.length,0)
  first[0].onPress()
  assert.deepEqual(h.calls,[])
  h.openModels()
  assert.equal(h.reasoning()[0].fill,"surface-2")
  h.reasoning()[0].onPress()
  assert.deepEqual(h.calls,[])
  h.field().editor.SetText("send at default effort")
  h.button("Steer").onPress()
  await h.done
  assert.deepEqual(h.calls[0][2],{model:{providerID:"first",id:"org/example"}})
  assert.equal(h.calls[1][2].delivery,"steer")
  h.openModels()
  const stale = h.reasoning()[0]
  h.session = {...h.session,providerId:"second",modelId:"org/next",variant:"max"}
  stale.onPress()
  assert.equal(h.button("Cancel"),undefined)
  h.openModels()
  assert.deepEqual(h.reasoning().map(x=>x.label),["Max"])
  assert.equal(h.calls.length,2)
})

test("invalid models and stale dropdowns never write", () => {
  const h = setup()
  h.openModels()
  const stale = h.picker()[1].renderRow(3)
  h.session = {...h.session,id:"ses_other"}
  h.routeChanged()
  stale.style.onPress()
  for (const bad of ["provider/", "x/y#", "missing", "/empty", "no spaces/model"]) {
    h.field().editor.SetText(`/model ${bad}`)
    h.field().onSubmit()
  }
  assert.equal(h.calls.length,0)
})

test("short and empty results retain a real width, constrained on narrow windows", async () => {
  const h = setup()
  await h.done
  h.width = 390
  h.openModels()
  h.picker()[0][0].editor.SetText("no match")
  assert.equal(h.picker().style.w,374)
  assert.equal(h.picker()[0].style.w,360)
  assert.equal(h.picker()[1].text,"No matching models")
})

test("/model stages locally, /compact skips it and Ctrl+Enter consumes it on a command", async () => {
  const h = regular()
  h.field().editor.SetText("/model new/org/model")
  assert.equal(h.button("Queue"),undefined)
  assert.equal(h.button("Force").disabled,true)
  h.field().onSubmit()
  assert.equal(h.field().editor.Text(),"")
  h.button("Force").onPress()
  assert.deepEqual(h.calls,[])
  h.field().editor.SetText("/compact")
  h.button("Steer").onPress()
  await h.done
  assert.ok(h.button("Cancel"))
  h.field().editor.SetText("/review local")
  h.field().onSubmit()
  await h.done
  assert.deepEqual(h.calls,[
    ["POST","/api/session/ses_a/compact",{delivery:"steer"},{server:"remote"}],
    ["POST","/api/session/ses_a/model",{model:{providerID:"new",id:"org/model"}},{server:"remote"}],
    ["POST","/api/session/ses_a/command",{name:"review",text:"local",delivery:"steer"},{server:"remote"}],
  ])
})

test("pending choices stay with the draft across hot reloads and can be cleared", async () => {
  const editors = []
  const h = setup({},editors)
  h.field().editor.SetText("/model second/org/next#max")
  h.field().onSubmit()
  h.field().editor.SetText("draft")
  h.session = {...h.session,id:"ses_b"}
  assert.equal(h.button("Cancel"),undefined)
  assert.deepEqual(h.calls,[])
  const reloaded = setup({},editors,h.save())
  reloaded.session.serverId = "local"
  assert.equal(reloaded.button("Cancel"),undefined)
  reloaded.session.serverId = "remote"
  reloaded.button("Cancel").onPress()
  assert.equal(reloaded.field().editor.Text(),"draft")
  reloaded.button("Steer").onPress()
  await reloaded.done
  assert.deepEqual(reloaded.calls.map(c=>c[1]),["/api/session/ses_a/prompt"])
})

test("Force keeps the model and message pending if the old run does not settle", async () => {
  const h = regular()
  h.field().editor.SetText("/model second/org/next#max")
  h.field().onSubmit()
  h.field().editor.SetText("hold this")
  let settle
  const waiting = new Promise(resolve => {
    h.waitIdle = () => new Promise(done => { settle = done; resolve() })
  })
  h.button("Force").onPress()
  h.button("Force?").onPress()
  await waiting
  assert.equal(h.field().readOnly,true)
  assert.deepEqual(h.calls.map(x=>x[1]),["/api/session/ses_a/interrupt?resume=false","/api/experimental/session/ses_a/wait"])
  settle({ok:false,status:503})
  await h.done
  assert.equal(h.calls.length,2)
  assert.match(h.error,/Could not confirm/)
  assert.equal(h.field().editor.Text(),"hold this")
  assert.ok(h.button("Cancel"))
  assert.equal(h.field().readOnly,false)
})

test("Force interrupts before changing the model and waits for success on the original tab", async () => {
  const h = regular()
  let finish
  const updating = new Promise(resolve => {
    h.updateModel = () => new Promise(done=>{ finish=done; resolve() })
  })
  h.field().editor.SetText("/model second/org/next#max")
  h.field().onSubmit()
  h.field().editor.SetText("continue")
  h.ok = false
  h.button("Force").onPress()
  assert.deepEqual(h.calls,[])
  h.button("Force?").onPress()
  await h.done
  assert.equal(h.calls.length,1)
  assert.ok(h.button("Cancel"))
  h.ok = true
  h.button("Force").onPress()
  h.button("Force?").onPress()
  await updating
  assert.equal(h.calls.length,4)
  h.session = {...h.session,id:"ses_b",serverId:"local"}
  finish({ok:true})
  await h.done
  assert.deepEqual(h.calls.slice(1),[
    ["POST","/api/session/ses_a/interrupt?resume=false",undefined,{server:"remote"}],
    ["POST","/api/experimental/session/ses_a/wait",undefined,{server:"remote",timeout:30}],
    ["POST","/api/session/ses_a/model",{model:{providerID:"second",id:"org/next",variant:"max"}},{server:"remote"}],
    ["POST","/api/session/ses_a/prompt",{text:"continue",delivery:"steer",resume:true},{server:"remote"}],
  ])
})

test("failed updates block delivery; retry skips an already applied model", async () => {
  const h = setup()
  h.field().editor.SetText("/model first/org/example#low")
  h.field().onSubmit()
  h.field().editor.SetText("retry")
  h.ok = false
  h.button("Steer").onPress()
  await h.done
  assert.deepEqual(h.calls.map(c=>c[1]),["/api/session/ses_a/model"])
  assert.equal(h.field().editor.Text(),"retry")
  assert.ok(h.button("Cancel"))
  h.updateModel = async () => ({ok:true})
  h.button("Steer").onPress()
  await h.done
  assert.equal(h.field().editor.Text(),"retry")
  assert.ok(h.button("Cancel"))
  h.session.variant = "low"
  h.ok = true
  h.button("Steer").onPress()
  await h.done
  assert.equal(h.button("Cancel"),undefined)
  assert.deepEqual(h.calls.map(c=>c[1].split("/").pop()),["model","model","prompt","prompt"])
})
