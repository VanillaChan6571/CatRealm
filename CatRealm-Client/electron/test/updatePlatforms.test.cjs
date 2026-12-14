const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'main.cjs'), 'utf8');

function sourceBetween(start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `Missing updater source: ${start}`);
  return source.slice(from, to);
}

function updaterSupported(platform, isDev) {
  const context = vm.createContext({
    process: { platform },
    isDev,
    app: { setAppUserModelId() {} },
  });
  vm.runInContext(sourceBetween("const isWindows = process.platform", '\nconst gotSingleInstanceLock'), context);
  return vm.runInContext('canAutoUpdate', context);
}

test('packaged Windows and macOS clients can update; development and Linux clients cannot', () => {
  assert.equal(updaterSupported('win32', false), true);
  assert.equal(updaterSupported('darwin', false), true);
  assert.equal(updaterSupported('linux', false), false);
  assert.equal(updaterSupported('darwin', true), false);
  assert.equal(updaterSupported('win32', true), false);
});

function pendingPath(platform, home, env, pathModule) {
  const context = vm.createContext({
    isMac: platform === 'darwin',
    os: { homedir: () => home },
    path: pathModule,
    process: { env },
    UPDATER_CACHE_DIR_NAME: 'catrealm-client-updater',
  });
  vm.runInContext(sourceBetween('function getPendingUpdateDirectory()', '\nasync function clearPendingUpdateDownload()'), context);
  return context.getPendingUpdateDirectory();
}

test('Clear & Retry targets each platform updater cache', () => {
  assert.equal(
    pendingPath('darwin', '/Users/cat', {}, path.posix),
    '/Users/cat/Library/Caches/catrealm-client-updater/pending',
  );
  assert.equal(
    pendingPath('win32', 'C:\\Users\\cat', { LOCALAPPDATA: 'D:\\LocalData' }, path.win32),
    'D:\\LocalData\\catrealm-client-updater\\pending',
  );
  assert.equal(
    pendingPath('win32', 'C:\\Users\\cat', {}, path.win32),
    'C:\\Users\\cat\\AppData\\Local\\catrealm-client-updater\\pending',
  );
});
