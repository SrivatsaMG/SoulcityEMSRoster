import { access } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outputDirectory = path.join(ROOT, "public");
const requiredFiles = [
  "index.html",
  "app.js",
  "auth-cleanup.js",
  "access.html",
  "access.js",
  "loa.html",
  "loa.js",
  "requests.html",
  "requests.js",
  "radio.html",
  "styles.css",
];

await Promise.all(requiredFiles.map((file) => access(path.join(outputDirectory, file))));
