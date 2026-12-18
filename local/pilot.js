import { fileURLToPath } from "node:url";

import { openDatabase } from "./database.js";
import { runLocal } from "./runtime.js";
import { telegramApi, TelegramError } from "./telegram.js";
import { positiveId } from "../tgcloud/lib/validation.js";

class PilotError extends Error {}

export function restrictPilotApi(api, allowedChats) {
  const scoped = Object.fromEntries(Object.entries(api).map(([method, call]) => [
    method,
    async (params, signal) => {
      for (const chatId of [params?.chat_id, params?.from_chat_id]) {
        if (chatId != null && !allowedChats.has(chatId)) {
          throw new PilotError("Действие вне разрешённых тестовых чатов.");
        }
      }
      return call(params, signal);
    },
  ]));

  scoped.getUpdates = async ({ offset, timeout }, signal) => {
    // Keep Telegram's existing allowed_updates setting. Stop before confirming
    // the first update outside the approved private chats.
    const batch = await api.getUpdates({ offset, timeout }, signal);
    const accepted = [];
    for (const update of batch) {
      const message = update.callback_query?.message ?? update.message ?? update.my_chat_member;
      const sender = update.callback_query?.from?.id ?? update.message?.from?.id ?? update.my_chat_member?.from?.id;
      if (message?.chat?.type !== "private" || !allowedChats.has(message.chat.id) || sender !== message.chat.id) {
        if (accepted.length) break;
        throw new PilotError("В очереди обновление вне тестовых чатов. Опрос остановлен без подтверждения этого обновления.");
      }
      accepted.push(update);
    }
    return accepted;
  };
  return scoped;
}

async function main() {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const expectedBot = process.env.TELEGRAM_PILOT_USERNAME?.trim().toLowerCase();
  const client = Number(process.env.TELEGRAM_PILOT_CLIENT_ID);
  const owner = Number(process.env.TELEGRAM_OWNER_ID);
  const performer = Number(process.env.TELEGRAM_PERFORMER_ID);

  if (!token || !expectedBot || ![client, owner, performer].every(positiveId)
      || client === owner || client === performer || !process.argv[2]) {
    throw new PilotError("Укажите тестовый токен, ожидаемое имя бота, разрешённые роли и отдельную SQLite.");
  }

  const api = telegramApi(token);
  const scoped = restrictPilotApi(api, new Set([client, owner, performer]));
  scoped.getMe = async () => {
    const identity = await api.getMe();
    if (identity?.username?.toLowerCase() !== expectedBot) {
      throw new PilotError("Токен относится к другому боту.");
    }
    return identity;
  };

  if (process.argv[2] === "--check") {
    await scoped.getMe();
    if ((await scoped.getWebhookInfo()).url) throw new PilotError("У тестового бота настроен webhook.");
    await scoped.getUpdates({ timeout: 0 });
    console.log("Тестовый бот подтвердил доступ к Telegram и опрос разрешённых чатов.");
    return;
  }

  process.umask(0o077);
  const db = openDatabase(process.argv[2]);
  const shutdown = new AbortController();
  const stop = () => shutdown.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    await runLocal({ api: scoped, db, shutdown, owner, performer });
  } finally {
    db.close();
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    if (error instanceof PilotError) console.error(error.message);
    else if (error instanceof TelegramError) console.error(`Ошибка Telegram (${error.code}).`);
    else console.error("Не удалось выполнить тестовый прогон.");
    process.exitCode = 1;
  }
}
