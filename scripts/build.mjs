import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outputDirectory = path.join(ROOT, "public");
const supabaseBundle = path.join(
  ROOT,
  "node_modules",
  "@supabase",
  "supabase-js",
  "dist",
  "umd",
  "supabase.js",
);

await mkdir(outputDirectory, { recursive: true });
await copyFile(supabaseBundle, path.join(outputDirectory, "supabase.js"));
