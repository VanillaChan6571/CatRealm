const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const filename = path.join(__dirname, '../gameActivityService.cjs');
const implementation = fs.readFileSync(filename, 'utf8');
const approvedGame = { title: 'Buckshot Roulette', processNames: [' Buckshot Roulette '] };

function createService(fetch) {
  const module = { exports: {} };
  vm.runInNewContext(implementation, {
    module,
    process: { platform: 'win32', env: {} },
    fetch,
    AbortSignal,
    setInterval: () => 1,
    clearInterval: () => {},
    require(id) {
      if (id === './gameCatalog.cjs') return require('../gameCatalog.cjs');
      if (id === 'child_process') {
        return {
          execFile: (_command, _args, _options, callback) => {
            callback(null, { stdout: JSON.stringify({ Name: 'BUCKSHOT ROULETTE.EXE', ProcessId: 1 }) });
          },
        };
      }
      return require(id);
    },
  }, { filename });
  return new module.exports.GameActivityService();
}

function page(games) {
  return { ok: true, json: async () => ({ games, total: games.length }) };
}

test('refreshes approval changes and detects a game that is already running', async () => {
  let games = [];
  const service = createService(async () => page(games));
  assert.equal((await service.setEnabled(true)).status, 'idle');

  games = [approvedGame];
  service.invalidateCatalog();
  const approved = await service.refreshNow();
  assert.equal(approved.status, 'active');
  assert.equal(approved.activity.activityText, 'Buckshot Roulette');

  games = [];
  service.invalidateCatalog();
  assert.equal((await service.refreshNow()).status, 'idle');
});

test('an approval received during a fetch still triggers a fresh request', async () => {
  let finishFirst;
  const firstPage = new Promise((resolve) => { finishFirst = resolve; });
  let requests = 0;
  const service = createService(async () => {
    requests += 1;
    return requests === 1 ? firstPage : page([approvedGame]);
  });

  const starting = service.setEnabled(true);
  service.invalidateCatalog();
  const refreshing = service.refreshNow();
  finishFirst(page([]));
  const [, refreshed] = await Promise.all([starting, refreshing]);

  assert.equal(requests, 2);
  assert.equal(refreshed.activity.activityText, 'Buckshot Roulette');
});

test('retains the previous live catalog if an approval refresh fails', async () => {
  let offline = false;
  const service = createService(async () => {
    if (offline) throw new Error('offline');
    return page([approvedGame]);
  });
  assert.equal((await service.setEnabled(true)).status, 'active');

  offline = true;
  service.invalidateCatalog();
  const state = await service.refreshNow();
  assert.equal(state.activity.activityText, 'Buckshot Roulette');
});
