const axios = require("axios");
const { logger } = require("./logger");
const { getAuthInstance } = require("./outlineAuth");

if (!process.env.OUTLINE_API_URL) {
  throw new Error("OUTLINE_API_URL must be configured in .env");
}

const OUTLINE_API_URL = process.env.OUTLINE_API_URL;

async function createOutlineAPI(forceRefresh = false) {
  const auth = getAuthInstance();
  const token = await auth.getAccessToken(forceRefresh);

  return axios.create({
    baseURL: OUTLINE_API_URL,
    headers: {
      Cookie: `accessToken=${token}`,
      "Content-Type": "application/json",
      "x-api-version": "3",
    },
    timeout: 30000,
  });
}

async function handleTokenError(error, operation, retryFunction) {
  if (
    error.response &&
    (error.response.status === 401 || error.response.status === 403)
  ) {
    logger.warn(
      `🔐 Token may be expired during ${operation}, refreshing and retrying...`
    );

    try {
      const auth = getAuthInstance();
      auth.clearToken();
      return await retryFunction();
    } catch (retryError) {
      logger.error(`❌ Retry failed for ${operation}:`, retryError.message);
      throw retryError;
    }
  }
  throw error;
}

async function createOutlineDocument({ title, text, parentDocumentId }) {
  const executeCreate = async (forceRefresh = false) => {
    const outlineAPI = await createOutlineAPI(forceRefresh);
    const response = await outlineAPI.post("/documents.create", {
      title,
      text,
      parentDocumentId,
      publish: true,
    });

    if (response.data.ok) {
      logger.info(
        `✅ Document created successfully: ${title} (ID: ${response.data.data.id})`
      );
      return response.data.data;
    } else {
      throw new Error(`API response not ok: ${JSON.stringify(response.data)}`);
    }
  };

  try {
    logger.info(`📝 Creating document: ${title}`);
    return await executeCreate();
  } catch (error) {
    // Handle 403 errors with retry
    if (error.response && error.response.status === 403) {
      logger.warn(`⚠️ 403 Forbidden when creating document ${title}, retrying with fresh token...`);
      
      // Wait a bit before retry
      await new Promise((resolve) => setTimeout(resolve, 1000));
      
      return await handleTokenError(error, `creating document ${title}`, () =>
        executeCreate(true)
      );
    }
    
    return await handleTokenError(error, `creating document ${title}`, () =>
      executeCreate(true)
    );
  }
}

async function updateOutlineDocument(documentId, { title, text }) {
  const executeUpdate = async (forceRefresh = false) => {
    const outlineAPI = await createOutlineAPI(forceRefresh);
    const response = await outlineAPI.post("/documents.update", {
      id: documentId,
      title,
      text,
    });

    if (response.data.ok) {
      logger.info(`✅ Document updated successfully: ${documentId}`);
      return response.data.data;
    } else {
      throw new Error(`API response not ok: ${JSON.stringify(response.data)}`);
    }
  };

  try {
    logger.info(`🔄 Updating document: ${documentId}`);
    return await executeUpdate();
  } catch (error) {
    return await handleTokenError(
      error,
      `updating document ${documentId}`,
      () => executeUpdate(true)
    );
  }
}

async function deleteOutlineDocument(documentId) {
  const executeDelete = async (forceRefresh = false) => {
    const outlineAPI = await createOutlineAPI(forceRefresh);
    const response = await outlineAPI.post("/documents.delete", {
      id: documentId,
      permanent: false,
    });

    if (response.data.ok) {
      logger.info(`✅ Document deleted successfully: ${documentId}`);
      return response.data.data;
    } else {
      const errorData = response.data;
      logger.error(`❌ Error deleting document ${documentId}:`, errorData);

      const error = new Error(
        `API response not ok: ${JSON.stringify(errorData)}`
      );
      error.response = { data: errorData, status: response.status };
      throw error;
    }
  };

  try {
    logger.info(`🗑️ Deleting document: ${documentId}`);
    return await executeDelete();
  } catch (error) {
    return await handleTokenError(
      error,
      `deleting document ${documentId}`,
      () => executeDelete(true)
    );
  }
}

async function getOutlineDocument(documentId) {
  const executeGet = async (forceRefresh = false) => {
    const outlineAPI = await createOutlineAPI(forceRefresh);
    const response = await outlineAPI.post("/documents.info", {
      id: documentId,
    });

    if (response.data.ok) {
      return response.data.data;
    } else {
      throw new Error(`API response not ok: ${JSON.stringify(response.data)}`);
    }
  };

  try {
    return await executeGet();
  } catch (error) {
    return await handleTokenError(
      error,
      `getting document info ${documentId}`,
      () => executeGet(true)
    );
  }
}

function extractErrorDetail(error, operation) {
  if (error.response) {
    return {
      status: error.response.status,
      statusText: error.response.statusText,
      data: error.response.data,
      operation,
    };
  } else if (error.request) {
    return {
      message: "No response received",
      operation,
      error: error.message,
    };
  } else {
    return {
      message: error.message,
      operation,
    };
  }
}

module.exports = {
  createOutlineDocument,
  updateOutlineDocument,
  deleteOutlineDocument,
  getOutlineDocument,
};
