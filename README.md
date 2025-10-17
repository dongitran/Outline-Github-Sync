# 🚀 GitHub to Outline Sync Server

Automatically sync GitHub repositories with Outline documentation.

## 🔄 System Flow
![System Flow](./flow.png)

## ⚡ Quick Start

```bash
npm install
cp .env.example .env
# Configure .env
npm run dev
```

## ⚙️ Configuration

```env
# GitHub
GH_TOKEN=your_github_token
GH_REPO_URL=https://github.com/user/repo
GH_WEBHOOK_SECRET=your_secret

# Outline
OUTLINE_API_URL=https://your-outline.com/api
OUTLINE_USERNAME=username
OUTLINE_PASSWORD=password
OUTLINE_ROOT_DOCUMENT_ID=root_id

# Database
MONGODB_URI=mongodb://user:pass@host:port/db

# Optional: Mermaid
S3_API_URL=https://s3-api.com/upload
S3_API_KEY=s3_key
```

## 🔗 GitHub Webhook

- URL: `https://your-domain.com/webhook/github`
- Content: `application/json`
- Events: Push events only

## ✨ Features

- Real-time sync via webhooks
- OIDC authentication with Keycloak
- Mermaid diagram → image conversion
- File move/rename detection
- MongoDB metadata tracking

## 📡 Endpoints

- `GET /` - Server info
- `GET /health` - Health check  
- `POST /webhook/github` - GitHub webhook

## 👨‍💻 Author

dongtran ✨

---
Made with ❤️ to make your work life easier!
