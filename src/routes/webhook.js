const express = require("express");
const crypto = require("crypto");
const { syncRepository } = require("../utils/gitSync");
const { logger } = require("../utils/logger");
const { Mutex } = require("async-mutex");

const router = express.Router();
const syncMutex = new Mutex();

function verifySignature(payload, signature) {
  const secret = process.env.GH_WEBHOOK_SECRET;

  if (!secret) {
    logger.info(
      "🔓 No webhook secret configured, skipping signature verification"
    );
    return true;
  }

  if (!signature) {
    logger.warn("⚠️ Webhook secret configured but no signature provided");
    return false;
  }

  if (typeof payload !== "string") {
    logger.error("❌ Payload must be string for signature verification");
    return false;
  }

  try {
    const hmac = crypto.createHmac("sha256", secret);
    const digest = hmac.update(payload, "utf8").digest("hex");
    const checksum = `sha256=${digest}`;

    return crypto.timingSafeEqual(
      Buffer.from(signature, "utf8"),
      Buffer.from(checksum, "utf8")
    );
  } catch (error) {
    logger.error("❌ Error verifying signature:", error.message);
    return false;
  }
}

function extractChangedFiles(commits) {
  const changedFiles = {
    added: new Set(),
    modified: new Set(),
    removed: new Set(),
  };

  if (!commits || !Array.isArray(commits)) {
    return changedFiles;
  }

  for (const commit of commits) {
    if (commit.added && Array.isArray(commit.added)) {
      commit.added.forEach((file) => {
        if (file.endsWith(".md")) {
          changedFiles.added.add(file);
        }
      });
    }

    if (commit.modified && Array.isArray(commit.modified)) {
      commit.modified.forEach((file) => {
        if (file.endsWith(".md")) {
          changedFiles.modified.add(file);
        }
      });
    }

    if (commit.removed && Array.isArray(commit.removed)) {
      commit.removed.forEach((file) => {
        if (file.endsWith(".md")) {
          changedFiles.removed.add(file);
        }
      });
    }
  }

  return {
    added: Array.from(changedFiles.added),
    modified: Array.from(changedFiles.modified),
    removed: Array.from(changedFiles.removed),
  };
}

router.post("/github", async (req, res) => {
  const release = await syncMutex.acquire();
  const requestId = Math.random().toString(36).substr(2, 9);

  try {
    logger.info(`📨 [${requestId}] Webhook request received`);

    if (!req.body || typeof req.body !== "object") {
      logger.error(`❌ [${requestId}] Invalid or missing request body`);
      return res.status(400).json({
        error: "Invalid request body",
        message: "Request body must be valid JSON",
        requestId,
      });
    }

    const signature = req.headers["x-hub-signature-256"];
    const event = req.headers["x-github-event"];

    let payload;
    try {
      payload = JSON.stringify(req.body);
    } catch (error) {
      logger.error(
        `❌ [${requestId}] Error stringifying request body:`,
        error.message
      );
      return res.status(400).json({
        error: "Invalid JSON in request body",
        message: error.message,
        requestId,
      });
    }

    if (!verifySignature(payload, signature)) {
      logger.error(`❌ [${requestId}] Invalid webhook signature`);
    }

    logger.info(`📨 [${requestId}] Received GitHub webhook: ${event}`);

    if (event === "push") {
      if (!req.body.ref) {
        logger.error(`❌ [${requestId}] Invalid push event: missing ref`);
        return res.status(400).json({
          error: "Invalid push event",
          message: "Missing ref field",
          requestId,
        });
      }

      const branch = req.body.ref.replace("refs/heads/", "");
      logger.info(`🔄 [${requestId}] Push detected on branch: ${branch}`);

      if (branch === "main" || branch === "master") {
        const changedFiles = extractChangedFiles(req.body.commits);
        const totalChanges =
          changedFiles.added.length +
          changedFiles.modified.length +
          changedFiles.removed.length;

        logger.info(`📊 [${requestId}] Changes detected:`, {
          added: changedFiles.added.length,
          modified: changedFiles.modified.length,
          removed: changedFiles.removed.length,
          total: totalChanges,
        });

        if (totalChanges === 0) {
          logger.info(`⏭️ [${requestId}] No .md files changed, skipping sync`);
          return res.status(200).json({
            message: "No markdown files changed",
            event,
            branch,
            processed: false,
            reason: "No .md files in commits",
            requestId,
          });
        }

        logger.info(
          `🚀 [${requestId}] Starting incremental sync for ${totalChanges} files...`
        );

        try {
          const result = await syncRepository(changedFiles);
          logger.info(`✅ [${requestId}] Repository sync successful`, result);

          res.status(200).json({
            message: "Webhook processed successfully",
            event,
            branch,
            processed: true,
            result,
            changedFiles,
            requestId,
          });
        } catch (syncError) {
          logger.error(`❌ [${requestId}] Repository sync error:`, syncError);
          res.status(500).json({
            error: "Repository sync failed",
            message: syncError.message,
            event,
            branch,
            processed: false,
            requestId,
          });
        }
      } else {
        logger.info(`⏭️ [${requestId}] Skipping branch: ${branch}`);
        res.status(200).json({
          message: "Webhook received but branch ignored",
          event,
          branch,
          processed: false,
          reason: "Not main/master branch",
          requestId,
        });
      }
    } else if (event === "ping") {
      logger.info(`🏓 [${requestId}] GitHub webhook ping received`);
      res.status(200).json({
        message: "Webhook ping received successfully",
        event,
        processed: true,
        requestId,
      });
    } else {
      logger.info(`📨 [${requestId}] Webhook event '${event}' not handled`);
      res.status(200).json({
        message: "Webhook received but event not handled",
        event,
        processed: false,
        reason: "Event type not supported",
        requestId,
      });
    }
  } catch (error) {
    logger.error(`❌ [${requestId}] Error processing webhook:`, error);
    res.status(500).json({
      error: "Webhook processing failed",
      message: error.message,
      requestId,
      stack: process.env.NODE_ENV === "development" ? error.stack : undefined,
    });
  } finally {
    release();
    logger.info(`🔓 [${requestId}] Mutex released`);
  }
});

module.exports = router;
