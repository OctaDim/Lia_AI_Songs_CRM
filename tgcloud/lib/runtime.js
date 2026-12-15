import { api, db, InputFile, kv, tasks } from "sdk";
import { createBot } from "./bot.js";
import { CLIP_HINT_CONTENT_TYPE, CLIP_HINT_FILENAME, clipHintImageBytes } from "./clip-hint-image.js";
import { createStore } from "./storage.js";
import { SUMMARY_CONTENT_TYPE, SUMMARY_FILENAME, summaryImageBytes } from "./summary-image.js";
import { WELCOME_CONTENT_TYPE, WELCOME_FILENAME, welcomeImageBytes } from "./welcome/image.js";
import { positiveId } from "./validation.js";

export async function getBot() {
  const roles = await kv.get("lia-songs:roles");
  if (!positiveId(roles?.owner) || !positiveId(roles?.performer)) throw new Error("В Telegram Serverless не настроены получатели заявок.");
  return createBot({
    api, store: createStore(db), tasks, owner: roles.owner, performer: roles.performer,
    welcomePhoto: () => new InputFile(welcomeImageBytes(), WELCOME_FILENAME, { type: WELCOME_CONTENT_TYPE }),
    summaryPhoto: () => new InputFile(summaryImageBytes(), SUMMARY_FILENAME, { type: SUMMARY_CONTENT_TYPE }),
    clipHintPhoto: () => new InputFile(clipHintImageBytes(), CLIP_HINT_FILENAME, { type: CLIP_HINT_CONTENT_TYPE }),
    makeMaterialFile: (bytes, name, type) => new InputFile(bytes, name, { type }),
  });
}
