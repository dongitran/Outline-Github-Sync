const fs = require("fs-extra");
const path = require("path");
const DocumentMeta = require("../models/DocumentMeta");
const { updateOutlineDocument } = require("./outlineAPI");
const { logger } = require("./logger");

class RenameDetector {
  constructor() {
    this.recentlyDeleted = new Map();
  }

  async detectFileRename(newPath, newFileName, newFileHash, parentDocumentId) {
    try {
      const parentPath = path.dirname(newPath);

      const candidates = await DocumentMeta.findRecentlyDeleted(30);

      for (const candidate of candidates) {
        if (candidate.type !== "file") continue;

        const candidateParentPath = path.dirname(candidate.path);
        if (candidateParentPath !== parentPath) continue;

        if (candidate.fileHash === newFileHash) {
          logger.info(
            `🔄 File rename detected: ${candidate.path} → ${newPath}`
          );
          return {
            documentId: candidate.documentId,
            oldPath: candidate.path,
            meta: candidate,
          };
        }
      }

      const sameParentFiles = await DocumentMeta.find({
        type: "file",
        parentPath: parentPath,
        isDeleted: false,
      });

      for (const file of sameParentFiles) {
        const filePath = path.join(
          process.env.LOCAL_REPO_PATH,
          file.path
        );

        if (!(await fs.pathExists(filePath))) {
          if (file.fileHash === newFileHash) {
            logger.info(
              `🔄 File rename detected (delayed): ${file.path} → ${newPath}`
            );
            return {
              documentId: file.documentId,
              oldPath: file.path,
              meta: file,
            };
          }
        }
      }

      return null;
    } catch (error) {
      logger.error("❌ Error detecting file rename:", error);
      return null;
    }
  }

  async detectFolderRename(newPath, newFolderName, parentDocumentId) {
    try {
      const parentPath = path.dirname(newPath);

      const candidates = await DocumentMeta.findRecentlyDeleted(30);

      for (const candidate of candidates) {
        if (candidate.type !== "folder") continue;

        const candidateParentPath = path.dirname(candidate.path);
        if (candidateParentPath !== parentPath) continue;

        const oldFolderName = path.basename(candidate.path);
        if (oldFolderName !== newFolderName) {
          logger.info(
            `🔄 Folder rename detected: ${candidate.path} → ${newPath}`
          );
          return {
            documentId: candidate.documentId,
            oldPath: candidate.path,
            meta: candidate,
          };
        }
      }

      const sameLevelFolders = await DocumentMeta.find({
        type: "folder",
        parentPath: parentPath,
        isDeleted: false,
      });

      for (const folder of sameLevelFolders) {
        const folderPath = path.join(
          process.env.LOCAL_REPO_PATH,
          folder.path
        );

        if (!(await fs.pathExists(folderPath))) {
          logger.info(
            `🔄 Folder rename detected (delayed): ${folder.path} → ${newPath}`
          );
          return {
            documentId: folder.documentId,
            oldPath: folder.path,
            meta: folder,
          };
        }
      }

      return null;
    } catch (error) {
      logger.error("❌ Error detecting folder rename:", error);
      return null;
    }
  }

  async handleFileRename(
    renameInfo,
    newPath,
    newFileName,
    newContent,
    newFileHash,
    newModified
  ) {
    try {
      const title = newFileName.replace(".md", "");

      await updateOutlineDocument(renameInfo.documentId, {
        title,
        text: newContent,
      });

      renameInfo.meta.path = newPath;
      renameInfo.meta.fileName = newFileName;
      renameInfo.meta.lastModified = newModified;
      renameInfo.meta.fileHash = newFileHash;
      renameInfo.meta.isDeleted = false;
      renameInfo.meta.deletedAt = null;
      renameInfo.meta.updatedAt = new Date();

      await renameInfo.meta.save();

      logger.info(
        `✅ File rename handled successfully: ${renameInfo.oldPath} → ${newPath}`
      );
      return true;
    } catch (error) {
      logger.error(`❌ Error handling file rename:`, error);
      return false;
    }
  }

  async handleFolderRename(renameInfo, newPath, newFolderName) {
    try {
      await updateOutlineDocument(renameInfo.documentId, {
        title: newFolderName,
        text: `# ${newFolderName}\n\nFolder automatically created from GitHub repository.`,
      });

      renameInfo.meta.path = newPath;
      renameInfo.meta.isDeleted = false;
      renameInfo.meta.deletedAt = null;
      renameInfo.meta.updatedAt = new Date();

      await renameInfo.meta.save();

      await this.updateChildrenPaths(renameInfo.oldPath, newPath);

      logger.info(
        `✅ Folder rename handled successfully: ${renameInfo.oldPath} → ${newPath}`
      );
      return true;
    } catch (error) {
      logger.error(`❌ Error handling folder rename:`, error);
      return false;
    }
  }

  async updateChildrenPaths(oldParentPath, newParentPath) {
    try {
      const children = await DocumentMeta.find({
        path: { $regex: `^${oldParentPath}/` },
      });

      for (const child of children) {
        const newChildPath = child.path.replace(oldParentPath, newParentPath);
        child.path = newChildPath;
        await child.save();
        logger.info(
          `🔄 Updated path for child: ${child.path} → ${newChildPath}`
        );
      }
    } catch (error) {
      logger.error("❌ Error updating children paths:", error);
    }
  }

  async cleanupOldRenames(olderThanMinutes = 60) {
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
      logger.error("❌ Error cleaning up old renames:", error);
    }
  }
}

const renameDetector = new RenameDetector();

module.exports = {
  RenameDetector,
  renameDetector,
};
