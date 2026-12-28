const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const ts = require("typescript")
const source = fs.readFileSync(`${__dirname}/../gui/init.ts`, "utf8")
const code = ts.transpile(source, { target: ts.ScriptTarget.ES2021, module: ts.ModuleKind.CommonJS })

function setup(options = {}) {
  const ui = { frame: (style, rows) => Object.assign(rows.flat(), {style}), row: (_, items) => items,
    field: x => x, button: x => x, badge: x => x, select:x=>x,
    col:(style,items)=>({style,items}), virtualList:x=>x, text:text=>({text}), icon:icon=>({icon}) }
  const h = {
    session: { id: "ses_a", parentId: "ses_main", serverId: "remote", directory: "/project",
      providerId: "first", modelId: "org/example", variant: "high", busy: true },
    calls: [], ok: true, live: true, choice: null, slots: {}, right: 0, width: 1200,
  }
  const services = {
    Layout: { Narrow: () => h.width < 768, RegionOpen: () => h.right > 0, SideWidth: () => h.right },
    Store: { Value: (_,initial) => ({Get:()=>h.left ?? initial, Set:v=>h.left=v}) },
    Sessions: { Routed: () => h.session, RoutedChanged: {Connect: fn=>h.routeChanged=fn} },
    Popover: { Open: spec=>h.open=spec, Close: ()=>h.open=null },
    Server: { IsLive: () => h.live, CanWrite: () => true, RequestAsync: async (...args) => {
      if (args[1] === "/api/model") return {ok:true,json:{data:[
        {providerID:"first",id:"org/example",variants:[{id:"low"},{id:"high"}]},
        {providerID:"second",id:"org/next",variants:[{id:"max"}]},
      ]}}
      h.calls.push(args)
      return { ok: h.ok, status: h.ok ? 204 : 409, json: { data: [{name:"review"}] } }
    } },
    Menu: { OpenAsync: async spec => { h.menu = spec; return h.choice } },
    Models: { List: () => [{providerId:"second",modelId:"org/next"}, {providerId:"first",modelId:"org/example"}] },
    Toast: { Show() {}, Info() {}, Error(title) { h.error = title } },
  }
  const ctx = {
    options,
    GetService: k => services[k], AddSlot: s => h.slots[s.at] = s, AddCommand: c => h.toggle = c.run,
    AddSetting: s => h.setting = s, AddPopover: spec=>h.popup=spec,
    CreateSignal: () => ({Fire(){}, Version:()=>1}),
    CreateEditor() {
      let text = ""
      return { Text: () => text, SetText: v => text = v, Version: () => 1, Focus() {} }
    },
  }
  new Function("require","exports","task",code)(
    k => ({default:k.endsWith("ui") ? ui : {defineWindow: fn => fn(ctx)}}),
    {}, {spawn:fn => h.done = fn()})
  h.render = (slot = h.session.parentId ? "window.bottom" : "composer.before") =>
    h.slots[slot].render({Memo:(_,v,fn)=>fn(), Handler:fn=>fn},{width:h.width})
  h.button = label => h.render().find(x=>x.text===label)
  h.field = () => h.render().find(x=>x.multiline)
  h.picker = () => h.popup.render({Memo:(_,v,fn)=>fn(), Handler:fn=>fn})
  h.reasoning = () => h.render().find(x=>x.options)
  return h
}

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

test("command picker keeps arguments and queue sends exactly once", async () => {
  const h = setup()
  h.field().editor.SetText("one\ntwo")
  h.choice = "review"
  h.button("/").onPress()
  await h.done
  assert.equal(h.field().editor.Text(),"/review one\ntwo")
  h.button("Queue").onPress()
  h.field().onSubmit()
  await h.done
  assert.deepEqual(h.calls, [
    ["GET","/api/command",undefined,{server:"remote", directory:"/project"}],
    ["POST","/api/session/ses_a/command",{name:"review",text:"one\ntwo",delivery:"queue"},{server:"remote"}],
  ])
  assert.equal(h.field().editor.Text(),"")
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

test("model dropdown opens up, searches and applies without prompting", async () => {
  const h = setup()
  await h.done
  h.field().editor.SetText("unsent")
  h.button("first/org/example").onPress()
  assert.equal(h.open.side,"top")
  assert.equal(h.picker().style.fill,"bg-base")
  assert.equal(h.popup.width,316)
  const selected = h.picker()[1].renderRow(0)
  assert.equal(selected[0].style.align,"start")
  assert.equal(selected[0].items[0].text,"org/example")
  assert.equal(selected[1].icon,"check")
  h.picker()[0].editor.SetText("second")
  assert.equal(h.picker()[1].count,1)
  assert.equal(h.calls.length,0)
  h.picker()[1].renderRow(0).style.onPress()
  await h.done
  assert.deepEqual(h.calls,[["POST","/api/session/ses_a/model",
    {model:{providerID:"second",id:"org/next"}},{server:"remote"}]])
  assert.equal(h.field().editor.Text(),"unsent")
})

test("reasoning picker follows the active model, rejects stale choices and supports reset", async () => {
  const h = setup()
  await h.done
  const first = h.reasoning()
  assert.equal(first.value,"high")
  assert.deepEqual(first.options.map(x=>x.value),["default","low","high"])
  first.onChange({value:"max"})
  assert.equal(h.calls.length,0)
  first.onChange({value:"low"})
  await h.done
  assert.deepEqual(h.calls[0][2],{model:{providerID:"first",id:"org/example",variant:"low"}})
  h.session = {...h.session,providerId:"second",modelId:"org/next",variant:"max"}
  first.onChange({value:"low"})
  assert.equal(h.calls.length,1)
  assert.deepEqual(h.reasoning().options.map(x=>x.value),["default","max"])
  h.reasoning().onChange({value:"default"})
  await h.done
  assert.deepEqual(h.calls[1][2],{model:{providerID:"second",id:"org/next"}})
})

test("invalid models and stale dropdowns never write", () => {
  const h = setup()
  h.button("first/org/example").onPress()
  const stale = h.picker()[1].renderRow(1)
  h.session = {...h.session,id:"ses_other"}
  h.routeChanged()
  stale.style.onPress()
  for (const bad of ["provider/", "x/y#", "missing", "/empty", "no spaces/model"]) {
    h.field().editor.SetText(`/model ${bad}`)
    h.field().onSubmit()
  }
  assert.equal(h.calls.length,0)
})

test("model and compact shortcuts use dedicated endpoints", async () => {
  const h = setup()
  h.field().editor.SetText("/model new/org/model")
  assert.equal(h.button("Queue"),undefined)
  h.field().onSubmit()
  await h.done
  h.field().editor.SetText("/compact")
  h.button("Queue").onPress()
  await h.done
  assert.deepEqual(h.calls,[
    ["POST","/api/session/ses_a/model",{model:{providerID:"new",id:"org/model"}},{server:"remote"}],
    ["POST","/api/session/ses_a/compact",{delivery:"queue"},{server:"remote"}],
  ])
})
