import { Router } from "express";
import { db } from "../db";
import { documents } from "../schema";
import { randomUUID } from "crypto";
import { upload } from "../multer";
import { count, eq } from "drizzle-orm";

import crypto from "crypto";
import fs from "fs/promises";
import path from "path";
import QRCode from "qrcode";
import { auth } from "../middleware/auth";

const router = Router();

// This route is used to upload a new document to the server
// It generates a random ID for the document and creates an entry in the database
// Helper function to decrypt file buffer from encrypted file path
async function decryptFile(filePath: string): Promise<Buffer> {
  const encryptedBuffer = await fs.readFile(filePath);

  const iv = encryptedBuffer.slice(0, 12);
  const authTag = encryptedBuffer.slice(encryptedBuffer.length - 16);
  const encryptedContent = encryptedBuffer.slice(
    12,
    encryptedBuffer.length - 16
  );

  const key = Buffer.from(process.env.ENCRYPTION_KEY!, "hex");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(authTag);

  return Buffer.concat([decipher.update(encryptedContent), decipher.final()]);
}

// POST /documents - Upload and encrypt document
router.post(
  "/documents",
  auth,
  (req, res, next) => {
    (req as any).docId = randomUUID();
    next();
  },
  upload.single("pdf"),
  async (req, res) => {
    try {
      if (!req.file)
        return res.status(400).json({ error: "File upload failed" });

      const docId = (req as any).docId;
      const userId = (req as any).userId;

      const [{ total }] = await db
        .select({ total: count() })
        .from(documents)
        .where(eq(documents.userId, userId));

      if (total >= 5) {
        res.status(406).json({ error: "You have reached the maximum number of documents" });
        return;
      }

      const key = Buffer.from(process.env.ENCRYPTION_KEY!, "hex");
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);

      const encrypted = Buffer.concat([
        cipher.update(req.file.buffer),
        cipher.final(),
      ]);
      const authTag = cipher.getAuthTag();

      const encryptedPayload = Buffer.concat([iv, encrypted, authTag]);

      const ext = path.extname(req.file.originalname);
      const filePath = path.join("storage/docs", `${docId}${ext}`);

      await fs.writeFile(filePath, encryptedPayload);

      await db
        .insert(documents)
        .values({
          id: docId,
          name: req.file.originalname,
          status: "pending",
          userId,
        })
        .run();

      res
        .status(201)
        .json({ docId, name: req.file.originalname, status: "pending" });
    } catch (error) {
      console.error("Error processing uploaded file:", error);
      res.status(500).json({ error: "Failed to process file" });
    }
  }
);

// This route generates a QR code for signing the document on the client-side
router.get("/documents/:id/qr", async (req, res) => {
  const docId = req.params.id;

  const doc = await db
    .select()
    .from(documents)
    .where(eq(documents.id, docId))
    .get();

  if (!doc) {
    return res.status(404).json({ error: "Document not found" });
  }

  // FRONTEND URL
  const url = `http://localhost:5173/sign/${docId}`;

  try {
    const qrDataUrl = await QRCode.toDataURL(url);

    res.json({
      docId,
      qr: qrDataUrl,
    });
  } catch (err) {
    console.error("Error generando QR:", err);
    res.status(500).json({ error: "Error generating QR code" });
  }
});

router.delete("/documents/:id", auth, async (req, res) => {
  const docId = req.params.id;

  try {
    const doc = await db
      .select()
      .from(documents)
      .where(eq(documents.id, docId))
      .get();

    if (!doc) {
      return res.status(404).json({ error: "Document not found" });
    }

    const filePath = path.join(
      "storage/docs",
      `${docId}${path.extname(doc.name)}`
    );

    // Delete file from disk asynchronously
    try {
      await fs.unlink(filePath);
    } catch (err) {
      // If file doesn't exist, ignore error, otherwise throw
      const error = err as NodeJS.ErrnoException;
      if (error.code !== "ENOENT") {
        console.error("Error deleting file:", err);
        return res.status(500).json({ error: "Failed to delete file" });
      }
    }

    // Delete entry from database and await completion
    await db.delete(documents).where(eq(documents.id, docId)).run();

    return res.status(200).json({ message: "Document successfully deleted" });
  } catch (error) {
    console.error("Error deleting document:", error);
    return res.status(500).json({ error: "Internal server error" });
  }
});

// GET /documents/:id/download - Download decrypted file and delete if signed
router.get("/documents/:id/download", auth, async (req, res) => {
  const userId = (req as any).userId;
  const { id } = req.params;

  const doc = await db
    .select()
    .from(documents)
    .where(eq(documents.id, id))
    .get();
  if (!doc) return res.status(404).json({ error: "Document not found" });
  if (doc.userId !== userId)
    return res.status(403).json({ error: "Forbidden" });

  const filePath = path.join("storage/docs", `${id}${path.extname(doc.name)}`);

  try {
    const decrypted = await decryptFile(filePath);

    res.setHeader("Content-Disposition", `attachment; filename="${doc.name}"`);
    res.setHeader("Content-Type", "application/pdf");
    res.send(decrypted);

    if (doc.status === "signed") {
      await fs.unlink(filePath);
      await db.delete(documents).where(eq(documents.id, id)).run();

      const signaturePath = path.join("storage/signatures", `${id}.png`);
      if (await fs.stat(signaturePath).catch(() => false)) {
        await fs.unlink(signaturePath);
      }
      console.log(
        `Deleted signed document and signature for ${id} after download.`
      );
    }
  } catch (error) {
    console.error("Error decrypting or sending file:", error);
    if (!res.headersSent) {
      res.status(500).json({ error: "Error processing file download" });
    }
  }
});

//Get all documents for a user
router.get("/documents", auth, async (req, res) => {
  const userId = (req as any).userId;
  const docs = await db
    .select()
    .from(documents)
    .where(eq(documents.userId, userId))
    .all();
  if (!docs) return res.status(404).json({ error: "No documents found" });
  return res.status(200).json(docs);
});

// Route for downloading the file
router.get("/documents/:id/file", auth, async (req, res) => {
  const userId = (req as any).userId;
  const { id } = req.params;

  const doc = await db
    .select()
    .from(documents)
    .where(eq(documents.id, id))
    .get();

  if (!doc) return res.status(404).json({ error: "Document not found" });

  if (doc.userId !== userId)
    return res.status(403).json({
      error: "Forbidden: You are not authorized to access this document",
    });

  const filePath = path.join("storage/docs", `${id}${path.extname(doc.name)}`);

  try {
    const decrypted = await decryptFile(filePath);

    res.setHeader("Content-Disposition", `attachment; filename="${doc.name}"`);
    res.setHeader("Content-Type", "application/pdf");
    res.send(decrypted);
  } catch (err) {
    console.error("Error decrypting or sending file:", err);
    res.status(500).json({ error: "Error processing file download" });
  }
});

//Route for updating a document
// Takes the document ID and the new file as a multipart/form-data
// and the new status as a query parameter
// PUT /documents/:id - Update document status and optionally upload new encrypted file
router.put("/documents/:id", auth, upload.single("pdf"), async (req, res) => {
  const { id } = req.params;
  const status = req.body.status as string;
  const file = req.file;

  const doc = await db
    .select()
    .from(documents)
    .where(eq(documents.id, id))
    .get();
  if (!doc) return res.status(404).json({ error: "Document not found" });
  if (doc.userId !== (req as any).userId)
    return res.status(403).json({ error: "Forbidden" });

  if (!status || (status !== "signed" && status !== "rejected")) {
    return res.status(400).json({ error: "Invalid status" });
  }

  await db.update(documents).set({ status }).where(eq(documents.id, id)).run();

  if (file) {
    const oldFilePath = path.join(
      "storage/docs",
      `${id}${path.extname(doc.name)}`
    );

    try {
      // Delete old encrypted file
      if (await fs.stat(oldFilePath).catch(() => false)) {
        await fs.unlink(oldFilePath);
      }

      // Encrypt new uploaded file buffer
      const key = Buffer.from(process.env.ENCRYPTION_KEY!, "hex");
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);

      const encrypted = Buffer.concat([
        cipher.update(file.buffer),
        cipher.final(),
      ]);
      const authTag = cipher.getAuthTag();

      const encryptedPayload = Buffer.concat([iv, encrypted, authTag]);

      // Write encrypted new file to disk
      await fs.writeFile(oldFilePath, encryptedPayload);
    } catch (error) {
      console.error("Error encrypting new file:", error);
      return res.status(500).json({ error: "Failed to encrypt new file" });
    }
  }

  return res.status(200).json({ message: "Document successfully updated" });
});

router.get("/documents/:id", auth, async (req, res) => {
  const { id } = req.params;

  try {
    const doc = await db
      .select()
      .from(documents)
      .where(eq(documents.id, id))
      .get();

    if (!doc) return res.status(404).json({ error: "Document not found" });

    const signaturePath = path.join("storage/signatures", `${id}.png`);

    let signature: string | null = null;
    try {
      // Try to read the signature file asynchronously
      const data = await fs.readFile(signaturePath);
      signature = `data:image/png;base64,${data.toString("base64")}`;
    } catch (err) {
      const error = err as NodeJS.ErrnoException;
      if (error.code !== "ENOENT") {
        console.error("Error reading signature file:", err);
        return res.status(500).json({ error: "Error reading signature file" });
      }
    }

    return res.json({ ...doc, signature });
  } catch (error) {
    console.error("Error fetching document:", error);
    return res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/documents/:id/sign", auth, async (req, res) => {
  const { id } = req.params;
  const { signature } = req.body;
  const userId = (req as any).userId;

  try {
    const doc = await db
      .select()
      .from(documents)
      .where(eq(documents.id, id))
      .get();

    if (!doc) return res.status(404).json({ error: "Document not found" });
    if (doc.userId !== userId)
      return res.status(403).json({ error: "Forbidden" });

    if (!signature || typeof signature !== "string") {
      return res.status(400).json({ error: "Invalid signature data" });
    }

    const base64Data = signature.replace(/^data:image\/png;base64,/, "");
    const filePath = path.join("storage/signatures", `${id}.png`);

    // Write the signature file asynchronously
    await fs.writeFile(filePath, base64Data, "base64");

    // Update document status in DB
    await db
      .update(documents)
      .set({ status: "hasSignature" })
      .where(eq(documents.id, id))
      .run();

    res.status(200).json({ message: "Signature saved" });
  } catch (error) {
    console.error("Error saving signature:", error);
    res.status(500).json({ error: "Failed to save signature" });
  }
});

export default router;
