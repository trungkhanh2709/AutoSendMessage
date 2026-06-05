const fs = require('fs');
const path = require('path');

const targetPath = path.join(
  __dirname,
  '..',
  'node_modules',
  'app-builder-lib',
  'out',
  'targets',
  'nsis',
  'NsisTarget.js'
);

const blockedRunSnippet = `        else {
            await (0, wine_1.execWine)(installerPath, null, [], { env: { __COMPAT_LAYER: "RunAsInvoker" } });
        }`;

const directReadSnippet = `        else {
            await nsisUtil_1.UninstallerReader.exec(installerPath, uninstallerPath);
        }`;

if (!fs.existsSync(targetPath)) {
  throw new Error(`Cannot patch electron-builder NSIS target. Missing file: ${targetPath}`);
}

const source = fs.readFileSync(targetPath, 'utf8');

if (source.includes(directReadSnippet)) {
  console.log('[patch-electron-builder-nsis] Already patched.');
  process.exit(0);
}

if (!source.includes(blockedRunSnippet)) {
  throw new Error('[patch-electron-builder-nsis] Expected NSIS execWine snippet was not found.');
}

fs.writeFileSync(targetPath, source.replace(blockedRunSnippet, directReadSnippet), 'utf8');
console.log('[patch-electron-builder-nsis] Patched NSIS uninstaller extraction.');
