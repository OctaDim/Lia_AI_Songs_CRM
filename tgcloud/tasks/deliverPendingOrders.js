import { getBot } from "../lib/runtime.js";

export default async function () {
  const bot = await getBot();
  await bot.advancePendingChoices();
  await bot.finishPendingClipUploads();
  await bot.deliverPendingClientMaterials();
  await bot.deliverPendingOrders();
  await bot.deliverPendingPerformerSummaries();
  await bot.deliverPendingReceipts();
}
