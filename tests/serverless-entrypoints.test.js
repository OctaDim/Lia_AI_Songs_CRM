import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { openDatabase } from "../local/database.js";

test("Serverless loads deployment modules and invokes both handlers and the scheduled task with only its SDK", async (t) => {
  const root = fileURLToPath(new URL("../tgcloud/", import.meta.url));
  const context = vm.createContext({});
  const modules = new Map();
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const sent = [];
  let roles = null;
  const sdk = {
    api: {
      async sendPhoto(payload) {
        sent.push(payload);
        return { message_id: 11 };
      },
      async deleteMessages() { return true; },
    },
    db,
    kv: { async get(key) { assert.equal(key, "lia-songs:roles"); return roles; } },
    tasks: { async enqueue() { assert.fail("An empty queue must not enqueue work"); } },
    InputFile: class InputFile {
      constructor(bytes, name, options) { Object.assign(this, { bytes, name, ...options }); }
    },
  };
  const column = () => ({ primaryKey: column, unique: column, notNull: column, default: column, on: column });
  const schema = { integer: column, text: column, index: column, table: (name, columns, indexes) => ({
    name, columns, indexes: indexes?.(columns) ?? {},
  }) };
  for (const [name, symbols] of Object.entries({ sdk, "sdk/db": schema })) {
    const entries = Object.entries(symbols);
    modules.set(name, new vm.SyntheticModule(entries.map(([key]) => key), function () {
      for (const [key, value] of entries) this.setExport(key, value);
    }, { context, identifier: name }));
  }

  const files = readdirSync(root, { withFileTypes: true, recursive: true })
    .filter((item) => item.isFile() && item.name.endsWith(".js"))
    .map((item) => path.join(item.parentPath, item.name));
  for (const file of files) {
    assert.match(path.relative(root, file), /^(schema\.js|lib\/.+\.js|(?:handlers|tasks)\/[^/]+\.js)$/);
    modules.set(file, new vm.SourceTextModule(readFileSync(file, "utf8"), { context, identifier: file }));
  }
  const link = (specifier, importer) => {
    if (specifier === "sdk" || specifier === "sdk/db") return modules.get(specifier);
    assert.ok(specifier.startsWith(".") && specifier.endsWith(".js"), specifier);
    const module = modules.get(path.resolve(path.dirname(importer.identifier), specifier));
    assert.ok(module, specifier);
    return module;
  };
  for (const file of files) {
    const module = modules.get(file);
    if (module.status === "unlinked") await module.link(link);
    if (module.status === "linked") await module.evaluate();
    if (/^(handlers|tasks)\//.test(path.relative(root, file))) assert.equal(typeof module.namespace.default, "function");
  }
  const load = (name) => modules.get(path.join(root, name)).namespace.default;
  const message = { chat: { id: 42, type: "private" }, message_id: 7, text: "/start" };
  await assert.rejects(load("handlers/message.js")(message), /не настроены получатели/);
  assert.equal(sent.length, 0);
  roles = { owner: 111, performer: 222 };
  await load("handlers/message.js")(message);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chat_id, 42);
  assert.match(sent[0].caption, /Условия заказа/);
  assert.ok(sent[0].photo.bytes.length > 0);
  await load("handlers/callback_query.js")({ id: "invalid", from: {}, data: "new-order:1" });
  await load("tasks/deliverPendingOrders.js")();
  for (const file of files.filter((file) => path.dirname(file) === path.join(root, "tasks")
      && path.basename(file) !== "deliverPendingOrders.js")) {
    await load(path.relative(root, file))({ id: "invalid" });
  }
  assert.equal(sent.length, 1);
});
