import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { openDatabase } from "../local/database.js";
import { runLocal } from "../local/runtime.js";
import { telegramApi } from "../local/telegram.js";
import { createBot } from "../tgcloud/lib/bot.js";
import { DURATIONS, minskNow, newDraft, orderQuote, SERVICES } from "../tgcloud/lib/form.js";
import { createStore } from "../tgcloud/lib/storage.js";
import { checkedTelegramApi } from "../tgcloud/lib/validation.js";

const CLIENT = 12345;
const OWNER = 23456;
const PERFORMER = 34567;

test("every listed tariff and deposit matches the specification in BYN and RUB", () => {
  const rates = [
    ["mp3", undefined, [70, 2000]],
    ["photo", undefined, [95, 3000]],
    ["clip", undefined, [120, 3800]],
    ["cartoon", "short", [85, 2800]],
    ["cartoon", "medium", [120, 3400]],
    ["cartoon", "long", [150, 4200]],
    ["cartoon", "extra", [180, 5000]],
  ];
  const currencies = [["BYN", "BYN", 30], ["RUB", "₽", 1000]];
  const money = (value, unit) => `${String(value).replace(".", ",")} ${unit}`;
  for (const [service, duration, amounts] of rates) {
    for (const [index, [currency, unit, surcharge]] of currencies.entries()) {
      const base = amounts[index];
      const answers = { service, duration, currency, speed: "normal" };
      assert.deepEqual(orderQuote({ answers }), { price: money(base, unit), deposit: money(base / 2, unit) });
      answers.speed = "urgent";
      assert.deepEqual(orderQuote({ answers }), {
        price: `${money(base + surcharge, unit)} (включая ${money(surcharge, unit)} за срочность)`,
        deposit: money((base + surcharge) / 2, unit),
      });
    }
  }
  for (const [currency, unit, surcharge] of currencies) {
    assert.deepEqual(orderQuote({ answers: { service: "slideshow", currency, speed: "normal" } }),
      { price: "По согласованию", deposit: "50% после согласования стоимости" });
    assert.deepEqual(orderQuote({ answers: { service: "slideshow", currency, speed: "urgent" } }),
      { price: `По согласованию + ${surcharge} ${unit} за срочность`, deposit: "50% после согласования стоимости" });
  }
});

test("the Minsk date changes at local midnight including on leap day", () => {
  for (const [utc, day] of [
    ["2028-02-28T20:59:59.999Z", "2028-02-28"],
    ["2028-02-28T21:00:00.000Z", "2028-02-29"],
    ["2028-02-29T21:00:00.000Z", "2028-03-01"],
  ]) assert.equal(minskNow(Date.parse(utc)).day, day);
});

test("every service accepts photos, TXT, PDF and videos as optional materials", async (t) => {
  const services = ["mp3", "photo", "clip", "cartoon", "slideshow"];
  for (const service of services) {
    const f = fixture(t);
    await f.begin(service, service === "cartoon" ? { duration: "short" } : {});
    assert.equal(f.panel().photo, "clip-hint-file", service);
    for (const [index, file] of [
      { photo: [{ file_id: "first-photo" }] },
      { photo: [{ file_id: "second-photo" }] },
      { document: { file_id: "lyrics", file_name: "lyrics.txt", mime_type: "text/plain", file_size: 1024 } },
      { document: { file_id: "brief", file_name: "brief.pdf", mime_type: "application/pdf" } },
      { document: { file_id: "unnamed" } },
      { video: { file_id: "native-video" } },
      { document: { file_id: "video-document", file_name: "memory.MOV", mime_type: "application/octet-stream" } },
      { document: { file_id: "video-mime", mime_type: "video/mp4" } },
    ].entries()) {
      const previousPanelId = f.panel().message_id;
      const message = f.input(file);
      const start = f.calls.length;
      await f.bot.message(message);
      assert.equal((await f.store.latest(CLIENT)).data.files.length, index + 1, service);
      assert.ok(f.panel().message_id > message.message_id, `${service} places its counter below the new attachment`);
      const deleted = f.calls.slice(start).flatMap((call) => call.message_ids ?? []);
      assert.ok(deleted.includes(previousPanelId), `${service} removes its previous counter message`);
      assert.ok(!deleted.includes(message.message_id), `${service} keeps the accepted attachment visible`);
    }
    assert.match(f.panel().text, /Фото и документы — 5/);
    assert.match(f.panel().text, /Видео — 3/);
    assert.match(f.panel().text, /Всего — 8/);
    const lyrics = (await f.store.latest(CLIENT)).data.files[2];
    assert.equal(lyrics.name, "lyrics.txt");
    assert.equal(lyrics.mimeType, "text/plain");
    assert.equal(lyrics.size, 1024);

    const previousPanelId = f.panel().message_id;
    const album = [
      f.input({ media_group_id: "materials", document: { file_id: "album-document" } }),
      f.input({ media_group_id: "materials", video: { file_id: "album-video" } }),
    ];
    const start = f.calls.length;
    for (const message of album) {
      await f.bot.message(message);
      assert.equal(f.panel().message_id, previousPanelId);
    }
    f.advance(3);
    await f.bot.finishClipUploads({ id: (await f.store.latest(CLIENT)).id });
    assert.ok(f.panel().message_id > album.at(-1).message_id, `${service} places its counter below the album`);
    assert.match(f.panel().text, /🗂 Фото и документы — 6\n🎬 Видео — 4\n📦 Всего — 10/);
    const albumCalls = f.calls.slice(start);
    assert.equal(albumCalls.filter((call) => ["sendMessage", "sendPhoto"].includes(call.method)
      && call.reply_markup?.inline_keyboard).length, 1);
    const deleted = albumCalls.flatMap((call) => call.message_ids ?? []);
    assert.ok(deleted.includes(previousPanelId));
    assert.ok(album.every(({ message_id }) => !deleted.includes(message_id)));
    await f.press("next");
    assert.equal((await f.store.latest(CLIENT)).data.step, "date");
  }
});

test("one upload split across albums moves the material counter once below the entire series", async (t) => {
  const f = fixture(t);
  await f.begin("slideshow");
  const originalPanel = f.panel().message_id;
  const { id } = await f.store.latest(CLIENT);
  const start = f.calls.length;
  const files = [];
  for (const [group, length] of [10, 10, 5].entries()) {
    for (let index = 0; index < length; index++) {
      const file = f.input({
        media_group_id: `split-${group}`, document: { file_id: `file-${files.length + 1}` },
      });
      files.push(file);
      await f.bot.message(file);
    }
    if (group < 2) f.advance(2.5);
    await f.bot.finishClipUploads({ id });
    assert.equal(f.panel().message_id, originalPanel);
  }
  f.restart();
  f.advance(2);
  await Promise.all([f.bot.finishPendingClipUploads(), f.bot.finishClipUploads({ id }), f.bot.finishClipUploads({ id })]);
  const moves = f.calls.slice(start).filter((call) => call.method === "sendPhoto" && call.photo === "clip-hint-file");
  assert.equal(moves.length, 1);
  assert.match(moves[0].caption, /🗂 Фото и документы — 25\n🎬 Видео — 0\n📦 Всего — 25/);
  assert.ok(f.panel().message_id > files.at(-1).message_id);
  const deleted = f.calls.slice(start).flatMap((call) => call.message_ids ?? []);
  assert.deepEqual(deleted, [originalPanel]);
  assert.deepEqual((await f.store.latest(CLIENT)).data.files.map(({ source }) => source),
    files.map(({ message_id }) => message_id));
});

test("materials show Skip immediately below the message only while the draft has no files", async (t) => {
  const f = fixture(t);
  await f.begin("slideshow");
  const buttons = () => f.panel().reply_markup.inline_keyboard.map((row) => row.map(({ text }) => text));
  const home = ["🏠 В начало"];
  const emptyRows = [["⏭️ Пропустить"], ["↩ Вернуться"], home];
  assert.deepEqual(buttons(), emptyRows);
  assert.equal(f.panel().reply_markup.inline_keyboard[0][0].style, "danger");
  assert.match(f.panel().text, /PDF\. Можно пропустить\./);
  await f.press("files:skip");
  assert.equal((await f.store.latest(CLIENT)).data.step, "date");

  await f.press("back");
  assert.deepEqual(buttons(), emptyRows);
  const file = f.input({ document: { file_id: "lyrics" } });
  await f.bot.message(file);
  const filledRows = [["🗑 Убрать файлы"], ["↩ Вернуться", "➡ Дальше"], home];
  assert.deepEqual(buttons(), filledRows);
  const next = f.callback("next");
  await f.bot.callback({ ...next, data: next.data.replace(/\|next$/, "|files:skip") });
  let { data } = await f.store.latest(CLIENT);
  assert.equal(data.step, "files");
  assert.deepEqual(data.files.map(({ source }) => source), [file.message_id]);

  await f.press("next");
  assert.equal((await f.store.latest(CLIENT)).data.step, "date");
  await f.press("back");
  assert.deepEqual(buttons(), filledRows);
  await f.press("clear");
  assert.deepEqual(buttons(), emptyRows);
  await f.press("files:skip");
  ({ data } = await f.store.latest(CLIENT));
  assert.equal(data.step, "date");
  assert.deepEqual(data.files, []);
});

test("replaying an accepted file can recover the counter below it without counting it twice", async (t) => {
  const f = fixture(t);
  await f.begin("slideshow");
  assert.equal(f.panel().photo, "clip-hint-file");
  assert.equal(f.panel().text, [
    "ℹ️ Нажмите на скрепку внизу, чтобы прикрепить фотографии, видео или документы, например, текст песни в TXT, DOC или PDF. Можно пропустить.",
    "",
    "⚠️ Ограничение: до 40 фото и документов, до 10 видео, всего максимум 50 файлов.",
    "💬 Материалы можно отправить исполнителю позже в личном диалоге.",
    "",
    "🗂 Фото и документы — 0",
    "🎬 Видео — 0",
    "📦 Всего — 0",
  ].join("\n"));
  const previousPanelId = f.panel().message_id;
  const file = f.input({ document: { file_id: "lyrics", file_name: "lyrics.txt" } });
  f.rejectOnce("sendPhoto", (params) => /Всего — 1/.test(params.caption), { code: 502 });
  await assert.rejects(f.bot.message(file), (error) => error.code === 502);
  assert.equal(f.panel().message_id, previousPanelId);
  assert.equal((await f.store.latest(CLIENT)).data.files.length, 1);

  f.restart();
  await f.bot.message(file);
  const panelId = f.panel().message_id;
  assert.ok(panelId > file.message_id);
  assert.match(f.panel().text, /🗂 Фото и документы — 1\n🎬 Видео — 0\n📦 Всего — 1/);
  await f.bot.message(file);
  assert.equal(f.panel().message_id, panelId);
  assert.equal((await f.store.latest(CLIENT)).data.files.length, 1);
});

test("material boundaries hold at 39/40/41, 9/10/11 and 49/50/51", async (t) => {
  const f = fixture(t);
  await f.begin("photo");
  const addDocument = (n) => f.bot.message(f.input({ document: { file_id: `doc-${n}`, file_name: "lyrics.txt" } }));
  const addVideo = (n) => f.bot.message(f.input({ document: { file_id: `video-${n}`, mime_type: "video/mp4" } }));
  const saved = async () => (await f.store.latest(CLIENT)).data.files.map(({ fileId }) => fileId);

  for (let n = 1; n <= 39; n++) await addDocument(n);
  assert.equal((await saved()).length, 39);
  await addDocument(40);
  const forty = await saved();
  assert.equal(forty.length, 40);
  await addDocument(41);
  assert.deepEqual(await saved(), forty);

  for (let n = 1; n <= 9; n++) await addVideo(n);
  assert.equal((await saved()).length, 49);
  assert.match(f.panel().text, /Видео — 9/);
  await addVideo(10);
  const fifty = await saved();
  assert.equal(fifty.length, 50);
  assert.match(f.panel().text, /Фото и документы — 40/);
  assert.match(f.panel().text, /Видео — 10/);
  assert.match(f.panel().text, /Всего — 50/);
  await addVideo(11);
  assert.deepEqual(await saved(), fifty);
  await addDocument(42);
  assert.deepEqual(await saved(), fifty);
  assert.match(f.panel().text, /Всего — 50/);
});

test("an album is checked atomically against each file category for any service", async (t) => {
  const f = fixture(t);
  await f.begin("slideshow");
  const before = [];
  for (let n = 1; n <= 39; n++) {
    const id = `document-${n}`;
    before.push(id);
    await f.bot.message(f.input({ document: { file_id: id } }));
  }
  const album = [
    f.input({ media_group_id: "album-rejected", photo: [{ file_id: "photo-overflow-1" }] }),
    f.input({ media_group_id: "album-rejected", document: { file_id: "photo-overflow-2" } }),
    f.input({ media_group_id: "album-rejected", document: { file_id: "fits-by-itself", file_name: "video.mp4" } }),
  ];
  for (const file of album) await f.bot.message(file);
  f.restart();
  f.advance(3);
  const { id } = await f.store.latest(CLIENT);
  await f.bot.finishClipUploads({ id });
  assert.deepEqual((await f.store.latest(CLIENT)).data.files.map(({ fileId }) => fileId), before);
  assert.match(f.panel().text, /Всего — 39/);
  assert.ok(f.calls.some((call) => /^⚠️ Пакет не прикреплён/.test(call.text ?? "")));
  await f.bot.message(album[0]);
  assert.deepEqual((await f.store.latest(CLIENT)).data.files.map(({ fileId }) => fileId), before);
});

async function submitWithMaterials(f, files, chatId = CLIENT) {
  await f.begin("slideshow", { chatId, files });
  await f.press(files.length ? "next" : "files:skip", undefined, chatId);
  await f.press("date:2026-12-25", undefined, chatId);
  await f.press("submit", undefined, chatId);
  return (await f.store.latest(chatId)).id;
}

const documents = (count) => Array.from({ length: count }, (_, index) => ({
  kind: "document", media: index >= 40 ? "video" : "document",
  fileId: `document-${index + 1}`, source: index + 1, caption: "",
}));

const isMaterialPackage = (request) => request.rich_message?.html.includes("Материалы к заявке №");
const isOrderSummary = (request, chatId, id) => request.chat_id === chatId
  && (request.caption ?? request.text ?? request.rich_message?.html)?.includes(`Новая заявка №${id}`);

test("all upload batches are packaged in attachment order immediately before the review", async (t) => {
  const f = fixture(t);
  await f.begin("slideshow");
  const originals = [
    f.input({ document: { file_id: "client-lyrics", file_name: "lyrics.txt" } }),
    f.input({ document: { file_id: "client-video", file_name: "video.mp4" } }),
  ];
  await f.bot.message(originals[0]);
  const counter = f.panel().message_id;
  const start = f.calls.length;
  const next = f.callback("next");
  await Promise.all([f.bot.callback(next), f.bot.callback(next)]);
  await f.drainClientMaterials();
  assert.match(f.panel().text, /^К какой дате нужна готовая работа/);
  assert.equal(f.calls.filter(isMaterialPackage).length, 0);
  const album = [
    f.input({ media_group_id: "late-album", document: { file_id: "late-first" } }),
    f.input({ media_group_id: "late-album", document: { file_id: "late-second" } }),
  ];
  await f.bot.message(album[1]);
  f.advance(3);
  await f.bot.finishClipUploads({ id: (await f.store.latest(CLIENT)).id });
  await f.bot.callback(f.callback("date:2026-12-25"));
  await f.bot.message(originals[1]);
  await f.bot.message(album[0]);
  const { id } = await f.store.latest(CLIENT);
  f.advance(0.1);
  await f.bot.advanceChoice({ id });
  assert.equal((await f.store.latest(CLIENT)).data.step, "date");
  assert.equal(f.calls.filter(isMaterialPackage).length, 0);
  f.advance(3);
  await f.bot.finishClipUploads({ id });
  await f.bot.advanceChoice({ id });
  await f.drainClientMaterials();
  await f.press("submit");
  await f.drainReceipts();
  const sent = f.calls.slice(start);
  const packages = sent.filter(isMaterialPackage);
  assert.equal(packages.length, 1);
  const [clientPackage] = packages;
  assert.equal(clientPackage.chat_id, CLIENT);
  assert.equal(clientPackage.reply_parameters, undefined);
  assert.deepEqual(clientPackage.rich_message.media.map(({ media }) => media.media),
    ["client-lyrics", "client-video", "late-first", "late-second"]);
  const calendar = sent.findIndex((call) => call.text?.includes("К какой дате нужна готовая работа?"));
  const review = sent.findIndex((call) => (call.caption ?? call.text)?.includes("Обязательно проверьте заявку"));
  const summary = sent.findIndex((call) => call.caption?.includes("Новая заявка №"));
  const packageIndex = sent.indexOf(clientPackage);
  assert.ok(calendar < packageIndex && packageIndex < review && review < summary);
  for (const { message_id } of [...originals, ...album]) {
    const deleted = sent.findIndex((call) => call.message_ids?.includes(message_id));
    assert.ok(calendar < deleted && deleted < packageIndex);
  }
  assert.ok(sent.slice(calendar).some((call) => call.message_ids?.includes(counter)));
  await f.drain();
  await f.drainPerformer();
  for (const recipient of [OWNER, PERFORMER]) {
    const workingPackage = f.calls.find((call) => call.chat_id === recipient && isMaterialPackage(call));
    assert.deepEqual(workingPackage.rich_message, clientPackage.rich_message);
    assert.equal(workingPackage.reply_parameters, undefined);
  }
});

test("the calendar hides uploads and Back restores the same albums and singles before the counter", async (t) => {
  const f = fixture(t);
  await f.begin("slideshow");
  const { id } = await f.store.latest(CLIENT);
  const sendAlbum = async (group) => {
    const album = [
      f.input({ media_group_id: group, caption: "Фото для песни", photo: [{ file_id: `${group}-photo` }] }),
      f.input({ media_group_id: group, video: { file_id: `${group}-video` } }),
    ];
    for (const file of album) await f.bot.message(file);
    f.advance(2);
    await f.bot.finishClipUploads({ id });
    return album;
  };
  const first = await sendAlbum("first-album");
  const single = f.input({ document: { file_id: "lyrics" } });
  await f.bot.message(single);
  const start = f.calls.length;
  const deleted = () => f.calls.slice(start).filter((call) => call.method === "deleteMessages"
    && call.chat_id === CLIENT).flatMap(({ message_ids }) => message_ids);
  await f.press("next");
  assert.match(f.panel().text, /^К какой дате нужна готовая работа/);
  assert.ok([...first, single].every(({ message_id }) => deleted().includes(message_id)));
  assert.equal(f.calls.slice(start).some((call) => call.method === "sendMediaGroup" || call.method === "sendDocument"), false);
  const beforeReturn = f.calls.length;
  f.restart();
  await f.press("back");
  assert.match(f.panel().text, /🗂 Фото и документы — 2\n🎬 Видео — 1\n📦 Всего — 3/);
  const returned = f.calls.slice(beforeReturn);
  const albumCall = returned.findIndex((call) => call.method === "sendMediaGroup");
  const singleCall = returned.findIndex((call) => call.method === "sendDocument" && call.document === "lyrics");
  const counterCall = returned.findIndex((call) => call.photo === "clip-hint-file");
  assert.ok(albumCall >= 0 && albumCall < singleCall && singleCall < counterCall);
  assert.deepEqual(returned[albumCall].media, [
    { type: "photo", media: "first-album-photo", caption: "Фото для песни" },
    { type: "video", media: "first-album-video" },
  ]);
  assert.equal(f.calls.slice(start).filter(isMaterialPackage).length, 0);

  const second = await sendAlbum("second-album");
  assert.match(f.panel().text, /🗂 Фото и документы — 3\n🎬 Видео — 2\n📦 Всего — 5/);
  const restored = (await f.store.latest(CLIENT)).data.files.slice(0, 3).map((file) => file.restoredMessageId);
  assert.ok(restored.every((id) => Number.isSafeInteger(id) && id < f.panel().message_id));
  await f.press("next");
  assert.ok([...restored, ...second.map(({ message_id }) => message_id)].every((id) => deleted().includes(id)));
  const back = f.callback("back");
  await Promise.all([f.bot.callback(back), f.bot.callback(back)]);
  await f.drainClientMaterials();
  const current = (await f.store.latest(CLIENT)).data.files.map((file) => file.restoredMessageId);
  assert.equal(new Set(current).size, 5);
  assert.ok(current.every((id) => id < f.panel().message_id && !deleted().includes(id)));
  await f.press("clear");
  assert.ok(current.every((id) => deleted().includes(id)));
  assert.match(f.panel().text, /🗂 Фото и документы — 0\n🎬 Видео — 0\n📦 Всего — 0/);
  await f.bot.message(first[0]);
  assert.deepEqual((await f.store.latest(CLIENT)).data.files, []);
  await f.press("files:skip");
  await f.press("date:2026-12-25");
  assert.equal(f.calls.slice(start).filter(isMaterialPackage).length, 0);
});

test("upload restoration resumes after a restart without resending a confirmed album", async (t) => {
  const f = fixture(t);
  await f.begin("photo");
  const { id } = await f.store.latest(CLIENT);
  for (const index of [1, 2]) {
    await f.bot.message(f.input({ media_group_id: "docs", document: { file_id: `document-${index}` } }));
  }
  f.advance(2);
  await f.bot.finishClipUploads({ id });
  await f.bot.message(f.input({ document: { file_id: "lyrics" } }));
  await f.press("next");
  const calendar = f.panel().message_id;
  f.rejectOnce("sendDocument", (request) => request.document === "lyrics",
    { code: 429, parameters: { retry_after: 12 } });
  await f.bot.callback(f.callback("back"));
  await f.bot.deliverClientMaterials(f.clientMaterialJobs.shift().input);
  await f.bot.deliverClientMaterials(f.clientMaterialJobs.shift().input);
  const partial = (await f.store.latest(CLIENT)).data;
  assert.equal(partial.clientMaterials.filesSent, 2);
  assert.equal(f.panel().message_id, calendar);
  assert.ok(partial.files.slice(0, 2).every((file) => Number.isSafeInteger(file.restoredMessageId)));

  f.restart();
  f.clientMaterialJobs.length = 0;
  f.advance(12);
  await f.bot.deliverPendingClientMaterials();
  await f.drainClientMaterials();
  const complete = (await f.store.latest(CLIENT)).data;
  assert.deepEqual(complete.files.slice(0, 2), partial.files.slice(0, 2));
  assert.equal(complete.clientMaterials, null);
  assert.equal(f.calls.filter((call) => call.method === "sendMediaGroup").length, 1);
  assert.ok(f.panel().message_id > complete.files[2].restoredMessageId);
  assert.match(f.panel().text, /📦 Всего — 3/);
});

test("cleared album messages are retried after Telegram throttles deletion and the bot restarts", async (t) => {
  const f = fixture(t);
  await f.begin("photo");
  const album = [1, 2].map((index) => f.input({
    media_group_id: "album-to-clear", document: { file_id: `document-${index}` },
  }));
  for (const message of album) await f.bot.message(message);
  const { id } = await f.store.latest(CLIENT);
  f.advance(2);
  await f.bot.finishClipUploads({ id });
  const ids = album.map(({ message_id }) => message_id);
  const deletesAlbum = (call) => call.chat_id === CLIENT && ids.every((source) => call.message_ids?.includes(source));
  f.rejectOnce("deleteMessages", deletesAlbum, { code: 429, parameters: { retry_after: 1 } });
  await f.press("clear");
  assert.match(f.panel().text, /📦 Всего — 0/);
  assert.deepEqual((await f.store.latest(CLIENT)).data.clearedMaterialMessageIds, ids);

  f.restart();
  f.advance(1);
  const start = f.calls.length;
  await f.press("files:skip");
  assert.ok(f.calls.slice(start).some(deletesAlbum));
  const { data } = await f.store.latest(CLIENT);
  assert.deepEqual(data.clearedMaterialMessageIds, []);
  assert.deepEqual(data.files, []);
});

test("uploads hidden in the calendar can still be packaged after a retry", async (t) => {
  const f = fixture(t);
  await f.begin("slideshow");
  const originals = [];
  for (let index = 0; index < 11; index++) {
    const message = f.input({ document: { file_id: `document-${index}` } });
    originals.push(message.message_id);
    await f.bot.message(message);
  }
  const { id } = await f.store.latest(CLIENT);
  f.rejectOnce("sendRichMessage", isMaterialPackage, { code: 413 });
  f.rejectOnce("sendDocument", (request) => request.chat_id === CLIENT,
    { code: 429, parameters: { retry_after: 30 } });
  await f.press("next");
  assert.ok(f.calls.some((call) => originals.every((messageId) => call.message_ids?.includes(messageId))));
  assert.ok((await f.store.latest(CLIENT)).data.files.every((file) => file.sourceRemoved));
  await f.bot.callback(f.callback("date:2026-12-25"));
  f.advance(1);
  await f.bot.advanceChoice({ id });
  assert.ok((await f.store.latest(CLIENT)).data.files.every((file) => file.sourceRemoved));
  for (let index = 0; index < 3; index++) {
    await f.bot.deliverClientMaterials(f.clientMaterialJobs.shift().input);
  }
  assert.equal((await f.store.application(id)).data.clientMaterials.filesSent, 10);
  f.clientMaterialJobs.length = 0;
  f.restart();
  f.advance(30);
  await f.bot.deliverPendingClientMaterials();
  await f.drainClientMaterials();
  assert.equal(f.calls.filter((call) => call.method === "sendMediaGroup").length, 1);
  assert.ok(f.calls.some((call) => originals.every((messageId) => call.message_ids?.includes(messageId))));
  assert.equal((await f.store.application(id)).data.step, "review");
});

test("returning through the calendar hides the package and keeps earlier uploads for the next review", async (t) => {
  const f = fixture(t);
  await f.begin("slideshow");
  await f.bot.message(f.input({ document: { file_id: "old-material" } }));
  await f.press("next");
  await f.press("date:2026-12-25");
  const next = await f.store.latest(CLIENT);
  const [packageId] = next.data.clientMaterials.messageIds;
  const start = f.calls.length;
  await f.press("back");
  assert.equal((await f.store.latest(CLIENT)).data.clientMaterials, undefined);
  assert.ok(f.calls.slice(start).some((call) => call.message_ids?.includes(packageId)));
  assert.equal((await f.store.latest(CLIENT)).data.step, "date");
  await f.press("back");
  assert.match(f.panel().text, /Всего — 1/);
  await f.bot.message(f.input({ document: { file_id: "second-material" } }));
  await f.press("next");
  assert.equal((await f.store.latest(CLIENT)).data.step, "date");
  await f.press("date:2026-12-25");
  assert.equal((await f.store.latest(CLIENT)).data.step, "review");
  const packages = f.calls.filter(isMaterialPackage);
  assert.equal(packages.length, 2);
  assert.deepEqual(packages[1].rich_message.media.map(({ media }) => media.media), ["old-material", "second-material"]);
});

test("a permanently unavailable client package keeps attachment references at review", async (t) => {
  const f = fixture(t);
  await f.begin("slideshow");
  const file = f.input({ document: { file_id: "unavailable" } });
  await f.bot.message(file);
  f.rejectOnce("sendRichMessage", isMaterialPackage, { code: 413 });
  f.rejectOnce("sendDocument", (request) => request.chat_id === CLIENT, { code: 400 });
  const start = f.calls.length;
  await f.press("next");
  await f.press("date:2026-12-25");
  const draft = (await f.store.latest(CLIENT)).data;
  assert.equal(draft.step, "review");
  assert.equal(draft.clientMaterials, null);
  assert.deepEqual(draft.files.map(({ source }) => source), [file.message_id]);
  assert.ok(f.calls.slice(start).some((call) => call.message_ids?.includes(file.message_id)));
  assert.match(f.panel().text, /Вложения сохранены в анкете/);
});

test("a photo removed before the review can be delivered by its original file ID", async (t) => {
  const f = fixture(t);
  await f.begin("slideshow");
  await f.bot.message(f.input({ photo: [{ file_id: "native-photo" }] }));
  await f.press("next");
  f.rejectOnce("sendRichMessage", isMaterialPackage, { code: 413 });
  f.rejectOnce("sendDocument", (request) => request.chat_id === CLIENT, { code: 400 });
  const start = f.calls.length;
  await f.press("date:2026-12-25");
  const delivery = f.calls.slice(start);
  assert.ok(delivery.some((call) => call.method === "sendPhoto" && call.photo === "native-photo"));
  assert.ok(delivery.every((call) => call.method !== "copyMessage"));
  assert.equal((await f.store.latest(CLIENT)).data.clientMaterials.filesSent, 1);
});

test("client review and final summary keep the shared banner when Telegram rejects a caption", async (t) => {
  const f = fixture(t, { materialsEnabled: false });
  await f.begin("mp3");
  f.rejectOnce("sendPhoto", (request) => request.chat_id === CLIENT && request.photo === "summary-file",
    { code: 400, description: "Bad Request: caption is too long" });
  const start = f.calls.length;
  await f.press("date:2026-12-25");
  const review = f.calls.slice(start);
  const banner = review.findIndex((call) => call.method === "sendPhoto" && call.photo === "summary-file" && !call.caption);
  const reviewText = review.findIndex((call) => call.method === "sendMessage" && call.text.includes("Обязательно проверьте"));
  assert.ok(banner >= 0 && reviewText > banner);
  await f.press("submit");
  const { id } = await f.store.latest(CLIENT);
  f.rejectOnce("sendPhoto", (request) => isOrderSummary(request, CLIENT, id),
    { code: 400, description: "Bad Request: caption is too long" });
  await f.drainReceipts();
  await f.drainPerformer();
  await f.drain();
  const client = f.calls.find((call) => call.method === "sendRichMessage" && isOrderSummary(call, CLIENT, id));
  assert.ok(client.rich_message.html.startsWith('<img src="tg://photo?id=summary"/>'));
  assert.deepEqual(client.rich_message.media[0].media, { type: "photo", media: "summary-file" });
  for (const recipient of [OWNER, PERFORMER]) {
    const staff = f.calls.find((call) => isOrderSummary(call, recipient, id));
    assert.equal(staff.photo, client.rich_message.media[0].media.media);
    assert.equal(staff.show_caption_above_media, false);
  }
});

test("a rejected review photo leaves the date and submit controls visible as text", async (t) => {
  for (const longReview of [false, true]) {
    const f = fixture(t, { materialsEnabled: false });
    await f.begin("mp3");
    if (longReview) {
      const row = await f.store.latest(CLIENT);
      assert.ok(await f.store.save(row, { ...row.data, answers: { ...row.data.answers, story: "я".repeat(1300) } }));
    }
    const rejectBanner = () => f.rejectOnce("sendPhoto",
      (request) => request.chat_id === CLIENT && request.photo === "summary-file",
      { code: 400, description: "Bad Request: IMAGE_PROCESS_FAILED" });
    rejectBanner();
    if (!longReview) rejectBanner();
    await f.press("date:2026-12-25");
    const { data } = await f.store.latest(CLIENT);
    assert.equal(data.step, "review");
    assert.equal(data.answers.date, "2026-12-25");
    assert.equal(data.reviewImageId ?? null, null);
    assert.match(f.panel().text, /Обязательно проверьте заявку/);
    assert.match(f.panel().text, /25\.12\.2026/);
    await f.press("submit");
    assert.equal((await f.store.latest(CLIENT)).data.step, "sent");
  }
});

test("a pending legacy order finishes delivery against the already posted summary", async (t) => {
  const f = fixture(t);
  const id = await submitWithMaterials(f, documents(1));
  const now = Math.floor(f.timestamp());
  const legacy = await f.store.claim(id, now);
  await f.store.finishDelivery(legacy, { summaryId: 501, dueAt: now });
  await f.drain();
  const remaining = f.calls.find((call) => call.chat_id === OWNER && isMaterialPackage(call));
  assert.equal(remaining.reply_parameters.message_id, 501);
  assert.ok(!f.calls.some((call) => isOrderSummary(call, OWNER, id)));
});

test("one working chat receives all fifty uploaded files and can acknowledge the order", async (t) => {
  const f = fixture(t, { owner: PERFORMER, performer: PERFORMER });
  await f.begin("slideshow");
  const files = documents(50);
  for (const [index, file] of files.entries()) {
    const extension = index >= 40 ? "avi" : "txt";
    await f.bot.message(f.input({ document: { file_id: file.fileId, file_name: `material-${index + 1}.${extension}` } }));
  }
  assert.match(f.panel().text, /Фото и документы — 40/);
  assert.match(f.panel().text, /Видео — 10/);
  await f.press("next");
  await f.press("date:2026-12-25");
  await f.press("submit");
  const { id } = await f.store.latest(CLIENT);
  await f.drain();
  await f.drainPerformer();
  await f.drainReceipts();

  const order = await f.store.application(id);
  assert.equal(order.summary_id, null);
  const packages = f.calls.filter((call) => call.chat_id === PERFORMER && isMaterialPackage(call));
  assert.equal(packages.length, 1);
  assert.equal(packages[0].chat_id, PERFORMER);
  assert.equal(packages[0].reply_parameters, undefined);
  assert.ok(f.calls.indexOf(packages[0]) < f.calls.findIndex((call) => isOrderSummary(call, PERFORMER, id)));
  assert.deepEqual(packages[0].rich_message.media.map(({ media }) => media.media), files.map(({ fileId }) => fileId));
  const notices = () => f.calls.filter((call) => /^Исполнитель получил заявку/.test(call.text ?? ""));
  assert.equal(notices().length, 0);
  await f.acknowledge(id);
  await f.acknowledge(id);
  await f.drainReceipts();
  assert.equal(notices().length, 1);
  assert.equal(notices()[0].chat_id, CLIENT);
  assert.equal(notices()[0].reply_parameters.message_id, order.data.receipt.summaryMessageId);
});

test("each working recipient gets fifty documents before its numbered summary", async (t) => {
  const f = fixture(t);
  const files = documents(50);
  const id = await submitWithMaterials(f, files);
  await f.drain();
  await f.drainPerformer();
  const order = await f.store.application(id);
  const packages = f.calls.filter((call) => call.chat_id !== CLIENT && isMaterialPackage(call));
  assert.equal(packages.length, 2);
  for (const [recipient, summaryId] of [[OWNER, order.summary_id], [PERFORMER, order.data.performerSummary.messageId]]) {
    const packageCall = packages.find(({ chat_id }) => chat_id === recipient);
    assert.ok(packageCall);
    assert.ok(Number.isSafeInteger(summaryId));
    assert.equal(packageCall.reply_parameters, undefined);
    assert.ok(f.calls.indexOf(packageCall) < f.calls.findIndex((call) => isOrderSummary(call, recipient, id)));
    assert.equal((await f.store.replyRoute(recipient, summaryId)).order_id, id);
    assert.match(packageCall.rich_message.html, new RegExp(`Материалы к заявке №${id}`));
    assert.deepEqual(packageCall.rich_message.media.map(({ media }) => media.type), Array(50).fill("document"));
    assert.deepEqual(packageCall.rich_message.media.map(({ media }) => media.media), files.map((file) => file.fileId));
  }
  const clientPackage = f.calls.find((call) => call.chat_id === CLIENT && isMaterialPackage(call));
  assert.equal(clientPackage.rich_message.media.length, 50);
});

test("a split package resumes after restart and precedes the working summary", async (t) => {
  const f = fixture(t);
  const files = documents(11);
  const id = await submitWithMaterials(f, files);
  const ownerPackage = (params) => params.chat_id === OWNER && isMaterialPackage(params);
  f.rejectOnce("sendRichMessage", ownerPackage, { code: 413, description: "Payload too large" });
  f.rejectOnce("sendDocument", (params) => params.chat_id === OWNER,
    { code: 429, parameters: { retry_after: 5 } });
  for (let step = 0; step < 3; step++) await f.bot.deliverOrder(f.queued.shift().input);
  const progress = await f.store.application(id);
  assert.equal(progress.files_sent, 10);
  assert.equal(progress.summary_id, null);
  f.queued.length = 0;
  f.restart();
  f.advance(30);
  await f.bot.deliverPendingOrders();
  await f.drain();
  await f.drainPerformer();
  const groups = f.calls.filter((call) => call.method === "sendMediaGroup" && call.chat_id === OWNER);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].reply_parameters, undefined);
  assert.match(groups[0].media[0].caption, new RegExp(`Материалы к заявке №${id}`));
  assert.deepEqual(groups[0].media.map(({ media }) => media), files.slice(0, 10).map(({ fileId }) => fileId));
  const singles = f.calls.filter((call) => call.method === "sendDocument" && call.chat_id === OWNER);
  assert.equal(singles.length, 2);
  for (const single of singles) {
    assert.equal(single.document, files[10].fileId);
    assert.equal(single.reply_parameters, undefined);
    assert.match(single.caption, new RegExp(`Материалы к заявке №${id}`));
  }
  assert.ok(f.calls.indexOf(singles.at(-1)) < f.calls.findIndex((call) => isOrderSummary(call, OWNER, id)));
  const performer = f.calls.find((call) => call.chat_id === PERFORMER && isMaterialPackage(call));
  assert.equal(performer.rich_message.media.length, 11);
  assert.ok(f.calls.indexOf(performer) < f.calls.findIndex((call) => isOrderSummary(call, PERFORMER, id)));
});

test("a size rejection splits fifty files into ordered legal albums for each recipient", async (t) => {
  const f = fixture(t);
  const files = documents(50);
  const id = await submitWithMaterials(f, files);
  for (const recipient of [OWNER, PERFORMER]) {
    f.rejectOnce("sendRichMessage", (request) => request.chat_id === recipient && isMaterialPackage(request),
      { code: 413 });
  }
  await f.drain();
  await f.drainPerformer();
  const order = await f.store.application(id);
  for (const [chatId, summaryId] of [[OWNER, order.summary_id], [PERFORMER, order.data.performerSummary.messageId]]) {
    const groups = f.calls.filter((call) => call.method === "sendMediaGroup" && call.chat_id === chatId);
    assert.deepEqual(groups.map(({ media }) => media.length), [10, 10, 10, 10, 10]);
    assert.deepEqual(groups.flatMap(({ media }) => media.map((item) => item.media)), files.map(({ fileId }) => fileId));
    assert.ok(await f.store.replyRoute(chatId, summaryId));
    assert.ok(groups.every((group) => group.media[0].caption.includes(`Материалы к заявке №${id}`)
      && f.calls.indexOf(group) < f.calls.findIndex((call) => isOrderSummary(call, chatId, id))));
  }
});

test("a lost Telegram response is held for verification across restarts", async (t) => {
  const f = fixture(t);
  const id = await submitWithMaterials(f, documents(2));
  f.rejectOnce("sendRichMessage", isMaterialPackage, { code: 0 });
  await f.bot.deliverOrder({ id });
  f.restart();
  f.advance(180);
  await Promise.all([f.bot.deliverOrder({ id }), f.bot.deliverOrder({ id })]);
  await f.drainPerformer();
  const order = await f.store.application(id);
  assert.equal(order.data.ownerSendState, "uncertain");
  assert.equal(order.files_sent, 0);
  assert.equal(f.calls.filter((call) => call.chat_id === OWNER && isMaterialPackage(call)).length, 1);
  assert.equal(order.data.performerSummary.filesSent, 2);
});

test("an expired worker cannot send materials after another worker confirms them", async (t) => {
  const f = fixture(t);
  const id = await submitWithMaterials(f, [{ kind: "photo", fileId: "native-photo", source: 1 }]);
  const download = f.holdNextDownload();
  const expiredWorker = f.bot.deliverOrder({ id });
  await download.started;
  f.advance(121);
  await f.bot.deliverOrder({ id });
  download.release();
  await expiredWorker;
  assert.equal(f.calls.filter((call) => call.chat_id === OWNER && isMaterialPackage(call)).length, 1);
  assert.equal((await f.store.application(id)).files_sent, 1);
});

test("a failed delivery checkpoint saves neither the file offset nor its route", async (t) => {
  const f = fixture(t);
  const id = await submitWithMaterials(f, documents(1));
  f.rejectDatabaseWriteOnce((sql) => sql.includes("files_sent = :files"));
  await assert.rejects(f.bot.deliverOrder({ id }), /fixture database write failure/);
  f.restart();
  f.advance(121);
  await f.bot.deliverOrder({ id });
  assert.equal(f.calls.filter((call) => call.chat_id === OWNER && isMaterialPackage(call)).length, 1);
  const order = await f.store.application(id);
  assert.equal(order.files_sent, 0);
  assert.equal(order.data.ownerSendState, "sending");
  assert.equal(order.summary_id, null);
  assert.ok(!Object.keys(order.data.deliveryReplies ?? {}).some((key) => key.startsWith(`${OWNER}:`)));
});

test("acceptance preserves client summary backoff and provides an isolated reply route", async (t) => {
  const f = fixture(t);
  const id = await submitWithMaterials(f, []);
  await f.drainPerformer();
  f.rejectOnce("sendPhoto", (params) => params.chat_id === CLIENT && params.photo === "summary-file",
    { code: 429, parameters: { retry_after: 120 } });
  await f.bot.deliverReceipt({ id });
  const retryAt = (await f.store.application(id)).data.receipt.dueAt;
  await f.acknowledge(id);
  assert.equal((await f.store.application(id)).data.receipt.dueAt, retryAt);
  const previous = f.calls.length;
  await f.bot.deliverReceipt({ id });
  assert.equal(f.calls.length, previous);
  f.advance(120);
  await f.bot.deliverReceipt({ id });
  await f.bot.deliverReceipt({ id });
  const receipt = (await f.store.application(id)).data.receipt;
  const route = await f.store.replyRoute(CLIENT, receipt.confirmationMessageId);
  assert.equal(route.target_id, PERFORMER);
  assert.equal(route.order_id, id);
  await f.store.selectReply(CLIENT, route);
  await f.bot.message(f.input({ text: "Другой разговор", reply_to_message: { message_id: 1 } }));
  assert.equal(f.calls.filter((call) => call.method === "copyMessage").length, 0);
  await f.bot.message(f.input({ text: "Ответ на подтверждение",
    reply_to_message: { message_id: receipt.confirmationMessageId } }));
  assert.equal(f.calls.filter((call) => call.method === "copyMessage").at(-1).chat_id, PERFORMER);
});

test("two simultaneous clients keep independent working packages and private summaries", async (t) => {
  const f = fixture(t);
  const second = 54321;
  const files = (prefix) => documents(2).map((file) => ({ ...file, fileId: prefix + file.fileId }));
  const firstOrder = await submitWithMaterials(f, files("one-"));
  const secondOrder = await submitWithMaterials(f, files("two-"), second);
  await f.drainReceipts();
  await f.drainPerformer();
  await f.drain();
  const packages = f.calls.filter(isMaterialPackage);
  assert.equal(packages.length, 6);
  for (const [id, clientId, prefix] of [[firstOrder, CLIENT, "one-"], [secondOrder, second, "two-"]]) {
    const order = await f.store.application(id);
    const summary = f.panel(clientId);
    assert.match(summary.caption, new RegExp(`Новая заявка №${id}`));
    assert.doesNotMatch(summary.caption, /👤 Клиент — /);
    const clientPackage = packages.find((call) => call.chat_id === clientId);
    assert.deepEqual(clientPackage.rich_message.media.map(({ media }) => media.media), files(prefix).map(({ fileId }) => fileId));
    for (const [recipient, messageId] of [[OWNER, order.summary_id], [PERFORMER, order.data.performerSummary.messageId]]) {
      const call = packages.find((entry) => entry.chat_id === recipient
        && entry.rich_message.html.includes(`Материалы к заявке №${id}</p>`));
      assert.ok(call);
      assert.equal((await f.store.replyRoute(recipient, messageId)).order_id, id);
      assert.match(call.rich_message.html, new RegExp(`Материалы к заявке №${id}`));
      assert.deepEqual(call.rich_message.media.map(({ media }) => media.media), files(prefix).map(({ fileId }) => fileId));
    }
  }
  const before = f.calls.length;
  const firstSummary = f.panel(CLIENT).message_id;
  for (const action of ["new-order", "relay", "accept"]) {
    await f.bot.callback({ id: `foreign-${action}`, from: { id: second }, data: `${action}:${firstOrder}`,
      message: { message_id: firstSummary, chat: { type: "private", id: second } } });
  }
  assert.equal((await f.store.latest(second)).id, secondOrder);
  assert.deepEqual(f.calls.slice(before).map(({ method }) => method),
    ["answerCallbackQuery", "answerCallbackQuery", "answerCallbackQuery"]);
});

test("new clients and configured staff each start a private form in their own chat", async (t) => {
  const f = fixture(t);
  const first = 48211;
  const second = 58731;
  const chats = [first, second, OWNER, PERFORMER];
  await Promise.all(chats.map((chat) => f.bot.message(f.input({ text: "/start entry" }, chat))));
  const opened = await Promise.all(chats.map((chat) => f.store.latest(chat)));
  assert.equal(new Set(opened.map((row) => row.id)).size, chats.length);
  for (const [index, chat] of chats.entries()) {
    assert.equal(opened[index].client_id, chat);
    assert.equal(opened[index].data.step, "terms");
    assert.equal(f.panel(chat).photo, "welcome-file");
  }

  await f.press("next", undefined, first);
  const firstDraft = await f.store.latest(first);
  const foreign = f.callback("option:mp3", undefined, first);
  const before = f.calls.length;
  await f.bot.callback({ ...foreign, from: { id: second },
    message: { message_id: foreign.message.message_id, chat: { id: second, type: "private" } } });
  assert.deepEqual(f.calls.slice(before).map(({ method }) => method), ["answerCallbackQuery"]);
  assert.deepEqual(await f.store.latest(first), firstDraft);
  assert.deepEqual(await f.store.latest(second), opened[1]);

  await f.press("next", undefined, second);
  await f.bot.message(f.input({ text: "/start@lia_ai_songs_bot" }, second));
  const reset = await f.store.latest(second);
  assert.notEqual(reset.id, opened[1].id);
  assert.deepEqual(reset.data.answers, {});
  assert.equal(f.panel(second).photo, "welcome-file");
  assert.deepEqual(await f.store.latest(first), firstDraft);
  assert.deepEqual(await f.store.latest(OWNER), opened[2]);
  assert.deepEqual(await f.store.latest(PERFORMER), opened[3]);
});

test("file IDs and available original bytes survive packaging across size limits", async (t) => {
  const f = fixture(t);
  const files = [
    { kind: "document", media: "document", fileId: "huge-document", size: 60 * 1024 ** 2, source: 1, caption: "" },
    { kind: "video", media: "video", fileId: "native-large", size: 20 * 1024 ** 2 + 1, source: 2, caption: "" },
    { kind: "video", media: "video", fileId: "native-small", size: 4, name: "original.mov", mimeType: "video/quicktime", source: 3, caption: "" },
  ];
  await submitWithMaterials(f, files);
  await f.drain();
  await f.drainPerformer();
  assert.deepEqual(f.calls.filter(({ method }) => method === "getFileContent").map(({ fileId }) => fileId),
    ["native-small", "native-small", "native-small"]);
  for (const { rich_message: rich } of f.calls.filter(isMaterialPackage)) {
    assert.deepEqual(rich.media.map(({ media }) => media.type), ["document", "video", "document"]);
    assert.equal(rich.media[0].media.media, "huge-document");
    assert.equal(rich.media[1].media.media, "native-large");
    const file = rich.media[2].media.media;
    assert.equal(file.name, "original.mov");
    assert.equal(file.type, "video/quicktime");
    assert.deepEqual([...new Uint8Array(await file.arrayBuffer())], [1, 2, 3]);
  }
});

test("malformed updates and task inputs do not mutate the application or send Telegram messages", async (t) => {
  const f = fixture(t);
  await f.bot.message(f.input({ text: { value: "/start" } }));
  await f.bot.callback({ id: "invalid", from: { id: "12345" }, data: "new-order:1" });
  await f.bot.deliverOrder({ id: "1" });
  await f.bot.deliverReceipt(null);
  assert.deepEqual(f.calls, []);
  assert.equal(await f.store.latest(CLIENT), null);

  await f.begin("mp3");
  const row = await f.store.latest(CLIENT);
  const calls = f.calls.length;
  await f.bot.message(f.input({ document: { file_id: "malformed", file_size: "200" } }));
  assert.equal(f.calls.length, calls);
  assert.deepEqual((await f.store.latest(CLIENT)).data.files, []);
  await assert.rejects(f.store.save(row, { ...row.data, answers: { service: 1 } }), /сохранённые данные/);
  assert.equal((await f.store.latest(CLIENT)).data.answers.service, "mp3");
});

test("native validation checks stored data and rejects invalid requests before Telegram is called", async (t) => {
  const database = openDatabase(":memory:");
  t.after(() => database.close());
  const store = createStore(database);
  const row = await store.open(CLIENT);
  await assert.rejects(store.save(row, { ...row.data, files: [{ kind: "document", source: "1", fileId: "fake" }] }),
    /Некорректные сохранённые данные анкеты/);
  await assert.rejects(store.save(row, row.data, { client: { first_name: false }, now: 0 }), /данные клиента/);
  assert.equal((await store.application(row.id)).version, row.version);

  let sent = 0;
  const api = checkedTelegramApi({ async sendDocument() { sent++; return { message_id: 2 }; } });
  await assert.rejects(api.sendDocument({ chat_id: String(OWNER), document: "stored-id" }), /Некорректный запрос/);
  assert.equal(sent, 0);
  assert.deepEqual(await api.sendDocument({ chat_id: OWNER, document: "stored-id" }), { message_id: 2 });
  assert.equal(sent, 1);
});

test("a client is notified once only after the assigned performer acknowledges that order", async (t) => {
  const f = fixture(t, { materialsEnabled: false });
  await f.begin("mp3");
  await f.press("date:2026-12-25");
  await f.press("submit");
  const { id } = await f.store.latest(CLIENT);
  await f.drain();
  await f.drainPerformer();
  await f.drainReceipts();
  const acknowledged = () => f.calls.filter((call) => call.chat_id === CLIENT && /^Исполнитель получил заявку/.test(call.text ?? ""));
  const order = await f.store.application(id);
  assert.equal(order.data.receipt.confirmationMessageId, undefined);
  assert.equal(acknowledged().length, 0);
  assert.ok(f.panel(CLIENT).reply_markup.inline_keyboard.flat().some(({ text }) => text === "✨ Новый заказ"));
  const performerPanel = f.panel(PERFORMER);
  const accept = performerPanel.reply_markup.inline_keyboard.flat().find(({ text }) => text === "Подтвердить получение");
  assert.ok(accept);
  assert.equal(accept.style, "danger");
  assert.equal(accept.disabled, undefined);
  f.rejectOnce("editMessageReplyMarkup", (request) => request.chat_id === PERFORMER,
    { code: 429, parameters: { retry_after: 2 } });
  const request = (chatId, messageId) => ({
    id: `accept-${chatId}`, from: { id: chatId }, data: accept.callback_data,
    message: { chat: { id: chatId, type: "private" }, message_id: messageId },
  });
  await f.bot.callback(request(OWNER, performerPanel.message_id));
  await f.bot.callback(request(PERFORMER, performerPanel.message_id + 20));
  assert.equal((await f.store.application(id)).data.acceptance, undefined);
  const callback = request(PERFORMER, performerPanel.message_id);
  await Promise.all([f.bot.callback(callback), f.bot.callback(callback)]);
  await f.bot.deliverPerformerSummary({ id });
  assert.equal((await f.store.application(id)).data.acceptance.markupPending, true);
  f.performerJobs.length = 0;
  f.restart();
  f.advance(30);
  await f.bot.deliverPendingPerformerSummaries();
  await f.drainPerformer();
  const status = f.panel(PERFORMER).reply_markup.inline_keyboard.at(-1)[0];
  assert.deepEqual(status, { text: "✅ Подтверждение отправлено", disabled: {}, style: "success" });
  assert.equal((await f.store.application(id)).data.acceptance.markupPending, false);
  await f.bot.deliverPendingReceipts();
  await f.drainReceipts();
  assert.equal(acknowledged().length, 1);
  assert.match(acknowledged()[0].text, new RegExp(`Исполнитель получил заявку №${id}`));
  assert.equal((await f.store.application(id)).data.acceptance.performerId, PERFORMER);
});

test("each chat receives its assigned role summaries in client, performer, owner order", async (t) => {
  for (const roles of [
    { owner: OWNER, performer: PERFORMER },
    { owner: CLIENT, performer: PERFORMER },
    { owner: OWNER, performer: CLIENT },
    { owner: PERFORMER, performer: PERFORMER, sharedSummary: true },
    { owner: CLIENT, performer: CLIENT },
  ]) {
    const f = fixture(t, { ...roles, materialsEnabled: false });
    await f.begin("mp3");
    if (roles.owner === PERFORMER && roles.performer === PERFORMER) {
      const draft = await f.store.latest(CLIENT);
      assert.ok(await f.store.save(draft, { ...draft.data, files: documents(1) }));
    }
    await f.press("date:2026-12-25");
    const submit = f.callback("submit");
    await Promise.all([f.bot.callback(submit), f.bot.callback(submit)]);
    const { id } = await f.store.latest(CLIENT);
    await f.drainReceipts();
    await f.drainPerformer();
    await f.drain();
    const formats = [
      [CLIENT, ["💬 Чат с исполнителем", "✨ Новый заказ"]],
      [roles.performer, ["💬 Чат с клиентом", "Подтвердить получение"]],
    ];
    if (!roles.sharedSummary) formats.push([roles.owner, ["💬 Открыть чат с клиентом"]]);
    for (const chatId of new Set(formats.map(([id]) => id))) {
      const summaries = f.calls.filter((call) => isOrderSummary(call, chatId, id));
      assert.deepEqual(summaries.map((call) => call.reply_markup.inline_keyboard.flat().map(({ text }) => text)),
        formats.filter(([recipient]) => recipient === chatId).map(([, buttons]) => buttons));
      for (const summary of summaries) {
        assert.equal(summary.photo, "summary-file");
        assert.equal(summary.show_caption_above_media, false);
      }
    }
    if (roles.owner === PERFORMER && roles.performer === PERFORMER) {
      const working = f.calls.filter((call) => call.chat_id === PERFORMER && (isMaterialPackage(call) || isOrderSummary(call, PERFORMER, id)));
      assert.deepEqual(working.map((call) => Boolean(isMaterialPackage(call))), [true, false]);
    }
    if (CLIENT === roles.owner || CLIENT === roles.performer) {
      await f.acknowledge(id, roles.performer);
      await f.drainReceipts();
      assert.equal((await f.store.application(id)).data.receipt.confirmationMessageId, undefined);
    }
  }
});

test("a shared chat waits for each summary while retries and restarts recover the next role", async (t) => {
  const f = fixture(t, { owner: CLIENT, performer: CLIENT, materialsEnabled: false });
  await f.begin("mp3");
  await f.press("date:2026-12-25");
  await f.press("submit");
  const { id } = await f.store.latest(CLIENT);
  f.rejectOnce("sendPhoto", (request) => isOrderSummary(request, CLIENT, id),
    { code: 429, parameters: { retry_after: 15 } });
  await f.bot.deliverReceipt({ id });
  const start = f.calls.length;
  await Promise.all([f.bot.deliverOrder({ id }), f.bot.deliverPerformerSummary({ id })]);
  assert.equal(f.calls.length, start);
  f.receiptJobs.length = 0;
  f.restart();
  await f.bot.deliverPendingOrders();
  await f.bot.deliverPendingPerformerSummaries();
  assert.equal(f.queued.length, 0);
  assert.equal(f.performerJobs.length, 0);
  f.advance(15);
  await f.bot.deliverPendingReceipts();
  await f.drainReceipts();
  await f.bot.deliverOrder({ id });
  f.performerJobs.length = 0;
  f.restart();
  await f.bot.deliverPendingPerformerSummaries();
  await f.drainPerformer();
  f.queued.length = 0;
  f.restart();
  await f.bot.deliverPendingOrders();
  await f.drain();
  await Promise.all([f.bot.deliverReceipt({ id }), f.bot.deliverPerformerSummary({ id }), f.bot.deliverOrder({ id })]);
  const saved = await f.store.application(id);
  const summaries = f.calls.slice(start).filter((call) => isOrderSummary(call, CLIENT, id));
  assert.deepEqual(summaries.map((call) => call.reply_markup.inline_keyboard[0][0].text),
    ["💬 Чат с исполнителем", "💬 Чат с клиентом", "💬 Открыть чат с клиентом"]);
  assert.ok(saved.data.receipt.summaryMessageId < saved.data.performerSummary.messageId);
  assert.ok(saved.data.performerSummary.messageId < saved.summary_id);
  assert.equal(saved.due_at, null);
  assert.equal(saved.data.performerSummary.dueAt, null);
});

function fixture(t, { materialsEnabled = true, owner = OWNER, performer = PERFORMER } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "liabot-"));
  const path = join(dir, "test.sqlite3");
  let database = openDatabase(path);
  t.after(() => {
    database.close();
    rmSync(dir, { recursive: true });
  });

  const calls = [];
  const panels = new Map();
  const queued = [];
  const choiceJobs = [];
  const clipUploadJobs = [];
  const clientMaterialJobs = [];
  const receiptJobs = [];
  const performerJobs = [];
  const faults = [];
  let nextDownload;
  let rejectDatabaseWrite;
  let faultQueue = false;
  let currentTime = Date.parse("2026-12-14T15:00:00Z");
  let counter = 4000;
  const api = new Proxy({}, {
    get: (_, method) => async (params) => {
      if (method === "getFileContent") {
        calls.push({ method, fileId: params });
        if (nextDownload) {
          const download = nextDownload;
          nextDownload = null;
          download.start();
          await download.released;
        }
        return new Uint8Array([1, 2, 3]);
      }
      calls.push({ method, ...params });
      const faultIndex = faults.findIndex((fault) => fault.method === method && fault.check(params));
      if (faultIndex !== -1) {
        const [{ error }] = faults.splice(faultIndex, 1);
        throw error;
      }
      if (method === "getChat") return { id: params.chat_id, username: params.chat_id === CLIENT ? "client_example" : undefined };
      if (method === "sendMediaGroup") return params.media.map(() => ({ message_id: ++counter }));
      const editsPanel = ["editMessageText", "editMessageCaption", "editMessageReplyMarkup"].includes(method);
      const message_id = editsPanel ? params.message_id : ++counter;
      if (params.reply_markup?.inline_keyboard?.length) {
        const current = editsPanel ? panels.get(params.chat_id) : undefined;
        panels.set(params.chat_id, {
          ...params, photo: params.photo ?? current?.photo,
          text: params.text ?? params.caption ?? current?.text, message_id,
        });
      }
      return { message_id };
    },
  });
  const tasks = {
    async enqueue(name, input, options) {
      if (name === "advanceChoice") {
        choiceJobs.push({ input, options });
        return;
      }
      if (name === "finishClipUploads") {
        clipUploadJobs.push({ input, options });
        return;
      }
      if (name === "deliverClientMaterials") {
        clientMaterialJobs.push({ input, options });
        return;
      }
      if (name === "deliverReceipt") {
        receiptJobs.push({ input, options });
        return;
      }
      if (name === "deliverPerformerSummary") {
        performerJobs.push({ input, options });
        return;
      }
      if (faultQueue) {
        faultQueue = false;
        throw { type: "TEST_QUEUE_UNAVAILABLE" };
      }
      queued.push({ name, input, options });
    },
  };
  const db = {
    get: (...args) => database.get(...args),
    all: (...args) => database.all(...args),
    run(sql, params) {
      if (rejectDatabaseWrite?.(sql)) {
        rejectDatabaseWrite = null;
        throw new Error("fixture database write failure");
      }
      return database.run(sql, params);
    },
  };
  const store = createStore(db, () => currentTime, materialsEnabled);
  const bot = createBot({
    api, store, tasks, welcomePhoto: () => "welcome-file",
    summaryPhoto: () => "summary-file", clipHintPhoto: () => "clip-hint-file",
    owner, performer, clock: () => currentTime, materialsEnabled,
    makeMaterialFile: (bytes, name, type) => new File([bytes], name, { type }),
  });
  const panel = (chatId = CLIENT) => panels.get(chatId);
  const input = (fields, chatId = CLIENT, type = "private") => ({
    chat: { type, id: chatId }, message_id: ++counter, ...fields,
  });
  const callback = (action, username, chatId = CLIENT) => {
    const message = panel(chatId);
    const keyboard = message.reply_markup.inline_keyboard;
    const calendar = message.text?.includes("К какой дате нужна готовая работа?");
    const styles = calendar ? [undefined, "danger", "primary", "success"] : [undefined, "danger"];
    assert.ok(keyboard.flat().every((b) => styles.includes(b.style)));
    for (const button of keyboard.flat()) {
      assert.doesNotMatch(button.text, /[✓✔☑]/u);
      if (button.text.includes("✅")) {
        assert.ok(calendar);
        assert.equal(button.style, button.callback_data.includes("|month:") ? undefined : "success");
      }
    }
    assert.ok(keyboard.flat().filter((b) => b.text === "➡ Дальше").every((b) => b.style === undefined));
    if (/Условия заказа/.test(message.text ?? "")) {
      assert.ok(!keyboard.flat().some((b) => b.callback_data.endsWith("|home")));
    } else if (!keyboard.flat().some((b) => b.callback_data?.startsWith("new-order:"))) {
      assert.deepEqual(keyboard.at(-1).map((b) => b.text), ["🏠 В начало"]);
    }
    const selected = keyboard.flat()
      .find((b) => b.callback_data?.split("|")[1] === action
        || (action === "new" && /^new-order:\d+$/.test(b.callback_data)));
    assert.ok(selected, `missing button ${action}\n${message.text}`);
    return {
      id: String(++counter), from: { id: chatId, first_name: "Клиент", username },
      message: { chat: { id: chatId, type: "private" }, message_id: message.message_id },
      data: selected.callback_data,
    };
  };
  async function drainClientMaterials() {
    while (clientMaterialJobs.length) {
      const job = clientMaterialJobs.shift();
      currentTime += (job.options?.delay ?? 0) * 1000;
      await bot.deliverClientMaterials(job.input);
    }
  }

  const press = async (action, username, chatId) => {
    await bot.callback(callback(action, username, chatId));
    const job = choiceJobs.shift();
    if (job) {
      currentTime += (job.options?.delay ?? 0) * 1000;
      await bot.advanceChoice(job.input);
    }
    await drainClientMaterials();
  };

  async function begin(service, { duration, currency = "BYN", speed = "normal", chatId = CLIENT, files } = {}) {
    const choose = (action) => press(action, undefined, chatId);
    await bot.message(input({ text: "/start" }, chatId));
    assert.match(panel(chatId).text, /💳 <b>Предоплата<\/b> — 50%/);
    await choose("next");
    const choices = [service, ...(duration ? [duration] : []), currency, speed];
    for (const key of choices) {
      assert.ok(!panel(chatId).reply_markup.inline_keyboard.flat().some((b) => b.callback_data.endsWith("|next")));
      await choose(`option:${key}`);
    }
    assert.equal(panel(chatId).text, "🎉 Какой повод для заказа? Если повода нет, нажмите кнопку «Просто так» или напишите свой повод ниже.");
    for (const text of ["День рождения", "Для мамы Анны", "История о путешествии"]) {
      await bot.message(input({ text }, chatId));
    }
    if (files?.length) {
      const draft = await store.latest(chatId);
      assert.ok(await store.save(draft, { ...draft.data, files }));
    }
    await choose("next");
  }

  return {
    bot, store, panel, input, press, callback, begin, calls, queued, choiceJobs, clipUploadJobs, receiptJobs,
    performerJobs, clientMaterialJobs, drainClientMaterials,
    timestamp: () => currentTime / 1000,
    advance(seconds) { currentTime += seconds * 1000; },
    restart() {
      database.close();
      database = openDatabase(path);
    },
    rejectOnce(method, check, error) { faults.push({ method, check, error }); },
    rejectDatabaseWriteOnce(check) { rejectDatabaseWrite = check; },
    holdNextDownload() {
      const started = Promise.withResolvers();
      const released = Promise.withResolvers();
      nextDownload = { start: started.resolve, released: released.promise };
      return { started: started.promise, release: released.resolve };
    },
    rejectEnqueueOnce() { faultQueue = true; },
    async drain() {
      while (queued.length) {
        const job = queued.shift();
        if (job.options?.delay) currentTime += job.options.delay * 1000;
        assert.equal(job.name, "deliverOrder");
        await bot.deliverOrder(job.input);
      }
    },
    async drainReceipts() {
      while (receiptJobs.length) {
        const job = receiptJobs.shift();
        if (job.options?.delay) currentTime += job.options.delay * 1000;
        await bot.deliverReceipt(job.input);
      }
    },
    async drainPerformer() {
      while (performerJobs.length) {
        const job = performerJobs.shift();
        if (job.options?.delay) currentTime += job.options.delay * 1000;
        await bot.deliverPerformerSummary(job.input);
      }
    },
    async acknowledge(id, chatId = PERFORMER) {
      const { data } = await store.application(id);
      return bot.callback({ id: `ack-${id}`, from: { id: chatId }, data: `accept:${id}`,
        message: { message_id: data.performerSummary.messageId, chat: { id: chatId, type: "private" } } });
    },
  };
}

test("calendar and prices survive restarts and concurrent submission", async (t) => {
  const f = fixture(t);
  await f.begin("cartoon", { duration: "medium", speed: "urgent", currency: "RUB" });
  assert.equal((await f.store.latest(CLIENT)).data.step, "files");
  for (const media of [
    { photo: [{ file_id: "image-1" }] },
    { document: { file_id: "video-1", mime_type: "video/mp4" } },
    { photo: [{ file_id: "image-2" }] },
  ]) {
    await f.bot.message(f.input(media));
  }
  f.restart();
  assert.equal((await f.store.latest(CLIENT)).data.files.length, 3);
  await f.press("next");
  const calendarRows = f.panel().reply_markup.inline_keyboard;
  assert.equal(f.panel().text, "К какой дате нужна готовая работа?\nМеняйте месяц и год стрелками или нажмите на месяц для выбора из списка.");
  assert.deepEqual(calendarRows[0].map((b) => b.text), ["\u2800", "📆 2026", "▶"]);
  assert.deepEqual(calendarRows[0].map((b) => b.callback_data.split("|")[1]), ["noop", "noop", "year:2027"]);
  assert.deepEqual(calendarRows[1].map((b) => b.text), ["\u2800", "📅 Декабрь", "▶"]);
  assert.ok(calendarRows.slice(0, 2).flat().every((b) => b.style === undefined));
  assert.deepEqual(calendarRows[2].map((b) => b.text), ["ПН", "ВТ", "СР", "ЧТ", "ПТ", "СБ", "ВС"]);
  assert.deepEqual(calendarRows[2].map((b) => b.style),
    ["primary", "primary", "primary", "primary", "primary", "danger", "danger"]);
  const emptyCells = [calendarRows[3][0], ...calendarRows.at(-3).slice(-3)];
  assert.deepEqual(emptyCells.map((b) => b.style), ["primary", "primary", "danger", "danger"]);
  for (const cell of emptyCells) {
    assert.equal(cell.text, "\u2800");
    assert.match(cell.callback_data, /\|noop$/);
  }
  // December 2026 starts on Tuesday, so the day number is also the cell index.
  const days = calendarRows.slice(3, -2).flat();
  for (let day = 1; day <= 14; day++) {
    assert.equal(days[day].text, "\u2800");
    assert.equal(days[day].style, calendarRows[2][day % 7].style);
    assert.match(days[day].callback_data, /\|noop$/);
  }
  for (let day = 15; day <= 31; day++) {
    assert.equal(days[day].text, String(day));
    assert.ok(days[day].callback_data.endsWith(`|date:2026-12-${day}`));
  }
  assert.equal(days[15].style, "primary");
  assert.deepEqual(days.slice(19, 21).map((b) => b.style), ["danger", "danger"]);
  const beforeTap = await f.store.latest(CLIENT);
  await f.bot.callback({ ...f.callback("noop"), data: days[14].callback_data });
  assert.deepEqual(await f.store.latest(CLIENT), beforeTap);
  assert.deepEqual(f.panel().reply_markup.inline_keyboard, calendarRows);
  await f.press("month:2027:1");
  assert.deepEqual(f.panel().reply_markup.inline_keyboard[0].map((b) => b.text), ["◀", "📆 2027", "▶"]);
  assert.deepEqual(f.panel().reply_markup.inline_keyboard[3].slice(-3).map((b) => b.text), ["1", "2", "3"]);
  await f.press("year:2026");
  assert.deepEqual((await f.store.latest(CLIENT)).data.dateView, [2026, 12]);
  await f.press("year:2027");
  await f.press("months");
  assert.deepEqual((await f.store.latest(CLIENT)).data.dateView, [2026, 12]);
  await f.press("year:2027");
  const yearPicker = f.panel().reply_markup.inline_keyboard[0];
  assert.deepEqual(yearPicker.map((b) => b.text), ["◀", "📆 2027", "▶"]);
  assert.ok(yearPicker.every((b) => b.style === undefined));
  await f.press("year:2026");
  assert.deepEqual((await f.store.latest(CLIENT)).data.dateView, [2026, 12]);
  assert.equal((await f.store.latest(CLIENT)).data.calendarMode, "months");
  for (let year = 2027; year <= 2040; year++) {
    await f.press(`year:${year}`);
  }
  assert.equal(f.panel().reply_markup.inline_keyboard[0][1].text, "📆 2040");
  assert.match(f.panel().text, /Выберите месяц/);
  await f.bot.callback(f.callback("month:2040:2"));
  assert.equal(f.choiceJobs.length, 0);
  assert.equal(f.panel().reply_markup.inline_keyboard[1][1].text, "📅 Февраль");
  assert.equal((await f.store.latest(CLIENT)).data.calendarMode, "days");
  const date = f.callback("date:2040-02-29");
  await f.bot.callback(date);
  const markedWeek = f.panel().reply_markup.inline_keyboard
    .find((week) => week.some((b) => b.callback_data === date.data));
  assert.equal(markedWeek.length, 7);
  assert.deepEqual(markedWeek.find((b) => b.callback_data === date.data), {
    text: "✅ 29", style: "success", callback_data: date.data,
  });
  assert.equal((await f.store.latest(CLIENT)).data.step, "date");
  const job = f.choiceJobs.shift();
  assert.equal(job.options.delay, 0.1);
  f.advance(0.099);
  await f.bot.advanceChoice(job.input);
  assert.equal((await f.store.latest(CLIENT)).data.step, "date");
  assert.ok(f.panel().reply_markup.inline_keyboard.flat().some((b) => b.text === "✅ 29"));
  f.advance(0.001);
  await f.bot.advanceChoice(job.input);
  f.restart();
  await f.drainClientMaterials();
  assert.equal((await f.store.latest(CLIENT)).data.step, "review");
  assert.match(f.panel().text, /Срок создания песни — 29\.02\.2040\n/);
  assert.match(f.panel().text, /Цена — 4400 ₽/);
  assert.match(f.panel().text, /Предоплата — 2200 ₽/);
  const submission = f.callback("submit", "client_example");
  await Promise.all([f.bot.callback(submission), f.bot.callback(submission)]);
  assert.equal(f.queued.length, 1);
  const order = await f.store.latest(CLIENT);
  assert.deepEqual(order.data.quote, { price: "4400 ₽ (включая 1000 ₽ за срочность)", deposit: "2200 ₽" });
  await Promise.all([f.bot.deliverOrder({ id: order.id }), f.bot.deliverOrder({ id: order.id })]);
  await f.drain();
  const summaries = f.calls.filter((m) => m.method === "sendPhoto" && m.photo === "summary-file" && m.chat_id === OWNER);
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].reply_markup.inline_keyboard[0][0].url, "https://t.me/client_example");
  const files = f.calls.find((m) => m.chat_id === OWNER && isMaterialPackage(m));
  assert.deepEqual(files.rich_message.media.map(({media}) => media.type), ["document", "document", "document"]);
  assert.ok(f.calls.indexOf(files) < f.calls.findIndex((call) => isOrderSummary(call, OWNER, order.id)));
  assert.equal((await f.store.latest(CLIENT)).due_at, null);
  await f.bot.deliverPerformerSummary(f.performerJobs.shift().input);
  await f.drainReceipts();
  await f.press("new");
  assert.equal((await f.store.latest(CLIENT)).data.step, "terms");
  assert.equal((await f.store.application(order.id)).data.step, "sent");
});

test("an open old year picker resumes in the calendar grid", async (t) => {
  const f = fixture(t);
  await f.begin("mp3");
  await f.press("files:skip");
  const oldButton = f.callback("months");
  oldButton.data = oldButton.data.replace(/\|months$/, "|years:2038");
  const draft = await f.store.latest(CLIENT);
  assert.ok(await f.store.save(draft, { ...draft.data, calendarMode: "years", yearPage: 2038 }));
  f.restart();
  await f.bot.callback(oldButton);
  assert.deepEqual(f.panel().reply_markup.inline_keyboard[0].map((b) => b.text), ["\u2800", "📆 2026", "▶"]);
  await f.press("year:2027");
  await f.press("months");
  await f.press("year:2027");
  await f.press("year:2028");
  assert.match(f.panel().text, /Выберите месяц/);
  await f.press("month:2028:2");
  assert.equal(f.panel().reply_markup.inline_keyboard[1][1].text, "📅 Февраль");
  assert.equal((await f.store.latest(CLIENT)).data.calendarMode, "days");

  await f.press("year:2029");
  await f.press("year:2030");
  assert.deepEqual((await f.store.latest(CLIENT)).data.dateView, [2030, 2]);
  await f.press("months");
  assert.deepEqual((await f.store.latest(CLIENT)).data.dateView, [2026, 12]);
  const defaultMonth = f.panel().reply_markup.inline_keyboard.flat().find((b) => b.text === "✅ Декабрь");
  assert.equal(defaultMonth.style, undefined);
  assert.match(defaultMonth.callback_data, /\|month:2026:12$/);
  await f.press("days");
  assert.equal(f.panel().reply_markup.inline_keyboard[1][1].text, "📅 Декабрь");
});

test("month picker shows bookable months like days and rejects a month when its last date expires", async (t) => {
  const f = fixture(t);
  await f.begin("mp3");
  await f.press("files:skip");
  await f.press("months");
  const rows = f.panel().reply_markup.inline_keyboard;
  assert.deepEqual(rows[0].map((b) => b.text), ["\u2800", "📆 2026", "▶"]);
  assert.ok(rows[0].every((b) => b.style === undefined));
  const months = rows.slice(1, 5).flat();
  for (const month of months.slice(0, 11)) {
    assert.equal(month.text, "\u2800");
    assert.match(month.callback_data, /\|noop$/);
    assert.equal(month.style, undefined);
  }
  assert.equal(months[11].text, "✅ Декабрь");
  assert.equal(months[11].style, undefined);
  const beforeTap = await f.store.latest(CLIENT);
  await f.bot.callback({ ...f.callback("noop"), data: months[10].callback_data });
  assert.deepEqual(await f.store.latest(CLIENT), beforeTap);
  assert.deepEqual(f.panel().reply_markup.inline_keyboard, rows);
  const december = f.callback("month:2026:12");
  f.advance(17 * 86400);
  await f.bot.callback(december);
  assert.equal((await f.store.latest(CLIENT)).data.calendarMode, "months");
  await f.press("days");
  await f.press("months");
  const expiredDecember = f.panel().reply_markup.inline_keyboard[4][2];
  assert.equal(expiredDecember.text, "\u2800");
  assert.equal(expiredDecember.style, undefined);
  assert.match(expiredDecember.callback_data, /\|noop$/);

  await f.press("year:2027");
  assert.equal(f.panel().reply_markup.inline_keyboard[1][0].text, "● Январь");
  await f.bot.callback(f.callback("month:2027:1"));
  assert.equal(f.choiceJobs.length, 0);
  assert.equal((await f.store.latest(CLIENT)).data.calendarMode, "days");
  assert.equal(f.panel().reply_markup.inline_keyboard[1][1].text, "📅 Январь");
});

test("changing service clears incompatible duration and files", async (t) => {
  const f = fixture(t);
  await f.begin("cartoon", { duration: "short" });
  const draft = await f.store.latest(CLIENT);
  assert.ok(await f.store.save(draft, {
    ...draft.data, files: [{ source: 1, kind: "photo", media: "image", fileId: "image" }],
  }));
  for (let i = 0; i < 8; i++) await f.press("back");
  assert.equal((await f.store.latest(CLIENT)).data.step, "service");
  assert.equal((await f.store.latest(CLIENT)).data.answers.service, undefined);
  await f.press("option:cartoon");
  assert.equal((await f.store.latest(CLIENT)).data.files.length, 1);
  await f.press("back");
  await f.press("option:mp3");
  const currencyLabels = () => f.panel().reply_markup.inline_keyboard.slice(0, 2).map((row) => row.map((b) => b.text));
  const expectedCurrencies = [["🇧🇾 Белорусские руб"], ["🇷🇺 Российские руб"]];
  assert.deepEqual(currencyLabels(), expectedCurrencies);
  await f.press("option:BYN");
  await f.press("back");
  assert.equal((await f.store.latest(CLIENT)).data.answers.currency, undefined);
  assert.deepEqual(currencyLabels(), expectedCurrencies);
  await f.press("option:BYN");
  await f.press("option:normal");
  await f.bot.message(f.input({ text: "День рождения" }));
  await f.bot.message(f.input({ text: "Для мамы Анны" }));
  await f.bot.message(f.input({ text: "История о путешествии" }));
  await f.press("next");
  await f.press("files:skip");
  for (const day of [13, 14]) {
    const query = f.callback("date:2026-12-19");
    await f.bot.callback({ ...query, data: query.data.replace(/19$/, String(day)) });
    assert.equal((await f.store.latest(CLIENT)).data.step, "date");
    assert.match(f.calls.at(-1).text, /Эта дата недоступна/);
  }
  await f.press("date:2026-12-19");
  assert.match(f.panel().text, /Предоплата — 35 BYN/);
  assert.match(f.panel().text, /Срок создания песни — 19\.12\.2026\n/);
  await f.press("submit");
  const { data } = await f.store.latest(CLIENT);
  assert.deepEqual(data.files, []);
  assert.equal(data.answers.duration, undefined);
  assert.equal(data.answers.time, undefined);
});

test("cartoon reference uploads open after wishes and when going back from the calendar", async (t) => {
  const f = fixture(t);
  await f.begin("cartoon", { duration: "short" });
  assert.match(f.panel().text, /^ℹ️ Нажмите на скрепку внизу/);
  await f.bot.message(f.input({ photo: [{ file_id: "reference-photo" }] }));
  await f.bot.message(f.input({ video: { file_id: "reference-video" } }));
  assert.deepEqual((await f.store.latest(CLIENT)).data.files.map((file) => file.fileId),
    ["reference-photo", "reference-video"]);
  assert.match(f.panel().text, /Всего — 2/);
  await f.press("next");
  assert.match(f.panel().text, /^К какой дате нужна готовая работа\?/);
  await f.press("back");
  assert.match(f.panel().text, /^ℹ️ Нажмите на скрепку внизу/);
  assert.deepEqual((await f.store.latest(CLIENT)).data.files.map((file) => file.fileId),
    ["reference-photo", "reference-video"]);
  await f.press("back");
  assert.equal((await f.store.latest(CLIENT)).data.step, "wishes");
  await f.bot.callback(f.callback("wishes:skip"));
  const pending = await f.store.latest(CLIENT);
  assert.equal(pending.data.pending.next.step, "files");
  const job = f.choiceJobs.shift();
  f.advance(job.options.delay);
  f.restart();
  await f.bot.advanceChoice(job.input);
  assert.match(f.panel().text, /^ℹ️ Нажмите на скрепку внизу/);
  await f.press("back");
  await f.bot.message(f.input({ text: "Лирическая" }));
  assert.match(f.panel().text, /^ℹ️ Нажмите на скрепку внизу/);
});

test("a deadline that becomes today in Minsk is rejected at submission", async (t) => {
  const f = fixture(t);
  await f.begin("mp3");
  await f.press("files:skip");
  await f.press("date:2026-12-15");
  f.advance(Date.parse("2026-12-14T21:00:00Z") / 1000 - f.timestamp());
  await f.press("submit");
  assert.match(f.calls.at(-1).text, /Сегодня и прошедшие даты недоступны/);
  assert.equal(f.queued.length, 0);
  await f.press("back");
  const today = f.panel().reply_markup.inline_keyboard[5][1]; // Tuesday, December 15
  assert.equal(today.text, "\u2800");
  assert.equal(today.style, "primary");
  assert.match(today.callback_data, /\|noop$/);
  await f.press("date:2026-12-16");
  assert.match(f.panel().text, /Срок создания песни — 16\.12\.2026\n/);
});

test("drafts from the old time picker resume at review", async (t) => {
  const f = fixture(t);
  await f.begin("mp3");
  await f.press("files:skip");
  await f.bot.callback(f.callback("date:2026-12-19"));
  const pending = await f.store.latest(CLIENT);
  pending.data.pending.next.step = "time";
  assert.ok(await f.store.save(pending, pending.data));
  const job = f.choiceJobs.shift();
  f.advance(job.options.delay);
  await f.bot.advanceChoice(job.input);
  assert.equal(f.panel().photo, "summary-file");
  assert.match(f.panel().caption, /^👉 Обязательно проверьте заявку перед отправкой\n\n/);

  const oldButton = f.callback("submit");
  oldButton.data = oldButton.data.replace(/\|submit$/, "|hour:19");
  const review = await f.store.latest(CLIENT);
  review.data.step = "time";
  review.data.reviewImageId = review.panel_id - 1;
  review.data.reviewImageVersion = 1;
  assert.ok(await f.store.save(review, review.data));
  f.restart();
  const start = f.calls.length;
  await f.bot.callback(oldButton);
  assert.ok(f.calls.slice(start).some((call) => call.method === "sendPhoto" && call.photo === "summary-file"
    && call.caption.startsWith("👉 Обязательно проверьте заявку перед отправкой\n\n")));
  assert.ok(f.calls.slice(start).some((call) => call.method === "deleteMessages"
    && call.message_ids.includes(review.data.reviewImageId)));
  assert.match(f.panel().text, /Срок создания песни — 19\.12\.2026\n/);
  assert.ok(f.calls.some((call) => call.callback_query_id === oldButton.id && call.text.includes("устарела")));
  await f.press("back");
  assert.equal((await f.store.latest(CLIENT)).data.step, "date");
  assert.doesNotMatch(f.panel().text, /Выбрано/);
});

test("scheduled retry restores delivery and the owner can reply if the ID link is rejected", async (t) => {
  const f = fixture(t);
  await f.begin("slideshow", { currency: "RUB" });
  await f.press("files:skip");
  await f.press("date:2026-12-28");
  assert.match(f.panel().text, /Цена — По согласованию/);
  f.rejectEnqueueOnce();
  await f.press("submit");
  assert.deepEqual(f.queued, []);
  const { id } = await f.store.latest(CLIENT);
  f.restart();
  await f.bot.deliverPendingOrders();
  assert.equal(f.queued[0].input.id, id);
  f.rejectOnce("sendPhoto", (p) => p.chat_id === OWNER, { code: 403 });
  await f.bot.deliverOrder(f.queued.shift().input);
  assert.equal(f.queued[0].options.delay, 300);
  assert.deepEqual(await f.store.due(f.timestamp()), []);
  f.rejectOnce("getChat", () => true, { code: 400 });
  f.rejectOnce("sendPhoto", (p) => p.reply_markup?.inline_keyboard[0][0].url?.startsWith("tg://"),
    { code: 400, description: "BUTTON_URL_INVALID" });
  await f.drain();
  const { summary_id } = await f.store.latest(CLIENT);
  assert.ok(summary_id);
  await f.bot.message(f.input({ text: "Добрый день!", reply_to_message: { message_id: summary_id } }, OWNER));
  const forwarded = f.calls.find((m) => m.method === "copyMessage");
  const heading = forwarded.reply_parameters.message_id;
  await f.bot.message(f.input({ text: "Здравствуйте!", reply_to_message: { message_id: heading } }));
  assert.deepEqual(f.calls.filter((m) => m.method === "copyMessage")
    .map((m) => [m.from_chat_id, m.chat_id]), [[OWNER, CLIENT], [CLIENT, OWNER]]);
});

test("a full review preserves bold answers and its working summary keeps the illustration inline", async (t) => {
  const f = fixture(t);
  await f.begin("cartoon", { duration: "long" });
  const draft = await f.store.latest(CLIENT);
  const story = "🎶 <история> " + "я".repeat(1350);
  assert.ok(await f.store.save(draft, { ...draft.data, answers: { ...draft.data.answers, story } }));
  await f.press("files:skip");
  await f.press("date:2026-12-19");

  const review = f.panel();
  const boldValues = ({ text, entities }) => entities.map((entity) => {
    assert.equal(entity.type, "bold");
    return text.slice(entity.offset, entity.offset + entity.length);
  });
  assert.deepEqual(boldValues(review).slice(0, 3), [
    "До запрошенного Вами срока создания песни - меньше недели.",
    "Мультфильм + песня, 2–2,5 мин",
    "19.12.2026",
  ]);
  assert.ok(review.text.includes([
    "⏱️ Заказ — обычный", "", "💰 Цена — 150 BYN", "💳 Предоплата — 75 BYN", "💱 Валюта — BYN", "", "🎉 Повод — ",
  ].join("\n")));
  assert.match(review.text, /👤 Для кого — [^\n]+\n\n📝 История — /);
  assert.ok(boldValues(review).includes(story));
  assert.ok(review.text.includes(`📝 История — ${story}\n\n🎵 Пожелания — `));
  const image = f.calls.find((m) => m.chat_id === CLIENT && m.photo === "summary-file");
  assert.equal(image.caption, "👉 Обязательно проверьте заявку перед отправкой");
  assert.deepEqual(boldValues({ text: image.caption, entities: image.caption_entities }),
    ["Обязательно проверьте заявку перед отправкой"]);
  assert.ok(f.calls.indexOf(image) < f.calls.findIndex((call) => call.text === review.text));
  assert.doesNotMatch(review.text, /Обязательно проверьте заявку/);
  const reviewImageId = (await f.store.latest(CLIENT)).data.reviewImageId;
  assert.ok(reviewImageId);

  await f.press("submit", "client_example");
  await f.drainReceipts();
  assert.ok(f.calls.some((m) => m.method === "deleteMessages" && m.message_ids.includes(reviewImageId)));
  f.rejectOnce("sendRichMessage", (p) => p.chat_id === OWNER, { code: 502 });
  await f.bot.deliverOrder(f.queued.shift().input);
  f.restart();
  await f.drain();
  const { summary_id, id } = await f.store.latest(CLIENT);
  const sent = f.calls.findLast((m) => m.chat_id === OWNER && m.method === "sendRichMessage");
  assert.ok(sent.rich_message.html.length > 1024);
  assert.equal(sent.rich_message.html.match(/<\/b><br><br>(?:🎁 Услуга|💰 Цена|🎉 Повод|📝 История) — /g)?.length, 4);
  assert.ok(sent.rich_message.html.includes(`<b>🎶 &lt;история&gt; ${"я".repeat(1350)}</b>`));
  assert.deepEqual(sent.rich_message.media.map(({ media }) => media.media), ["summary-file"]);
  assert.equal(sent.reply_markup.inline_keyboard[0][0].url, "https://t.me/client_example");
  assert.ok(summary_id);
  assert.equal(f.calls.filter((m) => m.chat_id === OWNER && m.photo === "summary-file").length, 0);
  assert.equal((await f.store.application(id)).due_at, null);
});

test("the review uses the low illustration and a single caption with the heading, summary and controls", async (t) => {
  const f = fixture(t);
  await f.bot.message(f.input({ text: "/start" }));
  for (const action of ["next", "option:photo", "option:BYN", "option:normal", "occasion:february_23", "recipient:none"]) {
    await f.press(action);
  }
  const story = f.panel().text;
  await f.bot.message(f.input({ text: story }));
  await f.press("wishes:rock");
  await f.bot.message(f.input({ photo: [{ file_id: "one-photo" }] }));
  await f.press("next");
  const start = f.calls.length;
  await f.press("date:2026-12-25");

  const review = f.panel();
  assert.equal(review.photo, "summary-file");
  assert.equal(review.caption, [
    "👉 Обязательно проверьте заявку перед отправкой", "",
    "🎁 Услуга — Песня + видео с одной фотографией", "📅 Срок создания песни — 25.12.2026", "⏱️ Заказ — обычный", "",
    "💰 Цена — 95 BYN", "💳 Предоплата — 47,5 BYN", "💱 Валюта — BYN", "",
    "🎉 Повод — 23 Февраля", "👤 Для кого — Просто так", "",
    `📝 История — ${story}`, "", "🎵 Пожелания — Рок", "📎 Материалы — 1", "",
    "Анкета принята. Отправьте анкету исполнителю. Исполнитель подтвердит, сможет ли он выполнить работу к указанному сроку.",
  ].join("\n"));
  assert.deepEqual(review.caption_entities.map(({ type, offset, length }) => {
    assert.equal(type, "bold");
    return review.caption.slice(offset, offset + length);
  }), ["Обязательно проверьте заявку перед отправкой", "Песня + видео с одной фотографией", "25.12.2026",
    "обычный", "95 BYN", "47,5 BYN", "BYN", "23 Февраля", "Просто так", story, "Рок", "1"]);
  assert.ok(f.callback("submit"));
  assert.deepEqual(f.calls.slice(start).filter((call) => ["sendPhoto", "sendMessage"].includes(call.method))
    .map((call) => call.caption), [review.caption]);

  await f.bot.message(f.input({ text: "Можно отправлять?" }));
  assert.equal(f.panel().message_id, review.message_id);
  assert.match(f.calls.at(-1).caption, /^👉 Обязательно проверьте заявку перед отправкой\n\n/);
  assert.equal(f.calls.at(-1).method, "editMessageCaption");
  await f.press("back");
  assert.match(f.panel().text, /К какой дате нужна готовая работа/);
  assert.ok(f.calls.at(-1).message_ids.includes(review.message_id));
});

test("the performer receives a separate client summary once their Telegram chat is available", async (t) => {
  const f = fixture(t);
  await f.begin("photo");
  await f.bot.message(f.input({ photo: [{ file_id: "client-photo" }] }));
  await f.press("next");
  await f.press("date:2026-12-28");
  const submit = f.callback("submit", "client_example");
  await Promise.all([f.bot.callback(submit), f.bot.callback(submit)]);
  const order = await f.store.latest(CLIENT);
  assert.equal(order.data.performerSummary.recipientId, PERFORMER);
  assert.equal(f.performerJobs.length, 1);
  f.rejectOnce("sendRichMessage", (params) => params.chat_id === PERFORMER && isMaterialPackage(params),
    { code: 400, description: "Bad Request: chat not found" });
  await f.bot.deliverPerformerSummary(f.performerJobs.shift().input);
  assert.equal(f.performerJobs.at(-1).options.delay, 300);
  assert.equal((await f.store.application(order.id)).data.performerSummary.waitingForStart, true);

  await f.drain();
  assert.ok(f.calls.some((m) => m.chat_id === OWNER && isMaterialPackage(m)));
  await f.drainReceipts();
  assert.ok(!f.calls.some((call) => call.chat_id === CLIENT && /^Заявка №/.test(call.text ?? "")));
  const summaryMessageId = (await f.store.application(order.id)).data.receipt.summaryMessageId;
  await f.bot.message(f.input({ text: "/start" }));
  f.restart();
  f.performerJobs.length = 0;
  await f.bot.message(f.input({ text: "/start" }, PERFORMER));
  assert.equal(f.performerJobs.length, 1);

  const start = f.calls.length;
  const { input } = f.performerJobs.shift();
  await Promise.all([f.bot.deliverPerformerSummary(input), f.bot.deliverPerformerSummary(input)]);
  await f.drainPerformer();
  const sent = f.calls.slice(start).filter((call) => call.chat_id === PERFORMER);
  assert.equal(sent.length, 2);
  const [materials, summary] = sent;
  assert.ok(isMaterialPackage(materials));
  assert.equal(summary.method, "sendPhoto");
  assert.equal(summary.photo, "summary-file");
  assert.match(summary.caption, new RegExp(`^<b>Новая заявка №${order.id}</b>`));
  assert.match(summary.caption, /Клиент — <b>Клиент \(@client_example\)<\/b>/);
  assert.match(summary.caption, /История о путешествии/);
  assert.match(summary.caption, /📎 Материалы — <b>1<\/b>/);
  assert.match(summary.caption, /Чтобы открыть личный чат, нажмите «Чат с клиентом»/);
  assert.equal(summary.reply_markup.inline_keyboard[0][0].url, "https://t.me/client_example");
  assert.equal(summary.reply_markup.inline_keyboard[0][0].text, "💬 Чат с клиентом");
  const delivered = (await f.store.application(order.id)).data.performerSummary;
  assert.equal(delivered.dueAt, null);
  assert.equal((await f.store.replyRoute(PERFORMER, delivered.messageId)).target_id, CLIENT);
  await f.acknowledge(order.id);
  await f.drainReceipts();
  const confirmations = f.calls.filter((call) => call.chat_id === CLIENT && /^Исполнитель получил заявку №/.test(call.text ?? ""));
  assert.equal(confirmations.length, 1);
  assert.equal(confirmations[0].reply_parameters.message_id, summaryMessageId);
  assert.equal((await f.store.latest(CLIENT)).data.step, "terms");

  const openChat = (chatId, message_id, id = order.id, action = "relay") => f.bot.callback({
    id: String(chatId), from: { id: chatId }, data: `${action}:${id}`,
    message: { message_id, chat: { type: "private", id: chatId } },
  });
  await openChat(CLIENT, summaryMessageId, order.id, "chat");
  assert.equal(f.calls.at(-2).reply_markup.inline_keyboard[0][0].url, `tg://user?id=${PERFORMER}`);
  const chatStart = f.calls.length;
  await openChat(PERFORMER, delivered.messageId, order.id + 1);
  assert.match(f.calls.at(-1).text, /недоступна/);
  await openChat(CLIENT, summaryMessageId);
  await openChat(PERFORMER, delivered.messageId);
  assert.deepEqual(f.calls.slice(chatStart).map((call) => call.method), Array(3).fill("answerCallbackQuery"));
  f.restart();
  await f.bot.message(f.input({ text: "Здравствуйте!" }));
  await f.bot.message(f.input({ text: "Добрый день!" }, PERFORMER));
  const messages = f.calls.slice(chatStart).filter((call) => call.method === "copyMessage");
  assert.deepEqual(messages.map((call) => [call.from_chat_id, call.chat_id]), [[CLIENT, PERFORMER], [PERFORMER, CLIENT]]);
});

test("an owner ordering as a client gets the client summary before the owner copy", async (t) => {
  const f = fixture(t, { owner: CLIENT, materialsEnabled: false });
  await f.begin("mp3");
  await f.press("date:2026-12-28");
  const start = f.calls.length;
  await f.press("submit");
  const order = await f.store.latest(CLIENT);
  assert.equal(f.queued.length, 0);
  await f.bot.deliverOrder({ id: order.id });
  assert.equal(f.calls.slice(start).filter((call) => isOrderSummary(call, CLIENT, order.id)).length, 0);
  await f.bot.deliverPerformerSummary(f.performerJobs.shift().input);
  await f.drainReceipts();
  await f.drain();
  const sent = f.calls.slice(start).filter((m) => ["sendMessage", "sendPhoto", "sendRichMessage"].includes(m.method));
  const client = sent.filter((m) => m.chat_id === CLIENT);
  assert.deepEqual(client.map((m) => m.method), ["sendPhoto", "sendPhoto"]);
  assert.equal(client[0].reply_markup.inline_keyboard[0][0].text, "💬 Чат с исполнителем");
  assert.equal(client[0].reply_markup.inline_keyboard[1][0].text, "✨ Новый заказ");
  assert.equal(client[1].reply_markup.inline_keyboard[0][0].text, "💬 Открыть чат с клиентом");
  const performer = sent.filter((m) => m.chat_id === PERFORMER);
  assert.equal(performer.length, 1);
  assert.equal(performer[0].reply_markup.inline_keyboard[0][0].text, "💬 Чат с клиентом");
});

test("price table agrees with the brief and the photo package accepts multiple reference photos", async (t) => {
  assert.deepEqual(["mp3", "photo", "clip"].map((key) => [SERVICES[key].BYN, SERVICES[key].RUB]),
    [[70, 2000], [95, 3000], [120, 3800]]);
  assert.deepEqual(Object.values(DURATIONS).map((item) => [item.BYN, item.RUB]),
    [[85, 2800], [120, 3400], [150, 4200], [180, 5000]]);
  const f = fixture(t);
  await f.begin("photo");
  const older = f.input({ photo: [{ file_id: "old" }] });
  const newer = f.input({ photo: [{ file_id: "new" }] });
  await f.bot.message(newer);
  await f.bot.message(older);
  assert.deepEqual((await f.store.latest(CLIENT)).data.files.map((file) => file.fileId), ["old", "new"]);
  for (const action of ["next", "date:2026-12-31"]) await f.press(action);
  assert.match(f.panel().text, /Предоплата — 47,5 BYN/);
});

test("the illustrated client summary survives a retry of the performer's acknowledgement", async (t) => {
  const f = fixture(t);
  await f.begin("clip", { speed: "urgent", currency: "RUB" });
  for (const item of [
    { photo: [{ file_id: "clip-photo" }] },
    { video: { file_id: "clip-video", file_name: "Кадр.mov", mime_type: "video/quicktime" } },
    { document: { file_id: "source-document", file_name: "image.png", mime_type: "image/png" } },
  ]) await f.bot.message(f.input(item));
  await f.press("next");
  await f.press("date:2026-12-31");
  const review = f.panel().message_id;
  const start = f.calls.length;
  await f.press("submit", "client_example");
  const { id } = await f.store.latest(CLIENT);
  assert.equal(f.panel().message_id, review);
  await f.drainReceipts();
  assert.deepEqual(await f.store.dueReceipts(f.timestamp()), []);
  assert.ok(!f.calls.slice(start).some((call) => call.chat_id === CLIENT && call.method === "sendMessage"));
  await f.drainPerformer();
  await f.acknowledge(id);
  f.rejectOnce("sendMessage", (p) => p.chat_id === CLIENT, { code: 502 });
  await f.bot.deliverReceipt(f.receiptJobs.shift().input);
  assert.notEqual((await f.store.application(id)).data.receipt.dueAt, null);
  const retry = f.calls.length;
  f.advance(5);
  f.receiptJobs.length = 0;
  f.restart();
  await f.bot.deliverPendingReceipts();
  assert.equal(f.receiptJobs.length, 1);
  await f.drainReceipts();

  const outgoing = f.calls.slice(start).filter((call) => call.chat_id === CLIENT);
  const summaries = outgoing.filter((call) => call.method === "sendPhoto");
  assert.equal(summaries.length, 1);
  const [summary] = summaries;
  assert.equal(summary.photo, "summary-file");
  assert.equal(summary.parse_mode, "HTML");
  assert.equal(summary.caption_entities, undefined);
  assert.match(summary.caption, new RegExp(`^<b>Новая заявка №${id}</b>`));
  assert.doesNotMatch(summary.caption, /👤 Клиент — /);
  assert.match(summary.caption, /💰 Цена — <b>4800 ₽ \(включая 1000 ₽ за срочность\)<\/b>\n💳 Предоплата — <b>2400 ₽<\/b>/);
  assert.match(summary.caption, /📎 Материалы — <b>3<\/b>\n\nУсловия приняты/);
  assert.ok(summary.caption.endsWith(
    "Условия приняты. Исполнитель подтвердит, сможет ли выполнить работу к указанному сроку.\n\n"
    + "Чтобы открыть личный чат, нажмите «Чат с исполнителем» под этой сводкой.",
  ));
  assert.equal(summary.reply_markup.inline_keyboard[0][0].url, `tg://user?id=${PERFORMER}`);
  assert.equal(summary.reply_markup.inline_keyboard[0][0].text, "💬 Чат с исполнителем");
  const afterRetry = f.calls.slice(retry).filter((call) => call.chat_id === CLIENT);
  assert.deepEqual(afterRetry.map((call) => call.method), ["sendMessage"]);
  assert.equal(afterRetry[0].text,
    `Исполнитель получил заявку №${id}. Срок и предоплату он подтвердит в переписке.`);
  assert.deepEqual(summary.reply_markup.inline_keyboard.flat().map((b) => b.text), ["💬 Чат с исполнителем", "✨ Новый заказ"]);
  assert.ok(!outgoing.some((call) => ["getFileContent", "sendDocument", "sendVideo", "copyMessage"].includes(call.method)));
  assert.equal((await f.store.latest(CLIENT)).data.receipt.dueAt, null);
  assert.ok(outgoing.some((call) => call.method === "deleteMessages" && call.message_ids.includes(review)));
  await f.press("new");
  const next = await f.store.latest(CLIENT);
  assert.notEqual(next.id, id);
  assert.equal(next.data.step, "terms");
  assert.deepEqual(next.data.answers, {});
});

test("long final summaries include all answers and the image in one rich message, even without attachments", async (t) => {
  const f = fixture(t, { materialsEnabled: false });
  await f.begin("mp3");
  const draft = await f.store.latest(CLIENT);
  const story = "<script>&\n🎶" + "я".repeat(1380);
  assert.ok(await f.store.save(draft, { ...draft.data, answers: { ...draft.data.answers, story } }));
  await f.press("date:2026-12-31");
  const start = f.calls.length;
  await f.press("submit");
  await f.drainReceipts();
  await f.bot.deliverPerformerSummary(f.performerJobs.shift().input);
  await f.drainReceipts();
  const outgoing = f.calls.slice(start)
    .filter((call) => ["sendRichMessage", "sendPhoto", "sendMessage"].includes(call.method));
  assert.deepEqual(outgoing.map((call) => [call.chat_id, call.method]),
    [[CLIENT, "sendRichMessage"], [PERFORMER, "sendRichMessage"]]);
  for (const { rich_message: rich } of outgoing.slice(0, 2)) {
    assert.match(rich.html, /^<img src="tg:\/\/photo\?id=summary"\/><p><b>Новая заявка/);
    assert.ok(rich.html.includes(`<b>&lt;script&gt;&amp;<br>🎶${"я".repeat(1380)}</b>`));
    assert.match(rich.html, /📎 Материалы — <b>0<\/b>/);
    assert.deepEqual(rich.media, [{ id: "summary", media: { type: "photo", media: "summary-file" } }]);
  }
  assert.ok(f.panel().reply_markup.inline_keyboard.flat().some(({text}) => text === "✨ Новый заказ"));
});

test("the local Bot API can download and upload a photo as a multipart document", async () => {
  const photo = new Uint8Array([255, 216, 255, 217]);
  const api = telegramApi("111:fixture", async (url, request) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/getFile")) {
      assert.deepEqual(JSON.parse(request.body), { file_id: "photo" });
      return Response.json({ ok: true, result: { file_path: "photos/file_1.jpg" } });
    }
    if (path.endsWith("/photos/file_1.jpg")) return new Response(photo);
    assert.ok(path.endsWith("/sendDocument"));
    assert.ok(request.body instanceof FormData);
    assert.equal(request.body.get("chat_id"), String(CLIENT));
    const document = request.body.get("document");
    assert.equal(document.name, "Фото.jpg");
    assert.equal(document.type, "image/jpeg");
    assert.deepEqual(new Uint8Array(await document.arrayBuffer()), photo);
    return Response.json({ ok: true, result: { message_id: 9 } });
  });
  const bytes = await api.getFileContent("photo");
  const sent = await api.sendDocument({ chat_id: CLIENT, document: new File([bytes], "Фото.jpg", { type: "image/jpeg" }) });
  assert.equal(sent.message_id, 9);
});

test("the local Bot API uploads the illustration inside a rich message", async () => {
  const photo = new File([new Uint8Array([255, 216, 255, 217])], "summary.jpg", { type: "image/jpeg" });
  const api = telegramApi("111:fixture", async (url, { body }) => {
    assert.ok(new URL(url).pathname.endsWith("/sendRichMessage"));
    assert.ok(body instanceof FormData);
    assert.equal(body.get("chat_id"), String(CLIENT));
    const rich = JSON.parse(body.get("rich_message"));
    assert.equal(rich.media[0].media.media, "attach://rich_media_0");
    assert.equal(body.get("rich_media_0").name, photo.name);
    assert.equal(body.get("rich_media_0").size, photo.size);
    return Response.json({ ok: true, result: { message_id: 9 } });
  });
  const sent = await api.sendRichMessage({
    chat_id: CLIENT,
    rich_message: {
      html: '<img src="tg://photo?id=summary"/><p>Новая заявка</p>',
      media: [{ id: "summary", media: { type: "photo", media: photo } }],
    },
  });
  assert.equal(sent.message_id, 9);
});

test("old buttons and group updates cannot advance a private form", async (t) => {
  const f = fixture(t);
  await f.bot.message(f.input({ text: "/start" }, CLIENT, "group"));
  assert.equal(await f.store.latest(CLIENT), null);
  await f.bot.message(f.input({ text: "/start" }));
  const old = f.callback("next");
  await f.bot.callback(old);
  await f.bot.callback(old);
  assert.equal((await f.store.latest(CLIENT)).data.step, "service");
  assert.ok(f.calls.some((m) => m.method === "answerCallbackQuery" && m.text?.includes("устарела")));
});

test("local Bot API transport polls messages and callbacks and acknowledges offsets", async (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const shutdown = new AbortController();
  const requests = [];
  let data;
  let optionData;
  let markedAt;
  let switchedAt;
  const api = telegramApi("111:fixture", async (url, request) => {
    const method = new URL(url).pathname.split("/").at(-1);
    const params = request.body instanceof FormData ? Object.fromEntries(request.body) : JSON.parse(request.body);
    requests.push({ method, params });
    let result;
    switch (method) {
      case "getMe": result = { username: "fixture_bot" }; break;
      case "getWebhookInfo": result = {}; break;
      case "getUpdates":
        if (params.offset === undefined) {
          result = [{ update_id: 100, message: { chat: { id: CLIENT, type: "private" }, message_id: 12, text: "/start" } }];
        } else if (params.offset === 101) {
          result = [{
            update_id: 101,
            callback_query: {
              id: "callback", data, from: { id: CLIENT },
              message: { chat: { id: CLIENT, type: "private" }, message_id: 13 },
            },
          }];
        } else if (params.offset === 102) {
          result = [{
            update_id: 102,
            callback_query: {
              id: "choice", data: optionData, from: { id: CLIENT },
              message: { chat: { id: CLIENT, type: "private" }, message_id: 14 },
            },
          }];
        } else {
          if (!request.signal.aborted) {
            await new Promise((resolve) => request.signal.addEventListener("abort", resolve, { once: true }));
          }
          result = [];
        }
        break;
      case "sendPhoto":
        assert.equal(params.photo.name, "lia-songs-welcome.jpg");
        assert.equal(params.photo.type, "image/jpeg");
        assert.deepEqual(new Uint8Array(await params.photo.slice(0, 3).arrayBuffer()), Uint8Array.of(0xff, 0xd8, 0xff));
        assert.ok(params.caption.startsWith("<b>🎁 Здравствуйте!</b> Здесь можно заказать песню, мультфильм или ролик из фото."));
        assert.match(params.caption, /\n\n📋 <b>Условия заказа<\/b>:\n\n/);
        assert.ok(params.caption.replace(/<\/?b>/g, "").length <= 1024);
        assert.equal(params.parse_mode, "HTML");
        const welcomeButton = JSON.parse(params.reply_markup).inline_keyboard[0][0];
        assert.equal(welcomeButton.text, "🤝 Принимаю условия");
        data = welcomeButton.callback_data;
        result = { message_id: 13 };
        break;
      case "sendMessage":
        optionData = params.reply_markup.inline_keyboard[0][0].callback_data;
        result = { message_id: 14 };
        break;
      case "answerCallbackQuery": result = true; break;
      case "deleteMessages": result = true; break;
      case "editMessageReplyMarkup":
        if (params.reply_markup.inline_keyboard.length) {
          assert.equal(params.reply_markup.inline_keyboard[0][0].text, "🎧 Песня в MP3 💛💛💛");
          markedAt = performance.now();
        }
        result = { message_id: params.message_id };
        break;
      case "editMessageText":
        assert.match(params.text, /В какой валюте/);
        switchedAt = performance.now();
        shutdown.abort();
        result = { message_id: 14 };
        break;
      default: assert.fail(`Unexpected Bot API method ${method}`);
    }
    return Response.json({ ok: true, result });
  });
  await runLocal({ api, db, shutdown, owner: OWNER, performer: PERFORMER, logger: { info() {}, warn() {} } });
  const welcomePhoto = requests.find((r) => r.method === "sendPhoto").params.photo;
  const jpeg = Buffer.from(await welcomePhoto.arrayBuffer());
  const baselineFrame = jpeg.indexOf(Uint8Array.of(0xff, 0xc0));
  assert.ok(baselineFrame > 0);
  const height = jpeg.readUInt16BE(baselineFrame + 5);
  const width = jpeg.readUInt16BE(baselineFrame + 7);
  assert.equal(width * 3, height * 4, "the welcome banner uses a 4:3 landscape canvas");
  assert.deepEqual(requests.filter((r) => r.method === "getUpdates").map((r) => r.params.offset),
    [undefined, 101, 102, 103]);
  const services = requests.find((r) => r.method === "sendMessage").params.text;
  assert.match(services, /Что хотите заказать/);
  assert.deepEqual(services.split("\n").slice(2), [
    "• Песня в MP3 — 70 BYN / 2000 ₽",
    "• Песня + видео с одной фотографией — 95 BYN / 3000 ₽",
    "• Песня + клип из фото и видео — 120 BYN / 3800 ₽",
    "• Мультфильм + песня — цена зависит от длительности.",
    "• Отдельный ролик из фото — цена по согласованию.",
  ]);
  assert.deepEqual(requests.filter((r) => r.method === "deleteMessages").map((r) => r.params.message_ids), [[12], [13]]);
  assert.ok(requests.findIndex((r) => r.method === "sendPhoto") < requests.findIndex((r) => r.method === "deleteMessages"));
  assert.ok(switchedAt - markedAt >= 95 && switchedAt - markedAt < 500,
    `the 100 ms choice delay took ${switchedAt - markedAt} ms`);
  assert.equal((await createStore(db).latest(CLIENT)).data.step, "currency");
});

test("local queue recovers an already saved order on restart and registers replies", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "liabot-queue-"));
  const path = join(dir, "queue.sqlite3");
  let db = openDatabase(path);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true });
  });
  const store = createStore(db);
  const order = await store.open(CLIENT);
  const data = {
    ...newDraft(), step: "sent",
    answers: {
      service: "mp3", date: "2027-12-14", currency: "BYN", speed: "normal",
      occasion: "Праздник", recipient: "Мама", story: "История",
    },
  };
  await store.save(order, data, { client: { first_name: "Клиент" }, now: 0 });
  db.close();

  db = openDatabase(path);
  const shutdown = new AbortController();
  const api = {
    async getMe() { return { username: "fixture_bot" }; },
    async getWebhookInfo() { return {}; },
    getUpdates(_params, signal) {
      return new Promise((resolve) => {
        if (signal.aborted) resolve([]);
        else signal.addEventListener("abort", () => resolve([]), { once: true });
      });
    },
    async getChat() { return { id: CLIENT }; },
    async sendPhoto(params) {
      shutdown.abort();
      assert.equal(params.chat_id, OWNER);
      assert.match(params.caption, /Новая заявка/);
      assert.equal(params.photo.name, "lia-order-summary.jpg");
      assert.equal(params.photo.type, "image/jpeg");
      assert.ok(params.photo.size > 20_000);
      assert.equal(params.show_caption_above_media, false);
      return { message_id: 501 };
    },
    async sendMessage() {
      shutdown.abort();
      assert.fail("The summary banner must be sent with the default disabled attachments setting");
    },
  };
  await runLocal({ api, db, shutdown, owner: OWNER, performer: PERFORMER, logger: { info() {}, warn() {} } });
  const delivered = await createStore(db).latest(CLIENT);
  assert.equal(delivered.summary_id, 501);
  assert.equal(delivered.due_at, null);
  assert.equal((await createStore(db).replyRoute(OWNER, 501)).target_id, CLIENT);
});

test("a choice shows three hearts for 100 ms, survives restart and ignores a second tap", async (t) => {
  const f = fixture(t);
  await f.bot.message(f.input({ text: "/start" }));
  await f.press("next");
  const first = f.callback("option:mp3");
  const second = f.callback("option:cartoon");
  await f.bot.callback(first);
  assert.match(f.panel().reply_markup.inline_keyboard.flat()[0].text, /^🎧 Песня в MP3 💛💛💛$/u);
  assert.ok(f.panel().reply_markup.inline_keyboard.flat().slice(1).every((b) => !b.text.includes("💛")));
  await f.bot.callback(second);
  assert.equal(f.choiceJobs.length, 1);
  const job = f.choiceJobs.shift();
  assert.deepEqual(job.options, { delay: 0.1 });
  f.advance(0.099);
  await f.bot.advanceChoice(job.input);
  assert.equal((await f.store.latest(CLIENT)).data.step, "service");
  f.restart();
  f.advance(0.001);
  f.choiceJobs.length = 0;
  await f.bot.advancePendingChoices();
  await f.bot.advanceChoice(f.choiceJobs.shift().input);
  const { data } = await f.store.latest(CLIENT);
  assert.equal(data.step, "currency");
  assert.equal(data.answers.service, "mp3");
  assert.match(f.panel().text, /В какой валюте/);
});

test("the no-occasion button confirms the choice and saves the answer", async (t) => {
  const f = fixture(t);
  await f.bot.message(f.input({ text: "/start" }));
  for (const action of ["next", "option:mp3", "option:BYN", "option:normal"]) await f.press(action);
  const keyboard = f.panel().reply_markup.inline_keyboard;
  const occasionButtons = keyboard.flat().filter((b) => b.callback_data.split("|")[1].startsWith("occasion:"));
  assert.deepEqual(occasionButtons.map((b) => b.text), [
    "🎂 День рождения", "🎊 Юбилей", "💞 Годовщина", "💍 Свадьба", "🎄 Новый год", "🥂 Для корпоратива",
    "🎓 Выпускной", "💌 Признание в любви", "💐 Благодарность", "👶 Рождение ребёнка", "🌷 День матери", "🌸 8 Марта",
    "💘 День влюблённых", "📚 День учителя", "🧡 День отца", "⭐ 23 Февраля", "💎 Руки и сердца",
    "🌿 Проводы на пенсию", "🏠 Новоселье", "🤗 Встреча после разлуки", "🕊️ Извинение",
    "🕯️ В память о близком", "✨ Просто так",
  ]);
  const occasionRows = keyboard.slice(0, -2);
  assert.equal(occasionRows.length, 12);
  assert.ok(occasionRows.slice(0, -1).every((row) => row.length === 2));
  assert.deepEqual(occasionRows.at(-2).map((b) => b.text), ["🕊️ Извинение", "🕯️ В память о близком"]);
  assert.deepEqual(occasionRows.at(-1).map((b) => b.text), ["✨ Просто так"]);
  assert.equal(occasionButtons.at(-1).style, "danger");
  const next = keyboard.flat().find((b) => b.text === "➡ Дальше");
  assert.ok(next);
  assert.equal(next.style, undefined);
  const reply = f.calls.find((m) => m.reply_markup?.keyboard);
  assert.deepEqual(reply.reply_markup.keyboard, [[{ text: "👆Напишите свой повод - до 200 знаков👆" }]]);
  await f.press("next");
  assert.equal(f.calls.at(-1).text, "Сначала нажмите кнопку с поводом или введите ответ в поле ниже");
  await f.bot.message(f.input({ text: reply.reply_markup.keyboard[0][0].text }));
  assert.equal((await f.store.latest(CLIENT)).data.answers.occasion, undefined);
  await f.bot.callback(f.callback("occasion:none"));
  const markedRow = f.panel().reply_markup.inline_keyboard.at(-3);
  assert.deepEqual(markedRow.map((b) => b.text), ["✨ Просто так 💛💛💛"]);
  assert.equal((await f.store.latest(CLIENT)).data.step, "occasion");
  const job = f.choiceJobs.shift();
  f.advance(job.options.delay);
  await f.bot.advanceChoice(job.input);
  const { data } = await f.store.latest(CLIENT);
  assert.equal(data.answers.occasion, "Просто так");
  assert.equal(data.step, "recipient");
  const recipientReply = f.calls.filter((m) => m.reply_markup?.keyboard).at(-1);
  assert.deepEqual(recipientReply.reply_markup.keyboard, [[{ text: "👆Отправьте ответ сообщением - до 200 знаков👆" }]]);
  const recipientQuestion = "Напишите, кому посвящается песня и кем вам приходится этот человек?";
  assert.equal(f.panel().text, "Для кого заказ? " + recipientQuestion);
  assert.equal(f.panel().entities, undefined);
  assert.equal(f.panel().parse_mode, undefined);
  await f.press("back");
  assert.equal(f.calls.filter((m) => m.reply_markup?.keyboard).length, 3);
  assert.equal((await f.store.latest(CLIENT)).data.answers.occasion, undefined);
  assert.doesNotMatch(f.panel().text, /Ваш ответ/);
  await f.press("occasion:retirement");
  assert.equal((await f.store.latest(CLIENT)).data.answers.occasion, "Проводы на пенсию");
  await f.press("back");
  await f.press("next");
  assert.equal((await f.store.latest(CLIENT)).data.step, "occasion");
  assert.match(f.calls.at(-1).text, /Сначала нажмите кнопку с поводом/);
  await f.press("occasion:love");
  assert.equal((await f.store.latest(CLIENT)).data.answers.occasion, "Признание в любви");
  await f.press("back");
  await f.press("occasion:corporate");
  assert.equal((await f.store.latest(CLIENT)).data.answers.occasion, "Для корпоратива");
  await f.press("back");
  await f.press("occasion:proposal");
  assert.equal((await f.store.latest(CLIENT)).data.answers.occasion, "Руки и сердца");
  await f.bot.message(f.input({ text: recipientReply.reply_markup.keyboard[0][0].text }));
  assert.equal((await f.store.latest(CLIENT)).data.answers.recipient, undefined);
  await f.bot.message(f.input({ text: "а".repeat(201) }));
  assert.match(f.panel().text, /^Отправьте текстовое сообщение до 200 знаков\./);
  await f.bot.message(f.input({ text: "Анна, моя сестра" }));
  assert.equal(f.calls.filter((m) => m.reply_markup?.keyboard).at(-1).reply_markup.keyboard[0][0].text,
    "👆Отправьте ответ сообщением - до 1400 знаков👆");
  assert.equal((await f.store.latest(CLIENT)).data.step, "story");
});

test("home replaces the draft and cancels a marked choice from the previous draft", async (t) => {
  const f = fixture(t);
  await f.bot.message(f.input({ text: "/start" }));
  for (const action of ["next", "option:mp3", "option:BYN", "option:normal"]) await f.press(action);
  await f.bot.callback(f.callback("occasion:none"));
  const markedChoice = f.choiceJobs.shift();
  const before = await f.store.latest(CLIENT);
  await f.press("home");
  f.advance(markedChoice.options.delay);
  await f.bot.advanceChoice(markedChoice.input);
  assert.deepEqual(await f.store.dueChoices(f.timestamp() * 1000), []);
  const { id, data } = await f.store.latest(CLIENT);
  assert.notEqual(id, before.id);
  assert.equal(data.step, "terms");
  assert.deepEqual(data.answers, {});
  assert.deepEqual(data.files, []);
  assert.equal(data.replyKeyboard, null);
  assert.equal(f.panel().photo, "welcome-file");
  assert.deepEqual(f.panel().reply_markup.inline_keyboard.flat().map((b) => b.text), ["🤝 Принимаю условия"]);
  const deleted = f.calls.filter((m) => m.method === "deleteMessages").at(-1).message_ids;
  assert.ok(deleted.includes(before.panel_id));
  assert.ok(deleted.includes(before.data.replyHelperId));
  await f.press("next");
  assert.equal((await f.store.latest(CLIENT)).data.step, "service");
});

test("the updated reply hint replaces the previous keyboard in a draft already on the occasion step", async (t) => {
  const f = fixture(t);
  await f.bot.message(f.input({ text: "/start" }));
  for (const action of ["next", "option:mp3", "option:BYN", "option:normal"]) await f.press(action);
  const row = await f.store.latest(CLIENT);
  await f.store.save(row, { ...row.data, replyKeyboard: null, occasionKeyboard: 1 });
  await f.bot.message(f.input({ text: "👇Отправьте ответ сообщением, до 200 знаков.👇" }));
  const replyKeyboards = f.calls.filter((m) => m.reply_markup?.keyboard);
  assert.equal(replyKeyboards.length, 2);
  assert.equal(replyKeyboards.at(-1).reply_markup.keyboard[0][0].text, "👆Напишите свой повод - до 200 знаков👆");
  assert.equal((await f.store.latest(CLIENT)).data.answers.occasion, undefined);
});

test("old bot prompts and keyboard messages are deleted after choices and answers", async (t) => {
  const f = fixture(t);
  await f.bot.message(f.input({ text: "/start" }, OWNER));
  assert.equal(f.calls.filter((m) => m.chat_id === OWNER && m.method === "sendMessage").length, 0);
  const start = f.input({ text: "/start" });
  await f.bot.message(start);
  const welcomeMessage = f.panel().message_id;
  const deleted = () => f.calls.filter((m) => m.method === "deleteMessages").flatMap((m) => m.message_ids);
  assert.ok(deleted().includes(start.message_id));
  assert.ok(!deleted().includes(welcomeMessage));
  f.restart();
  for (const action of ["next", "option:mp3", "option:BYN", "option:normal"]) await f.press(action);
  assert.ok(deleted().includes(welcomeMessage));
  assert.equal(deleted().filter((id) => id === start.message_id).length, 1);

  let { panel_id: prompt, data: { replyHelperId: helper } } = await f.store.latest(CLIENT);
  await f.bot.callback(f.callback("occasion:retirement"));
  assert.ok(!deleted().includes(prompt));
  const job = f.choiceJobs.shift();
  f.advance(job.options.delay);
  await f.bot.advanceChoice(job.input);
  assert.ok(deleted().includes(prompt));
  assert.ok(deleted().includes(helper));
  assert.ok(!f.calls.some((m) => m.method === "sendMessage" && m.text?.includes("Повод —")));

  ({ panel_id: prompt, data: { replyHelperId: helper } } = await f.store.latest(CLIENT));
  const userAnswer = f.input({ text: "Анна, моя сестра" });
  f.rejectOnce("deleteMessages", (p) => p.message_ids.includes(prompt), { code: 502 });
  await f.bot.message(userAnswer);
  assert.equal(deleted().filter((id) => id === prompt).length, 2);
  assert.ok(deleted().includes(helper));
  assert.ok(deleted().includes(userAnswer.message_id));
  assert.equal(f.calls.filter((m) => m.method === "deleteMessages").at(-1).message_ids.length, 3);
  const story = f.input({ text: "История про путешествие" });
  ({ panel_id: prompt, data: { replyHelperId: helper } } = await f.store.latest(CLIENT));
  await f.bot.message(story);
  assert.ok(deleted().includes(prompt));
  assert.ok(deleted().includes(helper));
  ({ panel_id: prompt, data: { replyHelperId: helper } } = await f.store.latest(CLIENT));
  await f.press("next");
  const lastDelete = f.calls.filter((m) => m.method === "deleteMessages").at(-1);
  assert.ok(lastDelete.message_ids.includes(prompt));
  assert.ok(lastDelete.message_ids.includes(helper));
  assert.ok(deleted().includes(story.message_id));
  assert.equal(lastDelete.message_ids.length, 3);
  assert.equal(lastDelete.chat_id, CLIENT);
});

test("recipient step warns on an empty answer and accepts the just-because option", async (t) => {
  const f = fixture(t);
  await f.bot.message(f.input({ text: "/start" }));
  for (const action of ["next", "option:mp3", "option:BYN", "option:normal", "occasion:none"]) await f.press(action);

  const hint = f.calls.filter((m) => m.reply_markup?.keyboard).at(-1);
  assert.equal(hint.reply_markup.keyboard[0][0].text, "👆Отправьте ответ сообщением - до 200 знаков👆");
  const next = f.panel().reply_markup.inline_keyboard.flat().find((b) => b.text === "➡ Дальше");
  assert.ok(next);
  assert.equal(next.style, undefined);
  await f.press("next");
  assert.equal((await f.store.latest(CLIENT)).data.step, "recipient");
  assert.equal(f.calls.at(-1).text, "Сначала нажмите кнопку «Просто так» или введите ответ в поле ниже");

  const recipientPrompt = f.panel().message_id;
  await f.bot.callback(f.callback("recipient:none"));
  assert.equal(f.panel().reply_markup.inline_keyboard[0][0].text, "✨ Просто так 💛💛💛");
  f.rejectOnce("deleteMessages", (p) => p.message_ids.includes(recipientPrompt), { code: 400 });
  const job = f.choiceJobs.shift();
  assert.equal(job.options.delay, 0.1);
  f.advance(job.options.delay);
  await f.bot.advanceChoice(job.input);
  const { data } = await f.store.latest(CLIENT);
  assert.equal(data.step, "story");
  assert.equal(data.answers.recipient, "Просто так");
  assert.ok(f.calls.some((m) => m.method === "deleteMessages" && m.message_ids.length === 1
    && m.message_ids[0] === recipientPrompt));
  assert.equal(f.calls.filter((m) => m.reply_markup?.keyboard).at(-1).reply_markup.keyboard[0][0].text,
    "👆Отправьте ответ сообщением - до 1400 знаков👆");
  await f.press("back");
  assert.equal((await f.store.latest(CLIENT)).data.answers.recipient, undefined);
  assert.doesNotMatch(f.panel().text, /Ваш ответ/);
  await f.press("next");
  assert.equal((await f.store.latest(CLIENT)).data.step, "recipient");
});

test("the story screen advances after text or the just-because choice", async (t) => {
  const f = fixture(t);
  await f.bot.message(f.input({ text: "/start" }));
  for (const action of ["next", "option:mp3", "option:BYN", "option:normal", "occasion:none", "recipient:none"]) {
    await f.press(action);
  }
  assert.equal(f.panel().text, "Опишите историю, события, людей, фразы или детали для песни?");
  const keyboard = f.panel().reply_markup.inline_keyboard.flat();
  assert.equal(keyboard.find((b) => b.text === "✨ Просто так").style, "danger");
  assert.equal(keyboard.find((b) => b.text === "➡ Дальше").style, undefined);
  const hint = f.calls.filter((m) => m.reply_markup?.keyboard).at(-1);
  assert.equal(hint.text, "✍️ Свой ответ");
  assert.equal(hint.reply_markup.keyboard[0][0].text, "👆Отправьте ответ сообщением - до 1400 знаков👆");
  await f.bot.message(f.input({ text: hint.reply_markup.keyboard[0][0].text }));
  assert.equal((await f.store.latest(CLIENT)).data.answers.story, undefined);
  assert.match(f.panel().text, /Переключитесь на обычную клавиатуру/);

  await f.press("next");
  assert.equal(f.calls.at(-1).text, "Сначала нажмите кнопку «Просто так» или введите ответ в поле ниже");
  await f.bot.message(f.input({ text: "а".repeat(1401) }));
  assert.equal((await f.store.latest(CLIENT)).data.step, "story");
  assert.match(f.panel().text, /до 1400 знаков/);

  const story = f.input({ text: "а".repeat(1400) });
  await f.bot.message(story);
  assert.match(f.panel().text, /Какое настроение/);
  assert.equal((await f.store.latest(CLIENT)).data.answers.story, story.text);
  assert.equal(f.calls.filter((m) => m.reply_markup?.keyboard).at(-1).reply_markup.keyboard[0][0].text,
    "👆Отправьте ответ сообщением - до 650 знаков👆");
  await f.bot.message(story);
  assert.doesNotMatch(f.panel().text, /Отправьте текстовое сообщение/);

  await f.press("back");
  assert.equal((await f.store.latest(CLIENT)).data.answers.story, undefined);
  assert.doesNotMatch(f.panel().text, /Ваш ответ/);
  await f.press("next");
  assert.equal((await f.store.latest(CLIENT)).data.step, "story");
  assert.match(f.calls.at(-1).text, /Сначала нажмите кнопку «Просто так»/);
  await f.bot.callback(f.callback("story:none"));
  assert.equal(f.panel().reply_markup.inline_keyboard[0][0].text, "✨ Просто так 💛💛💛");
  const job = f.choiceJobs.shift();
  f.advance(job.options.delay);
  await f.bot.advanceChoice(job.input);
  const { data } = await f.store.latest(CLIENT);
  assert.equal(data.step, "wishes");
  assert.equal(data.answers.story, "Просто так");
});

test("/start reopens the welcome photo with no previous form data or controls", async (t) => {
  const f = fixture(t);
  await f.bot.message(f.input({ text: "/start" }));
  for (const action of ["next", "option:mp3", "option:BYN", "option:normal", "occasion:none"]) await f.press(action);
  await f.bot.message(f.input({ text: "Анна, моя сестра" }));
  const old = await f.store.latest(CLIENT);
  const command = f.input({ text: "/start@lia_ai_songs_bot" });
  f.rejectOnce("sendPhoto", (p) => p.photo === "welcome-file", { code: 502 });
  await assert.rejects(() => f.bot.message(command), (error) => error.code === 502);
  assert.ok(!f.calls.some((m) => m.method === "deleteMessages" && m.message_ids.includes(command.message_id)));
  await f.bot.message(command);

  const latest = await f.store.latest(CLIENT);
  assert.notEqual(latest.id, old.id);
  assert.equal(latest.data.step, "terms");
  assert.deepEqual(latest.data.answers, {});
  assert.equal(latest.data.replyKeyboard, null);
  assert.equal(f.panel().photo, "welcome-file");
  assert.ok(f.calls.some((m) => m.reply_markup?.remove_keyboard));
  const deleted = f.calls.filter((m) => m.method === "deleteMessages").at(-1).message_ids;
  assert.ok(deleted.includes(old.panel_id));
  assert.ok(deleted.includes(old.data.replyHelperId));
  assert.ok(deleted.includes(command.message_id));

  await f.bot.message(f.input({ text: "/start" }));
  assert.equal((await f.store.latest(CLIENT)).id, latest.id);
  assert.ok(f.calls.filter((m) => m.method === "deleteMessages").at(-1).message_ids.includes(latest.panel_id));
});

test("clip materials move the menu below uploads, clear explicitly and survive navigation", async (t) => {
  const f = fixture(t);
  await f.begin("clip");
  const deleted = () => f.calls.filter((m) => m.method === "deleteMessages").flatMap((m) => m.message_ids);
  assert.equal(f.panel().photo, "clip-hint-file");
  assert.match(f.panel().caption, /^ℹ️ Нажмите на скрепку внизу/);
  assert.match(f.panel().caption, /🗂 Фото и документы — 0\n🎬 Видео — 0/);

  const oldMenu = f.panel().message_id;
  const photo = f.input({ photo: [{ file_id: "clip-photo" }] });
  await f.bot.message(photo);
  assert.ok(f.panel().message_id > photo.message_id);
  assert.ok(deleted().includes(oldMenu));
  assert.match(f.panel().text, /🗂 Фото и документы — 1\n🎬 Видео — 0/);

  const photoMenu = f.panel().message_id;
  const video = f.input({ video: { file_id: "clip-video" } });
  f.rejectOnce("sendPhoto", (p) => p.photo === "clip-hint-file", { code: 502 });
  await assert.rejects(() => f.bot.message(video), (error) => error.code === 502);
  assert.equal(f.panel().message_id, photoMenu);
  f.restart();
  await f.bot.message(video);
  assert.ok(f.panel().message_id > video.message_id);
  assert.ok(deleted().includes(photoMenu));
  assert.equal(f.panel().photo, "clip-hint-file");
  assert.match(f.panel().text, /🗂 Фото и документы — 1\n🎬 Видео — 1/);
  assert.deepEqual((await f.store.latest(CLIENT)).data.files.map((file) => file.source),
    [photo.message_id, video.message_id]);

  await f.press("clear");
  assert.ok(deleted().includes(photo.message_id));
  assert.ok(deleted().includes(video.message_id));
  assert.deepEqual((await f.store.latest(CLIENT)).data.files, []);
  assert.equal(f.panel().photo, "clip-hint-file");
  assert.match(f.panel().text, /🗂 Фото и документы — 0\n🎬 Видео — 0/);

  const secondPhoto = f.input({ photo: [{ file_id: "second-photo" }] });
  const secondVideo = f.input({ document: { mime_type: "video/mp4", file_id: "second-video" } });
  await f.bot.message(secondPhoto);
  await f.bot.message(secondVideo);
  const hintMenu = f.panel().message_id;
  await f.press("back");
  const { data } = await f.store.latest(CLIENT);
  assert.equal(data.step, "wishes");
  assert.deepEqual(data.files.map(({ source }) => source), [secondPhoto.message_id, secondVideo.message_id]);
  assert.equal((await f.store.latest(CLIENT)).data.clipHintPanel, 0);
  assert.ok(deleted().includes(hintMenu));
  assert.ok(!deleted().includes(secondPhoto.message_id));
  assert.ok(!deleted().includes(secondVideo.message_id));
});

test("disabled uploads are skipped for every service and existing attachments are kept", async (t) => {
  const f = fixture(t, { materialsEnabled: false });
  for (const service of ["mp3", "photo", "slideshow", "cartoon", "clip"]) {
    await f.begin(service, { duration: service === "cartoon" ? "short" : undefined });
    assert.equal((await f.store.latest(CLIENT)).data.step, "date");
    assert.match(f.panel().text, /^К какой дате нужна готовая работа/);
    const start = f.calls.length;
    await f.press("date:2026-12-25");
    assert.equal((await f.store.latest(CLIENT)).data.step, "review");
    assert.match(f.panel().text, /Обязательно проверьте заявку/);
    assert.match(f.panel().text, /25\.12\.2026/);
    assert.ok(f.panel().reply_markup.inline_keyboard.flat().some((button) => button.callback_data.endsWith("|submit")));
    const photos = f.calls.slice(start).filter((call) => call.method === "sendPhoto");
    assert.deepEqual(photos.map((call) => call.photo), ["summary-file"]);
    assert.equal(photos[0].show_caption_above_media, false);
    await f.press("back");
  }
  await f.bot.message(f.input({ photo: [{ file_id: "new-photo" }] }));
  await f.bot.message(f.input({ media_group_id: "new-album", photo: [{ file_id: "album-photo" }] }));
  assert.deepEqual((await f.store.latest(CLIENT)).data.files, []);
  assert.equal(f.clipUploadJobs.length, 0);
  await f.press("back");
  assert.equal((await f.store.latest(CLIENT)).data.step, "wishes");
  await f.bot.message(f.input({ text: "Аккустическая гитара" }));
  assert.equal((await f.store.latest(CLIENT)).data.step, "date");
  await f.press("back");
  await f.press("wishes:skip");
  assert.equal((await f.store.latest(CLIENT)).data.step, "date");

  const oldButton = f.callback("back");
  const draft = await f.store.latest(CLIENT);
  const files = [{ fileId: "previous-upload", kind: "photo", media: "image", source: 11 }];
  assert.ok(await f.store.save(draft, { ...draft.data, step: "files", files, dateView: null }));
  f.restart();
  await f.bot.callback(oldButton);
  assert.match(f.panel().text, /^К какой дате нужна готовая работа/);
  assert.deepEqual((await f.store.latest(CLIENT)).data.files, [{ ...files[0], sourceRemoved: true }]);
  const start = f.calls.length;
  await f.press("date:2026-12-25");
  const review = await f.store.latest(CLIENT);
  assert.equal(review.data.step, "review");
  assert.equal(review.data.clientMaterials, null);
  assert.equal(review.data.files[0].fileId, files[0].fileId);
  assert.ok(await f.store.save(review, { ...review.data,
    clientMaterials: { dueAt: Math.floor(f.timestamp()), filesSent: 0, messageIds: [] },
  }));
  await f.bot.deliverClientMaterials({ id: review.id });
  const recovered = await f.store.latest(CLIENT);
  assert.equal(recovered.data.clientMaterials, null);
  assert.equal(recovered.data.files[0].fileId, files[0].fileId);
  const outgoing = f.calls.slice(start);
  assert.ok(outgoing.every((call) => !isMaterialPackage(call)));
  assert.deepEqual(outgoing.filter((call) => call.method === "sendPhoto").map((call) => call.photo), ["summary-file"]);
  assert.ok(f.calls.every((call) => call.photo !== "clip-hint-file"));
});

test("a date button from an interrupted review reopens the saved review with uploads disabled", async (t) => {
  const f = fixture(t, { materialsEnabled: false });
  await f.begin("mp3");
  const selectedDate = f.callback("date:2026-12-25");
  await f.bot.callback(selectedDate);
  const marked = await f.store.latest(CLIENT);
  assert.equal(marked.data.step, "date");
  assert.ok(await f.store.save(marked, marked.data.pending.next));
  f.restart();
  const start = f.calls.length;
  await f.bot.callback(selectedDate);
  assert.match(f.panel().text, /Обязательно проверьте заявку/);
  assert.match(f.panel().text, /25\.12\.2026/);
  assert.equal(f.panel().photo, "summary-file");
  assert.equal(f.panel().show_caption_above_media, false);
  await f.press("submit");
  const order = await f.store.latest(CLIENT);
  assert.equal(order.data.step, "sent");
  await f.drainReceipts();
  await f.drainPerformer();
  await f.drain();
  for (const chatId of [CLIENT, OWNER, PERFORMER]) {
    const summaries = f.calls.slice(start).filter((call) => isOrderSummary(call, chatId, order.id));
    assert.deepEqual(summaries.map((call) => call.method), ["sendPhoto"]);
    assert.match(summaries[0].caption, /25\.12\.2026/);
    assert.equal(summaries[0].photo, "summary-file");
    assert.equal(summaries[0].show_caption_above_media, false);
    assert.ok(summaries[0].reply_markup.inline_keyboard.flat().length > 0);
  }
});

test("an MP3 order opens optional file uploads before the calendar", async (t) => {
  const f = fixture(t);
  await f.begin("mp3");
  assert.equal((await f.store.latest(CLIENT)).data.step, "files");
  assert.equal(f.panel().photo, "clip-hint-file");
  assert.match(f.panel().text, /^ℹ️ Нажмите на скрепку внизу/);
  await f.press("files:skip");
  assert.match(f.panel().text, /^К какой дате нужна готовая работа/);
  await f.press("back");
  assert.equal((await f.store.latest(CLIENT)).data.step, "files");
  for (let n = 1; n <= 40; n++) {
    await f.bot.message(f.input({ photo: [{ file_id: `reference-${n}` }] }));
  }
  const album = [
    f.input({ media_group_id: "overflow-mp3", photo: [{ file_id: "extra-photo" }] }),
    f.input({ media_group_id: "overflow-mp3", video: { file_id: "extra-video" } }),
  ];
  for (const part of album) await f.bot.message(part);
  f.advance(2);
  const draft = await f.store.latest(CLIENT);
  await f.bot.finishClipUploads({ id: draft.id });
  assert.equal((await f.store.latest(CLIENT)).data.files.length, 40);
  assert.match(f.panel().text, /🗂 Фото и документы — 40\n🎬 Видео — 0/);
  assert.ok(f.calls.some((call) => call.method === "sendMessage" && /Пакет не прикреплён.*До 40 фото и документов/.test(call.text)));
  assert.ok(f.calls.some((call) => call.method === "deleteMessages"
    && album.every((part) => call.message_ids.includes(part.message_id))));
});

test("clip upload stops at forty photos and documents", async (t) => {
  const f = fixture(t);
  await f.begin("clip");
  for (let n = 1; n <= 41; n++) {
    await f.bot.message(f.input({ photo: [{ file_id: `file-${n}` }] }));
  }
  assert.equal((await f.store.latest(CLIENT)).data.files.length, 40);
  assert.equal(f.panel().photo, "clip-hint-file");
  assert.match(f.panel().text, /Всего — 40/);
  assert.equal(f.calls.at(-1).text, "⚠️ Файлы не прикреплены. Превышен лимит - максимум 50 файлов. "
    + "Возможно прикрепить до 40 фото и документов, до 10 видео, всего - до 50 файлов");
  const { files, fileLimitWarnings: [warning] } = (await f.store.latest(CLIENT)).data;
  assert.ok(Number.isSafeInteger(warning));
  const start = f.calls.length;
  f.restart();
  await f.press("next");
  const transition = f.calls.slice(start);
  const calendar = transition.findIndex((call) => call.text?.includes("К какой дате нужна готовая работа?"));
  const removed = transition.findIndex((call) => call.message_ids?.includes(warning));
  assert.ok(calendar >= 0 && removed > calendar);
  assert.ok(files.every(({ source }) => transition[removed].message_ids.includes(source)));
  assert.deepEqual((await f.store.latest(CLIENT)).data.fileLimitWarnings, []);
  await f.press("date:2026-12-25");
  assert.ok(f.calls.slice(start).every((call) => !call.text?.includes("Превышен лимит")));
  const packageMessage = f.calls.slice(start).find(isMaterialPackage);
  assert.equal(packageMessage.rich_message.media.length, 40);
});

test("an overflowing clip album is rejected atomically and all its messages are removed", async (t) => {
  const f = fixture(t);
  await f.begin("clip");
  for (let n = 1; n <= 40; n++) {
    await f.bot.message(f.input({ photo: [{ file_id: `existing-${n}` }] }));
  }
  const before = await f.store.latest(CLIENT);
  const photo = f.input({ media_group_id: "overflow", photo: [{ file_id: "extra-photo" }] });
  const video = f.input({ media_group_id: "overflow", video: { file_id: "extra-video" } });
  const document = f.input({
    media_group_id: "overflow", document: { file_id: "extra-document", mime_type: "video/mp4" },
  });
  await f.bot.message(photo);
  f.advance(1.5);
  await Promise.all([f.bot.message(video), f.bot.message(document)]);
  await f.bot.finishClipUploads(f.clipUploadJobs[0].input);
  assert.deepEqual((await f.store.latest(CLIENT)).data.files, before.data.files);
  assert.equal(f.panel().message_id, before.panel_id);
  await f.press("next");
  assert.match(f.calls.at(-1).text, /Проверяю загруженные файлы/);
  assert.equal((await f.store.latest(CLIENT)).data.step, "files");

  f.advance(2);
  f.restart();
  f.clipUploadJobs.length = 0;
  await f.bot.finishPendingClipUploads();
  assert.equal(f.clipUploadJobs.length, 1);
  f.rejectOnce("deleteMessages", (p) => p.message_ids.includes(document.message_id),
    { code: 429, parameters: { retry_after: 3 } });
  const warnings = () => f.calls.filter((m) => m.method === "sendMessage" && m.chat_id === CLIENT
    && !m.reply_markup && /Пакет не прикреплён.*До 40 фото и документов/.test(m.text));
  await f.bot.finishClipUploads(f.clipUploadJobs.shift().input);
  assert.equal(warnings().length, 1);
  assert.equal(f.clipUploadJobs[0].options.delay, 3);
  assert.deepEqual((await f.store.latest(CLIENT)).data.files, before.data.files);
  f.advance(3);
  await f.bot.finishClipUploads(f.clipUploadJobs.shift().input);
  assert.deepEqual((await f.store.latest(CLIENT)).data.files, before.data.files);
  assert.equal(warnings().length, 1);
  assert.match(f.panel().text, /🗂 Фото и документы — 40\n🎬 Видео — 0/);
  const deleted = f.calls.filter((m) => m.method === "deleteMessages").flatMap((m) => m.message_ids);
  for (const msg of [photo, video, document]) assert.ok(deleted.includes(msg.message_id));
  assert.ok(before.data.files.every((file) => !deleted.includes(file.source)));
  const warningId = (await f.store.latest(CLIENT)).data.clipUploads[0].warningMessageId;
  assert.ok(Number.isSafeInteger(warningId));
  assert.ok(!deleted.includes(warningId));
  const beforeCalendar = f.calls.length;
  f.restart();
  await f.press("next");
  assert.equal((await f.store.latest(CLIENT)).data.step, "date");
  assert.equal(warnings().length, 1);
  const transition = f.calls.slice(beforeCalendar);
  const calendar = transition.findIndex((call) => call.text?.includes("К какой дате нужна готовая работа?"));
  const removed = transition.findIndex((call) => call.method === "deleteMessages" && call.message_ids.includes(warningId));
  assert.ok(calendar >= 0 && removed > calendar);
  assert.equal((await f.store.latest(CLIENT)).data.clipUploads[0].warningMessageId, null);
});

test("the album limit warning follows the current counter, hides in the calendar and returns below the restored counter", async (t) => {
  const f = fixture(t);
  await f.begin("slideshow");
  for (let index = 0; index < 9; index++) {
    await f.bot.message(f.input({ video: { file_id: `existing-video-${index}` } }));
  }
  const warningText = "⚠️ Пакет не прикреплён. До 40 фото и документов, до 10 видео, всего до 50 файлов. "
    + "Остальные материалы можно отправить исполнителю позже.";
  const isWarning = (call) => call.method === "sendMessage" && call.text === warningText && call.chat_id === CLIENT;
  const warningId = async () => (await f.store.latest(CLIENT)).data.clipUploads
    .find((upload) => upload.id === "album:overflow").warningMessageId;
  const previous = f.calls.length;
  for (const id of [1, 2]) {
    await f.bot.message(f.input({ media_group_id: "accepted", photo: [{ file_id: `accepted-${id}` }] }));
  }
  for (const id of [1, 2]) {
    await f.bot.message(f.input({ media_group_id: "overflow", video: { file_id: `rejected-${id}` } }));
  }
  f.advance(2);
  await f.bot.finishClipUploads({ id: (await f.store.latest(CLIENT)).id });
  assert.match(f.panel().text, /📦 Всего — 11/);
  assert.equal(f.calls.slice(previous).filter(isWarning).length, 1);
  assert.ok((await warningId()) > f.panel().message_id);

  const firstWarning = await warningId();
  await f.bot.message(f.input({ document: { file_id: "more-material" } }));
  const movedWarning = await warningId();
  assert.ok(movedWarning > f.panel().message_id);
  assert.ok(f.calls.some((call) => call.message_ids?.includes(firstWarning)));
  assert.match(f.panel().text, /📦 Всего — 12/);

  const toCalendar = f.calls.length;
  await f.press("next");
  assert.equal(await warningId(), null);
  assert.equal(f.calls.slice(toCalendar).filter(isWarning).length, 0);
  assert.ok(f.calls.slice(toCalendar).some((call) => call.message_ids?.includes(movedWarning)));
  f.restart();
  const toFiles = f.calls.length;
  await f.press("back");
  const returned = f.calls.slice(toFiles);
  const lastFile = returned.findIndex((call) => call.method === "sendDocument" && call.document === "more-material");
  const counter = returned.findIndex((call) => call.photo === "clip-hint-file");
  const warning = returned.findIndex(isWarning);
  assert.ok(lastFile >= 0 && lastFile < counter && counter < warning);
  assert.equal(returned.filter(isWarning).length, 1);
  assert.match(f.panel().text, /📦 Всего — 12/);
  assert.equal((await f.store.latest(CLIENT)).data.clientMaterials, null);
  const restoredWarning = await warningId();
  assert.ok(restoredWarning > f.panel().message_id);

  const toReview = f.calls.length;
  await f.press("next");
  await f.press("date:2026-12-25");
  assert.ok(f.calls.slice(toReview).some((call) => call.message_ids?.includes(restoredWarning)));
  assert.equal(f.calls.slice(toReview).filter(isWarning).length, 0);
});

test("clearing materials removes the album warning until a new album is rejected", async (t) => {
  const f = fixture(t);
  await f.begin("slideshow");
  const { id } = await f.store.latest(CLIENT);
  const attachVideos = async (group) => {
    for (let index = 0; index < 9; index++) {
      await f.bot.message(f.input({ video: { file_id: `${group}-accepted-${index}` } }));
    }
    const album = [1, 2].map((index) => f.input({
      media_group_id: group, video: { file_id: `${group}-overflow-${index}` },
    }));
    for (const file of album) await f.bot.message(file);
    f.advance(2);
    await f.bot.finishClipUploads({ id });
    return album;
  };
  const isWarning = (call) => call.method === "sendMessage" && call.text?.startsWith("⚠️ Пакет не прикреплён.");
  const navigation = () => f.panel().reply_markup.inline_keyboard.map((row) => row.map(({ text, callback_data }) => ({
    text, action: callback_data.split("|")[1],
  }))).filter((row) => row.some(({ action }) => action !== "clear" && action !== "files:skip"));

  const rejected = await attachVideos("first");
  const before = (await f.store.latest(CLIENT)).data;
  const warningId = before.clipUploads.find((upload) => upload.id === "album:first").warningMessageId;
  assert.ok(before.files.at(-1).source < f.panel().message_id && f.panel().message_id < warningId);
  assert.match(f.panel().text, /📦 Всего — 9/);
  const initialNavigation = navigation();
  const start = f.calls.length;
  await f.press("clear");
  assert.ok(f.calls.slice(start).some((call) => call.method === "deleteMessages" && call.message_ids.includes(warningId)));
  assert.match(f.panel().text, /🗂 Фото и документы — 0\n🎬 Видео — 0\n📦 Всего — 0/);
  assert.deepEqual(navigation(), initialNavigation.map((row) => row.filter(({ action }) => action !== "next")));

  await f.press("files:skip");
  f.restart();
  await f.press("back");
  for (const file of rejected) await f.bot.message(file);
  await f.bot.finishClipUploads({ id });
  assert.match(f.panel().text, /📦 Всего — 0/);
  assert.equal(f.calls.slice(start).filter(isWarning).length, 0);
  assert.equal(f.calls.slice(start).some((call) => call.method === "sendMediaGroup" || call.method === "sendVideo"), false);

  await attachVideos("second");
  const nextWarning = (await f.store.latest(CLIENT)).data.clipUploads.find((upload) => upload.id === "album:second");
  assert.ok(nextWarning.warningMessageId > f.panel().message_id);
  assert.equal(f.calls.slice(start).filter(isWarning).length, 1);
});

test("review retries removal of a warning the calendar could not delete", async (t) => {
  const f = fixture(t);
  await f.begin("slideshow");
  for (let index = 0; index <= 10; index++) {
    await f.bot.message(f.input({ document: { file_id: `video-${index}`, mime_type: "video/mp4" } }));
  }
  const { fileLimitWarnings: [warningId] } = (await f.store.latest(CLIENT)).data;
  f.rejectOnce("deleteMessages", (request) => request.message_ids.includes(warningId),
    { code: 429, parameters: { retry_after: 1 } });
  await f.press("next");
  assert.deepEqual((await f.store.latest(CLIENT)).data.fileLimitWarnings, [warningId]);
  const start = f.calls.length;
  f.restart();
  await f.press("date:2026-12-25");
  const outgoing = f.calls.slice(start);
  const removed = outgoing.findIndex((call) => call.message_ids?.includes(warningId));
  const packageIndex = outgoing.findIndex(isMaterialPackage);
  assert.ok(removed >= 0 && removed < packageIndex);
  assert.equal(outgoing[packageIndex].rich_message.media.length, 10);
  assert.deepEqual((await f.store.latest(CLIENT)).data.fileLimitWarnings, []);
});

test("clip albums use their full size and are processed in arrival order", async (t) => {
  const f = fixture(t);
  await f.begin("clip");
  for (let n = 1; n <= 38; n++) {
    await f.bot.message(f.input({ photo: [{ file_id: `existing-${n}` }] }));
  }
  const photo = (group, file_id) => f.input({ media_group_id: group, photo: [{ file_id }] });
  const first = [photo("fits", "one"), f.input({ media_group_id: "fits", video: { file_id: "two" } })];
  const second = [photo("does-not-fit", "three"), photo("does-not-fit", "four")];
  for (const part of [first[0], second[0], first[1], second[1]]) await f.bot.message(part);
  const single = f.input({ video: { file_id: "last" } });
  await f.bot.message(single);
  const row = await f.store.latest(CLIENT);
  assert.equal(row.data.files.length, 38);
  f.advance(2);
  await f.bot.finishClipUploads({ id: row.id });
  const { data } = await f.store.latest(CLIENT);
  assert.deepEqual(data.files.slice(-3).map((file) => file.source),
    [...first.map((part) => part.message_id), single.message_id]);
  assert.ok(f.calls.some((m) => m.method === "sendMessage" && !m.reply_markup
    && /Пакет не прикреплён/.test(m.text)));
  assert.match(f.panel().text, /🗂 Фото и документы — 39\n🎬 Видео — 2/);
  const deleted = f.calls.filter((m) => m.method === "deleteMessages").flatMap((m) => m.message_ids);
  for (const part of second) assert.ok(deleted.includes(part.message_id));
  for (const part of first) assert.ok(!deleted.includes(part.message_id));
});

test("cartoon uploads enforce the shared limits for both whole albums and individual files", async (t) => {
  const f = fixture(t);
  await f.begin("cartoon", { duration: "short" });
  assert.match(f.panel().text, /всего максимум 50 файлов/);
  for (let n = 1; n <= 39; n++) {
    await f.bot.message(f.input({ photo: [{ file_id: `existing-${n}` }] }));
  }
  const before = await f.store.latest(CLIENT);
  const overflow = [
    f.input({ media_group_id: "too-many", photo: [{ file_id: "rejected-photo" }] }),
    f.input({ media_group_id: "too-many", video: { file_id: "rejected-video" } }),
    f.input({ media_group_id: "too-many", document: { file_id: "rejected-document", mime_type: "image/png" } }),
  ];
  for (const part of overflow) await f.bot.message(part);
  assert.deepEqual((await f.store.latest(CLIENT)).data.files, before.data.files);
  f.advance(2);
  f.restart();
  f.clipUploadJobs.length = 0;
  await f.bot.finishPendingClipUploads();
  await f.bot.finishClipUploads(f.clipUploadJobs.shift().input);
  assert.deepEqual((await f.store.latest(CLIENT)).data.files, before.data.files);
  assert.match(f.panel().text, /Всего — 39/);
  assert.equal(f.calls.filter((call) => call.method === "sendMessage" && !call.reply_markup
    && /Пакет не прикреплён.*До 40 фото и документов/.test(call.text)).length, 1);
  assert.ok(f.calls.some((call) => call.method === "deleteMessages"
    && overflow.every((part) => call.message_ids.includes(part.message_id))));

  await f.bot.message(f.input({ media_group_id: "fits", photo: [{ file_id: "accepted-photo" }] }));
  await f.bot.message(f.input({ media_group_id: "fits", video: { file_id: "accepted-video" } }));
  f.advance(2);
  await f.bot.finishClipUploads({ id: before.id });
  assert.match(f.panel().text, /Всего — 41/);
  const extra = f.input({ photo: [{ file_id: "overflow-photo" }] });
  await f.bot.message(extra);
  assert.ok(f.calls.some((call) => call.method === "deleteMessages" && call.message_ids.includes(extra.message_id)));
  assert.match(f.calls.at(-1).text, /Файлы не прикреплены/);
  assert.deepEqual((await f.store.latest(CLIENT)).data.files.slice(-2).map((file) => file.fileId),
    ["accepted-photo", "accepted-video"]);
  assert.match(f.panel().text, /Всего — 41/);
});

test("back clears the destination step while keeping the other answers", async (t) => {
  const f = fixture(t);
  await f.begin("clip");
  await f.press("back");
  await f.bot.message(f.input({ text: "Весёлый стиль" }));
  const photo = f.input({ photo: [{ file_id: "image-for-clip" }] });
  await f.bot.message(photo);
  for (const action of ["next", "date:2026-12-31"]) await f.press(action);
  assert.match(f.panel().text, /Срок создания песни — 31\.12\.2026\n/);

  await f.press("back");
  let { data } = await f.store.latest(CLIENT);
  assert.equal(data.step, "date");
  assert.equal(data.answers.date, undefined);
  assert.equal(data.answers.wishes, "Весёлый стиль");
  assert.equal(data.files.length, 1);
  assert.doesNotMatch(f.panel().text, /Выбрано —/);

  await f.press("back");
  ({ data } = await f.store.latest(CLIENT));
  assert.equal(data.step, "files");
  assert.deepEqual(data.files.map(({ source }) => source), [photo.message_id]);
  assert.ok(f.calls.some((m) => m.method === "deleteMessages" && m.message_ids.includes(photo.message_id)));
  await f.bot.message(photo);
  assert.deepEqual((await f.store.latest(CLIENT)).data.files.map(({ source }) => source), [photo.message_id]);

  await f.press("back");
  ({ data } = await f.store.latest(CLIENT));
  assert.equal(data.step, "wishes");
  assert.equal(data.answers.wishes, undefined);
  assert.equal(data.answers.story, "История о путешествии");
});

test("the wishes screen offers twelve colored styles, a reply hint and a separate skip button", async (t) => {
  const f = fixture(t);
  await f.bot.message(f.input({ text: "/start" }));
  for (const action of ["next", "option:mp3", "option:BYN", "option:normal", "occasion:none", "recipient:none", "story:none"]) {
    await f.press(action);
  }
  const keyboard = f.panel().reply_markup.inline_keyboard;
  const styles = keyboard.slice(0, 6);
  assert.deepEqual(styles.map((row) => row.map((b) => b.text)), [
    ["💞 Лирическая", "🎤 Поп"],
    ["💃 Танцевальная", "🥁 Ритмичная"],
    ["🎼 Акустика", "🎸 Рок"],
    ["🎧 Рэп / хип-хоп", "🎛️ Электронная"],
    ["🎙️ Шансон", "🎷 Джаз"],
    ["🎹 R&B", "🎻 Классика"],
  ]);
  assert.ok(styles.flat().every((b) => b.style === "danger"));
  assert.equal(keyboard[6][0].text, "⏭️ Пропустить");
  assert.equal(keyboard[6][0].style, "danger");
  assert.equal(keyboard.flat().find((b) => b.text === "➡ Дальше").style, undefined);
  const reply = f.calls.filter((m) => m.reply_markup?.keyboard).at(-1);
  assert.equal(reply.reply_markup.keyboard[0][0].text, "👆Отправьте ответ сообщением - до 650 знаков👆");

  await f.bot.callback(f.callback("wishes:dance"));
  const marked = f.panel().reply_markup.inline_keyboard[1];
  assert.equal(marked[0].text, "💃 Танцевальная 💛💛💛");
  assert.equal(marked.length, 2);
  const job = f.choiceJobs.shift();
  assert.equal(job.options.delay, 0.1);
  f.advance(job.options.delay);
  await f.bot.advanceChoice(job.input);
  assert.equal((await f.store.latest(CLIENT)).data.step, "files");
  assert.equal((await f.store.latest(CLIENT)).data.answers.wishes, "Танцевальная");

  await f.press("back");
  await f.bot.message(f.input({ text: "а".repeat(651) }));
  assert.match(f.panel().text, /до 650 знаков/);
  await f.bot.message(f.input({ text: "Акустика, пример https://example.com/song" }));
  assert.equal((await f.store.latest(CLIENT)).data.step, "files");
  assert.equal((await f.store.latest(CLIENT)).data.answers.wishes, "Акустика, пример https://example.com/song");
  await f.press("back");
  await f.press("wishes:skip");
  assert.equal((await f.store.latest(CLIENT)).data.step, "files");
  assert.equal((await f.store.latest(CLIENT)).data.answers.wishes, undefined);
});

test("the cartoon duration screen lists all four tariffs with leading clocks and BYN first", async (t) => {
  const f = fixture(t);
  await f.bot.message(f.input({ text: "/start" }));
  await f.press("next");
  await f.press("option:cartoon");
  const panel = f.panel();
  assert.equal(panel.text, [
    "Выберите длительность мультфильма.",
    "",
    "⏱ 1–1,5 мин — 85 BYN / 2800 ₽",
    "⏱ 1,5–2 мин — 120 BYN / 3400 ₽",
    "⏱ 2–2,5 мин — 150 BYN / 4200 ₽",
    "⏱ 2,5–3 мин — 180 BYN / 5000 ₽",
  ].join("\n"));
  assert.equal(panel.reply_markup.inline_keyboard[0][0].text, "⏱ 1–1,5 мин — 85 BYN / 2800 ₽");
  await f.press("option:short");
  assert.equal((await f.store.latest(CLIENT)).data.answers.duration, "short");
});

test("a valid text answer progresses exactly once on each screen with both keyboards", async (t) => {
  const f = fixture(t);
  await f.bot.message(f.input({ text: "/start" }));
  for (const action of ["next", "option:mp3", "option:BYN", "option:normal"]) await f.press(action);

  for (const [step, next, text, limit] of [
    ["occasion", "recipient", "День рождения", 200],
    ["recipient", "story", "Моя сестра Анна", 200],
    ["story", "wishes", "Наше первое путешествие", 1400],
    ["wishes", "files", "Джаз, пример https://example.com/music", 650],
  ]) {
    assert.ok(f.panel().reply_markup.inline_keyboard.length);
    const helper = f.calls.filter((m) => m.reply_markup?.keyboard).at(-1);
    await f.bot.message(f.input({ text: helper.reply_markup.keyboard[0][0].text }));
    await f.bot.message(f.input({ text: "  " }));
    await f.bot.message(f.input({ text: "а".repeat(limit + 1) }));
    let { data } = await f.store.latest(CLIENT);
    assert.equal(data.step, step);
    assert.equal(data.answers[step], undefined);

    const input = f.input({ text: `  ${text}  ` });
    const beforeTransition = f.calls.length;
    await f.bot.message(input);
    ({ data } = await f.store.latest(CLIENT));
    assert.equal(data.step, next);
    const transition = f.calls.slice(beforeTransition);
    const showIndex = transition.findIndex((m) => (m.method === "sendMessage" || m.method === "sendPhoto")
      && m.reply_markup?.inline_keyboard);
    const deleteIndex = transition.findIndex((m) => m.method === "deleteMessages" && m.message_ids.includes(input.message_id));
    assert.ok(showIndex >= 0 && deleteIndex > showIndex);
    assert.equal(data.answers[step], text);
    const calls = f.calls.length;
    await f.bot.message(input);
    assert.equal(f.calls.length, calls);
    assert.equal((await f.store.latest(CLIENT)).data.step, next);
  }
  assert.match(f.panel().text, /Нажмите на скрепку внизу/);
});

test("replaying a saved text answer recovers the next screen after a send failure", async (t) => {
  const f = fixture(t);
  await f.bot.message(f.input({ text: "/start" }));
  for (const action of ["next", "option:mp3", "option:BYN", "option:normal"]) await f.press(action);
  const failure = { code: 0 };
  f.rejectOnce("sendMessage", (params) => params.text.startsWith("Для кого заказ?"), failure);
  const input = f.input({ text: "День рождения" });
  await assert.rejects(() => f.bot.message(input), (error) => error === failure);
  assert.equal((await f.store.latest(CLIENT)).data.step, "recipient");
  assert.match(f.panel().text, /Какой повод/);
  assert.ok(!f.calls.some((m) => m.method === "deleteMessages" && m.message_ids.includes(input.message_id)));

  f.restart();
  await f.bot.message(input);
  assert.ok(f.calls.some((m) => m.method === "deleteMessages" && m.message_ids.includes(input.message_id)));
  const { data } = await f.store.latest(CLIENT);
  assert.match(f.panel().text, /Для кого заказ/);
  assert.equal(data.answers.occasion, "День рождения");
  assert.equal(data.answers.recipient, undefined);
  assert.equal(data.displayedTextId, input.message_id);
});

test("the welcome, options, calendar and review retain the exact texts and button rows", async (t) => {
  const f = fixture(t);
  const back = ["↩ Вернуться"];
  const home = ["🏠 В начало"];
  const navigation = [back, home];
  const keyboard = () => f.panel().reply_markup.inline_keyboard.map((row) => row.map(({ text }) => text));
  const labels = (text, rows) => {
    assert.equal(f.panel().text, text);
    assert.deepEqual(keyboard(), rows);
  };
  await f.bot.message(f.input({ text: "/start" }));
  labels([
    "<b>🎁 Здравствуйте!</b> Здесь можно заказать песню, мультфильм или ролик из фото.",
    "📋 <b>Условия заказа</b>:",
    "💳 <b>Предоплата</b> — 50%.",
    "📅 <b>Срок изготовления</b> — 1–2 недели.\n⚡ <b>Срочный заказ за день</b> — +30 BYN / +1000 ₽.",
    "✍️ <b>Согласование песни</b>\nТекст высылаю на согласование в течение недели. Для срочных заказов договариваемся о сроке отдельно.",
    "🎙 <b>Озвучка</b>\nПесни только с озвучкой. Минусовку не делаю.",
    "🎨 <b>Внешность в мультфильме</b>\nПерсонажи могут отличаться от фотографий. Сходство на 100% не гарантируется.",
    "📨 <b>Заявка и дедлайн</b>\nОтветы и материалы получит исполнитель. После получения заявки он подтвердит, сможет ли выполнить её к вашему дедлайну.",
  ].join("\n\n"), [["🤝 Принимаю условия"]]);
  const welcomeId = f.panel().message_id;
  f.rejectOnce("editMessageText", (request) => request.message_id === welcomeId,
    { code: 400, description: "Bad Request: there is no text in the message to edit" });
  const transitionStart = f.calls.length;
  await f.press("next");
  labels([
    "Что хотите заказать?", "", "• Песня в MP3 — 70 BYN / 2000 ₽",
    "• Песня + видео с одной фотографией — 95 BYN / 3000 ₽",
    "• Песня + клип из фото и видео — 120 BYN / 3800 ₽",
    "• Мультфильм + песня — цена зависит от длительности.",
    "• Отдельный ролик из фото — цена по согласованию.",
  ].join("\n"), [
    ["🎧 Песня в MP3"], ["🖼 Песня + 1 фото"], ["🎬 Песня + клип"],
    ["🎞 Мультфильм + песня"], ["📷 Ролик из фото"], ...navigation,
  ]);
  const transition = f.calls.slice(transitionStart);
  const service = transition.findIndex((call) => call.method === "sendMessage" && call.text.startsWith("Что хотите"));
  const removeWelcome = transition.findIndex((call) => call.message_ids?.includes(welcomeId));
  assert.ok(service >= 0 && removeWelcome > service);

  await f.press("option:cartoon");
  const durations = ["⏱ 1–1,5 мин — 85 BYN / 2800 ₽", "⏱ 1,5–2 мин — 120 BYN / 3400 ₽",
    "⏱ 2–2,5 мин — 150 BYN / 4200 ₽", "⏱ 2,5–3 мин — 180 BYN / 5000 ₽"];
  labels(["Выберите длительность мультфильма.", "", ...durations].join("\n"),
    [...durations.map((label) => [label]), ...navigation]);
  await f.press("option:medium");
  labels("В какой валюте удобнее оплатить?", [["🇧🇾 Белорусские руб"], ["🇷🇺 Российские руб"], ...navigation]);
  await f.press("option:RUB");
  labels("Выберите обычный или срочный заказ. Доплата за срочность — 30 BYN / 1000 ₽.",
    [["🗓 Обычный — 1–2 недели"], ["⚡ Срочный — за день"], ...navigation]);
  await f.press("option:normal");
  await f.press("occasion:none");
  await f.press("recipient:none");
  await f.press("story:none");
  await f.press("wishes:skip");
  labels([
    "ℹ️ Нажмите на скрепку внизу, чтобы прикрепить фотографии, видео или документы, например, текст песни в TXT, DOC или PDF. Можно пропустить.",
    "", "⚠️ Ограничение: до 40 фото и документов, до 10 видео, всего максимум 50 файлов.",
    "💬 Материалы можно отправить исполнителю позже в личном диалоге.",
    "", "🗂 Фото и документы — 0", "🎬 Видео — 0", "📦 Всего — 0",
  ].join("\n"), [["⏭️ Пропустить"], ["↩ Вернуться"], home]);
  await f.press("files:skip");
  const grid = keyboard();
  assert.equal(f.panel().text, "К какой дате нужна готовая работа?\nМеняйте месяц и год стрелками или нажмите на месяц для выбора из списка.");
  await f.press("months");
  labels("К какой дате нужна готовая работа?\nВыберите месяц.", [
    ["\u2800", "📆 2026", "▶"],
    ["\u2800", "\u2800", "\u2800"], ["\u2800", "\u2800", "\u2800"],
    ["\u2800", "\u2800", "\u2800"], ["\u2800", "\u2800", "✅ Декабрь"],
    ["↩ Вернуться к календарю"], home,
  ]);
  await f.press("days");
  assert.deepEqual(keyboard(), grid);
  await f.press("date:2026-12-25");
  labels([
    "👉 Обязательно проверьте заявку перед отправкой", "",
    "🎁 Услуга — Мультфильм + песня, 1,5–2 мин", "📅 Срок создания песни — 25.12.2026", "⏱️ Заказ — обычный",
    "", "💰 Цена — 3400 ₽", "💳 Предоплата — 1700 ₽", "💱 Валюта — ₽",
    "", "🎉 Повод — Просто так", "👤 Для кого — Просто так",
    "", "📝 История — Просто так", "", "🎵 Пожелания — не указаны", "📎 Материалы — 0",
    "", "Анкета принята. Отправьте анкету исполнителю. Исполнитель подтвердит, сможет ли он выполнить работу к указанному сроку.",
  ].join("\n"), [["↩ Вернуться", "📨 Отправить заявку"], home]);
  assert.equal(f.panel().photo, "summary-file");
});

test("an unsupported album member rejects the whole upload and preserves the accepted files", async (t) => {
  const f = fixture(t);
  await f.begin("mp3");
  await f.bot.message(f.input({ document: { file_id: "already-accepted" } }));
  const original = await f.store.latest(CLIENT);
  const album = [
    f.input({ media_group_id: "mixed", photo: [{ file_id: "valid-member" }] }),
    f.input({ media_group_id: "mixed", audio: { file_id: "unsupported-audio" } }),
  ];
  const start = f.calls.length;
  for (const message of album) await f.bot.message(message);
  f.advance(2);
  await f.bot.finishClipUploads({ id: original.id });
  assert.deepEqual((await f.store.latest(CLIENT)).data.files, original.data.files);
  assert.equal(f.panel().message_id, original.panel_id);
  const calls = f.calls.slice(start);
  assert.equal(calls.filter(({ text }) => text === "⚠️ Пакет не прикреплён. Отправьте фотографии, видео или документы.").length, 1);
  assert.ok(calls.some((call) => call.method === "deleteMessages"
    && album.every(({ message_id }) => call.message_ids.includes(message_id))));
  for (const message of album) await f.bot.message(message);
  assert.equal(f.calls.slice(start).length, calls.length);
});

test("a rejected restore album falls back to singles and keeps the unavailable file in the draft", async (t) => {
  const f = fixture(t);
  await f.begin("slideshow");
  const { id } = await f.store.latest(CLIENT);
  for (const name of ["unavailable", "available"]) {
    await f.bot.message(f.input({ media_group_id: "documents", document: { file_id: name } }));
  }
  f.advance(2);
  await f.bot.finishClipUploads({ id });
  await f.press("next");
  f.rejectOnce("sendMediaGroup", (call) => call.chat_id === CLIENT, { code: 413 });
  f.rejectOnce("sendDocument", (call) => call.document === "unavailable", { code: 400 });
  const start = f.calls.length;
  await f.press("back");
  const calls = f.calls.slice(start);
  const album = calls.findIndex((call) => call.method === "sendMediaGroup");
  const missing = calls.findIndex((call) => call.document === "unavailable");
  const available = calls.findIndex((call) => call.document === "available");
  const counter = calls.findIndex((call) => call.photo === "clip-hint-file");
  assert.ok(album >= 0 && album < missing && missing < available && available < counter);
  assert.match(f.panel().text, /^Часть материалов не удалось показать\. Файлы сохранены в анкете\./);
  assert.match(f.panel().text, /📦 Всего — 2/);
  const { data } = await f.store.latest(CLIENT);
  assert.deepEqual(data.files.map(({ fileId }) => fileId), ["unavailable", "available"]);
  assert.equal(data.files[0].restoredMessageId, undefined);
  assert.ok(data.files[1].restoredMessageId < f.panel().message_id);
  assert.equal(data.clientMaterials, null);
});

test("working delivery uses the original media type or identifies a missing file before the summary", async (t) => {
  const f = fixture(t);
  const files = [
    { kind: "photo", media: "image", source: 1, fileId: "original-photo" },
    { kind: "document", media: "document", source: 2, fileId: "missing-document", name: "lyrics.txt" },
  ];
  const id = await submitWithMaterials(f, files);
  const ownerOnly = ({ chat_id }) => chat_id === OWNER;
  const formatFailure = { code: 413 };
  f.rejectOnce("sendRichMessage", ownerOnly, formatFailure);
  f.rejectOnce("sendMediaGroup", ownerOnly, formatFailure);
  f.rejectOnce("sendDocument", ownerOnly, formatFailure);
  f.rejectOnce("sendDocument", ({ chat_id, document }) => chat_id === OWNER && document === "missing-document", { code: 400 });
  await f.drain();
  const working = f.calls.filter(ownerOnly);
  const found = working.findIndex((call) => call.method === "sendPhoto" && call.photo === "original-photo");
  const missing = working.findIndex((call) => call.method === "sendMessage" && call.text ===
    `Материалы к заявке №${id} • с файла 2. Не удалось доставить файл №2. Попросите клиента отправить его повторно.`);
  const summary = working.findIndex((call) => isOrderSummary(call, OWNER, id));
  assert.ok(found >= 0 && found < missing && missing < summary);
  assert.equal(working[found].caption, `Материалы к заявке №${id}`);
  assert.equal(working.some((call) => call.method === "copyMessage"), false);
  assert.equal((await f.store.application(id)).files_sent, 2);
});

test("final summaries retain the role-specific text, button order and acceptance state", async (t) => {
  const f = fixture(t);
  const id = await submitWithMaterials(f, []);
  await f.drainReceipts();
  await f.drainPerformer();
  await f.drain();
  const shared = [
    "🎁 Услуга — <b>Отдельный ролик из фото</b>", "📅 Срок создания песни — <b>25.12.2026</b>", "⏱️ Заказ — <b>обычный</b>",
    "", "💰 Цена — <b>По согласованию</b>", "💳 Предоплата — <b>50% после согласования стоимости</b>",
    "💱 Валюта — <b>BYN</b>", "", "🎉 Повод — <b>День рождения</b>", "👤 Для кого — <b>Для мамы Анны</b>",
    "", "📝 История — <b>История о путешествии</b>", "", "🎵 Пожелания — <b>не указаны</b>",
    "📎 Материалы — <b>0</b>", "", "Условия приняты. Исполнитель подтвердит, сможет ли выполнить работу к указанному сроку.",
  ];
  for (const [chatId, contact, action] of [
    [CLIENT, "Чат с исполнителем", "✨ Новый заказ"],
    [PERFORMER, "Чат с клиентом", "Подтвердить получение"],
    [OWNER, "Открыть чат с клиентом", null],
  ]) {
    const sent = f.calls.find((call) => isOrderSummary(call, chatId, id));
    const fields = chatId === CLIENT ? shared : [`👤 Клиент — <b>Клиент (ID ${CLIENT})</b>`, "", ...shared];
    assert.equal(sent.photo, "summary-file");
    assert.equal(sent.caption, [
      `<b>Новая заявка №${id}</b>`, "", ...fields, "", `Чтобы открыть личный чат, нажмите «${contact}» под этой сводкой.`,
    ].join("\n"));
    const expectedRows = [[{ text: `💬 ${contact}`, style: "danger" }]];
    if (action) expectedRows.push([{ text: action, style: "danger" }]);
    assert.deepEqual(sent.reply_markup.inline_keyboard.map((row) => row.map(({ text, style }) => ({ text, style }))), expectedRows);
  }
  const start = f.calls.length;
  await f.acknowledge(id);
  await f.drainPerformer();
  await f.drainReceipts();
  const tail = f.calls.slice(start);
  const markup = tail.find((call) => call.chat_id === PERFORMER && call.method === "editMessageReplyMarkup");
  assert.deepEqual(markup.reply_markup.inline_keyboard[1], [{ text: "✅ Подтверждение отправлено", disabled: {}, style: "success" }]);
  const receipt = tail.find((call) => call.chat_id === CLIENT && call.method === "sendMessage");
  assert.equal(receipt.text, `Исполнитель получил заявку №${id}. Срок и предоплату он подтвердит в переписке.`);
  assert.equal(receipt.reply_parameters.message_id, f.panel(CLIENT).message_id);
});

test("a lost response during upload restoration leaves the counter usable and avoids automatic duplicates", async (t) => {
  const f = fixture(t);
  await f.begin("slideshow");
  const { id } = await f.store.latest(CLIENT);
  for (const fileId of ["first", "second"]) {
    await f.bot.message(f.input({ media_group_id: "restore", document: { file_id: fileId } }));
  }
  f.advance(2);
  await f.bot.finishClipUploads({ id });
  await f.press("next");
  f.rejectOnce("sendMediaGroup", (call) => call.chat_id === CLIENT, new Error("fixture response lost"));
  await f.press("back");
  assert.match(f.panel().text, /^Доставка пакета не подтверждена\. Вложения сохранены в анкете\./);
  assert.match(f.panel().text, /📦 Всего — 2/);
  const { data } = await f.store.latest(CLIENT);
  assert.equal(data.clientMaterials.sendState, "uncertain");
  assert.equal(data.clientMaterials.dueAt, null);
  assert.deepEqual(data.files.map(({ fileId }) => fileId), ["first", "second"]);

  const start = f.calls.length;
  f.restart();
  f.advance(120);
  await f.bot.deliverPendingClientMaterials();
  await f.bot.deliverClientMaterials({ id });
  assert.equal(f.clientMaterialJobs.length, 0);
  assert.equal(f.calls.length, start);
  await f.press("clear");
  assert.match(f.panel().text, /📦 Всего — 0/);
  assert.deepEqual((await f.store.latest(CLIENT)).data.files, []);
});

test("calendar review recovers automatically after a lost photo response and a restart", async (t) => {
  const f = fixture(t, { materialsEnabled: false });
  await f.begin("mp3");
  const calendarId = f.panel().message_id;
  const start = f.calls.length;
  f.rejectOnce("sendPhoto", (request) => request.photo === "summary-file", { code: 0 });
  await f.press("date:2026-12-16");
  const row = await f.store.latest(CLIENT);
  assert.equal(row.data.answers.date, "2026-12-16");
  assert.equal(f.panel().message_id, calendarId);
  assert.match(f.panel().text, /К какой дате/);
  assert.equal(f.choiceJobs.length, 1);
  const retry = f.choiceJobs.shift();
  assert.equal(retry.options.delay, 5);
  f.restart();
  f.advance(4.999);
  await f.bot.advancePendingChoices();
  assert.equal(f.choiceJobs.length, 0);
  f.advance(0.001);
  await f.bot.advancePendingChoices();
  assert.equal(f.choiceJobs.length, 1);
  const { input } = f.choiceJobs.shift();
  await Promise.all([f.bot.advanceChoice(input), f.bot.advanceChoice(input)]);
  assert.equal(f.panel().message_id, calendarId);
  assert.match(f.panel().text, /Обязательно проверьте заявку/);
  assert.match(f.panel().text, /16\.12\.2026/);
  assert.match(f.panel().text, /меньше недели/);
  assert.equal((await f.store.latest(CLIENT)).client, null);
  assert.equal(f.queued.length, 0);
  f.advance(180);
  await f.bot.advancePendingChoices();
  await f.bot.advanceChoice(retry.input);
  assert.equal(f.choiceJobs.length, 0);
  const calls = f.calls.slice(start);
  assert.equal(calls.filter((call) => call.method === "sendPhoto").length, 1);
  assert.equal(calls.filter((call) => call.method === "editMessageText").length, 1);
  f.callback("back");
  await f.press("submit");
  assert.equal((await f.store.latest(CLIENT)).data.step, "sent");
});

test("calendar review survives repeated outages while showing a long answer", async (t) => {
  const f = fixture(t, { materialsEnabled: false });
  await f.begin("mp3");
  const row = await f.store.latest(CLIENT);
  const story = "я".repeat(1300);
  assert.ok(await f.store.save(row, { ...row.data, answers: { ...row.data.answers, story } }));
  f.rejectOnce("sendMessage", (request) => request.text.includes(story), { code: 0 });
  await f.press("date:2026-12-25");
  for (const error of [{ code: 0 }, { code: 429, parameters: { retry_after: 12 } }]) {
    const job = f.choiceJobs.shift();
    f.advance(job.options.delay);
    f.rejectOnce("editMessageText", (request) => request.text.includes(story), error);
    await f.bot.advanceChoice(job.input);
    assert.equal(f.choiceJobs.length, 1);
    assert.equal(f.choiceJobs[0].options.delay, error.parameters?.retry_after ?? 5);
  }
  const retry = f.choiceJobs.shift();
  f.advance(retry.options.delay);
  await f.bot.advanceChoice(retry.input);
  assert.ok(f.panel().text.includes(story));
  assert.match(f.panel().text, /25\.12\.2026/);
  f.callback("submit");
  await f.press("back");
  assert.equal((await f.store.latest(CLIENT)).data.step, "date");
  assert.equal(f.choiceJobs.length, 0);
});

test("calendar review retries cannot replace a new draft", async (t) => {
  const f = fixture(t, { materialsEnabled: false });
  await f.begin("mp3");
  f.rejectOnce("sendPhoto", () => true, { code: 0 });
  await f.press("date:2026-12-25");
  const retry = f.choiceJobs.shift();
  await f.bot.message(f.input({ text: "/start" }));
  const start = f.calls.length;
  f.advance(180);
  await f.bot.advancePendingChoices();
  await f.bot.advanceChoice(retry.input);
  assert.equal(f.calls.length, start);
  assert.equal(f.choiceJobs.length, 0);
  assert.equal((await f.store.latest(CLIENT)).data.step, "terms");
});

test("calendar review recovery rejects invalid stored deadlines and states", async (t) => {
  const f = fixture(t, { materialsEnabled: false });
  const row = await f.store.open(CLIENT);
  for (const reviewRetry of [{}, { readyAt: "5" }, { readyAt: -1 }, { readyAt: 5, notice: false }]) {
    await assert.rejects(f.store.save(row, { ...row.data, step: "review", reviewRetry }), /повтора показа/);
  }
  await assert.rejects(f.store.save(row, { ...row.data, reviewRetry: { readyAt: 0 } }), /повтора показа/);
  assert.equal((await f.store.latest(CLIENT)).version, row.version);
});

test("calendar review recovers after a lost package response and a network outage without resending files", async (t) => {
  const f = fixture(t);
  await f.begin("slideshow");
  await f.bot.message(f.input({ document: { file_id: "original" } }));
  await f.press("next");
  f.rejectOnce("sendRichMessage", isMaterialPackage, { code: 0 });
  f.rejectOnce("sendPhoto", (request) => request.photo === "summary-file", { code: 0 });
  await f.press("date:2026-12-25");
  f.restart();
  f.choiceJobs.length = 0;
  f.advance(180);
  await f.bot.advancePendingChoices();
  await f.bot.advanceChoice(f.choiceJobs.shift().input);
  await f.bot.deliverPendingClientMaterials();
  assert.equal(f.clientMaterialJobs.length, 0);
  assert.equal(f.calls.filter(isMaterialPackage).length, 1);
  assert.equal((await f.store.latest(CLIENT)).data.clientMaterials.sendState, "uncertain");
  assert.match(f.panel().text, /Доставка пакета не подтверждена/);
  assert.match(f.panel().text, /25\.12\.2026/);
  f.callback("submit");
});

test("calendar review runs through the local queue after a transport error without a second update", async (t) => {
  const db = openDatabase(":memory:");
  const shutdown = new AbortController();
  const timeout = setTimeout(() => shutdown.abort(), 12_000);
  t.after(() => { clearTimeout(timeout); db.close(); });
  const store = createStore(db);
  const row = await store.open(CLIENT);
  const { day, year, month } = minskNow(Date.now() + 10 * 86400_000);
  const answers = { service: "mp3", currency: "BYN", speed: "normal", occasion: "Праздник", recipient: "Мама", story: "Песня" };
  assert.ok(await store.setPanel(row, 42, null, null));
  assert.ok(await store.save(row, { ...row.data, step: "date", answers, dateView: [year, month] }));
  let attempts = 0;
  let review;
  const api = {
    async getMe() { return { username: "fixture_bot" }; },
    async getWebhookInfo() { return {}; },
    async getUpdates({ offset }, signal) {
      if (offset == null) return [{ update_id: 1, callback_query: {
        id: "day", from: { id: CLIENT }, data: `${row.id}:0|date:${day}`,
        message: { chat: { id: CLIENT, type: "private" }, message_id: 42 },
      } }];
      if (!signal.aborted) await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
      return [];
    },
    async answerCallbackQuery() { return true; },
    async editMessageReplyMarkup() { return { message_id: 42 }; },
    sendPhoto: telegramApi("111:fixture", async () => {
      attempts++;
      throw new TypeError("connection lost");
    }).sendPhoto,
    async editMessageText(params) {
      review = params;
      shutdown.abort();
      return { message_id: params.message_id };
    },
  };
  await runLocal({ api, db, shutdown, owner: OWNER, performer: PERFORMER, logger: { info() {}, warn() {} } });
  assert.equal(attempts, 1);
  assert.equal(review.message_id, 42);
  assert.ok(review.text.includes(day.split("-").reverse().join(".")));
  assert.ok(review.reply_markup.inline_keyboard.flat().some((b) => b.callback_data.endsWith("|submit")));
  assert.deepEqual(await store.dueChoices(Date.now() + 120_000), []);
});

test("calendar review remains recoverable when the process loses the panel checkpoint", async (t) => {
  const f = fixture(t, { materialsEnabled: false });
  await f.begin("mp3");
  const calendarId = f.panel().message_id;
  f.rejectDatabaseWriteOnce((sql) => sql.includes("SET panel_id = :panel"));
  await assert.rejects(f.press("date:2026-12-25"), /fixture database write failure/);
  f.restart();
  f.advance(61);
  await f.bot.advancePendingChoices();
  assert.equal(f.choiceJobs.length, 1);
  await f.bot.advanceChoice(f.choiceJobs.shift().input);
  const row = await f.store.latest(CLIENT);
  assert.equal(row.panel_id, calendarId);
  assert.equal(row.data.reviewRetry, undefined);
  assert.match(f.panel().text, /25\.12\.2026/);
  f.callback("submit");
});

test("calendar review does not retry a blocked chat", async (t) => {
  const f = fixture(t, { materialsEnabled: false });
  await f.begin("mp3");
  f.rejectOnce("sendPhoto", () => true, { code: 403 });
  await assert.rejects(f.press("date:2026-12-25"), (error) => error.code === 403);
  f.advance(180);
  await f.bot.advancePendingChoices();
  assert.equal(f.choiceJobs.length, 0);
});

test("a shared working chat receives one actionable summary after calendar recovery", async (t) => {
  const f = fixture(t, { materialsEnabled: false, owner: PERFORMER });
  await f.begin("mp3");
  f.rejectOnce("sendPhoto", (request) => request.photo === "summary-file", { code: 0 });
  await f.press("date:2026-12-25");
  f.choiceJobs.length = 0;
  f.restart();
  f.advance(5);
  await f.bot.advancePendingChoices();
  await f.bot.advanceChoice(f.choiceJobs.shift().input);
  await f.press("submit");
  const { id } = await f.store.latest(CLIENT);
  await f.drainReceipts();
  await f.drainPerformer();
  const performer = f.panel(PERFORMER);
  assert.equal(f.queued.length, 0);
  assert.equal((await f.store.application(id)).due_at, null);
  f.restart();
  await f.bot.deliverPendingOrders();
  await f.bot.deliverOrder({ id });
  await f.drain();
  const working = f.calls.filter((call) => isOrderSummary(call, PERFORMER, id));
  assert.equal(working.length, 1);
  assert.deepEqual(performer.reply_markup.inline_keyboard.flat().map((b) => b.text),
    ["💬 Чат с клиентом", "Подтвердить получение"]);
  const accept = performer.reply_markup.inline_keyboard.flat().find((b) => b.text === "Подтвердить получение");
  const notices = () => f.calls.filter((call) => call.text?.startsWith("Исполнитель получил заявку №"));
  const click = (message_id) => f.bot.callback({
    id: "confirm", from: { id: PERFORMER }, data: accept.callback_data,
    message: { message_id, chat: { id: PERFORMER, type: "private" } },
  });
  await click(performer.message_id + 1);
  await f.drainReceipts();
  assert.equal(notices().length, 0);
  await click(performer.message_id);
  f.receiptJobs.length = 0;
  f.restart();
  await f.bot.deliverPendingReceipts();
  await f.drainReceipts();
  await click(performer.message_id);
  await f.drainReceipts();
  assert.equal(notices().length, 1);
  assert.equal(notices()[0].chat_id, CLIENT);
  assert.match(notices()[0].text, new RegExp(`заявку №${id}\\.`));
  assert.equal(notices()[0].reply_parameters.message_id, f.panel(CLIENT).message_id);
});

test("recovery retires a pending owner copy saved before shared working summaries", async (t) => {
  const f = fixture(t, { owner: PERFORMER, materialsEnabled: false });
  await f.begin("mp3");
  await f.press("date:2026-12-25");
  const draft = await f.store.latest(CLIENT);
  const data = {
    ...draft.data, step: "sent", quote: orderQuote(draft.data), ownerRecipientId: PERFORMER,
    performerSummary: { recipientId: PERFORMER, messageId: 501, dueAt: null },
  };
  assert.ok(await f.store.save(draft, data, { client: {}, now: 0 }));
  assert.equal((await f.store.application(draft.id)).due_at, 0);
  const start = f.calls.length;
  f.restart();
  await f.bot.deliverPendingOrders();
  await f.drain();
  const saved = await f.store.application(draft.id);
  assert.equal(saved.due_at, null);
  assert.equal(saved.data.performerSummary.messageId, 501);
  assert.equal(f.calls.length, start);
});
