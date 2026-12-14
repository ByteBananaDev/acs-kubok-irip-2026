"use strict";
// B393 INVENTORY3: the page for everyone (layout, return to the card after sign-in) and
// deletion of a card created by mistake.
const assert = require("node:assert/strict");
const {test} = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const root = path.join(__dirname, "..", "..");
const read = f => fs.readFileSync(path.join(root, f), "utf8");

process.env.ACS_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "acs-inv3-")), "acs.db");
const db = require(path.join(root, "src/db"));
db.exec("CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, username TEXT, level INTEGER)");
const user = (id, username, level) => { db.prepare("INSERT INTO users (id, username, level) VALUES (?,?,?)").run(id, username, level); return {id, username, level}; };
const eng = user(2, "eng1", 25), mgr = user(4, "mgr1", 29), adm = user(5, "adm1", 30);
const inv = require(path.join(root, "src/services/inventory"));
const {publicPage} = require(path.join(root, "src/routes/inventory"));
const code = fn => { try { fn(); } catch (e) { return e.code; } return null; };
const count = (table, number) => db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE number = ?`).get(number).n;

test("a card made from a printed sticker is deleted: the sticker returns to the reserve", () => {
  const before = inv.summary();
  assert.equal(inv.get("ACS-IZ-005").state, "reserve");
  const planned = inv.get("ACS-IZ-005").name;
  inv.activate("ACS-IZ-005", {name: "Не тот прибор", about: "ошибка", place: "Б-419", serial: "S1"}, mgr);
  inv.update("ACS-IZ-005", {parts: ["Щупы"]}, mgr);
  inv.addEvent("ACS-IZ-005", {type: "take"}, eng);
  assert.equal(code(() => inv.remove("ACS-IZ-005", mgr)), "inventory_right_required", "a manager cannot delete");
  assert.equal(code(() => inv.remove("ACS-IZ-005", eng)), "inventory_right_required");
  const out = inv.remove("ACS-IZ-005", adm);
  assert.equal(out.deleted, true);
  assert.equal(out.back_to_reserve, true);
  assert.deepEqual(out.was, {name: "Не тот прибор", state: "active", place: "Б-419", serial: "S1", events: 3});
  const back = inv.get("ACS-IZ-005");
  assert.deepEqual([back.state, back.name, back.about, back.place, back.serial, back.holder, back.health], ["reserve", planned, "", "", "", null, "ok"]);
  assert.equal(count("inv_events", "ACS-IZ-005"), 0);
  assert.equal(count("inv_parts", "ACS-IZ-005"), 0);
  assert.deepEqual(inv.summary(), before, "the register is as it was");
  assert.equal(inv.list({state: "reserve", category: "IZ"})[0].number <= "ACS-IZ-005", true);
  assert.equal(inv.activate("ACS-IZ-005", {name: "Тот прибор"}, mgr).state, "active", "the sticker can be given to another thing");
});

test("a hand-written number and a real item are erased whole; reserve and unknown numbers are refused", () => {
  inv.activate("ACS-TL-200", {name: "Шуруповёрт"}, mgr);
  const out = inv.remove("ACS-TL-200", adm);
  assert.equal(out.back_to_reserve, false);
  assert.equal(inv.get("ACS-TL-200"), null);
  assert.equal(code(() => inv.remove("ACS-TL-200", adm)), "item_not_found");
  assert.equal(code(() => inv.remove("ACS-IZ-010", adm)), "item_not_activated", "a reserve number has no card to delete");
  // A real item imported from the register, with parts and a journal; also after write-off.
  assert.ok(inv.get("ACS-NT-002").parts.length > 0);
  inv.addEvent("ACS-NT-002", {type: "retire", text: "заменён"}, adm);
  assert.equal(inv.remove("ACS-NT-002", adm).back_to_reserve, false);
  assert.equal(inv.get("ACS-NT-002"), null);
  assert.equal(count("inv_parts", "ACS-NT-002"), 0);
  assert.equal(count("inv_events", "ACS-NT-002"), 0);
  assert.ok(publicPage(inv.publicCard("ACS-NT-002")).includes("Номер ещё не выдан"), "the public page forgets a deleted thing");
  assert.equal(inv.activate("ACS-NT-002", {name: "Новый сервер"}, mgr).events.length, 1, "the number starts a new history");
});

test("the delete route is for sessions only and is audited", () => {
  const route = read("src/routes/inventory.js");
  assert.match(route, /router\.delete\('\/items\/:number', sessionOnly, number,/);
  assert.ok(route.includes("action: 'inventory.delete'"));
  const js = read("public/assets/inventory.js");
  assert.ok(js.includes("META.rights.admin ? '<div id=\"deleteHost\"") && js.includes("method: 'DELETE'") && js.includes("Удалить навсегда"));
  assert.ok(!/\bconfirm\(/.test(js), "the question is asked in the page, not in a browser dialog");
});

test("the page for everyone is centred, follows the device theme and returns to the card after sign-in", () => {
  inv.update("ACS-NT-001", {about: "Главный сервер станции"}, mgr);
  const page = publicPage(inv.publicCard("ACS-NT-001"));
  assert.ok(page.includes(".wrap{max-width:680px;margin:0 auto;"), "centred on a wide screen");
  assert.ok(page.includes("prefers-color-scheme:light") && page.includes('name="color-scheme"'));
  assert.ok(page.includes('href="/login?next=%2Fi%2FACS-NT-001"'), "sign-in comes back to this thing");
  assert.ok(page.indexOf("Что это") < page.indexOf("Состояние") && page.indexOf("Состояние") < page.indexOf("Части с наклейкой"));
  assert.ok(publicPage(inv.publicCard(null)).includes('href="/login"'));
  assert.ok(publicPage(inv.publicCard("ACS-IZ-030")).includes('href="/login?next=%2Fi%2FACS-IZ-030"'));
  // The sign-in page accepts exactly a sticker address as the place to return to.
  const login = read("public/login.html");
  const source = login.slice(login.indexOf("function safeNext()"), login.indexOf("// Complete temporary-password setup"));
  const next = v => vm.runInNewContext(source + "; safeNext()", {URL, URLSearchParams, location: {search: "?next=" + encodeURIComponent(v), origin: "https://radio.rtymirea.ru"}});
  assert.equal(next("/i/ACS-NT-001"), "/i/ACS-NT-001");
  for (const bad of ["/i/ACS-NT-001/../admin", "/i/acs-nt-001", "//evil.example/i/ACS-NT-001", "/i/ACS-NT-001?x=1", "https://evil.example/i/ACS-NT-001", "/i/ACS-NT-0011"]) {
    assert.equal(next(bad), "/dashboard", bad);
  }
});
