const simpleGit = require("simple-git");
const fs = require("fs-extra");
const path = require("path");
const { processRepository, processChangedFiles } = require("./folderProcessor");
const { logger } = require("./logger");

if (!process.env.LOCAL_REPO_PATH) {
  throw new Error("LOCAL_REPO_PATH must be configured in .env");
}
if (!process.env.GH_REPO_URL) {
  throw new Error("GH_REPO_URL must be configured in .env");
}

const LOCAL_REPO_PATH = process.env.LOCAL_REPO_PATH;
const REPO_URL = process.env.GH_REPO_URL;

async function cleanupRepository(repoPath, maxRetries = 3, delay = 1000) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      if (await fs.pathExists(repoPath)) {
        const stats = await fs.stat(repoPath);
        if (stats.isDirectory()) {
          const items = await fs.readdir(repoPath);
          for (const item of items) {
            const itemPath = path.join(repoPath, item);
            try {
              await fs.remove(itemPath);
            } catch (error) {
              logger.warn(`⚠️ Failed to remove ${itemPath}:`, error.message);
            }
          }
        }
      }
      logger.info("✅ Repository cleanup successful");
      return;
    } catch (error) {
      logger.warn(
        `⚠️ Cleanup attempt ${attempt}/${maxRetries} failed:`,
        error.message
      );

      if (attempt === maxRetries) {
        logger.error("❌ Final cleanup attempt failed, creating new directory");
        try {
          await fs.ensureDir(repoPath);
        } catch (ensureError) {
          logger.error(
            "❌ Failed to ensure directory exists:",
            ensureError.message
          );
        }
        return;
      }

      await new Promise((resolve) => setTimeout(resolve, delay * attempt));
    }
  }
}

async function ensureRepository() {
  let git;

  try {
    if (!process.env.GH_TOKEN) {
      throw new Error("GH_TOKEN is not configured");
    }

    const repoMatch = REPO_URL.match(/github\.com\/([^\/]+)\/([^\/]+)/);
    if (!repoMatch) {
      throw new Error("Invalid GitHub repository URL format");
    }

    const [, owner, repo] = repoMatch;
    const repoName = repo.replace(".git", "");
    const authenticatedUrl = `https://${owner}:${process.env.GH_TOKEN}@github.com/${owner}/${repoName}.git`;

    logger.info(`📂 Repository path: ${LOCAL_REPO_PATH}`);
    logger.info(`📂 Owner/Repo: ${owner}/${repoName}`);

    await fs.ensureDir(LOCAL_REPO_PATH);

    git = simpleGit({
      binary: "git",
      maxConcurrentProcesses: 1,
      trimmed: false,
      timeout: {
        block: 30000,
      },
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        GIT_ASKPASS: "true",
      },
    });

    const repoExists = await fs.pathExists(path.join(LOCAL_REPO_PATH, ".git"));

    if (repoExists) {
      try {
        logger.info("📥 Repository exists, pulling latest changes...");
        git = git.cwd(LOCAL_REPO_PATH);
        await git.fetch();
        await git
          .reset(["--hard", "origin/main"])
          .catch(() => git.reset(["--hard", "origin/master"]));
        logger.info("✅ Repository updated successfully");
      } catch (pullError) {
        logger.warn(
          "⚠️ Pull failed, re-cloning repository...",
          pullError.message
        );
        await cleanupRepository(LOCAL_REPO_PATH);
        await git.clone(authenticatedUrl, LOCAL_REPO_PATH);
        logger.info("✅ Repository re-cloned successfully");
      }
    } else {
      logger.info("📥 Cloning repository...");
      await git.clone(authenticatedUrl, LOCAL_REPO_PATH);
      logger.info("✅ Repository cloned successfully");
    }

    return git;
  } catch (error) {
    logger.error("❌ Repository sync error:", error.message);
    throw error;
  }
}

async function syncRepository(changedFiles = null) {
  let git;

  try {
    git = await ensureRepository();

    if (
      changedFiles &&
      (changedFiles.added.length > 0 ||
        changedFiles.modified.length > 0 ||
        changedFiles.removed.length > 0)
    ) {
      logger.info("🔍 Processing changed files with OIDC authentication...");
      const result = await processChangedFiles(LOCAL_REPO_PATH, changedFiles);
      return result;
    } else {
      logger.info(
        "🔍 Processing entire repository with OIDC authentication..."
      );
      const result = await processRepository(LOCAL_REPO_PATH);
      return result;
    }
  } catch (error) {
    logger.error("❌ Repository sync error:", error.message);
    logger.error("❌ Repository sync error:", error);
    throw error;
  } finally {
    if (git) {
      try {
        await git.clean("f", ["-d"]);
      } catch (cleanError) {
        logger.warn("⚠️ Git cleanup warning:", cleanError.message);
      }
    }
  }
}

module.exports = {
  syncRepository,
};
