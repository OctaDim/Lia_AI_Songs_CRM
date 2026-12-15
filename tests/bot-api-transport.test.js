import assert from "node:assert/strict";
import { test } from "node:test";
import { telegramApi } from "../local/telegram.js";

test("local Bot API sends an album as multipart with the original document bytes", async () => {
  const bytes = new Uint8Array([0, 5, 128, 255]);
  const api = telegramApi("111:fixture", async (url, { body }) => {
    assert.ok(new URL(url).pathname.endsWith("/sendMediaGroup"));
    assert.ok(body instanceof FormData);
    assert.equal(body.get("chat_id"), "51");
    assert.deepEqual(JSON.parse(body.get("reply_parameters")), { message_id: 52 });
    assert.deepEqual(JSON.parse(body.get("media")), [
      { type: "document", media: "existing-document", caption: "Материалы к заявке №3" },
      { type: "document", media: "attach://album_media_1" },
    ]);
    const original = body.get("album_media_1");
    assert.equal(original.name, "lyrics.txt");
    assert.equal(original.type, "text/plain");
    assert.deepEqual(new Uint8Array(await original.arrayBuffer()), bytes);
    return Response.json({ ok: true, result: [{ message_id: 54 }, { message_id: 55 }] });
  });
  assert.equal((await api.sendMediaGroup({ chat_id: 51, reply_parameters: { message_id: 52 }, media: [
    { type: "document", media: "existing-document", caption: "Материалы к заявке №3" },
    { type: "document", media: new File([bytes], "lyrics.txt", { type: "text/plain" }) },
  ] })).length, 2);
});
