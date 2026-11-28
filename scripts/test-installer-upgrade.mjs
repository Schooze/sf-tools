import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises';
import path from 'node:path';
import {
  root,
  testCache,
  windowsOutput,
  validationOutput,
  portableFilename,
  version,
} from './paths.mjs';

const previousVersion = process.env.SF_TOOLS_TEST_PREVIOUS_VERSION ?? '0.2.2';
assert.match(previousVersion, /^\d+\.\d+\.\d+$/);

// Exercise the generated production NSIS flow under a unique identity. Never
// install over, uninstall, or edit the registry keys of the user's SF-Tools.
function run(executable, args, options = {}) {
  const result = spawnSync(executable, args, { windowsHide: true, encoding: 'utf8', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw Error(
      `${path.basename(executable)} exited ${result.status}: ${result.stderr || result.stdout}`,
    );
  return result;
}
function registry(product) {
  const result = spawnSync(
    'reg.exe',
    [
      'query',
      `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${product}`,
      '/reg:64',
    ],
    { windowsHide: true, encoding: 'utf8' },
  );
  if (result.status !== 0) return null;
  return Object.fromEntries(
    [...result.stdout.matchAll(/^\s*(\w+)\s+REG_\w+\s+(.*)$/gm)].map((m) => [m[1], m[2].trim()]),
  );
}
const digest = async (file) =>
  createHash('sha256')
    .update(await readFile(file))
    .digest('hex');
function replaceDefine(source, name, value) {
  const pattern = new RegExp(`^!define ${name} ".*"$`, 'm');
  assert.ok(pattern.test(source), `Missing NSIS define ${name}`);
  return source.replace(pattern, () => `!define ${name} "${value}"`);
}
async function compileFixture(source, manifest, fixtureVersion, payload, output) {
  // NSIS File preserves the source basename. Stage each version under the
  // unique test executable name used by process checks and the uninstaller.
  const stagedPayload = path.join(manifest.fixture, fixtureVersion, manifest.binary + '.exe');
  await mkdir(path.dirname(stagedPayload), { recursive: true });
  await copyFile(payload, stagedPayload);
  for (const [name, value] of Object.entries({
    PRODUCTNAME: manifest.product,
    MANUFACTURER: 'sftools-installer-test',
    VERSION: fixtureVersion,
    VERSIONWITHBUILD: fixtureVersion + '.0',
    MAINBINARYNAME: manifest.binary,
    MAINBINARYSRCPATH: stagedPayload,
    BUNDLEID: manifest.bundleId,
    OUTFILE: output,
  }))
    source = replaceDefine(source, name, value);
  const script = output + '.nsi';
  await writeFile(script, source);
  run(path.join(root, 'src-tauri/target/.tauri/NSIS/makensis.exe'), [
    '/V2',
    `/X!addincludedir "${path.join(root, 'src-tauri/target/release/nsis/x64')}"`,
    script,
  ]);
}
async function prepare() {
  assert.equal(process.platform, 'win32');
  const id = randomUUID().slice(0, 8);
  const fixture = path.join(testCache, 'installer-upgrade-' + id);
  await mkdir(fixture, { recursive: true });
  const manifest = {
    fixture,
    product: 'SF-Tools Upgrade Test ' + id,
    binary: 'sf-tools-upgrade-test-' + id,
    bundleId: 'com.sftools.installer-test.' + id,
    install: path.join(fixture, 'installed'),
    oldInstaller: path.join(fixture, 'old-setup.exe'),
    newInstaller: path.join(fixture, 'new-setup.exe'),
    targetVersion: version,
    previousVersion,
  };
  assert.equal(registry(manifest.product), null);
  const source = await readFile(
    path.join(root, 'src-tauri/target/release/nsis/x64/installer.nsi'),
    'utf8',
  );
  assert.ok(source.includes(`!define VERSION "${version}"`), 'Build the current release first');
  for (const definition of [
    '!define PRODUCTNAME "SF-Tools"',
    '!define MANUFACTURER "sftools"',
    '!define BUNDLEID "com.sftools.desktop"',
    '!define INSTALLMODE "currentUser"',
  ])
    assert.ok(source.includes(definition), 'Existing installation identity changed: ' + definition);
  assert.ok(source.includes('Page custom PageReinstall PageLeaveReinstall'));
  assert.ok(source.includes('!define ALLOWDOWNGRADES "false"'));
  await compileFixture(
    source,
    manifest,
    previousVersion,
    path.join(windowsOutput, `SF-Tools-${previousVersion}-windows-x64.exe`),
    manifest.oldInstaller,
  );
  await compileFixture(
    source,
    manifest,
    version,
    path.join(windowsOutput, portableFilename),
    manifest.newInstaller,
  );
  run(manifest.oldInstaller, ['/S', '/NS', '/D=' + manifest.install]);
  assert.equal(registry(manifest.product)?.DisplayVersion, previousVersion);
  await writeFile(
    path.join(manifest.install, 'preserve-existing-data.txt'),
    'keep this existing data\n',
  );
  await writeFile(path.join(fixture, 'fixture.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(JSON.stringify({ prepared: true, ...manifest }, null, 2));
}
async function verify(fixture) {
  fixture = path.resolve(fixture);
  assert.match(path.relative(testCache, fixture), /^installer-upgrade-[a-f0-9]{8}$/);
  const manifest = JSON.parse(await readFile(path.join(fixture, 'fixture.json'), 'utf8'));
  assert.equal(manifest.fixture, fixture);
  assert.match(manifest.product, /^SF-Tools Upgrade Test [a-f0-9]{8}$/);
  assert.equal(manifest.install, path.join(fixture, 'installed'));
  assert.equal(manifest.targetVersion, version);
  assert.equal(manifest.previousVersion, previousVersion);
  const location = () => registry(manifest.product)?.InstallLocation?.replaceAll('"', '');
  assert.equal(location(), manifest.install);
  assert.equal(registry(manifest.product)?.DisplayVersion, previousVersion);
  run(manifest.newInstaller, ['/S', '/UPDATE', '/NS']);
  assert.equal(registry(manifest.product)?.DisplayVersion, version);
  assert.equal(location(), manifest.install);
  assert.equal(
    await digest(path.join(manifest.install, manifest.binary + '.exe')),
    await digest(path.join(windowsOutput, portableFilename)),
  );
  assert.equal(
    await readFile(path.join(manifest.install, 'preserve-existing-data.txt'), 'utf8'),
    'keep this existing data\n',
  );
  run(manifest.newInstaller, ['/S', '/UPDATE', '/NS']);
  assert.equal(registry(manifest.product)?.DisplayVersion, version);
  const downgrade = spawnSync(manifest.oldInstaller, ['/S', '/UPDATE', '/NS'], {
    windowsHide: true,
    encoding: 'utf8',
  });
  if (downgrade.error) throw downgrade.error;
  assert.notEqual(downgrade.status, 0, 'Silent downgrade must be rejected');
  assert.equal(registry(manifest.product)?.DisplayVersion, version);
  assert.equal(location(), manifest.install);
  // The exact installed path and unique registry identity were verified above.
  run(path.join(manifest.install, 'uninstall.exe'), ['/S', '_?=' + manifest.install]);
  assert.equal(registry(manifest.product), null);
  const report = {
    ok: true,
    application_version: version,
    fixture,
    product: manifest.product,
    cases: [
      'isolated ' + previousVersion + ' installation detected',
      previousVersion + ' to ' + version + ' update keeps location and existing data',
      'installed executable matches published portable payload',
      'same-version reinstall succeeds',
      'silent downgrade rejected',
      'isolated test installation uninstalled',
    ],
  };
  await writeFile(
    path.join(validationOutput, 'installer-upgrade-validation.json'),
    JSON.stringify(report, null, 2) + '\n',
  );
  console.log(JSON.stringify(report, null, 2));
}
if (process.argv[2] === '--prepare') await prepare();
else if (process.argv[2] === '--verify' && process.argv[3]) await verify(process.argv[3]);
else
  throw Error(
    'Use --prepare, inspect the update page without installing, then --verify <printed fixture path>',
  );
