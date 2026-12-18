import { hasMaterialsStep, minskNow, move, newDraft } from "./form.js";
import { MATERIALS_STEP_ENABLED } from "./config.js";
import { clientProfile, positiveId, validateDraft } from "./validation.js";

const CURRENT_APPLICATION = `id = (SELECT max(recent.id) FROM applications AS recent
  WHERE recent.client_id = applications.client_id)`;
const CHOICE_READY_AT = `COALESCE(json_extract(data, '$.pending.readyAt'), json_extract(data, '$.reviewRetry.readyAt'))`;
const RECEIPT_READY = `(json_extract(data, '$.receipt.summaryMessageId') IS NULL
  OR json_type(data, '$.acceptance') = 'object')`;
const CLIENT_SUMMARY_COMPLETE = `(json_extract(data, '$.receipt') IS NULL
  OR json_extract(data, '$.receipt.summaryMessageId') IS NOT NULL)`;
const PERFORMER_RECIPIENT = `json_extract(data, '$.performerSummary.recipientId')`;
const OWNER_RECIPIENT = `COALESCE(json_extract(data, '$.ownerRecipientId'), :owner)`;
// Gate both the recovery scan and the lease claim, including jobs queued before their predecessor.
const PERFORMER_READY = `(json_extract(data, '$.performerSummary.dueAt') <= :now
  OR (json_extract(data, '$.performerSummary.dueAt') IS NULL AND json_extract(data, '$.acceptance.markupPending') = 1))
  AND (${PERFORMER_RECIPIENT} IS NOT client_id OR ${CLIENT_SUMMARY_COMPLETE})`;
const OWNER_READY = `(${OWNER_RECIPIENT} IS NOT client_id OR ${CLIENT_SUMMARY_COMPLETE})
  AND (${OWNER_RECIPIENT} IS NOT ${PERFORMER_RECIPIENT}
    OR json_extract(data, '$.performerSummary.messageId') IS NOT NULL
    OR (json_extract(data, '$.performerSummary.dueAt') IS NULL
      AND COALESCE(json_extract(data, '$.performerSummary.sendState'), '') NOT IN ('sending', 'uncertain')))`;
const DELIVERY_LEASES = {
  owner: { lease: "lease_until", state: "$.ownerSendState" },
  performer: { lease: "json_extract(data, '$.performerSummary.leaseUntil')", state: "$.performerSummary.sendState" },
  client: { lease: "json_extract(data, '$.receipt.leaseUntil')", state: "$.receipt.sendState" },
  materials: { lease: "json_extract(data, '$.clientMaterials.leaseUntil')", state: "$.clientMaterials.sendState" },
};
const CLIENT_MATERIALS_DUE = `client IS NULL AND json_extract(data, '$.clientMaterials.dueAt') <= :now
  AND COALESCE(${DELIVERY_LEASES.materials.lease}, 0) <= :now AND ${CURRENT_APPLICATION}`;

function available(state) {
  return `COALESCE(json_extract(data, '${state}'), '') NOT IN ('sending', 'uncertain')`;
}

function deliveryRoutes(orderId, { chatId, targetId, side, messages } = {}) {
  // Store delivery routes with their checkpoint in one SQLite statement.
  return JSON.stringify(Object.fromEntries((messages ?? []).map(({ message_id }) => [
    `${chatId}:${message_id}`, { order_id: orderId, target_id: targetId, side },
  ])));
}

export function createStore(db, clock = Date.now, materialsEnabled = MATERIALS_STEP_ENABLED) {
  function resumeStep(draft) {
    if (draft.step === "time") {
      draft.step = "review";
      return true;
    }
    if (draft.step === "date" && draft.calendarMode === "years") {
      draft.calendarMode = "days";
      return true;
    }
    if (draft.step === "files" && !hasMaterialsStep(draft.answers.service, materialsEnabled)) {
      move(draft, 1, minskNow(clock()), materialsEnabled);
      return true;
    }
    return false;
  }

  function unpack(row) {
    if (!row) return null;
    const data = JSON.parse(row.data);
    if (!positiveId(row.id) || !positiveId(row.client_id)) throw new TypeError("Некорректный владелец заявки.");
    validateDraft(data);
    const client = row.client == null ? null : JSON.parse(row.client);
    if (row.client != null && !clientProfile(client)) throw new TypeError("Некорректные сохранённые данные клиента.");
    // Invalidate the displayed buttons if the step is no longer available.
    if (resumeStep(data)) data.page += 1;
    if (data.pending) resumeStep(data.pending.next);
    return { ...row, data, client };
  }

  async function latest(chatId) {
    return unpack(await db.get(
      "SELECT * FROM applications WHERE client_id = :chat ORDER BY id DESC LIMIT 1",
      { ":chat": chatId },
    ));
  }

  return {
    latest,

    async application(id) {
      if (!positiveId(id)) return null;
      return unpack(await db.get("SELECT * FROM applications WHERE id = :id", { ":id": id }));
    },

    async dueChoices(now) {
      return db.all(
        `SELECT id FROM applications
         WHERE client IS NULL AND ${CHOICE_READY_AT} <= :now
         AND ${CURRENT_APPLICATION}
         ORDER BY ${CHOICE_READY_AT}, id LIMIT 3`, { ":now": now },
      );
    },

    async dueClipUploads(now) {
      return db.all(
        `SELECT id FROM applications
         WHERE client IS NULL AND (
           SELECT json_extract(value, '$.readyAt') FROM json_each(applications.data, '$.clipUploads')
           WHERE json_extract(value, '$.readyAt') IS NOT NULL
           ORDER BY CAST(key AS INTEGER) LIMIT 1
         ) <= :now AND ${CURRENT_APPLICATION}
         ORDER BY id LIMIT 3`, { ":now": now },
      );
    },

    async open(chatId, previous) {
      const key = previous ? `after:${previous.id}` : `first:${chatId}`;
      const data = newDraft();
      if (previous) {
        data.replyKeyboard = previous.data.replyKeyboard ?? previous.data.occasionKeyboard ?? null;
        data.replyHelperId = previous.data.replyHelperId ?? null;
        data.reviewImageId = previous.data.reviewImageId ?? null;
        if (previous.data.submittedTextIds?.length) data.submittedTextIds = previous.data.submittedTextIds;
      }
      await db.run(
        `INSERT INTO applications (creation_key, client_id, data, panel_id)
         VALUES (:key, :chat, :data, :panel) ON CONFLICT (creation_key) DO NOTHING`,
        { ":key": key, ":chat": chatId, ":data": JSON.stringify(data), ":panel": previous?.panel_id ?? null },
      );
      return latest(chatId);
    },

    async save(row, data, submission) {
      validateDraft(data);
      if (submission && !clientProfile(submission.client)) throw new TypeError("Некорректные данные клиента.");
      const values = { ":data": JSON.stringify(data), ":id": row.id, ":version": row.version };
      let columns = "data = :data, version = version + 1";
      if (submission) {
        columns += ", client = :client, due_at = :due";
        values[":client"] = JSON.stringify(submission.client);
        values[":due"] = submission.skipOwnerDelivery ? null : submission.now;
      }
      const result = await db.run(
        `UPDATE applications SET ${columns} WHERE id = :id AND version = :version AND ${CURRENT_APPLICATION}`, values,
      );
      return result.rowsAffected === 1;
    },

    async setPanel(row, messageId, replyKeyboard, helperId,
      { reviewImageId = null, reviewImageVersion = null, clipHintPanel = false } = {}) {
      const result = await db.run(
        `UPDATE applications SET panel_id = :panel,
         data = json_remove(json_set(data, '$.replyKeyboard', :keyboard, '$.replyHelperId', :helper,
                                     '$.reviewImageId', :review_image, '$.reviewImageVersion', :review_version,
                                     '$.displayedTextId', :text_id, '$.clipHintPanel', :clip_hint,
                                     '$.displayedFilesVersion', :files_version),
                            '$.occasionKeyboard', '$.startMessageId', '$.submittedTextIds', '$.reviewRetry')
         WHERE id = :id AND panel_id IS :old AND version = :version AND ${CURRENT_APPLICATION}`,
        {
          ":panel": messageId, ":id": row.id, ":old": row.panel_id, ":version": row.version,
          ":keyboard": replyKeyboard, ":helper": helperId, ":review_image": reviewImageId,
          ":review_version": reviewImageVersion, ":text_id": row.data.lastTextId, ":clip_hint": Number(clipHintPanel),
          ":files_version": row.data.step === "files" ? row.version : null,
        },
      );
      return result.rowsAffected === 1;
    },

    async markMaterialMessagesRemoved(row, ids) {
      const files = row.data.files.map((file) => {
        const { restoredMessageId, source } = file;
        if (ids.has(restoredMessageId)) return { ...file, restoredMessageId: null };
        if (ids.has(source)) return { ...file, sourceRemoved: true };
        return file;
      });
      const uploads = (row.data.clipUploads ?? []).map((upload) => ids.has(upload.warningMessageId)
        ? { ...upload, warningMessageId: null } : upload);
      const warnings = (row.data.fileLimitWarnings ?? []).filter((id) => !ids.has(id));
      const cleared = (row.data.clearedMaterialMessageIds ?? []).filter((id) => !ids.has(id));
      await db.run(
        `UPDATE applications SET data = json_set(data, '$.files', json(:files),
          '$.clipUploads', json(:uploads), '$.fileLimitWarnings', json(:warnings),
          '$.clearedMaterialMessageIds', json(:cleared))
         WHERE id = :id AND version = :version AND ${CURRENT_APPLICATION}`,
        { ":id": row.id, ":version": row.version, ":files": JSON.stringify(files),
          ":uploads": JSON.stringify(uploads), ":warnings": JSON.stringify(warnings), ":cleared": JSON.stringify(cleared) },
      );
    },

    async due(now, owner = null) {
      return db.all(
        `SELECT id FROM applications WHERE due_at <= :now AND lease_until <= :now
         AND ${OWNER_READY} AND ${available(DELIVERY_LEASES.owner.state)}
         ORDER BY due_at, id LIMIT 3`, { ":now": now, ":owner": owner },
      );
    },

    async dueClientMaterials(now) {
      return db.all(
        `SELECT id FROM applications WHERE ${CLIENT_MATERIALS_DUE} AND ${available(DELIVERY_LEASES.materials.state)}
         ORDER BY json_extract(data, '$.clientMaterials.dueAt'), id LIMIT 3`, { ":now": now },
      );
    },

    async claimClientMaterials(id, now) {
      const lease = now + 120;
      const result = await db.run(
        `UPDATE applications SET data = json_set(data, '$.clientMaterials.leaseUntil', :lease)
         WHERE id = :id AND ${CLIENT_MATERIALS_DUE} AND ${available(DELIVERY_LEASES.materials.state)}`,
        { ":id": id, ":now": now, ":lease": lease },
      );
      if (result.rowsAffected !== 1) return null;
      return unpack(await db.get(
        `SELECT * FROM applications WHERE id = :id AND ${DELIVERY_LEASES.materials.lease} = :lease`,
        { ":id": id, ":lease": lease }));
    },

    async finishClientMaterials(row, delivery, draft = null) {
      if (draft) validateDraft(draft);
      const result = await db.run(
        `UPDATE applications SET data = json_set(COALESCE(json(:draft), data), '$.clientMaterials', json(:delivery)),
          version = version + (:draft IS NOT NULL)
         WHERE id = :id AND version = :version AND ${DELIVERY_LEASES.materials.lease} = :lease
           AND ${CURRENT_APPLICATION}`,
        { ":id": row.id, ":version": row.version, ":lease": row.data.clientMaterials.leaseUntil,
          ":draft": draft ? JSON.stringify(draft) : null,
          ":delivery": JSON.stringify(delivery ? { ...delivery, leaseUntil: 0 } : null) },
      );
      return result.rowsAffected === 1;
    },

    async claim(id, now, owner = null) {
      const result = await db.run(
        `UPDATE applications SET lease_until = :lease
         WHERE id = :id AND due_at <= :now AND lease_until <= :now
         AND ${OWNER_READY} AND ${available(DELIVERY_LEASES.owner.state)}`,
        { ":id": id, ":lease": now + 120, ":now": now, ":owner": owner },
      );
      if (result.rowsAffected !== 1) return null;
      return unpack(await db.get("SELECT * FROM applications WHERE id = :id AND lease_until = :lease",
        { ":id": id, ":lease": now + 120 }));
    },

    async beginSend(row, side, now) {
      const { lease, state } = DELIVERY_LEASES[side];
      const leases = {
        owner: row.lease_until, performer: row.data.performerSummary?.leaseUntil,
        client: row.data.receipt?.leaseUntil, materials: row.data.clientMaterials?.leaseUntil,
      };
      const result = await db.run(
        `UPDATE applications SET data = json_set(data, '${state}', 'sending')
         WHERE id = :id AND ${lease} = :lease AND ${lease} > :now`,
        { ":id": row.id, ":lease": leases[side], ":now": now },
      );
      return result.rowsAffected === 1;
    },

    async finishDelivery(row, changes, reply) {
      const result = await db.run(
        `UPDATE applications SET summary_id = :summary, files_sent = :files, due_at = :due, lease_until = 0,
         data = json_set(data, '$.summaryImagePending', :image_pending, '$.ownerMaterialGroupSize', :group_size,
                         '$.ownerSendState', :state,
                         '$.deliveryReplies', json_patch(COALESCE(json_extract(data, '$.deliveryReplies'), '{}'), json(:routes)))
         WHERE id = :id AND lease_until = :lease`,
        {
          ":summary": Object.hasOwn(changes, "summaryId") ? changes.summaryId : row.summary_id,
          ":files": changes.filesSent ?? row.files_sent,
          ":image_pending": Number(changes.summaryImagePending ?? row.data.summaryImagePending ?? false),
          ":group_size": changes.groupSize ?? row.data.ownerMaterialGroupSize ?? null,
          ":due": changes.dueAt, ":id": row.id, ":lease": row.lease_until,
          ":state": changes.sendState ?? null, ":routes": deliveryRoutes(row.id, reply),
        },
      );
      return result.rowsAffected === 1;
    },

    async duePerformerSummaries(now) {
      return db.all(
        `SELECT id FROM applications
         WHERE ${PERFORMER_READY}
         AND COALESCE(json_extract(data, '$.performerSummary.leaseUntil'), 0) <= :now
         AND ${available(DELIVERY_LEASES.performer.state)}
         ORDER BY json_extract(data, '$.performerSummary.dueAt'), id LIMIT 3`, { ":now": now },
      );
    },

    async claimPerformerSummary(id, now) {
      const result = await db.run(
        `UPDATE applications SET data = json_set(data, '$.performerSummary.leaseUntil', :lease)
         WHERE id = :id AND ${PERFORMER_READY}
         AND COALESCE(json_extract(data, '$.performerSummary.leaseUntil'), 0) <= :now
         AND ${available(DELIVERY_LEASES.performer.state)}`,
        { ":id": id, ":now": now, ":lease": now + 120 },
      );
      if (result.rowsAffected !== 1) return null;
      return unpack(await db.get(
        `SELECT * FROM applications WHERE id = :id AND ${DELIVERY_LEASES.performer.lease} = :lease`,
        { ":id": id, ":lease": now + 120 }));
    },

    async finishPerformerSummary(row, delivery, reply, markupUpdated = false) {
      const result = await db.run(
        `UPDATE applications SET data = json_patch(
          json_set(data, '$.performerSummary', json(:delivery),
            '$.deliveryReplies', json_patch(COALESCE(json_extract(data, '$.deliveryReplies'), '{}'), json(:routes))),
          json(:acceptance_patch))
         WHERE id = :id AND json_extract(data, '$.performerSummary.leaseUntil') = :lease`,
        {
          ":id": row.id, ":lease": row.data.performerSummary.leaseUntil,
          ":delivery": JSON.stringify({ ...delivery, leaseUntil: 0 }),
          ":routes": deliveryRoutes(row.id, reply),
          ":acceptance_patch": markupUpdated ? '{"acceptance":{"markupPending":false}}' : "{}",
        },
      );
      return result.rowsAffected === 1;
    },

    async acknowledge(id, performerId, messageId, now, notify) {
      const result = await db.run(
        `UPDATE applications
         SET data = json_set(data, '$.acceptance', json(:acceptance), '$.receipt.dueAt',
           CASE WHEN :notify = 1 AND json_extract(data, '$.receipt.summaryMessageId') IS NOT NULL
                AND json_extract(data, '$.receipt.dueAt') IS NULL
                THEN :now ELSE json_extract(data, '$.receipt.dueAt') END)
         WHERE id = :id AND json_type(data, '$.acceptance') IS NULL
           AND json_extract(data, '$.performerSummary.recipientId') = :performer
           AND json_extract(data, '$.performerSummary.messageId') = :message`,
        { ":id": id, ":performer": performerId, ":message": messageId,
          ":acceptance": JSON.stringify({ performerId, at: now, markupPending: true }),
          ":notify": Number(notify), ":now": now },
      );
      return result.rowsAffected === 1;
    },

    async wakePerformerSummaries(recipientId, now) {
      await db.run(
        `UPDATE applications SET data = json_set(data, '$.performerSummary.dueAt', :now)
         WHERE json_extract(data, '$.performerSummary.recipientId') = :recipient
         AND json_extract(data, '$.performerSummary.waitingForStart') = 1
         AND COALESCE(json_extract(data, '$.performerSummary.leaseUntil'), 0) <= :now`,
        { ":recipient": recipientId, ":now": now },
      );
    },

    async dueReceipts(now) {
      return db.all(
        `SELECT id FROM applications
         WHERE json_extract(data, '$.receipt.dueAt') <= :now
         AND COALESCE(json_extract(data, '$.receipt.leaseUntil'), 0) <= :now
         AND ${available(DELIVERY_LEASES.client.state)}
         AND ${RECEIPT_READY}
         ORDER BY json_extract(data, '$.receipt.dueAt'), id LIMIT 3`, { ":now": now },
      );
    },

    async claimReceipt(id, now) {
      const result = await db.run(
        `UPDATE applications SET data = json_set(data, '$.receipt.leaseUntil', :lease)
         WHERE id = :id AND json_extract(data, '$.receipt.dueAt') <= :now
         AND COALESCE(json_extract(data, '$.receipt.leaseUntil'), 0) <= :now AND ${RECEIPT_READY}
         AND ${available(DELIVERY_LEASES.client.state)}`,
        { ":id": id, ":now": now, ":lease": now + 120 },
      );
      if (result.rowsAffected !== 1) return null;
      return unpack(await db.get(
        `SELECT * FROM applications WHERE id = :id AND ${DELIVERY_LEASES.client.lease} = :lease`,
        { ":id": id, ":lease": now + 120 }));
    },

    async finishReceipt(row, receipt, reply) {
      const result = await db.run(
        `UPDATE applications SET data = json_set(data, '$.receipt', json(:receipt),
          '$.deliveryReplies', json_patch(COALESCE(json_extract(data, '$.deliveryReplies'), '{}'), json(:routes)))
         WHERE id = :id AND json_extract(data, '$.receipt.leaseUntil') = :lease`,
        { ":id": row.id, ":lease": row.data.receipt.leaseUntil, ":receipt": JSON.stringify(receipt),
          ":routes": deliveryRoutes(row.id, reply) },
      );
      return result.rowsAffected === 1;
    },

    async saveReply(chatId, messageId, orderId, targetId, side) {
      await db.run(
        `INSERT INTO reply_routes (key, order_id, target_id, side)
         VALUES (:key, :order, :target, :side) ON CONFLICT (key) DO NOTHING`,
        { ":key": `${chatId}:${messageId}`, ":order": orderId, ":target": targetId, ":side": side },
      );
    },

    async replyRoute(chatId, messageId) {
      if (!positiveId(chatId) || !positiveId(messageId)) return null;
      const key = `${chatId}:${messageId}`;
      const existing = await db.get("SELECT * FROM reply_routes WHERE key = :key", { ":key": key });
      if (existing) return existing;
      const row = await db.get(
        `SELECT json_extract(data, :path) AS route FROM applications
         WHERE client IS NOT NULL AND (client_id = :chat OR json_extract(data, '$.ownerRecipientId') = :chat
            OR json_extract(data, '$.performerSummary.recipientId') = :chat OR json_type(data, '$.ownerRecipientId') IS NULL)
         AND json_type(data, :path) = 'object' LIMIT 1`,
        { ":path": `$.deliveryReplies."${key}"`, ":chat": chatId },
      );
      return row ? JSON.parse(row.route) : null;
    },

    async selectReply(chatId, route) {
      await db.run(
        `INSERT INTO reply_routes (key, order_id, target_id, side)
         VALUES (:key, :order, :target, :side)
         ON CONFLICT (key) DO UPDATE SET order_id = excluded.order_id, target_id = excluded.target_id, side = excluded.side`,
        { ":key": `${chatId}:selected`, ":order": route.order_id, ":target": route.target_id, ":side": route.side },
      );
    },

    async takeSelectedReply(chatId) {
      const key = `${chatId}:selected`;
      const route = await db.get("SELECT * FROM reply_routes WHERE key = :key", { ":key": key });
      if (!route) return null;
      const result = await db.run(
        "DELETE FROM reply_routes WHERE key = :key AND order_id = :order AND target_id = :target AND side = :side",
        { ":key": key, ":order": route.order_id, ":target": route.target_id, ":side": route.side },
      );
      return result.rowsAffected === 1 ? route : null;
    },
  };
}
