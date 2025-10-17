const fs = require("fs-extra");
const path = require("path");
const { execSync } = require("child_process");
const axios = require("axios");
const crypto = require("crypto");
const { logger } = require("./logger");

class MermaidProcessor {
  constructor() {
    this.s3ApiUrl = process.env.S3_API_URL;
    this.s3ApiKey = process.env.S3_API_KEY;
    this.tempDir = path.join(process.cwd(), "temp_mermaid");
    this.outputFormat = process.env.MERMAID_OUTPUT_FORMAT ? process.env.MERMAID_OUTPUT_FORMAT : "png";
  }

  async processMermaidInMarkdown(markdownContent, filePath) {
    try {
      if (!this.s3ApiKey) {
        logger.warn(
          "⚠️ S3_API_KEY not configured, skipping mermaid processing"
        );
        return markdownContent;
      }

      const mermaidBlocks = this.extractMermaidBlocks(markdownContent);

      if (mermaidBlocks.length === 0) {
        return markdownContent;
      }

      logger.info(
        `🎨 Found ${mermaidBlocks.length} mermaid blocks in ${filePath}`
      );

      const testResult = await this.testMermaidCli();
      if (!testResult) {
        logger.warn(
          "⚠️ Mermaid CLI not available, skipping mermaid processing"
        );
        return markdownContent;
      }

      await fs.ensureDir(this.tempDir);

      const processedContent = await this.replaceMermaidWithImages(
        markdownContent,
        mermaidBlocks,
        filePath
      );

      await this.cleanup();

      return processedContent;
    } catch (error) {
      logger.error(
        `❌ Error processing mermaid in ${filePath}:`,
        error.message
      );
      await this.cleanup();
      return markdownContent;
    }
  }

  async testMermaidCli() {
    try {
      execSync("mmdc --version", { stdio: "pipe" });
      logger.info("✅ Mermaid CLI is available");
      return true;
    } catch (error) {
      logger.error("❌ Mermaid CLI not found:", error.message);
      return false;
    }
  }

  extractMermaidBlocks(content) {
    const mermaidRegex = /```mermaid\s*\n([\s\S]*?)\n\s*```/g;
    const blocks = [];
    let match;

    while ((match = mermaidRegex.exec(content)) !== null) {
      blocks.push({
        fullMatch: match[0],
        diagram: match[1].trim(),
        index: match.index,
      });
    }

    return blocks;
  }

  async replaceMermaidWithImages(content, mermaidBlocks, filePath) {
    let processedContent = content;
    const replacements = [];

    for (let i = 0; i < mermaidBlocks.length; i++) {
      const block = mermaidBlocks[i];

      try {
        const imageUrl = await this.generateAndUploadImage(
          block.diagram,
          filePath,
          i + 1
        );

        replacements.push({
          original: block.fullMatch,
          replacement: `![diagram](${imageUrl})`,
        });

        logger.info(
          `✅ Generated ${this.outputFormat.toUpperCase()} ${
            i + 1
          } for ${filePath}: ${imageUrl}`
        );
      } catch (error) {
        logger.error(
          `❌ Failed to process mermaid block ${i + 1} in ${filePath}:`,
          error.message
        );
        replacements.push({
          original: block.fullMatch,
          replacement: block.fullMatch,
        });
      }
    }

    for (const replacement of replacements) {
      processedContent = processedContent.replace(
        replacement.original,
        replacement.replacement
      );
    }

    return processedContent;
  }

  async generateAndUploadImage(diagramContent, filePath, index) {
    const hash = crypto
      .createHash("md5")
      .update(diagramContent)
      .digest("hex")
      .substring(0, 8);
    const baseName = path
      .basename(filePath, ".md")
      .replace(/[^a-zA-Z0-9]/g, "_");
    const outputBaseName = `${baseName}_${index}_${hash}`;

    const inputMarkdownName = `${outputBaseName}_input.md`;
    const outputMarkdownName = `${outputBaseName}_output.md`;

    const inputMarkdownPath = path.join(this.tempDir, inputMarkdownName);
    const outputMarkdownPath = path.join(this.tempDir, outputMarkdownName);

    try {
      const tempMarkdown = `\`\`\`mermaid\n${diagramContent}\n\`\`\``;
      await fs.writeFile(inputMarkdownPath, tempMarkdown);

      let command = `mmdc -i "${inputMarkdownPath}" -o "${outputMarkdownPath}" --outputFormat=${this.outputFormat}`;

      if (this.outputFormat === "png") {
        command += " -w 1200 -H 800 --scale 2";
      } else if (this.outputFormat === "svg") {
        command += " -w 1200 -H 800";
      }

      logger.info(`🔧 Running command: ${command}`);

      const result = execSync(command, {
        cwd: this.tempDir,
        stdio: "pipe",
        encoding: "utf8",
      });

      logger.info(`📋 mmdc output: ${result}`);

      const generatedFiles = await fs.readdir(this.tempDir);
      const imageFiles = generatedFiles.filter(
        (file) =>
          file.startsWith(outputBaseName) &&
          file.endsWith(`.${this.outputFormat}`)
      );

      logger.info(
        `🔍 Looking for ${this.outputFormat.toUpperCase()} files with pattern: ${outputBaseName}*.${
          this.outputFormat
        }`
      );
      logger.info(
        `📁 Generated ${this.outputFormat.toUpperCase()} files: ${imageFiles.join(
          ", "
        )}`
      );

      if (imageFiles.length === 0) {
        throw new Error(
          `No ${this.outputFormat.toUpperCase()} files generated with pattern: ${outputBaseName}*.${
            this.outputFormat
          }`
        );
      }

      const imagePath = path.join(this.tempDir, imageFiles[0]);
      const finalImageName = `${outputBaseName}.${this.outputFormat}`;

      logger.info(
        `✅ Generated ${this.outputFormat.toUpperCase()}: ${imagePath}`
      );

      const imageUrl = await this.uploadToS3(imagePath, finalImageName);

      await fs.remove(inputMarkdownPath);
      await fs.remove(imagePath);
      if (await fs.pathExists(outputMarkdownPath)) {
        await fs.remove(outputMarkdownPath);
      }

      return imageUrl;
    } catch (error) {
      logger.error(`❌ Error details in generateAndUploadImage:`, {
        message: error.message,
        stack: error.stack,
        command: error.cmd,
        stderr: error.stderr,
        stdout: error.stdout,
      });

      if (await fs.pathExists(inputMarkdownPath)) {
        await fs.remove(inputMarkdownPath);
      }
      if (await fs.pathExists(outputMarkdownPath)) {
        await fs.remove(outputMarkdownPath);
      }

      const generatedFiles = await fs.readdir(this.tempDir).catch(() => []);
      const cleanupFiles = generatedFiles.filter(
        (file) =>
          file.startsWith(outputBaseName) &&
          file.endsWith(`.${this.outputFormat}`)
      );

      for (const file of cleanupFiles) {
        await fs.remove(path.join(this.tempDir, file)).catch(() => {});
      }

      throw error;
    }
  }

  async uploadToS3(filePath, fileName) {
    const FormData = require("form-data");

    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const form = new FormData();
        const fileStream = fs.createReadStream(filePath);
        form.append("file", fileStream);
        form.append("filename", fileName);

        logger.info(`📤 Attempt ${attempt}: Uploading ${fileName} to S3...`);

        const response = await axios.post(this.s3ApiUrl, form, {
          headers: {
            ...form.getHeaders(),
            "api-key": this.s3ApiKey,
          },
          timeout: 300000,
        });

        if (response.data && response.data.url) {
          logger.info(`✅ Uploaded to S3: ${response.data.url}`);
          return response.data.url;
        } else {
          throw new Error(
            `Invalid response from S3 API: ${JSON.stringify(response.data)}`
          );
        }
      } catch (error) {
        logger.warn(`⚠️ Upload attempt ${attempt} failed for ${fileName}:`, {
          message: error.message,
          status: error.response?.status,
        });

        if (attempt === 3) {
          logger.error(`❌ Final attempt failed for ${fileName}`);
          throw error;
        }

        await new Promise((res) => setTimeout(res, attempt * 1000));
      }
    }
  }

  async cleanup() {
    try {
      if (await fs.pathExists(this.tempDir)) {
        const files = await fs.readdir(this.tempDir);
        logger.info(
          `🧹 Cleaning up ${files.length} temp files: ${files.join(", ")}`
        );
        await fs.remove(this.tempDir);
        logger.info("🧹 Cleaned up mermaid temp directory");
      }
    } catch (error) {
      logger.warn(
        "⚠️ Warning cleaning up mermaid temp directory:",
        error.message
      );
    }
  }
}

const mermaidProcessor = new MermaidProcessor();

module.exports = {
  MermaidProcessor,
  mermaidProcessor,
};
