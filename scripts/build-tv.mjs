// npm run build:tv: builds the Google TV app, signed, as dist/IPTViewer-TV-<version>.apk.
// Needs a JDK (17 or newer) and the Android SDK; see tv/README.md.
//
// Every version has to be signed with the same key: a TV only installs an update that has the key of the app it
// already has. The key is not part of the project. It is in the folder .iptviewer-signing in your user folder
// (or the one IPTVIEWER_SIGNING names). `npm run build:tv -- --new-key` makes one, once and for all.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const windows = process.platform === 'win32';

function stop(msg) {
  console.error(`\nNot built: ${msg}\n`);
  process.exit(1);
}
const firstWith = (file, folders) => folders.filter(Boolean).find((f) => fs.existsSync(path.join(f, file)));

// 1. The tools.
const sdk = firstWith('platform-tools', [
  process.env.ANDROID_HOME,
  windows && path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk'),
  path.join(os.homedir(), 'Library', 'Android', 'sdk'),
  path.join(os.homedir(), 'Android', 'Sdk'),
]) || stop('the Android SDK is missing. See "Building" in tv/README.md.');
const around = path.dirname(sdk);
const jdk = [
  process.env.JAVA_HOME,
  ...fs.readdirSync(around).filter((f) => /^jdk/i.test(f)).map((f) => path.join(around, f)),
  windows ? 'C:\\Program Files\\Android\\Android Studio\\jbr' : '/opt/android-studio/jbr',
  '/Applications/Android Studio.app/Contents/jbr/Contents/Home',
].filter(Boolean).find((f) => {
  const release = path.join(f, 'release');
  return fs.existsSync(release) && Number(/^JAVA_VERSION="(\d+)/m.exec(fs.readFileSync(release, 'utf8'))?.[1]) >= 17;
}) || stop('no JDK 17 or newer found. Set JAVA_HOME to one. See "Building" in tv/README.md.');
const env = {
  ...process.env,
  JAVA_HOME: jdk,
  ANDROID_HOME: sdk,
  // What the build downloads and keeps goes next to the SDK, so that it is all in one place.
  GRADLE_USER_HOME: process.env.GRADLE_USER_HOME || path.join(around, 'gradle-home'),
  ANDROID_USER_HOME: process.env.ANDROID_USER_HOME || path.join(around, 'user'),
};

// 2. The key.
const keys = process.env.IPTVIEWER_SIGNING || path.join(os.homedir(), '.iptviewer-signing');
const signing = path.join(keys, 'signing.properties');
if (process.argv.includes('--new-key')) {
  if (fs.existsSync(signing)) stop(`there is a key already, in ${keys}. TVs with the app need it for updates, so it stays.`);
  fs.mkdirSync(keys, { recursive: true, mode: 0o700 });
  const store = path.join(keys, 'iptviewer-tv.p12');
  const password = crypto.randomBytes(24).toString('base64url');
  const r = spawnSync(path.join(jdk, 'bin', 'keytool'), [
    '-genkeypair', '-keystore', store, '-storetype', 'PKCS12', '-alias', 'iptviewer', '-dname', 'CN=IPTViewer',
    '-keyalg', 'RSA', '-keysize', '4096', '-validity', '36500', '-storepass:env', 'KEY_PASSWORD',
  ], { env: { ...env, KEY_PASSWORD: password }, encoding: 'utf8' });
  if (r.status !== 0) stop(`the key could not be made. ${r.stderr || r.error || ''}`);
  const lines = { storeFile: path.basename(store), storePassword: password, keyAlias: 'iptviewer', keyPassword: password };
  fs.writeFileSync(signing, `${Object.entries(lines).map(([k, v]) => `${k}=${v}`).join('\n')}\n`, { mode: 0o600 });
  console.log(`New key: ${keys}\nMake a backup of this folder and keep it to yourself. Without it, TVs that have the app can't update to newer versions.\n`);
}
if (!fs.existsSync(signing)) stop(`there is no key in ${keys}.\nCopy it there from your backup, or make the first one: npm run build:tv -- --new-key`);

// 3. Build.
console.log(`Building IPTViewer ${version} for Google TV…`);
const gradle = path.join(root, 'tv', windows ? 'gradlew.bat' : 'gradlew');
const out = path.join(env.LOCALAPPDATA || os.tmpdir(), 'IPTViewer-tv-build');
const r = spawnSync(windows ? `"${gradle}"` : gradle, [
  '-p', 'tv', '--project-cache-dir', path.join(out, '.gradle'), `-PbuildRoot=${out}`, `-Psigning=${signing}`,
  // (Gradle and Kotlin would stay in memory for hours to make a next build faster: some 3 GB.)
  ':app:assembleRelease', '--console=plain', '--quiet', '--no-daemon', '-Pkotlin.compiler.execution.strategy=in-process',
].map((a) => (windows ? `"${a}"` : a)), { cwd: root, env, stdio: 'inherit', shell: windows });
if (r.status !== 0) stop('see the messages above.');

const apk = path.join(root, 'dist', `IPTViewer-TV-${version}.apk`);
fs.mkdirSync(path.dirname(apk), { recursive: true });
fs.copyFileSync(path.join(out, 'app', 'outputs', 'apk', 'release', 'app-release.apk'), apk);
console.log(`Done: ${path.relative(root, apk)}  ${(fs.statSync(apk).size / 1048576).toFixed(1)} MB`);
