import { setTimeout as sleep } from "node:timers/promises";

import { createBot } from "../tgcloud/lib/bot.js";
import { CLIP_HINT_CONTENT_TYPE, CLIP_HINT_FILENAME, clipHintImageBytes } from "../tgcloud/lib/clip-hint-image.js";
import { createStore } from "../tgcloud/lib/storage.js";
import { SUMMARY_CONTENT_TYPE, SUMMARY_FILENAME, summaryImageBytes } from "../tgcloud/lib/summary-image.js";
import { WELCOME_CONTENT_TYPE, WELCOME_FILENAME, welcomeImageBytes } from "../tgcloud/lib/welcome/image.js";
import { TelegramError } from "./telegram.js";

const FATAL_CODES = new Set([401, 404, 409]);
const isRetryable = (error) => error.code === 0 || error.code === 429 || error.code >= 500;

async function pause(ms, signal) {
  try {
    await sleep(ms, undefined, { signal });
  } catch (error) {
    if (error.name !== "AbortError") throw error;
  }
}

export function localDeliveryQueue() {
  const scheduled = new Map();
  return {
    async enqueue(name, { id }, { delay = 0 } = {}) {
      if (!["deliverOrder", "deliverReceipt", "deliverPerformerSummary", "advanceChoice", "finishClipUploads",
        "deliverClientMaterials"].includes(name)
        || !Number.isSafeInteger(id)) {
        throw new Error("Неизвестная локальная задача.");
      }
      // The shared outbox persists the due time before enqueueing a delayed attempt.
      if (name === "deliverOrder" && delay > 0) return;
      const key = `${name}:${id}`;
      const runAt = Date.now() + delay * 1000;
      if (!scheduled.has(key) || scheduled.get(key).runAt > runAt) scheduled.set(key, { name, id, runAt });
    },
    drain(name) {
      const now = Date.now();
      const ready = [...scheduled.values()].filter((job) => job.name === name && job.runAt <= now);
      for (const { id } of ready) scheduled.delete(`${name}:${id}`);
      return ready;
    },
    waitTime(name, interval) {
      const now = Date.now();
      let delay = interval;
      for (const job of scheduled.values()) {
        if (job.name === name) delay = Math.min(delay, Math.max(0, job.runAt - now));
      }
      return delay;
    },
  };
}

export async function pollUpdates(api, bot, signal, logger = console) {
  let offset;
  let connected = false;
  while (!signal.aborted) {
    let updates;
    try {
      updates = await api.getUpdates({
        ...(offset === undefined ? {} : { offset }),
        allowed_updates: ["message", "callback_query"],
        timeout: 10,
      }, signal);
    } catch (error) {
      if (signal.aborted) break;
      if (!(error instanceof TelegramError) || FATAL_CODES.has(error.code)) throw error;
      logger.warn(`Ошибка получения обновлений Telegram (${error.code}).`);
      await pause(Math.max(2, error.parameters.retry_after ?? 0) * 1000, signal);
      continue;
    }
    if (!connected) {
      logger.info("Получение обновлений Telegram работает.");
      connected = true;
    }
    if (updates.length === 0) offset = undefined;
    for (const update of updates) {
      if (signal.aborted) break;
      try {
        if (update.callback_query) await bot.callback(update.callback_query);
        else if (update.message) await bot.message(update.message);
      } catch (error) {
        if (!(error instanceof TelegramError) || FATAL_CODES.has(error.code)) throw error;
        if (isRetryable(error)) {
          await pause(Math.max(2, error.parameters.retry_after ?? 0) * 1000, signal);
          break;
        }
        logger.warn(`Telegram отклонил обработку обновления (${error.code}).`);
      }
      offset = update.update_id + 1;
    }
  }
}

async function runJobs(queue, signal, { name, handle, recover, interval }) {
  let nextSweep = 0;
  while (!signal.aborted) {
    // The sweep recovers saved work after a process restart.
    if (Date.now() >= nextSweep) {
      await recover();
      nextSweep = Date.now() + 1000;
    }
    for (const { id } of queue.drain(name)) {
      if (signal.aborted) break;
      await handle({ id });
    }
    await pause(queue.waitTime(name, interval), signal);
  }
}

export async function runLocal({ api, db, shutdown, owner, performer, logger = console }) {
  const info = await api.getMe();
  const webhook = await api.getWebhookInfo();
  if (webhook.url) throw new Error("У бота настроен webhook. Для локального запуска отключите его.");
  const queue = localDeliveryQueue();
  const bot = createBot({
    api, store: createStore(db), tasks: queue, owner, performer,
    welcomePhoto: () => new File([welcomeImageBytes()], WELCOME_FILENAME, { type: WELCOME_CONTENT_TYPE }),
    summaryPhoto: () => new File([summaryImageBytes()], SUMMARY_FILENAME, { type: SUMMARY_CONTENT_TYPE }),
    clipHintPhoto: () => new File([clipHintImageBytes()], CLIP_HINT_FILENAME, { type: CLIP_HINT_CONTENT_TYPE }),
    makeMaterialFile: (bytes, name, type) => new File([bytes], name, { type }),
  });
  logger.info(`JavaScript-бот запущен: https://t.me/${info.username}`);
  const workers = [
    pollUpdates(api, bot, shutdown.signal, logger),
    runJobs(queue, shutdown.signal, {
      name: "deliverOrder", handle: bot.deliverOrder, recover: bot.deliverPendingOrders, interval: 1000,
    }),
    runJobs(queue, shutdown.signal, {
      name: "deliverPerformerSummary", handle: bot.deliverPerformerSummary,
      recover: bot.deliverPendingPerformerSummaries, interval: 1000,
    }),
    runJobs(queue, shutdown.signal, {
      name: "deliverReceipt", handle: bot.deliverReceipt, recover: bot.deliverPendingReceipts, interval: 100,
    }),
    runJobs(queue, shutdown.signal, {
      name: "advanceChoice", handle: bot.advanceChoice, recover: bot.advancePendingChoices, interval: 100,
    }),
    runJobs(queue, shutdown.signal, {
      name: "finishClipUploads", handle: bot.finishClipUploads, recover: bot.finishPendingClipUploads, interval: 100,
    }),
    runJobs(queue, shutdown.signal, {
      name: "deliverClientMaterials", handle: bot.deliverClientMaterials,
      recover: bot.deliverPendingClientMaterials, interval: 100,
    }),
  ];
  try {
    await Promise.all(workers);
  } finally {
    shutdown.abort();
    await Promise.allSettled(workers);
  }
}
