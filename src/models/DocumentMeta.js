const mongoose = require("mongoose");

const DocumentMetaSchema = new mongoose.Schema({
  path: {
    type: String,
    required: true,
    unique: true,
    index: true,
  },
  type: {
    type: String,
    enum: ["folder", "file"],
    required: true,
    index: true,
  },
  documentId: {
    type: String,
    required: true,
    index: true,
  },
  fileName: {
    type: String,
  },
  lastModified: {
    type: Number,
    required: true,
  },
  fileHash: {
    type: String,
  },
  parentPath: {
    type: String,
    index: true,
  },
  isDeleted: {
    type: Boolean,
    default: false,
    index: true,
  },
  deletedAt: {
    type: Date,
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
  updatedAt: {
    type: Date,
    default: Date.now,
  },
});

DocumentMetaSchema.pre("save", function (next) {
  this.updatedAt = new Date();

  if (this.path && this.path.includes("/")) {
    this.parentPath = this.path.substring(0, this.path.lastIndexOf("/"));
  } else {
    this.parentPath = "";
  }

  next();
});

DocumentMetaSchema.index({ path: 1, type: 1 });
DocumentMetaSchema.index({ parentPath: 1, type: 1 });
DocumentMetaSchema.index({ fileHash: 1, type: 1 });
DocumentMetaSchema.index({ isDeleted: 1, deletedAt: 1 });
DocumentMetaSchema.index({ fileName: 1, fileHash: 1 });

module.exports = mongoose.model("DocumentMeta", DocumentMetaSchema);