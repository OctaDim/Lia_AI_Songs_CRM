# LIA SONGS Telegram bot

The bot collects creative orders for songs, cartoons, and photo slideshows. Clients receive private summaries. The performer and owner receive working summaries and the attachments tied to each order.

## Local startup

Use Node.js 22.13 or later. Use a test bot for local verification. Set `TELEGRAM_OWNER_ID` and `TELEGRAM_PERFORMER_ID` to the Telegram user IDs of the two recipients. Supply the Bot API token through `TELEGRAM_BOT_TOKEN` or an owner-readable file at `data/bot.token`. `--token-file` overrides the environment. Bot API tokens, local SQLite files, CLI credentials, and logs are local installation data.

Run `npm start` from the repository root. The local adapter starts polling after checking the bot token and webhook configuration. Use `npm start -- --help` for arguments. Starting polling requires a bot without an active webhook. The recipient accounts must open the bot before it can send them messages.

Verify local behavior with `npm test`. The suite uses temporary SQLite databases and a substitute for the Telegram API. It exercises the real JavaScript handlers, queue transitions, attachment limits, and authorization checks. The tests do not require a Bot API token.

For every bot change, use the [2026-12-17-lia-songs-bot-regression-map.md](harness/project/docs/2026-12-17-lia-songs-bot-regression-map.md) to check the changed behavior and related scenarios before running the full `npm test` suite.

## Live acceptance through the Bot API

Configure the owner and performer IDs for two distinct test recipients. Save the separate test bot's token in the ignored file `data/test-bot.token`, readable only by its owner. Once both recipients and two separate client accounts have opened that bot, start the local adapter with its own database.

```sh
npm start -- --token-file data/test-bot.token --db data/lia-test.sqlite3
```

The first client submits 40 non-video files and 10 videos. Send the videos as files to exercise document classification. The second client submits an order with a different answer and a different file. In each working chat, match each package and the summary that follows it by order number. Check the 50 files in order, including any fallback parts sent by the bot. Each client should see their own summary and then one acknowledgement after the performer confirms that order.

With one client and one performer, use the performer's ID for both roles in the isolated test instance. Run the first order and check a single working summary, its material package, and one client acknowledgement. The second client and the separate owner copies remain open for full acceptance.

## GitHub Actions

The [bot workflow](.github/workflows/bot-ci.yml) builds the archive on an Ubuntu 24.04 runner and uploads it under **Actions → Artifacts**. A second job downloads that exact artifact, verifies its SHA-256, then runs the CLI and the full JavaScript suite from the extracted archive on Node.js 22. Pushes, pull requests to `main`, and manual runs check their own workflow SHA. Pushes with changes confined to the two harness inbox directories are skipped. Release tags still run the checks.

A live test run uses the same verified artifact. On `main`, start the workflow manually with **Run the dedicated test bot for up to 6 hours** enabled. To test a reviewed revision before merging, use a `bot-test-*` tag on that revision. The `bot-test` GitHub environment needs the secrets `TELEGRAM_BOT_TOKEN`, `TELEGRAM_OWNER_ID`, `TELEGRAM_PERFORMER_ID`, `TELEGRAM_PILOT_CLIENT_ID`, and `TELEGRAM_PILOT_USERNAME` for a test bot. The pilot checks the bot identity and accepts updates only from those approved private chats. It stops before acknowledging an unrelated update. Pause any other poller using that test token for the duration of the run. The log line `Получение обновлений Telegram работает.` confirms polling.

The hosted job has a 360-minute limit. The bot runs for up to 355 minutes to leave time for setup and graceful shutdown. Pilot runs use a fresh SQLite database on the runner. Use synthetic orders because the database expires with the job.

## Telegram Serverless

Telegram Serverless deploys the JavaScript handlers, tasks, libraries and SQLite schema under `tgcloud/`. `tgcloud.jsonc` declares the recovery task schedule. Runtime dependencies come from the platform SDK. The Node.js polling adapter under `local/` is for local use.

Before switching a bot to Serverless, enable the feature in BotFather and configure the bot's private KV key `lia-songs:roles` with numeric `owner` and `performer` values. A temporary task run through the authenticated CLI can write the record with `kv.set`. Keep the temporary task out of the deployed module set. Check the bound bot and the schema migration before deploying the handlers. Stop the previous polling process before switching to the platform-managed webhook. Migrate working data only after the migration scope is agreed and rehearsed.

The live Bot API checks can run before Serverless access. After access is granted, repeat them on Serverless and verify the platform-managed queue, SQLite, webhook, and multipart payload. The local V8 SDK substitute checks the deployment module graph. [Telegram Serverless](https://core.telegram.org/bots/serverless/)

## Interrupted delivery

Telegram rejections can reschedule an order at its saved file offset. A lost response leaves the affected delivery in `uncertain`. A worker stopped during a send can leave `sending` with an expired lease. Inspect the order and the specific recipient's chat before resuming either case. If the send succeeded, reconcile the message IDs and file offset together. If it did not, schedule only the pending part. Other recipients remain independent.

## Documents

- [Bot specification](harness/project/specs/2026-12-15-lia-songs-bot.md)
- [Transfer and regression test plan](harness/project/docs/plans/2026-12-15-1947-feat-lia-songs-bot-transfer-plan.md)
- [LiAservise baseline](harness/project/docs/2026-12-15-lia-songs-bot-baseline.md)
