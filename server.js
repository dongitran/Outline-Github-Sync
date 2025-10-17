require('dotenv').config();
const express = require('express');
const bodyParser = require('body-parser');
const mongoose = require('mongoose');
const path = require('path');
const fs = require('fs-extra');

const webhookRoutes = require('./src/routes/webhook');
const { logger } = require('./src/utils/logger');

// Validate required environment variables
const requiredEnvVars = [
  'MONGODB_URI',
  'GH_TOKEN',
  'GH_REPO_URL',
  'OUTLINE_DOCS_URL',
  'OUTLINE_KEYCLOAK_URL',
  'OUTLINE_API_URL',
  'OUTLINE_USERNAME',
  'OUTLINE_PASSWORD',
  'OUTLINE_ROOT_DOCUMENT_ID',
  'LOCAL_REPO_PATH'
];

const missingEnvVars = requiredEnvVars.filter(varName => !process.env[varName]);

if (missingEnvVars.length > 0) {
  logger.error(`❌ Missing required environment variables: ${missingEnvVars.join(', ')}`);
  logger.error('Please check your .env file and ensure all required variables are set.');
  process.exit(1);
}

const app = express();
const PORT = process.env.PORT ? parseInt(process.env.PORT) : 3000;

mongoose.connect(process.env.MONGODB_URI)
  .then(() => logger.info('🗃️ MongoDB connection successful'))
  .catch(err => logger.error('❌ MongoDB connection error:', err));

app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));

app.use((req, res, next) => {
  logger.info(`${req.method} ${req.url} - ${req.ip}`);
  next();
});

app.use('/webhook', webhookRoutes);

app.get('/health', (req, res) => {
  res.json({
    status: 'OK',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    mongodb: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected'
  });
});

app.get('/', (req, res) => {
  res.json({
    message: 'GitHub to Outline Sync Server with OIDC Authentication is running',
    version: '2.0.0',
    authentication: 'OIDC',
    endpoints: {
      webhook: '/webhook/github',
      sync: '/sync/manual',
      health: '/health'
    }
  });
});

app.use((err, req, res, next) => {
  logger.error('Unhandled error:', err);
  res.status(500).json({
    error: 'Internal Server Error',
    message: err.message
  });
});

app.listen(PORT, () => {
  logger.info(`🚀 Server running on port ${PORT}`);
  logger.info(`🔗 Webhook URL: http://localhost:${PORT}/webhook/github`);
  logger.info(`🔄 Manual sync URL: http://localhost:${PORT}/sync/manual`);
  logger.info(`🔐 Authentication: OIDC with username/password`);
});

module.exports = app;