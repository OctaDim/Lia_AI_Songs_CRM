# LIA SONGS Telegram bot

The bot collects creative orders for songs, cartoons, and photo slideshows. Clients receive private summaries. The performer and owner receive working summaries and the attachments tied to each order.

## Local startup

Use Node.js 22.13 or later. Use a test bot for local verification. Set `TELEGRAM_OWNER_ID` and `TELEGRAM_PERFORMER_ID` to the Telegram user IDs of the two recipients. Supply the Bot API token through `TELEGRAM_BOT_TOKEN` or an owner-readable file at `data/bot.token`. `--token-file` overrides the environment. Bot API tokens, local SQLite files, CLI credentials, and logs are local installation data.

Run `npm start` from the repository root. The local adapter starts polling after checking the bot token and webhook configuration. Use `npm start -- --help` for arguments. Starting polling requires a bot without an active webhook. The recipient accounts must open the bot before it can send them messages.

Verify local behavior with `npm test`. The suite uses temporary SQLite databases and a substitute for the Telegram API. It exercises the real JavaScript handlers, queue transitions, attachment limits, and authorization checks. The tests do not require a Bot API token.

## Telegram Serverless

Telegram Serverless deploys the JavaScript handlers, tasks, libraries and SQLite schema under `tgcloud/`. `tgcloud.jsonc` declares the recovery task schedule. Runtime dependencies come from the platform SDK. The Node.js polling adapter under `local/` is for local use.

Before switching a bot to Serverless, enable the feature in BotFather and configure the bot's private KV key `lia-songs:roles` with numeric `owner` and `performer` values. A temporary task run through the authenticated CLI can write the record with `kv.set`. Keep the temporary task out of the deployed module set. Check the bound bot and the schema migration before deploying the handlers. Stop the previous polling process before switching to the platform-managed webhook. Migrate working data only after the migration scope is agreed and rehearsed.

Once test access is available, verify two client chats, two working recipients, a complete 50-file package, and the fallback for Telegram rejections. The local V8 SDK substitute checks the deployment module graph. The live queue, multipart payload size, and Telegram rendering need platform verification. [Telegram Serverless](https://core.telegram.org/bots/serverless/)

## Interrupted delivery

Telegram rejections can reschedule an order at its saved file offset. A lost response leaves the affected delivery in `uncertain`. A worker stopped during a send can leave `sending` with an expired lease. Inspect the order and the specific recipient's chat before resuming either case. If the send succeeded, reconcile the message IDs and file offset together. If it did not, schedule only the pending part. Other recipients remain independent.

## Documents

- [Bot specification](harness/project/specs/2026-12-15-lia-songs-bot.md)
- [Transfer and regression test plan](harness/project/docs/plans/2026-12-15-1947-feat-lia-songs-bot-transfer-plan.md)
- [LiAservise baseline](harness/project/docs/2026-12-15-lia-songs-bot-baseline.md)
