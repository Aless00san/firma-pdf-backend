import crypto from "crypto";

const SECRET = process.env.EMAIL_SECRET || "";
const KEY = crypto.createHash("sha256").update(SECRET).digest();
const ALGORITHM = "aes-256-cbc";

export function encryptEmail(email: string): string {
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv(ALGORITHM, KEY, iv);
  let encrypted = cipher.update(email, "utf8", "base64");
  encrypted += cipher.final("base64");
  return iv.toString("base64") + ":" + encrypted;
}

export function hashEmail(email: string): string {
  return crypto
    .createHash("sha256")
    .update(email.trim().toLowerCase())
    .digest("hex");
}

export function decryptEmail(encryptedEmail: string): string {
  const [ivBase64, dataBase64] = encryptedEmail.split(":");
  const iv = Buffer.from(ivBase64, "base64");
  const decipher = crypto.createDecipheriv(ALGORITHM, KEY, iv);
  let decrypted = decipher.update(dataBase64, "base64", "utf8");
  decrypted += decipher.final("utf8");
  return decrypted;
}
