import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));
const cfg = pkg.config;

const buildDir = path.join(rootDir, "build", "addon");
const distDir = path.join(rootDir, "dist");
const xpiName = `zotero-note-plus-${pkg.version}.xpi`;
const xpiPath = path.join(distDir, xpiName);
const latestXpiPath = path.join(distDir, "zotero-note-plus.xpi");

const replacements = {
  __addonName__: cfg.addonName,
  __addonID__: cfg.addonID,
  __addonRef__: cfg.addonRef,
  __addonInstance__: cfg.addonInstance,
  __prefsPrefix__: cfg.prefsPrefix,
  __buildVersion__: pkg.version,
  __author__: pkg.author,
  __description__: pkg.description,
};

function replaceTokens(text) {
  let out = text;
  for (const [token, value] of Object.entries(replacements)) {
    out = out.split(token).join(String(value));
  }
  return out;
}

const TEXT_EXTS = new Set([".json", ".js", ".xhtml", ".css", ".ftl", ".svg"]);

function copyAddonDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyAddonDir(srcPath, destPath);
    } else if (TEXT_EXTS.has(path.extname(entry.name))) {
      const content = fs.readFileSync(srcPath, "utf8");
      fs.writeFileSync(destPath, replaceTokens(content), "utf8");
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

fs.rmSync(buildDir, { recursive: true, force: true });
fs.mkdirSync(buildDir, { recursive: true });
fs.mkdirSync(distDir, { recursive: true });

copyAddonDir(path.join(rootDir, "addon"), buildDir);

// Copy pre-built offline Excalidraw + React 18 UMD runtime (only zh/en locales to keep XPI lean)
function copyExcalidrawAssets() {
  const exDir = path.join(buildDir, "content", "excalidraw");
  const exAssetsDest = path.join(exDir, "excalidraw-assets");
  const exLocalesDest = path.join(exAssetsDest, "locales");
  fs.mkdirSync(exLocalesDest, { recursive: true });

  const reactUmd = path.join(rootDir, "node_modules", "react", "umd", "react.production.min.js");
  const reactDomUmd = path.join(
    rootDir,
    "node_modules",
    "react-dom",
    "umd",
    "react-dom.production.min.js",
  );
  const exDistDir = path.join(rootDir, "node_modules", "@excalidraw", "excalidraw", "dist");
  const exUmd = path.join(exDistDir, "excalidraw.production.min.js");

  fs.copyFileSync(reactUmd, path.join(exDir, "react.production.min.js"));
  fs.copyFileSync(reactDomUmd, path.join(exDir, "react-dom.production.min.js"));
  fs.copyFileSync(exUmd, path.join(exDir, "excalidraw.production.min.js"));

  const exAssetsSrc = path.join(exDistDir, "excalidraw-assets");
  for (const entry of fs.readdirSync(exAssetsSrc, { withFileTypes: true })) {
    if (entry.isFile() && !entry.name.endsWith(".LICENSE.txt")) {
      fs.copyFileSync(path.join(exAssetsSrc, entry.name), path.join(exAssetsDest, entry.name));
    }
  }

  const localesSrc = path.join(exAssetsSrc, "locales");
  if (fs.existsSync(localesSrc)) {
    for (const file of fs.readdirSync(localesSrc)) {
      if (/^(?:zh-|en[-.])/.test(file)) {
        fs.copyFileSync(path.join(localesSrc, file), path.join(exLocalesDest, file));
      }
    }
  }
}

copyExcalidrawAssets();

const scriptsDir = path.join(buildDir, "content", "scripts");
fs.mkdirSync(scriptsDir, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(rootDir, "src", "index.ts")],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: ["firefox115"],
  outfile: path.join(scriptsDir, `${cfg.addonRef}.js`),
  define: {
    __ADDON_NAME__: JSON.stringify(cfg.addonName),
    __ADDON_ID__: JSON.stringify(cfg.addonID),
    __ADDON_REF__: JSON.stringify(cfg.addonRef),
    __ADDON_INSTANCE__: JSON.stringify(cfg.addonInstance),
    __PREFS_PREFIX__: JSON.stringify(cfg.prefsPrefix),
    __ADDON_VERSION__: JSON.stringify(pkg.version),
  },
  logLevel: "info",
});

for (const file of [xpiPath, latestXpiPath]) {
  if (fs.existsSync(file)) fs.unlinkSync(file);
}

execFileSync("zip", ["-rq", xpiPath, "."], { cwd: buildDir });
fs.copyFileSync(xpiPath, latestXpiPath);

const sizeKB = (fs.statSync(xpiPath).size / 1024).toFixed(1);
console.log(`Built ${xpiPath} (${sizeKB} KB)`);
console.log(`Copied latest package to ${latestXpiPath}`);
