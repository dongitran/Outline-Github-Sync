const fs = require("fs-extra");
const path = require("path");
const crypto = require("crypto");
const moment = require("moment");
const DocumentMeta = require("../models/DocumentMeta");
const { mermaidProcessor } = require("./mermaidProcessor");
const { imageProcessor } = require("./imageProcessor");
const {
  createOutlineDocument,
  updateOutlineDocument,
  deleteOutlineDocument,
  getOutlineDocument,
} = require("./outlineAPI");
const { logger } = require("./logger");

async function processRepository(repoPath) {
  try {
    const stats = {
      foldersProcessed: 0,
      filesProcessed: 0,
      documentsCreated: 0,
      documentsUpdated: 0,
      documentsDeleted: 0,
      errors: 0,
    };

    if (!process.env.OUTLINE_ROOT_DOCUMENT_ID) {
      throw new Error("OUTLINE_ROOT_DOCUMENT_ID must be configured in .env");
    }

    logger.info("🔍 Starting repository scan...");
    const existingItems = await scanRepository(repoPath);

    logger.info("🧹 Cleaning up deleted items...");
    await cleanupDeletedItems(existingItems, stats);

    logger.info("🔄 Processing existing items...");
    await processDirectory(
      repoPath,
      process.env.OUTLINE_ROOT_DOCUMENT_ID,
      "",
      stats
    );

    logger.info("📊 Processing results:", stats);
    return stats;
  } catch (error) {
    logger.error("❌ Error processing repository:", error);
    throw error;
  }
}

async function processChangedFiles(repoPath, changedFiles) {
  try {
    const stats = {
      foldersProcessed: 0,
      filesProcessed: 0,
      documentsCreated: 0,
      documentsUpdated: 0,
      documentsDeleted: 0,
      errors: 0,
    };

    logger.info("🔍 Starting incremental file processing...");

    if (changedFiles.removed && changedFiles.removed.length > 0) {
      logger.info(
        `🗑️ Processing ${changedFiles.removed.length} removed files...`
      );
      await processRemovedFiles(changedFiles.removed, stats);
    }

    if (changedFiles.added && changedFiles.added.length > 0) {
      logger.info(`➕ Processing ${changedFiles.added.length} added files...`);
      await processAddedFiles(repoPath, changedFiles.added, stats);
    }

    if (changedFiles.modified && changedFiles.modified.length > 0) {
      logger.info(
        `🔄 Processing ${changedFiles.modified.length} modified files...`
      );
      await processModifiedFiles(repoPath, changedFiles.modified, stats);
    }

    logger.info("📊 Incremental processing results:", stats);
    return stats;
  } catch (error) {
    logger.error("❌ Error processing changed files:", error);
    throw error;
  }
}

async function processRemovedFiles(removedFiles, stats) {
  const affectedFolders = new Set();

  // First, delete all removed files
  for (const filePath of removedFiles) {
    try {
      logger.info(`🗑️ Processing removed file: ${filePath}`);

      const existingMeta = await DocumentMeta.findOne({
        path: filePath,
        type: "file",
        isDeleted: false,
      });

      if (existingMeta) {
        await deleteOutlineDocumentWithRetry(existingMeta.documentId, filePath);
        await DocumentMeta.deleteOne({ _id: existingMeta._id });
        stats.documentsDeleted++;
        logger.info(`✅ Removed file processed: ${filePath}`);

        // Track the parent folder
        const pathParts = filePath.split("/");
        pathParts.pop(); // Remove filename
        if (pathParts.length > 0) {
          const folderPath = pathParts.join("/");
          affectedFolders.add(folderPath);
        }
      } else {
        logger.info(`⏭️ File not found in database, skipping: ${filePath}`);
      }
    } catch (error) {
      logger.error(`❌ Error processing removed file ${filePath}:`, error);
      stats.errors++;
    }
  }

  // Then, check if any affected folders are now empty and should be deleted
  await cleanupEmptyFolders(affectedFolders, stats);
}

async function cleanupEmptyFolders(affectedFolders, stats) {
  // Sort folders by depth (deepest first) to delete from bottom up
  const sortedFolders = Array.from(affectedFolders).sort((a, b) => {
    const aDepth = a.split("/").length;
    const bDepth = b.split("/").length;
    return bDepth - aDepth;
  });

  for (const folderPath of sortedFolders) {
    try {
      // Check if folder still has any files in MongoDB
      const remainingFiles = await DocumentMeta.findOne({
        path: { $regex: `^${folderPath}/` },
        type: "file",
        isDeleted: false,
      });

      if (!remainingFiles) {
        // No files left in this folder, check if folder exists in DB
        const folderMeta = await DocumentMeta.findOne({
          path: folderPath,
          type: "folder",
          isDeleted: false,
        });

        if (folderMeta) {
          logger.info(`🗑️ Folder ${folderPath} is now empty, deleting...`);

          try {
            await deleteOutlineDocumentWithRetry(
              folderMeta.documentId,
              folderPath
            );
            await DocumentMeta.deleteOne({ _id: folderMeta._id });
            stats.documentsDeleted++;
            logger.info(`✅ Empty folder deleted: ${folderPath}`);
          } catch (error) {
            logger.warn(
              `⚠️ Could not delete empty folder ${folderPath}:`,
              error.message
            );
          }
        }
      }
    } catch (error) {
      logger.error(`❌ Error checking folder ${folderPath}:`, error);
    }
  }
}

async function processAddedFiles(repoPath, addedFiles, stats) {
  for (const filePath of addedFiles) {
    try {
      logger.info(`➕ Processing added file: ${filePath}`);

      const fullPath = path.join(repoPath, filePath);
      if (!(await fs.pathExists(fullPath))) {
        logger.warn(`⚠️ Added file not found on disk: ${filePath}`);
        continue;
      }

      // Ensure parent folders exist with retry
      await ensureParentFoldersWithRetry(repoPath, filePath, stats);

      const parentDocumentId = await getParentDocumentId(filePath);
      if (!parentDocumentId) {
        logger.error(
          `❌ Could not determine parent document ID for: ${filePath}`
        );
        stats.errors++;
        continue;
      }

      const fileName = path.basename(filePath);
      const relativePath = filePath.replace(/\\/g, "/");

      await processFile(
        fullPath,
        fileName,
        parentDocumentId,
        relativePath,
        stats
      );
    } catch (error) {
      logger.error(`❌ Error processing added file ${filePath}:`, error);
      stats.errors++;
    }
  }
}

async function processModifiedFiles(repoPath, modifiedFiles, stats) {
  for (const filePath of modifiedFiles) {
    try {
      logger.info(`🔄 Processing modified file: ${filePath}`);

      const fullPath = path.join(repoPath, filePath);
      if (!(await fs.pathExists(fullPath))) {
        logger.warn(`⚠️ Modified file not found on disk: ${filePath}`);
        continue;
      }

      const existingMeta = await DocumentMeta.findOne({
        path: filePath,
        type: "file",
        isDeleted: false,
      });

      if (!existingMeta) {
        logger.info(
          `🆕 Modified file not in database, treating as new: ${filePath}`
        );

        await ensureParentFolders(repoPath, filePath, stats);
        const parentDocumentId = await getParentDocumentId(filePath);
        if (!parentDocumentId) {
          logger.error(
            `❌ Could not determine parent document ID for: ${filePath}`
          );
          stats.errors++;
          continue;
        }

        const fileName = path.basename(filePath);
        const relativePath = filePath.replace(/\\/g, "/");

        await processFile(
          fullPath,
          fileName,
          parentDocumentId,
          relativePath,
          stats
        );
      } else {
        const fileName = path.basename(filePath);
        const relativePath = filePath.replace(/\\/g, "/");

        await processFile(
          fullPath,
          fileName,
          existingMeta.documentId,
          relativePath,
          stats
        );
      }
    } catch (error) {
      logger.error(`❌ Error processing modified file ${filePath}:`, error);
      stats.errors++;
    }
  }
}

async function ensureParentFolders(repoPath, filePath, stats) {
  const pathParts = filePath.split("/");
  pathParts.pop();

  if (!process.env.OUTLINE_ROOT_DOCUMENT_ID) {
    throw new Error("OUTLINE_ROOT_DOCUMENT_ID must be configured in .env");
  }

  let currentPath = "";
  let currentParentId = process.env.OUTLINE_ROOT_DOCUMENT_ID;

  for (const part of pathParts) {
    currentPath = currentPath ? `${currentPath}/${part}` : part;

    let existingMeta = await DocumentMeta.findOne({
      path: currentPath,
      type: "folder",
      isDeleted: false,
    });

    if (!existingMeta) {
      logger.info(`📁 Creating parent folder: ${currentPath}`);

      const document = await createOutlineDocument({
        title: part,
        text: `# ${part}\n\nFolder automatically created from GitHub repository.`,
        parentDocumentId: currentParentId,
      });

      await DocumentMeta.create({
        path: currentPath,
        type: "folder",
        documentId: document.id,
        lastModified: moment().unix(),
      });

      currentParentId = document.id;
      stats.documentsCreated++;
      stats.foldersProcessed++;
    } else {
      // Verify that the folder still exists on Outline
      try {
        await getOutlineDocument(existingMeta.documentId);
        currentParentId = existingMeta.documentId;
      } catch (error) {
        // If folder doesn't exist on Outline (404 or 403), recreate it
        if (
          error.response &&
          (error.response.status === 404 || error.response.status === 403)
        ) {
          logger.warn(
            `⚠️ Folder ${currentPath} exists in DB but not on Outline, recreating...`
          );

          // Delete the stale record
          await DocumentMeta.deleteOne({ _id: existingMeta._id });

          // Create new folder on Outline
          const document = await createOutlineDocument({
            title: part,
            text: `# ${part}\n\nFolder automatically created from GitHub repository.`,
            parentDocumentId: currentParentId,
          });

          // Create new record in DB
          await DocumentMeta.create({
            path: currentPath,
            type: "folder",
            documentId: document.id,
            lastModified: moment().unix(),
          });

          currentParentId = document.id;
          stats.documentsCreated++;
          stats.foldersProcessed++;
        } else {
          throw error;
        }
      }
    }
  }
}

async function ensureParentFoldersWithRetry(
  repoPath,
  filePath,
  stats,
  maxRetries = 2
) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      await ensureParentFolders(repoPath, filePath, stats);
      return; // Success
    } catch (error) {
      logger.warn(
        `⚠️ Attempt ${attempt}/${maxRetries} to ensure parent folders failed for ${filePath}:`,
        error.message
      );

      if (attempt === maxRetries) {
        logger.error(
          `❌ Failed to ensure parent folders after ${maxRetries} attempts`
        );
        throw error;
      }

      // Wait before retry (exponential backoff)
      await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));

      // Clear any stale auth token before retry
      const auth = require("./outlineAuth").getAuthInstance();
      auth.clearToken();
    }
  }
}

async function getParentDocumentId(filePath) {
  const pathParts = filePath.split("/");
  pathParts.pop();
  const parentPath = pathParts.join("/");

  if (!parentPath) {
    if (!process.env.OUTLINE_ROOT_DOCUMENT_ID) {
      throw new Error("OUTLINE_ROOT_DOCUMENT_ID must be configured in .env");
    }
    return process.env.OUTLINE_ROOT_DOCUMENT_ID;
  }

  const parentMeta = await DocumentMeta.findOne({
    path: parentPath,
    type: "folder",
    isDeleted: false,
  });

  return parentMeta ? parentMeta.documentId : null;
}

async function scanRepository(repoPath) {
  const existingItems = new Set();

  async function scanDir(dirPath, relativePath) {
    const items = await fs.readdir(dirPath);

    for (const item of items) {
      const itemPath = path.join(dirPath, item);
      const itemStat = await fs.stat(itemPath);
      const currentRelativePath = path
        .join(relativePath, item)
        .replace(/\\/g, "/");

      if (item.startsWith(".")) {
        continue;
      }

      if (itemStat.isDirectory()) {
        existingItems.add(currentRelativePath);
        await scanDir(itemPath, currentRelativePath);
      } else if (item.endsWith(".md")) {
        existingItems.add(currentRelativePath);
      }
    }
  }

  await scanDir(repoPath, "");
  return existingItems;
}

async function cleanupDeletedItems(existingItems, stats) {
  try {
    const allRecords = await DocumentMeta.find({ isDeleted: false });
    const toDelete = [];

    for (const record of allRecords) {
      if (!existingItems.has(record.path)) {
        toDelete.push(record);
      }
    }

    logger.info(`🗑️ Found ${toDelete.length} items to delete`);

    if (toDelete.length === 0) {
      return;
    }

    toDelete.sort((a, b) => {
      if (a.type === "file" && b.type === "folder") return -1;
      if (a.type === "folder" && b.type === "file") return 1;
      const aDepth = a.path.split("/").length;
      const bDepth = b.path.split("/").length;
      return bDepth - aDepth;
    });

    logger.info(
      "🗑️ Deletion order:",
      toDelete.map((r) => `${r.type}: ${r.path}`)
    );

    for (const record of toDelete) {
      try {
        logger.info(`🗑️ Deleting ${record.type}: ${record.path}`);
        await deleteOutlineDocumentWithRetry(record.documentId, record.path);
        await DocumentMeta.deleteOne({ _id: record._id });
        stats.documentsDeleted++;
      } catch (error) {
        logger.error(`❌ Error deleting ${record.path}:`, error);
        stats.errors++;
      }
    }

    await cleanupOldDeletedRecords(120);
  } catch (error) {
    logger.error("❌ Error cleaning up deleted items:", error);
    stats.errors++;
  }
}

async function cleanupOldDeletedRecords(olderThanMinutes = 120) {
  try {
    const cutoff = new Date(Date.now() - olderThanMinutes * 60 * 1000);

    const result = await DocumentMeta.deleteMany({
      isDeleted: true,
      deletedAt: { $lt: cutoff },
    });

    if (result.deletedCount > 0) {
      logger.info(`🧹 Cleaned up ${result.deletedCount} old deleted records`);
    }
  } catch (error) {
    logger.error("❌ Error cleaning up old deleted records:", error);
  }
}

async function deleteOutlineDocumentWithRetry(
  documentId,
  path,
  maxRetries = 3
) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      await deleteOutlineDocument(documentId);
      logger.info(`✅ Document deleted successfully: ${documentId} (${path})`);
      return;
    } catch (error) {
      logger.warn(
        `⚠️ Attempt ${attempt}/${maxRetries} to delete ${path} failed:`,
        error.response?.data || error.message
      );

      if (attempt === maxRetries) {
        if (error.response?.status === 403 || error.response?.status === 404) {
          logger.warn(
            `⚠️ Document ${documentId} may have been deleted or no longer exists, ignoring error`
          );
          return;
        }
        throw error;
      }

      await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
    }
  }
}

async function processDirectory(
  dirPath,
  parentDocumentId,
  relativePath,
  stats
) {
  const items = await fs.readdir(dirPath);

  for (const item of items) {
    const itemPath = path.join(dirPath, item);
    const itemStat = await fs.stat(itemPath);
    const currentRelativePath = path
      .join(relativePath, item)
      .replace(/\\/g, "/");

    if (item.startsWith(".")) {
      continue;
    }

    if (itemStat.isDirectory()) {
      await processFolder(
        itemPath,
        item,
        parentDocumentId,
        currentRelativePath,
        stats
      );
    } else if (item.endsWith(".md")) {
      await processFile(
        itemPath,
        item,
        parentDocumentId,
        currentRelativePath,
        stats
      );
    }
  }
}

async function processFolder(
  folderPath,
  folderName,
  parentDocumentId,
  relativePath,
  stats
) {
  try {
    logger.info(`📁 Processing folder: ${folderName}`);

    let existingMeta = await DocumentMeta.findOne({
      path: relativePath,
      type: "folder",
      isDeleted: false,
    });

    let documentId = existingMeta?.documentId;

    if (!existingMeta) {
      logger.info(`➕ Creating new document for folder: ${folderName}`);

      const document = await createOutlineDocument({
        title: folderName,
        text: `# ${folderName}\n\nFolder automatically created from GitHub repository.`,
        parentDocumentId,
      });

      documentId = document.id;

      await DocumentMeta.create({
        path: relativePath,
        type: "folder",
        documentId,
        lastModified: moment().unix(),
      });

      stats.documentsCreated++;
    } else {
      logger.info(
        `✅ Folder already exists: ${folderName} (ID: ${documentId})`
      );
    }

    stats.foldersProcessed++;

    await processDirectory(folderPath, documentId, relativePath, stats);
  } catch (error) {
    logger.error(`❌ Error processing folder ${folderName}:`, error);
    stats.errors++;
  }
}

async function processFile(
  filePath,
  fileName,
  parentDocumentId,
  relativePath,
  stats
) {
  try {
    logger.info(`📄 Processing file: ${fileName}`);

    const fileContent = await fs.readFile(filePath, "utf8");
    const fileStat = await fs.stat(filePath);
    const currentModified = moment(fileStat.mtime).unix();
    const fileHash = crypto.createHash("md5").update(fileContent).digest("hex");

    let existingMeta = await DocumentMeta.findOne({
      path: relativePath,
      type: "file",
      isDeleted: false,
    });

    const title = fileName.replace(".md", "");
    const repoPath = process.env.LOCAL_REPO_PATH;

    // Process images first - upload to S3 and replace paths
    let processedContent = await imageProcessor.processImagesInMarkdown(
      fileContent,
      relativePath,
      repoPath
    );

    // Then process mermaid diagrams
    processedContent = await mermaidProcessor.processMermaidInMarkdown(
      processedContent,
      relativePath
    );

    if (!existingMeta) {
      const movedFile = await detectFileMove(
        relativePath,
        fileName,
        fileHash,
        parentDocumentId
      );

      if (movedFile) {
        logger.info(
          `🔄 File move detected: ${movedFile.oldPath} → ${relativePath}`
        );

        const success = await handleFileMove(
          movedFile,
          relativePath,
          fileName,
          processedContent,
          fileHash,
          currentModified,
          parentDocumentId
        );

        if (success) {
          stats.documentsUpdated++;
        } else {
          throw new Error("Failed to handle file move");
        }
      } else {
        logger.info(`➕ Creating new document for file: ${fileName}`);

        try {
          const document = await createOutlineDocument({
            title,
            text: processedContent,
            parentDocumentId,
          });

          await DocumentMeta.create({
            path: relativePath,
            type: "file",
            documentId: document.id,
            fileName,
            lastModified: currentModified,
            fileHash,
          });

          stats.documentsCreated++;
        } catch (error) {
          // If 403 error, parent might not exist - recreate parent folders and retry
          if (error.response && error.response.status === 403) {
            logger.warn(
              `⚠️ 403 error creating file ${fileName}, parent may not exist. Recreating parent folders...`
            );

            // Force recreate parent folders by clearing cache
            await ensureParentFoldersWithRetry(repoPath, relativePath, stats);

            // Get the new parent ID
            const newParentId = await getParentDocumentId(relativePath);
            if (!newParentId) {
              throw new Error(
                `Could not determine parent document ID for: ${relativePath}`
              );
            }

            // Retry creating the document with new parent ID
            const document = await createOutlineDocument({
              title,
              text: processedContent,
              parentDocumentId: newParentId,
            });

            await DocumentMeta.create({
              path: relativePath,
              type: "file",
              documentId: document.id,
              fileName,
              lastModified: currentModified,
              fileHash,
            });

            stats.documentsCreated++;
          } else {
            throw error;
          }
        }
      }
    } else {
      const needsUpdate =
        currentModified > existingMeta.lastModified ||
        fileHash !== existingMeta.fileHash;

      if (needsUpdate) {
        logger.info(`🔄 Updating file: ${fileName}`);

        await updateOutlineDocument(existingMeta.documentId, {
          title,
          text: processedContent,
        });

        existingMeta.lastModified = currentModified;
        existingMeta.fileHash = fileHash;
        existingMeta.fileName = fileName;
        existingMeta.updatedAt = new Date();
        await existingMeta.save();

        stats.documentsUpdated++;
      } else {
        logger.info(`✅ File unchanged: ${fileName}`);
      }
    }

    stats.filesProcessed++;
  } catch (error) {
    logger.error(`❌ Error processing file ${fileName}:`, error);
    stats.errors++;
  }
}

async function detectFileMove(
  newPath,
  newFileName,
  newFileHash,
  parentDocumentId
) {
  try {
    const activeFiles = await DocumentMeta.find({
      type: "file",
      isDeleted: false,
    });

    for (const file of activeFiles) {
      const oldFilePath = path.join(
        process.env.LOCAL_REPO_PATH,
        file.path
      );

      if (!(await fs.pathExists(oldFilePath))) {
        if (file.fileHash === newFileHash && file.fileName === newFileName) {
          logger.info(
            `🔍 Found moved file: ${file.path} → ${newPath} (same hash & name)`
          );
          return {
            documentId: file.documentId,
            oldPath: file.path,
            meta: file,
          };
        }
      }
    }

    const recentlyDeleted = await DocumentMeta.find({
      type: "file",
      isDeleted: true,
      deletedAt: { $gte: new Date(Date.now() - 10 * 60 * 1000) },
    });

    for (const file of recentlyDeleted) {
      if (file.fileHash === newFileHash && file.fileName === newFileName) {
        logger.info(
          `🔍 Found recently deleted file: ${file.path} → ${newPath} (same hash & name)`
        );
        return {
          documentId: file.documentId,
          oldPath: file.path,
          meta: file,
        };
      }
    }

    return null;
  } catch (error) {
    logger.error("❌ Error detecting file move:", error);
    return null;
  }
}

async function handleFileMove(
  moveInfo,
  newPath,
  newFileName,
  newContent,
  newFileHash,
  newModified,
  parentDocumentId
) {
  try {
    const title = newFileName.replace(".md", "");

    await updateOutlineDocument(moveInfo.documentId, {
      title,
      text: newContent,
    });

    moveInfo.meta.path = newPath;
    moveInfo.meta.fileName = newFileName;
    moveInfo.meta.lastModified = newModified;
    moveInfo.meta.fileHash = newFileHash;
    moveInfo.meta.isDeleted = false;
    moveInfo.meta.deletedAt = null;
    moveInfo.meta.updatedAt = new Date();

    await moveInfo.meta.save();

    logger.info(
      `✅ File move handled successfully: ${moveInfo.oldPath} → ${newPath}`
    );
    return true;
  } catch (error) {
    logger.error(`❌ Error handling file move:`, error);
    return false;
  }
}

module.exports = {
  processRepository,
  processChangedFiles,
  scanRepository,
  cleanupDeletedItems,
  processDirectory,
  processFolder,
  processFile,
};
