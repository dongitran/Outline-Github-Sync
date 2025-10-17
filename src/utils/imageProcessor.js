const fs = require("fs-extra");
const path = require("path");
const axios = require("axios");
const crypto = require("crypto");
const FormData = require("form-data");
const { logger } = require("./logger");

class ImageProcessor {
  constructor() {
    this.s3ApiUrl = process.env.S3_API_URL;
    this.s3ApiKey = process.env.S3_API_KEY;
  }

  async processImagesInMarkdown(markdownContent, markdownFilePath, repoPath) {
    try {
      if (!this.s3ApiKey) {
        logger.warn("⚠️ S3_API_KEY not configured, skipping image processing");
        return markdownContent;
      }

      // Regex to match markdown image syntax: ![alt text](image path)
      const imageRegex = /!\[([^\]]*)\]\(([^)]+)\)/g;
      const matches = [...markdownContent.matchAll(imageRegex)];

      if (matches.length === 0) {
        return markdownContent;
      }

      logger.info(`🖼️ Found ${matches.length} images in ${markdownFilePath}`);

      let processedContent = markdownContent;

      for (const match of matches) {
        const fullMatch = match[0]; // Full match: ![alt](path)
        const altText = match[1]; // Alt text
        const imagePath = match[2]; // Image path

        // Skip if already an absolute URL (http/https)
        if (
          imagePath.startsWith("http://") ||
          imagePath.startsWith("https://")
        ) {
          logger.info(`⏭️ Skipping absolute URL: ${imagePath}`);
          continue;
        }

        try {
          // Resolve the full path to the image
          const markdownDir = path.dirname(
            path.join(repoPath, markdownFilePath)
          );
          const fullImagePath = path.resolve(markdownDir, imagePath);

          // Check if image exists
          if (!(await fs.pathExists(fullImagePath))) {
            logger.warn(`⚠️ Image not found: ${fullImagePath}`);
            continue;
          }

          // Generate unique filename for S3 to avoid conflicts
          const imageExt = path.extname(imagePath);
          const imageBaseName = path.basename(imagePath, imageExt);

          // Create hash from image content for uniqueness
          const imageBuffer = await fs.readFile(fullImagePath);
          const imageHash = crypto
            .createHash("md5")
            .update(imageBuffer)
            .digest("hex")
            .substring(0, 8);

          const uniqueFileName = `${imageBaseName}_${imageHash}${imageExt}`;

          // Upload to S3
          const s3Url = await this.uploadToS3(fullImagePath, uniqueFileName);

          // Replace the local path with S3 URL
          const newImageMarkdown = `![${altText}](${s3Url})`;
          processedContent = processedContent.replace(
            fullMatch,
            newImageMarkdown
          );
          logger.info(`✅ Replaced: ${imagePath} → ${s3Url}`);
        } catch (error) {
          logger.error(
            `❌ Failed to process image ${imagePath}:`,
            error.message
          );
          // Keep original path on error
        }
      }

      return processedContent;
    } catch (error) {
      logger.error(
        `❌ Error processing images in ${markdownFilePath}:`,
        error.message
      );
      return markdownContent;
    }
  }

  async uploadToS3(filePath, fileName) {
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
}

const imageProcessor = new ImageProcessor();

module.exports = {
  ImageProcessor,
  imageProcessor,
};
