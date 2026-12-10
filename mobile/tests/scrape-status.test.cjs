const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const { loadTs, root } = require('./helpers/load-ts.cjs');

test('mobile scrape hook polls retry_pending and stops cleanly on partial and other terminal statuses', () => {
  const origLoad = Module._load;

  Module._load = function (request, parent, isMain) {
    if (request === '@tanstack/react-query') {
      return {
        useQuery: (opts) => opts,
        useMutation: (opts) => opts,
        useQueryClient: () => ({ invalidateQueries: () => {} }),
      };
    }
    if (request === '@/hooks/use-auth') {
      return { useAuth: () => ({ status: 'authenticated' }) };
    }
    if (request === '@/services/scrape') {
      return {
        deleteScrapeRun: async () => {},
        getScrapeHistory: async () => [],
        getScrapeRun: async () => ({}),
        triggerScrape: async () => ({}),
      };
    }
    return origLoad.call(this, request, parent, isMain);
  };

  try {
    const hook = loadTs(path.join(root, 'hooks/use-scrape.ts'));
    assert.equal(hook.isActiveScrapeStatus('queued'), true);
    assert.equal(hook.isActiveScrapeStatus('running'), true);
    assert.equal(hook.isActiveScrapeStatus('retry_pending'), true);
    assert.equal(hook.isActiveScrapeStatus('succeeded'), false);
    assert.equal(hook.isActiveScrapeStatus('partial'), false);
    assert.equal(hook.isActiveScrapeStatus('failed'), false);
    assert.equal(hook.isActiveScrapeStatus('blocked'), false);

    assert.equal(hook.getScrapePollInterval({ status: 'queued' }), 2000);
    assert.equal(hook.getScrapePollInterval({ status: 'running' }), 2000);
    assert.equal(hook.getScrapePollInterval({ status: 'retry_pending' }), 2000);
    assert.equal(hook.getScrapePollInterval({ status: 'succeeded' }), false);
    assert.equal(hook.getScrapePollInterval({ status: 'partial' }), false);
    assert.equal(hook.getScrapePollInterval({ status: 'failed' }), false);
    assert.equal(hook.getScrapePollInterval({ status: 'blocked' }), false);
  } finally {
    Module._load = origLoad;
  }
});

test('mobile ScrapeRunStatus and Sources screen support all 7 discovery run statuses', () => {
  const typesSrc = fs.readFileSync(path.join(root, 'types/scrape.ts'), 'utf8');
  const screenSrc = fs.readFileSync(path.join(root, 'app/sources/index.tsx'), 'utf8');
  for (const s of ['queued', 'running', 'retry_pending', 'succeeded', 'partial', 'failed', 'blocked']) {
    assert.match(typesSrc, new RegExp(`'${s}'`), `types/scrape.ts missing ${s}`);
    assert.match(screenSrc, new RegExp(`${s}:\\s*'`), `app/sources/index.tsx missing label for ${s}`);
  }
  assert.match(screenSrc, /isActiveScrapeStatus\(run\.status\)/);
});
