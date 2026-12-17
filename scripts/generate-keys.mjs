import { randomBytes } from "node:crypto";

// Prints new secrets for Railway. Paste them into the service variables.
// They are not written to disk.
console.log(`MACRO_API_KEY=${randomBytes(32).toString("base64url")}`);
console.log(`MACRO_WEBHOOK_SECRET=${randomBytes(32).toString("base64url")}`);
