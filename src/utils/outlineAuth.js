const axios = require("axios");
const qs = require("querystring");
const { JSDOM } = require("jsdom");
const { logger } = require("./logger");

class OutlineOIDCAuth {
  constructor() {
    if (!process.env.OUTLINE_DOCS_URL) {
      throw new Error("OUTLINE_DOCS_URL must be configured in .env");
    }
    if (!process.env.OUTLINE_KEYCLOAK_URL) {
      throw new Error("OUTLINE_KEYCLOAK_URL must be configured in .env");
    }

    this.docsUrl = process.env.OUTLINE_DOCS_URL;
    this.keycloakUrl = process.env.OUTLINE_KEYCLOAK_URL;
    this.cookies = new Map();
    this.accessToken = null;
    this.tokenExpiry = null;

    this.client = axios.create({
      timeout: 30000,
      maxRedirects: 0,
      validateStatus: (status) =>
        status < 400 || status === 302 || status === 301,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36",
      },
    });

    this.client.interceptors.request.use((config) => {
      if (this.cookies.size > 0) {
        config.headers.Cookie = Array.from(this.cookies.entries())
          .map(([name, value]) => `${name}=${value}`)
          .join("; ");
      }
      return config;
    });

    this.client.interceptors.response.use((response) => {
      this.saveCookies(response);
      return response;
    });
  }

  saveCookies(response) {
    const setCookies = response.headers["set-cookie"];
    if (!setCookies) return;

    setCookies.forEach((cookie) => {
      const [nameValue] = cookie.split(";");
      const [name, value] = nameValue.split("=");
      if (name && value) {
        this.cookies.set(name.trim(), value.trim());
      }
    });
  }

  isTokenValid() {
    if (!this.accessToken || !this.tokenExpiry) {
      return false;
    }

    const now = Math.floor(Date.now() / 1000);
    return this.tokenExpiry > now + 300;
  }

  parseJWTExpiry(token) {
    try {
      if (!token || typeof token !== "string") {
        logger.warn("Invalid token provided to parseJWTExpiry");
        return null;
      }

      const parts = token.split(".");
      if (parts.length !== 3) {
        logger.warn("Token does not have 3 parts");
        return null;
      }

      const base64Url = parts[1];
      const base64 = base64Url.replace(/-/g, "+").replace(/_/g, "/");
      const jsonPayload = decodeURIComponent(
        atob(base64)
          .split("")
          .map(function (c) {
            return "%" + ("00" + c.charCodeAt(0).toString(16)).slice(-2);
          })
          .join("")
      );

      const payload = JSON.parse(jsonPayload);
      logger.debug("JWT payload:", payload);

      const exp = payload.exp || payload.expiresAt;
      if (!exp || isNaN(exp)) {
        logger.warn("No valid expiry time found in JWT payload");
        return null;
      }

      const expiry = typeof exp === "string" ? parseInt(exp) : exp;
      if (isNaN(expiry)) {
        logger.warn("Expiry time is not a valid number:", exp);
        return null;
      }

      return expiry;
    } catch (error) {
      logger.error("Error parsing JWT:", error);
      return null;
    }
  }

  clearToken() {
    this.accessToken = null;
    this.tokenExpiry = null;
    this.cookies.clear();
    logger.info("🔐 Token cleared");
  }

  async initiateOIDC() {
    logger.info("🔐 Step 1: Initiating OIDC flow from Outline...");

    try {
      const response = await this.client.get(`${this.docsUrl}/auth/oidc`);

      if (response.status === 302 || response.status === 301) {
        const redirectUrl = response.headers.location;
        logger.info(`➡️ Redirected to: ${redirectUrl}`);
        return redirectUrl;
      }

      throw new Error("Expected redirect to Keycloak");
    } catch (error) {
      if (error.response && error.response.headers.location) {
        return error.response.headers.location;
      }
      throw new Error(`Failed to initiate OIDC: ${error.message}`);
    }
  }

  async getLoginForm(keycloakLoginUrl) {
    logger.info("🔐 Step 2: Fetching Keycloak login form...");

    try {
      const response = await this.client.get(keycloakLoginUrl);
      const html = response.data;

      const dom = new JSDOM(html);
      const document = dom.window.document;

      const form = document.querySelector("form#kc-form-login");
      if (!form) {
        throw new Error("Login form not found");
      }

      const actionUrl = form.getAttribute("action");
      const url = new URL(actionUrl, keycloakLoginUrl);

      return {
        actionUrl: url.href,
        sessionCode: url.searchParams.get("session_code"),
        execution: url.searchParams.get("execution"),
        clientId: url.searchParams.get("client_id"),
        tabId: url.searchParams.get("tab_id"),
      };
    } catch (error) {
      throw new Error(`Failed to get login form: ${error.message}`);
    }
  }

  async submitCredentials(formParams, username, password) {
    logger.info("🔐 Step 3: Submitting credentials to Keycloak...");

    const formData = qs.stringify({
      username: username,
      password: password,
      credentialId: "",
    });

    try {
      const response = await this.client.post(formParams.actionUrl, formData, {
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Origin: this.keycloakUrl,
          Referer: formParams.actionUrl,
        },
      });

      if (response.status === 302 || response.status === 301) {
        const redirectUrl = response.headers.location;
        logger.info(
          `✅ Authentication successful, redirecting to: ${redirectUrl}`
        );
        return redirectUrl;
      }

      if (
        response.data.includes("Invalid username or password") ||
        response.data.includes("error")
      ) {
        throw new Error("Invalid username or password");
      }

      throw new Error("Unexpected response from Keycloak");
    } catch (error) {
      if (error.response && error.response.headers.location) {
        return error.response.headers.location;
      }
      throw new Error(`Failed to authenticate: ${error.message}`);
    }
  }

  async completeOIDC(callbackUrl) {
    logger.info("🔐 Step 4: Completing OIDC callback...");

    try {
      const response = await this.client.get(callbackUrl);

      if (response.status === 302 || response.status === 301) {
        const finalUrl = response.headers.location;
        logger.info(`➡️ Final redirect to: ${finalUrl}`);

        const finalResponse = await this.client.get(finalUrl);

        const accessToken = this.cookies.get("accessToken");
        if (accessToken) {
          this.accessToken = accessToken;
          this.tokenExpiry = this.parseJWTExpiry(accessToken);
          logger.info("✅ Login successful! Access token obtained.");
          return {
            success: true,
            accessToken: accessToken,
            expiry: this.tokenExpiry,
          };
        }
      }

      const accessToken = this.cookies.get("accessToken");
      if (accessToken) {
        this.accessToken = accessToken;
        this.tokenExpiry = this.parseJWTExpiry(accessToken);
        return {
          success: true,
          accessToken: accessToken,
          expiry: this.tokenExpiry,
        };
      }

      throw new Error("Access token not found in response");
    } catch (error) {
      if (error.response && error.response.headers.location) {
        return this.completeOIDC(error.response.headers.location);
      }
      throw new Error(`Failed to complete OIDC: ${error.message}`);
    }
  }

  async login(username, password) {
    try {
      logger.info(`🔐 Starting OIDC login for user: ${username}`);

      this.clearToken();

      const keycloakLoginUrl = await this.initiateOIDC();
      const formParams = await this.getLoginForm(keycloakLoginUrl);
      const callbackUrl = await this.submitCredentials(
        formParams,
        username,
        password
      );
      const result = await this.completeOIDC(callbackUrl);

      if (result.success) {
        const expiryText = result.expiry
          ? new Date(result.expiry * 1000).toISOString()
          : "unknown";
        logger.info(`✅ OIDC login successful! Token expires: ${expiryText}`);
        return result;
      }

      throw new Error("Login flow completed but no access token received");
    } catch (error) {
      logger.error(`❌ OIDC login failed: ${error.message}`);
      this.clearToken();
      throw error;
    }
  }

  async getAccessToken(forceRefresh = false) {
    if (!forceRefresh && this.isTokenValid()) {
      logger.info("🔐 Using existing valid token");
      return this.accessToken;
    }

    if (forceRefresh) {
      logger.info("🔐 Force refreshing token...");
    } else {
      logger.info("🔐 Token expired or missing, performing new login...");
    }

    const username = process.env.OUTLINE_USERNAME;
    const password = process.env.OUTLINE_PASSWORD;

    if (!username || !password) {
      throw new Error(
        "OUTLINE_USERNAME and OUTLINE_PASSWORD must be configured in .env"
      );
    }

    const result = await this.login(username, password);
    return result.accessToken;
  }

  async getFreshToken() {
    return await this.getAccessToken(true);
  }
}

let authInstance = null;

function getAuthInstance() {
  if (!authInstance) {
    authInstance = new OutlineOIDCAuth();
  }
  return authInstance;
}

function clearAuthInstance() {
  if (authInstance) {
    authInstance.clearToken();
  }
  authInstance = null;
}

module.exports = {
  OutlineOIDCAuth,
  getAuthInstance,
  clearAuthInstance,
};
