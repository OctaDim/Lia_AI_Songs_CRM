import { getBot } from "../lib/runtime.js";

export default async function (query) {
  const bot = await getBot();
  await bot.callback(query);
}
