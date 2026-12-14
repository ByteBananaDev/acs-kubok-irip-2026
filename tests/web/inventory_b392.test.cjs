"use strict";
// B392 INVENTORY2: a prepared sticker is put on a new thing from the web, and the QR address
// shows the thing to anyone — without places, people, serial numbers or journal texts.
const assert = require("node:assert/strict");
const {test} = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const root = path.join(__dirname, "..", "..");
const read = f => fs.readFileSync(path.join(root, f), "utf8");

// The station already runs B391: its inv_items has no «about» column and holds real rows.
process.env.ACS_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "acs-inv2-")), "acs.db");
const db = require(path.join(root, "src/db"));
db.exec("CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, username TEXT, level INTEGER)");
db.exec(`CREATE TABLE inv_items (number TEXT PRIMARY KEY, category TEXT NOT NULL, seq INTEGER NOT NULL, name TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'reserve', health TEXT NOT NULL DEFAULT 'ok', holder_id INTEGER, holder_name TEXT NOT NULL DEFAULT '',
  holder_until TEXT NOT NULL DEFAULT '', place TEXT NOT NULL DEFAULT '', responsible TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '',
  serial TEXT NOT NULL DEFAULT '', sticker TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', needs_check INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
db.prepare("INSERT INTO inv_items (number, category, seq, name, state, place, responsible, serial, note, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,1,1)")
  .run("ACS-RF-002", "RF", 2, "Pluto «ТНА 2.4»", "active", "Аппаратная, стойка 1", "Иванов", "SN-104473", "IP 10.70.0.15");
db.prepare("INSERT INTO inv_items (number, category, seq, name, state, created_at, updated_at) VALUES (?,?,?,?,?,1,1)").run("ACS-IZ-005", "IZ", 5, "Мультиметр №2", "reserve");
db.prepare("INSERT INTO inv_items (number, category, seq, name, state, created_at, updated_at) VALUES (?,?,?,?,?,1,1)").run("ACS-IZ-006", "IZ", 6, "Осциллограф", "reserve");
const user = (id, username, level) => { db.prepare("INSERT INTO users (id, username, level) VALUES (?,?,?)").run(id, username, level); return {id, username, level}; };
const eng = user(2, "petrov", 25), mgr = user(4, "sidorov", 29);
const inv = require(path.join(root, "src/services/inventory"));
const {publicPage} = require(path.join(root, "src/routes/inventory"));
const code = fn => { try { fn(); } catch (e) { return e.code; } return null; };

test("a B391 database gains the «about» column and keeps its rows", () => {
  assert.ok(db.prepare("PRAGMA table_info(inv_items)").all().some(c => c.name === "about"));
  const item = inv.get("ACS-RF-002");
  assert.equal(item.name, "Pluto «ТНА 2.4»");
  assert.equal(item.about, "");
  assert.equal(inv.summary().active, 1, "an existing register is not imported twice");
});

test("a prepared sticker is put on a new thing: the number comes from the reserve, the user writes what it is", () => {
  assert.deepEqual(inv.list({state: "reserve", category: "IZ"}).map(i => i.number), ["ACS-IZ-005", "ACS-IZ-006"]);
  assert.equal(code(() => inv.activate("ACS-IZ-005", {name: "Мультиметр UT61E", about: "x"}, eng)), "inventory_right_required");
  const item = inv.activate("ACS-IZ-005", {name: "Мультиметр UT61E", about: "  Общий мультиметр\nстенда, после работы вернуть на полку ", place: "Б-419"}, mgr);
  assert.equal(item.state, "active");
  assert.equal(item.about, "Общий мультиметр стенда, после работы вернуть на полку");
  assert.deepEqual(inv.list({state: "reserve", category: "IZ"}).map(i => i.number), ["ACS-IZ-006"], "the number left the reserve");
  assert.equal(code(() => inv.activate("ACS-IZ-005", {name: "ещё раз"}, mgr)), "item_already_activated");
  assert.equal(inv.activate("ACS-IZ-006", {}, mgr).name, "Осциллограф", "the planned name is kept when nothing is typed");
  // A hand-written sticker whose number is not in the register yet.
  assert.equal(inv.nextFree().IZ, "ACS-IZ-007");
  assert.equal(inv.nextFree().TL, "ACS-TL-001");
  const fresh = inv.activate("ACS-IZ-007", {name: "Тестер кабеля", about: "Проверка витой пары"}, mgr);
  assert.equal(fresh.about, "Проверка витой пары");
  assert.equal(inv.nextFree().IZ, "ACS-IZ-008");
  assert.equal(code(() => inv.activate("ACS-IZ-008", {name: "x"}, mgr)), "name_required");
  assert.ok(inv.list({q: "витой"}).some(i => i.number === "ACS-IZ-007"), "«about» is searchable");
  assert.equal(inv.update("ACS-IZ-007", {about: "Тестер витой пары и коаксиала"}, mgr).about, "Тестер витой пары и коаксиала");
  assert.equal(inv.update("ACS-IZ-007", {about: "y".repeat(400)}, mgr).about.length, 300);
});

test("anyone who scans the sticker sees the thing — and nothing about people or places", () => {
  inv.update("ACS-RF-002", {about: "Приёмник HRPT <1700 МГц>, работает круглосуточно", model: "ADALM-Pluto", parts: ["БП", "Кабель USB"]}, mgr);
  inv.addEvent("ACS-RF-002", {type: "fault", text: "не отвечает по 10.70.0.15"}, eng);
  inv.addEvent("ACS-RF-002", {type: "take", text: "на стенд", until: "5 декабря"}, eng);
  const card = inv.publicCard("ACS-RF-002");
  assert.deepEqual(Object.keys(card.item).sort(), ["about", "category", "events", "health", "health_title", "held", "model", "name", "parts"]);
  assert.deepEqual(Object.keys(card.item.events[0]).sort(), ["at", "title"]);
  const page = publicPage(card);
  for (const shown of ["ACS-RF-002", "Pluto «ТНА 2.4»", "Приёмник HRPT &lt;1700 МГц&gt;", "ADALM-Pluto", "Кабель USB", "Неисправно", "На руках у участника команды", "Не трогать без согласования", "Последние записи"]) {
    assert.ok(page.includes(shown), "shown: " + shown);
  }
  for (const hidden of ["Аппаратная", "Иванов", "SN-104473", "10.70.0.15", "petrov", "sidorov", "на стенд", "5 декабря", "<1700"]) {
    assert.ok(!page.includes(hidden), "hidden: " + hidden);
  }
  // A reserve number shows nothing, not even the planned name.
  db.prepare("INSERT INTO inv_items (number, category, seq, name, state, created_at, updated_at) VALUES ('ACS-TL-001','TL',1,'Паяльник','reserve',1,1)").run();
  const reserve = publicPage(inv.publicCard("ACS-TL-001"));
  assert.ok(reserve.includes("Номер ещё не выдан") && !reserve.includes("Паяльник"));
  // The switch brings back the B391 page.
  process.env.ACS_INVENTORY_PUBLIC = "minimal";
  const minimal = publicPage(inv.publicCard("ACS-RF-002"));
  assert.ok(minimal.includes("ACS-RF-002") && !minimal.includes("Pluto") && !minimal.includes("ADALM"));
  delete process.env.ACS_INVENTORY_PUBLIC;
});

test("the add form and the stranger preview are on the page", () => {
  const html = read("public/inventory.html");
  assert.ok(html.includes('id="addOpen"') && html.includes('href="/inventory?add=1"') && html.includes('id="addView"'));
  const js = read("public/assets/inventory.js");
  assert.ok(js.includes("async function showAdd(category)") && js.includes("items?state=reserve&category=") && js.includes("META.next_free"));
  assert.ok(js.includes("?preview=1") && js.includes("about: $('#fAbout').value"));
  const route = read("src/routes/inventory.js");
  assert.ok(route.includes("req.query.preview !== '1'") && route.includes("next_free: inventory.nextFree()") && route.includes("X-Robots-Tag"));
});
