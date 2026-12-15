import assert from "node:assert/strict";
import { test } from "node:test";
import { restrictPilotApi } from "../local/pilot.js";

const update = (updateId, chatId) => ({
  update_id: updateId,
  message: { chat: { id: chatId, type: "private" }, from: { id: chatId } },
});

test("the pilot leaves the first unrelated update and later updates unacknowledged", async () => {
  const accepted = update(1, 10);
  const unrelated = update(2, 30);
  const later = update(3, 20);
  const api = restrictPilotApi({
    getUpdates: async (params) => {
      assert.ok(!Object.hasOwn(params, "allowed_updates"));
      return params.offset === undefined ? [accepted, unrelated, later] : [unrelated, later];
    },
  }, new Set([10, 20]));

  assert.deepEqual(await api.getUpdates({ timeout: 1, allowed_updates: ["message"] }), [accepted]);
  await assert.rejects(api.getUpdates({ offset: 2, timeout: 1 }), /вне тестовых чатов/);
});

test("the pilot keeps Bot API chat operations inside the approved chats", async () => {
  const api = restrictPilotApi({ copyMessage: async (params) => params }, new Set([10, 20]));
  const allowed = { chat_id: 20, from_chat_id: 10 };
  assert.deepEqual(await api.copyMessage(allowed), allowed);
  await assert.rejects(api.copyMessage({ chat_id: 30, from_chat_id: 10 }), /вне разрешённых тестовых чатов/);
  await assert.rejects(api.copyMessage({ chat_id: 20, from_chat_id: 30 }), /вне разрешённых тестовых чатов/);
});
