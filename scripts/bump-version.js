const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.join(__dirname, '..');
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function isValidVersion(ver) {
  return (
    typeof ver === 'string' &&
    SEMVER_RE.test(ver) &&
    ver.split('.').every((seg) => Number(seg) <= 65535)
  );
}

const arg = process.argv[2];
if (!arg) {
  console.error('Error: Please specify a version (e.g., 2.3.2) or a release type (patch, minor, major).');
  process.exit(1);
}

const files = [
  { path: 'package.json', key: 'version' },
  { path: 'package-lock.json', key: 'version', updateRootPackage: true },
  { path: 'manifest.chrome.json', key: 'version' },
  { path: 'manifest.firefox.json', key: 'version' },
];

// Read current version from package.json
let currentVersion;
try {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  currentVersion = pkg.version;
} catch (e) {
  console.error('Error: Could not read package.json version.', e);
  process.exit(1);
}

if (!isValidVersion(currentVersion)) {
  console.error(`Error: Current version "${currentVersion}" is not valid X.Y.Z SemVer.`);
  process.exit(1);
}

console.log(`Current codebase version: ${currentVersion}`);

let nextVersion = arg.trim().replace(/^v/, '');

if (['patch', 'minor', 'major'].includes(arg.trim().toLowerCase())) {
  const parts = currentVersion.split('.').map(Number);
  const type = arg.trim().toLowerCase();
  if (type === 'major') {
    parts[0] += 1;
    parts[1] = 0;
    parts[2] = 0;
  } else if (type === 'minor') {
    parts[1] += 1;
    parts[2] = 0;
  } else if (type === 'patch') {
    parts[2] += 1;
  }
  nextVersion = parts.join('.');
}

if (!isValidVersion(nextVersion)) {
  console.error(
    `Error: Invalid target version "${nextVersion}". Must be strict X.Y.Z SemVer (no leading zeros, each part <= 65535).`,
  );
  process.exit(1);
}

// Phase 1: Read and parse ALL files before mutating anything (atomic all-or-nothing update)
const prepared = [];
for (const fileSpec of files) {
  const filePath = path.join(ROOT_DIR, fileSpec.path);
  if (!fs.existsSync(filePath)) {
    console.error(`Error: Required file ${fileSpec.path} not found. Aborting without changes.`);
    process.exit(1);
  }
  try {
    const json = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    json[fileSpec.key] = nextVersion;
    if (fileSpec.updateRootPackage && json.packages && json.packages['']) {
      json.packages[''].version = nextVersion;
    }
    prepared.push({ fileSpec, filePath, content: JSON.stringify(json, null, 2) + '\n' });
  } catch (e) {
    console.error(`Error parsing ${fileSpec.path}. Aborting without changes:`, e);
    process.exit(1);
  }
}

console.log(`Updating codebase to version: ${nextVersion}`);

// Phase 2: Write all prepared outputs
for (const item of prepared) {
  fs.writeFileSync(item.filePath, item.content, 'utf8');
  console.log(`  Updated ${item.fileSpec.path}`);
}

console.log('\nVersion bump completed successfully!');
