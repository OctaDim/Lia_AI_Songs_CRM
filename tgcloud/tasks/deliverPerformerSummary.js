import { getBot } from "../lib/runtime.js";

export default async function (input) {
  const bot = await getBot();
  await bot.deliverPerformerSummary(input);
}
