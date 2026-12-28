const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.join(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const EXTENSION_VERSION_RE = /^(0|[1-9]\d*)(\.(0|[1-9]\d*)){1,3}$/;
const IGNORED_OS_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

const args = process.argv.slice(2);
const unknownFlags = args.filter((a) => a.startsWith('-') && a !== '--clean');
if (unknownFlags.length > 0) {
  console.error(`Error: Unknown flag(s): ${unknownFlags.join(', ')}. Supported flags: --clean`);
  process.exit(1);
}

const cleanUnpacked = args.includes('--clean');
let targetVersion = args.find((a) => !a.startsWith('-'));

// Fallback to package.json version when no version argument is passed
if (!targetVersion) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
    if (typeof pkg.version !== 'string' || !pkg.version.trim()) {
      throw new Error('package.json is missing a valid "version" field.');
    }
    targetVersion = pkg.version;
  } catch (err) {
    console.error('Error: Could not read package.json version.', err);
    process.exit(1);
  }
}

// Clean and strictly validate version string (Chrome/Edge/AMO MV3 compatible)
targetVersion = targetVersion.trim().replace(/^v/, '');
if (
  !EXTENSION_VERSION_RE.test(targetVersion) ||
  targetVersion.split('.').some((part) => Number(part) > 65535)
) {
  console.error(
    `Error: Invalid extension version "${targetVersion}". Must be 2–4 dot-separated integers (no leading zeros, each <= 65535).`,
  );
  process.exit(1);
}

function setupDir(dirPath) {
  if (fs.existsSync(dirPath)) {
    fs.rmSync(dirPath, { recursive: true, force: true });
  }
  fs.mkdirSync(dirPath, { recursive: true });
}

function copyFileOrFolder(src, dest) {
  const baseName = path.basename(src);
  if (IGNORED_OS_FILES.has(baseName)) return;

  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    fs.readdirSync(src).forEach((child) => {
      copyFileOrFolder(path.join(src, child), path.join(dest, child));
    });
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

async function zipDirectory(sourceDir, outPath) {
  const { ZipArchive } = await import('archiver');

  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    };

    const output = fs.createWriteStream(outPath);
    const archive = new ZipArchive({ zlib: { level: 9 } });

    output.on('error', fail);
    output.on('close', () => {
      if (!settled) {
        settled = true;
        console.log(`Created archive: ${outPath} (${archive.pointer()} total bytes)`);
        resolve();
      }
    });

    archive.on('warning', (err) => {
      if (err.code === 'ENOENT') {
        console.warn(err);
      } else {
        fail(err);
      }
    });

    archive.on('error', fail);

    archive.pipe(output);
    archive.directory(sourceDir, false);
    Promise.resolve(archive.finalize()).catch(fail);
  });
}

async function build() {
  console.log(`Building version: ${targetVersion}`);
  setupDir(DIST_DIR);

  const platforms = ['chrome', 'firefox'];

  const commonFiles = [
    'background.js',
    'currency-utils.js',
    'content.js',
    'content.css',
    'theme-init.js',
    'popup.html',
    'popup.js',
    'popup.css',
  ];

  const icons = [
    'Flux transparent-16x.png',
    'Flux transparent-32x.png',
    'Flux transparent-48x.png',
    'Flux transparent-128x.png',
  ];

  for (const platform of platforms) {
    console.log(`\nPackaging for ${platform.toUpperCase()}...`);
    const platformDist = path.join(DIST_DIR, platform);
    setupDir(platformDist);

    // 1. Copy required common source files
    for (const file of commonFiles) {
      const srcPath = path.join(ROOT_DIR, file);
      if (!fs.existsSync(srcPath)) {
        throw new Error(`Required source file missing: ${file}`);
      }
      fs.copyFileSync(srcPath, path.join(platformDist, file));
      console.log(`  Copied: ${file}`);
    }

    // 2. Copy required assets (icons and fonts only; exclude README screenshots)
    const assetDist = path.join(platformDist, 'assets');
    fs.mkdirSync(assetDist, { recursive: true });

    for (const icon of icons) {
      const srcPath = path.join(ROOT_DIR, 'assets', icon);
      if (!fs.existsSync(srcPath)) {
        throw new Error(`Required icon asset missing: assets/${icon}`);
      }
      fs.copyFileSync(srcPath, path.join(assetDist, icon));
      console.log(`  Copied asset: ${icon}`);
    }

    const fontSrc = path.join(ROOT_DIR, 'assets', 'fonts');
    if (!fs.existsSync(fontSrc)) {
      throw new Error('Required asset folder missing: assets/fonts');
    }
    copyFileOrFolder(fontSrc, path.join(assetDist, 'fonts'));
    console.log('  Copied asset folder: fonts');

    // 3. Process and write manifest.json
    const manifestSrc = path.join(ROOT_DIR, `manifest.${platform}.json`);
    if (!fs.existsSync(manifestSrc)) {
      throw new Error(`Manifest file for ${platform} not found: ${manifestSrc}`);
    }
    const manifestJson = JSON.parse(fs.readFileSync(manifestSrc, 'utf8'));
    manifestJson.version = targetVersion;

    const manifestDest = path.join(platformDist, 'manifest.json');
    fs.writeFileSync(manifestDest, JSON.stringify(manifestJson, null, 2) + '\n', 'utf8');
    console.log(`  Generated manifest.json (version set to ${targetVersion})`);

    // 4. Zip the output
    const zipPath = path.join(DIST_DIR, `flux-${platform}-v${targetVersion}.zip`);
    await zipDirectory(platformDist, zipPath);

    // 5. Optionally clean up unpacked folder when --clean is passed
    if (cleanUnpacked) {
      fs.rmSync(platformDist, { recursive: true, force: true });
      console.log(`  Cleaned temporary folder: dist/${platform}`);
    } else {
      console.log(`  Kept unpacked folder: dist/${platform}`);
    }
  }

  console.log('\nBuild completed successfully!');
}

build().catch((err) => {
  console.error('\nBuild failed:', err);
  process.exit(1);
});
