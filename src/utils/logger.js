const fs = require("fs-extra");
const path = require("path");
const moment = require("moment");

const LOG_DIR = path.join(__dirname, "../../logs");

fs.ensureDirSync(LOG_DIR);

class Logger {
  constructor() {
    this.logFile = path.join(
      LOG_DIR,
      `app-${moment().format("YYYY-MM-DD")}.log`
    );
  }

  formatMessage(level, message, data = null) {
    const timestamp = moment().format("YYYY-MM-DD HH:mm:ss");
    let logMessage = `[${timestamp}] [${level}] ${message}`;

    if (data) {
      logMessage += ` ${JSON.stringify(data)}`;
    }

    return logMessage;
  }

  writeToFile(message) {
    try {
      fs.appendFileSync(this.logFile, message + "\n");
    } catch (error) {
      console.error("Error writing log file:", error);
    }
  }

  info(message, data = null) {
    const logMessage = this.formatMessage("INFO", message, data);
    console.log("\x1b[36m%s\x1b[0m", logMessage);
    this.writeToFile(logMessage);
  }

  error(message, data = null) {
    const logMessage = this.formatMessage("ERROR", message, data);
    console.error("\x1b[31m%s\x1b[0m", logMessage);
    this.writeToFile(logMessage);
  }

  warn(message, data = null) {
    const logMessage = this.formatMessage("WARN", message, data);
    console.warn("\x1b[33m%s\x1b[0m", logMessage);
    this.writeToFile(logMessage);
  }

  debug(message, data = null) {
    if (process.env.NODE_ENV === "development") {
      const logMessage = this.formatMessage("DEBUG", message, data);
      console.log("\x1b[35m%s\x1b[0m", logMessage);
      this.writeToFile(logMessage);
    }
  }
}

const logger = new Logger();

module.exports = {
  logger,
};
