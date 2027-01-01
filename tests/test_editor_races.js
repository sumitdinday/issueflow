"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../static/app.js"), "utf8");
const issueFields = ["title","description","status","priority","severity","assignee","component"];

function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return {promise, resolve};
}
function response(data, ok = true) {
  return {ok, status: ok ? 200 : 404, json: async () => data};
}
function tick() {
  return new Promise(resolve => setImmediate(resolve));
}

async function harness() {
  const requests = new Map();
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) {
      const el = {
        value:"", textContent:"", innerHTML:"", hidden:true, open:false, handlers:{},
        addEventListener(name, handler) { this.handlers[name] = handler; },
        replaceChildren() {}, showModal() { this.open = true; },
        close() { this.open = false; this.handlers.close?.(); },
        focus() {}
      };
      if (id === "issue-form") {
        el.elements = Object.fromEntries(issueFields.map(f => [f, {value:"",focus(){}}]));
        el.reset = () => Object.values(el.elements).forEach(field => field.value = "");
      }
      if (id === "sort") el.value = "recent";
      elements.set(id, el);
    }
    return elements.get(id);
  };
  const fetch = async url => {
    if (url === "/api/dashboard") {
      return response({
        total:0, by_status:{"Open":0,"In progress":0,"In review":0,"Resolved":0},
        unresolved_critical:0, components:[],recent_activity:[]
      });
    }
    if (url.startsWith("/api/issues?")) return response({total:0,items:[]});
    const match = /^\/api\/issues\/(\d+)$/.exec(url);
    assert.ok(match, "unexpected network request: " + url);
    assert.ok(!requests.has(match[1]), "duplicate request in fixture");
    const pending = deferred();
    requests.set(match[1], pending);
    return pending.promise;
  };
  const context = vm.createContext({
    document:{getElementById:get,querySelectorAll:()=>[]},
    URLSearchParams, Option:class {}, fetch, setTimeout, clearTimeout
  });
  vm.runInContext(source, context, {filename:"static/app.js"});
  await tick(); // let the initial refresh complete
  const clickIssue = id => get("issues").handlers.click({
    target:{closest:()=>({dataset:{id:String(id)}})}
  });
  const finish = async (id, data, ok=true) => {
    const pending = requests.get(String(id));
    assert.ok(pending, "detail request must have been initiated");
    pending.resolve(response(data,ok));
    await tick();
  };
  const item = (id,title) => ({
    id,title,description:"",status:"Open",priority:"Medium",severity:"Minor",
    assignee:"",component:"",version:1,history:[]
  });
  return {get,clickIssue,finish,item};
}

test("out-of-order detail replies cannot replace the most recently selected issue", async () => {
  const h = await harness();
  h.clickIssue(1);
  h.clickIssue(2);
  await h.finish(2,h.item(2,"Second issue"));
  assert.equal(h.get("dialog-heading").textContent,"ISS-002 · Edit issue");
  h.get("issue-form").elements.title.value = "Unsaved second issue edit";
  await h.finish(1,h.item(1,"First issue"));
  assert.equal(h.get("dialog-heading").textContent,"ISS-002 · Edit issue");
  assert.equal(h.get("issue-form").elements.title.value,"Unsaved second issue edit");
});

test("a pending detail response cannot replace a newly opened issue draft", async () => {
  const h = await harness();
  h.clickIssue(1);
  h.get("new-issue").onclick();
  h.get("issue-form").elements.title.value = "Unsaved new draft";
  await h.finish(1,h.item(1,"First issue"));
  assert.equal(h.get("dialog-heading").textContent,"New issue");
  assert.equal(h.get("issue-form").elements.title.value,"Unsaved new draft");
  assert.equal(h.get("history-section").hidden,true);
});

test("stale failures do not surface after the newer requested issue opens", async () => {
  const h = await harness();
  h.clickIssue(1);
  h.clickIssue(2);
  await h.finish(2,h.item(2,"Second issue"));
  await h.finish(1,{detail:"Issue not found"},false);
  assert.equal(h.get("error").hidden,true);
  assert.equal(h.get("dialog-heading").textContent,"ISS-002 · Edit issue");
});

test("latest failure remains visible and does not open an older issue", async () => {
  const h = await harness();
  h.clickIssue(1);
  h.clickIssue(2);
  await h.finish(2,{detail:"Issue not found"},false);
  await h.finish(1,h.item(1,"First issue"));
  assert.equal(h.get("error").textContent,"Issue not found");
  assert.equal(h.get("editor").open,false);
});

test("opening an issue after a current error clears that error", async () => {
  const h = await harness();
  h.clickIssue(1);
  await h.finish(1,{detail:"Issue not found"},false);
  assert.equal(h.get("error").hidden,false);
  h.clickIssue(2);
  await h.finish(2,h.item(2,"Second issue"));
  assert.equal(h.get("error").hidden,true);
  assert.equal(h.get("dialog-heading").textContent,"ISS-002 · Edit issue");
});
