"use strict";
// B391 INVENTORY1: cards and journal of the equipment that carries an ACS sticker.
const assert = require("node:assert/strict");
const {test} = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const root = path.join(__dirname, "..", "..");
const read = f => fs.readFileSync(path.join(root, f), "utf8");

process.env.ACS_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "acs-inv-")), "acs.db");
const db = require(path.join(root, "src/db"));
db.exec("CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, username TEXT, level INTEGER)");
const user = (id, username, level) => { db.prepare("INSERT INTO users (id, username, level) VALUES (?,?,?)").run(id, username, level); return {id, username, level}; };
const viewer = user(1, "viewer1", 10), eng = user(2, "eng1", 25), eng2 = user(3, "eng2", 25), mgr = user(4, "mgr1", 29), adm = user(5, "adm1", 30);
const inv = require(path.join(root, "src/services/inventory"));
const code = fn => { try { fn(); } catch (e) { return e.code; } return null; };

test("the register is imported once: real items are active, printed reserve waits", () => {
  const s = inv.summary();
  assert.equal(s.active, 37);
  assert.equal(s.reserve, 268);
  assert.equal(inv.seedIfEmpty(), 0, "a second start imports nothing");
  const hub = inv.get("ACS-NT-001");
  assert.equal(hub.name, "HUB — сервер станции");
  assert.ok(hub.parts.includes("БП 1"));
  assert.equal(hub.events[0].type, "created");
  const seed = JSON.parse(read("src/services/inventory-seed.json"));
  assert.equal(new Set(seed.items.map(i => i.number)).size, seed.items.length);
});

test("numbers are normalised the way a person types them", () => {
  assert.equal(inv.normalizeNumber("acs-nt-001"), "ACS-NT-001");
  assert.equal(inv.normalizeNumber("NT-1"), "ACS-NT-001");
  assert.equal(inv.normalizeNumber("iz003"), "ACS-IZ-003");
  assert.equal(inv.normalizeNumber("ACS-XX-001"), null);
  assert.equal(inv.normalizeNumber("../etc"), null);
});

test("rights follow the rank", () => {
  assert.deepEqual(inv.rights(viewer), {view: true, log: false, edit: false, admin: false});
  assert.deepEqual(inv.rights(eng), {view: true, log: true, edit: false, admin: false});
  assert.deepEqual(inv.rights(mgr), {view: true, log: true, edit: true, admin: false});
  assert.deepEqual(inv.rights(adm), {view: true, log: true, edit: true, admin: true});
  assert.equal(inv.rights({level: 5}).view, false, "students do not see the inventory");
});

test("state follows the journal: take, return, fault, repair", () => {
  const n = "ACS-RF-001";
  assert.equal(code(() => inv.addEvent(n, {type: "take"}, viewer)), "inventory_right_required");
  let item = inv.addEvent(n, {type: "take", until: "5 декабря"}, eng);
  assert.deepEqual(item.holder, {id: 2, name: "eng1", until: "5 декабря"});
  assert.equal(code(() => inv.addEvent(n, {type: "take"}, eng2)), "item_already_taken");
  assert.equal(code(() => inv.addEvent(n, {type: "return"}, eng2)), "only_holder_returns");
  assert.equal(inv.addEvent(n, {type: "return"}, mgr).holder, null, "a manager may return for the holder");
  assert.equal(code(() => inv.addEvent(n, {type: "fault", text: ""}, eng)), "text_required");
  assert.equal(inv.addEvent(n, {type: "fault", text: "шум без антенны"}, eng).health, "broken");
  assert.equal(code(() => inv.addEvent(n, {type: "repair_start"}, eng)), "inventory_right_required");
  assert.equal(inv.addEvent(n, {type: "repair_start"}, mgr).health, "repair");
  item = inv.addEvent(n, {type: "repair_done", text: "перепрошита"}, mgr);
  assert.equal(item.health, "ok");
  assert.deepEqual(item.events.map(e => e.type), ["repair_done", "repair_start", "fault", "return", "take", "created"]);
  assert.equal(item.events[0].author_name, "mgr1");
  assert.equal(inv.addEvent(n, {type: "move", place: "Стойка RK-001"}, eng).place, "Стойка RK-001");
  assert.equal(code(() => inv.addEvent(n, {type: "created"}, adm)), "event_type_unknown", "service records cannot be added by hand");
});

test("the journal is append-only: a record is never edited or removed on its own", () => {
  // B393: the only deletion is the whole card created by mistake (inv.remove, administrators).
  for (const name of Object.keys(inv)) assert.ok(name === "remove" || !/delete|remove|editEvent|updateEvent/i.test(name), name);
  const route = read("src/routes/inventory.js");
  assert.deepEqual(route.match(/router\.delete\([^,]+/g), ["router.delete('/items/:number'"], "only a whole card can be deleted");
  assert.ok(!/events\/:/.test(route), "no route addresses a single journal record");
});

test("a reserve sticker is activated by a manager; a blank printed number too", () => {
  const n = "ACS-IZ-004";
  assert.equal(inv.get(n).state, "reserve");
  assert.equal(code(() => inv.addEvent(n, {type: "note", text: "проверка"}, eng)), "item_not_activated");
  assert.equal(code(() => inv.activate(n, {}, eng)), "inventory_right_required");
  const item = inv.activate(n, {place: "Б-419", model: "Rigol DS1054Z"}, mgr);
  assert.equal(item.state, "active");
  assert.equal(item.name, "Осциллограф", "the name printed in advance is kept");
  assert.equal(item.events[0].type, "created");
  assert.equal(code(() => inv.activate(n, {}, mgr)), "item_already_activated");
  assert.equal(inv.get("ACS-PW-047"), null);
  assert.equal(code(() => inv.activate("ACS-PW-047", {}, mgr)), "name_required");
  assert.equal(inv.activate("ACS-PW-047", {name: "Удлинитель 10 м"}, mgr).sticker, "device");
  assert.equal(code(() => inv.activate("ACS-ZZ-001", {name: "x1"}, mgr)), "number_invalid");
});

test("card edits are journalled, write-off is for administrators and keeps the number", () => {
  const n = "ACS-KM-012";
  const item = inv.update(n, {place: "Аппаратная", needs_check: false}, mgr);
  assert.equal(item.place, "Аппаратная");
  assert.equal(item.needs_check, false);
  assert.equal(item.events[0].type, "edited");
  assert.equal(code(() => inv.update(n, {name: "x"}, eng)), "inventory_right_required");
  assert.equal(code(() => inv.addEvent(n, {type: "retire", text: "сгорела"}, mgr)), "inventory_right_required");
  assert.equal(inv.addEvent(n, {type: "retire", text: "сгорела"}, adm).state, "retired");
  assert.equal(code(() => inv.addEvent(n, {type: "note", text: "ещё запись"}, adm)), "item_retired");
  assert.equal(code(() => inv.activate(n, {name: "Новая камера"}, adm)), "item_already_activated", "a retired number is never reused");
});

test("search and quick lists", () => {
  assert.deepEqual(inv.list({q: "nt-2"}).map(i => i.number), ["ACS-NT-002"]);
  assert.ok(inv.list({q: "мультиметр"}).length >= 4, "Cyrillic search ignores case");
  assert.ok(inv.list({state: "active", category: "KM"}).every(i => i.category === "KM" && i.state === "active"));
  inv.addEvent("ACS-NT-004", {type: "take"}, eng);
  assert.deepEqual(inv.list({held: true}).map(i => i.number), ["ACS-NT-004"]);
});

test("a stranger who scans the sticker never learns places, people or addresses", () => {
  const {publicPage} = require(path.join(root, "src/routes/inventory"));
  const page = publicPage(inv.publicCard("ACS-NT-001"));
  assert.ok(page.includes("ACS-NT-001") && page.includes("Не трогать без согласования"));
  assert.ok(!/Аппаратная|Крыша|Б-419|10\.70\.|eng1|mgr1/.test(page), "no place, no addresses, no people");
  assert.ok(publicPage(inv.publicCard("ACS-TL-030")).includes("Номер ещё не выдан"));
  assert.ok(publicPage(inv.publicCard(null)).includes("Номер не распознан"));
  process.env.ACS_INVENTORY_CONTACT = "<b>x</b>";
  assert.ok(publicPage(inv.publicCard("ACS-NT-001")).includes("&lt;b&gt;x&lt;/b&gt;"), "the contact line is escaped");
  delete process.env.ACS_INVENTORY_CONTACT;
});

test("the section is wired into the server, the menu and the page", () => {
  const server = read("server.js");
  const api = server.indexOf("app.use('/api/v1/inventory', requireAuth, require('./src/routes/inventory'));");
  const short = server.indexOf("app.use('/i', require('./src/routes/inventory').publicRouter);");
  assert.ok(api > 0 && short > api);
  assert.ok(short < server.indexOf("app.use(express.static(PUBLIC_DIR"), "the QR address must precede static files");
  assert.match(read("public/assets/shell19.js"), /\{key:'inventory',label:'Инвентарь',href:'\/inventory',show:\(\)=>ACS\.atLeast\('viewer'\)\}/);
  const html = read("public/inventory.html");
  assert.ok(html.includes('data-acs-active="inventory"') && html.includes("/assets/inventory.js") && html.includes("/assets/shell19.js"));
  const js = read("public/assets/inventory.js");
  assert.ok(js.includes("const API = '/api/v1/inventory';"));
});
