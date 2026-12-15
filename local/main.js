import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";

import { openDatabase } from "./database.js";
import { runLocal } from "./runtime.js";
import { telegramApi, TelegramError } from "./telegram.js";
import { positiveId } from "../tgcloud/lib/validation.js";

async function main() {
  process.umask(0o077);
  const { values } = parseArgs({
    options: {
      "token-file": { type: "string" },
      db: { type: "string", default: "data/liabot-js.sqlite3" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log("node local/main.js [--token-file data/bot.token] [--db data/liabot-js.sqlite3]");
    return;
  }

  let token = values["token-file"] ? "" : process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) {
    try {
      token = (await readFile(values["token-file"] ?? "data/bot.token", "utf8")).trim();
    } catch {
      throw new Error("Укажите файл токена через --token-file или задайте TELEGRAM_BOT_TOKEN.");
    }
  }
  if (!/^\d+:[A-Za-z0-9_-]+$/.test(token)) throw new Error("Недопустимый формат токена Bot API.");

  const owner = Number(process.env.TELEGRAM_OWNER_ID);
  const performer = Number(process.env.TELEGRAM_PERFORMER_ID);
  if (!positiveId(owner) || !positiveId(performer)) {
    throw new Error("Задайте Telegram ID владельца и исполнителя в TELEGRAM_OWNER_ID и TELEGRAM_PERFORMER_ID.");
  }

  const db = openDatabase(values.db);
  const shutdown = new AbortController();
  const stop = () => shutdown.abort();
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  try {
    await runLocal({ api: telegramApi(token), db, shutdown, owner, performer });
  } finally {
    db.close();
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
  }
}

try {
  await main();
} catch (error) {
  if (error instanceof TelegramError) console.error(error.message);
  else console.error(error instanceof Error ? error.message : "Не удалось запустить локального бота.");
  process.exitCode = 1;
}
