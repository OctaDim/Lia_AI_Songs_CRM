import { getBot } from "../lib/runtime.js";

export default async function (message) {
  const bot = await getBot();
  await bot.message(message);
}
