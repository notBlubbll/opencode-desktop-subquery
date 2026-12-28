const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const ts = require("typescript")
const source = fs.readFileSync(`${__dirname}/../gui/init.ts`, "utf8")
const code = ts.transpile(source, { target: ts.ScriptTarget.ES2021, module: ts.ModuleKind.CommonJS })

function setup() {
  const ui = { frame: (style, rows) => Object.assign(rows.flat(), {style}), row: (_, items) => items,
    field: x => x, button: x => x, badge: x => x }
  const h = {
    session: { id: "ses_a", parentId: "ses_main", serverId: "remote", directory: "/project",
      providerId: "first", modelId: "org/example", variant: "high", busy: true },
    calls: [], ok: true, live: true, choice: null, slots: {}, left: 366, right: 0, width: 1200,
  }
  const services = {
    Layout: { Narrow: () => h.width < 768, RegionOpen: () => h.right > 0, SideWidth: () => h.right },
    Store: { Value: () => ({Get:()=>h.left, Set:v=>h.left=v}) },
    Sessions: { Routed: () => h.session },
    Server: { IsLive: () => h.live, CanWrite: () => true, RequestAsync: async (...args) => {
      h.calls.push(args)
      return { ok: h.ok, status: h.ok ? 204 : 409, json: { data: [{name:"review"}] } }
    } },
    Menu: { OpenAsync: async spec => { h.menu = spec; return h.choice } },
    Models: { List: () => [{providerId:"second",modelId:"org/next"}] },
    Toast: { Show() {}, Info() {}, Error(title) { h.error = title } },
  }
  const ctx = {
    GetService: k => services[k], AddSlot: s => h.slots[s.at] = s, AddCommand: c => h.toggle = c.run,
    AddSetting: s => h.setting = s,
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
  h.model = () => h.render().find(x=>x.editor && !x.multiline).editor
  return h
}

test("one bar per tab; reserve side panels and reclaim insets on narrow windows", () => {
  const h = setup()
  h.width = 1608
  h.right = 496
  assert.equal(h.render("composer.before"),null)
  assert.equal(h.render().style.pl,378)
  assert.equal(h.render().style.pr,516)
  h.right = 0
  assert.equal(h.render().style.pr,12)
  h.width = 600
  assert.equal(h.render().style.pl,12)
  h.session.parentId = undefined
  h.toggle()
  assert.equal(h.render("window.bottom"),null)
  assert.equal(h.render("composer.before").style.maxW,720)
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

test("model is prefilled; Browse only stages, Apply changes model without prompting", async () => {
  const h = setup()
  h.field().editor.SetText("unsent")
  h.button("first/org/example#high").onPress()
  assert.equal(h.model().Text(),"first/org/example#high")
  h.choice = "second/org/next"
  h.button("Browse").onPress()
  await h.done
  assert.equal(h.model().Text(),h.choice)
  assert.equal(h.menu.items[0].children[0].id,h.choice)
  h.field().onSubmit()
  assert.equal(h.calls.length,0)
  h.model().SetText("second/org/next#low")
  h.button("Apply").onPress()
  await h.done
  assert.deepEqual(h.calls,[["POST","/api/session/ses_a/model",
    {model:{providerID:"second",id:"org/next",variant:"low"}},{server:"remote"}]])
  assert.equal(h.field().editor.Text(),"unsent")
})

test("invalid models and cancelled changes never write", () => {
  const h = setup()
  h.button("first/org/example#high").onPress()
  for (const bad of ["provider/", "x/y#", "missing", "/empty", "no spaces/model"]) {
    h.model().SetText(bad)
    h.button("Apply").onPress()
  }
  h.button("Cancel").onPress()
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
