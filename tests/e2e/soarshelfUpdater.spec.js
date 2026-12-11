'use strict';
// End-to-end flows for the Soarshelf Updates widget, in the harness (headless
// Chromium, real DOM). The soarshelf catalogue and the FortiSOAR box API are
// mocked at the browser (page.route), so each case checks what the widget shows
// and what it sends to the box, not a shape. Run with:
//
//   make test-e2e-spec WIDGET=soarshelfUpdater

const crypto = require('crypto');
const zlib = require('zlib');
const { test, expect } = require('@playwright/test');

const HARNESS = `http://localhost:${Number(process.env.E2E_BASE_PORT) || 14401}`;
const CATALOG = 'https://catalog.test';
const CORS = { 'access-control-allow-origin': '*' };

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// A stored (uncompressed) zip with the given entries: [{ name, data }].
function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const data = Buffer.from(e.data, 'utf8');
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4);
    lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6);
    ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    locals.push(lh, name, data);
    centrals.push(ch, name);
    offset += 30 + name.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const PACK_INFO = { name: 'miniDemoPack', version: '1.0.0', label: 'Mini demo pack', type: 'solutionpack', fsrMinCompatibility: '8.0.1' };
const PACK_ZIP = zip([
  { name: 'export_x/info.json', data: JSON.stringify(PACK_INFO) },
  { name: 'export_x/playbooks/Mini Demo/Say Hello.json', data: '{}' },
]);
const PLAYBOOK_ENVELOPE = Buffer.from(JSON.stringify({
  type: 'workflow_collections', macros: [], exported_tags: [],
  data: [{ '@type': 'WorkflowCollection', name: 'Compiler Examples', uuid: 'c-ex-1', id: 3, createDate: 'x',
    workflows: [
      { name: 'Confirm Before Block', uuid: 'w-1', isPrivate: false, steps: [{ name: 'start', arguments: {} }] },
      { name: 'Second Playbook', uuid: 'w-2', isPrivate: false, steps: [] },
    ] }],
}));
const CONNECTOR_V2 = Buffer.from('connector-2.0.0-package');

const DETAIL = {
  playbook: () => ({
    slug: 'approve-before-block', type: 'playbook', title: 'Approve before block',
    download: { path: '/dl/approve.json', filename: 'approve-before-block-1.0.0.json', sha256: sha(PLAYBOOK_ENVELOPE), bytes: PLAYBOOK_ENVELOPE.length },
    collections: [{ name: 'Compiler Examples', playbooks: [{ name: 'Confirm Before Block' }, { name: 'Second Playbook' }] }],
    dependencies: { connectors: [], solutionPacks: [], modules: [] },
  }),
  pack: (overrides) => Object.assign({
    slug: 'mini-demo-pack', type: 'solution-pack', title: 'Mini demo pack',
    download: { path: '/dl/mini.zip', filename: 'mini-demo-pack-1.0.0.zip', sha256: sha(PACK_ZIP), bytes: PACK_ZIP.length },
    collections: [{ name: 'Mini Demo', playbooks: [{ name: 'Say Hello' }] }],
    dependencies: { connectors: [], solutionPacks: [], modules: [] },
  }, overrides || {}),
  connector: () => ({
    slug: 'fortinet-fortiguard-socaas', type: 'connector', title: 'SOCaaS',
    connectors: ['fortinet-socaas'],
    download: { path: '/dl/socaas.tgz', filename: 'fortinet-socaas-2.0.0.tgz', sha256: sha(CONNECTOR_V2), bytes: CONNECTOR_V2.length },
    dependencies: { connectors: [], solutionPacks: [], modules: [] },
  }),
  widget: () => ({
    slug: 'jinja-editor', type: 'widget', title: 'Jinja editor',
    widget: { name: 'jinjaEditor' },
    download: { path: '/dl/jinja.tgz', filename: 'jinjaEditor-1.2.4.tgz', sha256: sha(Buffer.from('jinja-tgz')), bytes: 9 },
  }),
};

function catalogIndex(items) {
  return { items: items.map((i) => ({ slug: i.slug, type: i.type, title: i.title, version: i.version || '1.0.0' })) };
}

// The box state a case starts from. Every write a case makes lands here, so the
// read-backs the widget does see what the box really holds.
function startState(over) {
  return Object.assign({
    settings: { allowCustomWidget: true, allowCustomConnector: true },
    widgets: [],
    connectors: [{ id: 7, name: 'fortinet-socaas', version: '1.0.0' }],
    connectorConfigs: { 7: [{ config_id: 'cfg-1', name: 'Lab tenant' }] },
    collections: [],
    packs: [],
    writes: [],
    jobDraftPolls: 0,
    jobOptions: null,
    importStatus: 'Import Complete',
    failUpload: null,
  }, over || {});
}

// Mock the catalogue and the box API. Every request the widget makes is answered
// here; anything else is refused so an unexpected call fails the case.
async function mountBox(page, state, catalog) {
  await page.route(/^https:\/\/catalog\.test\//, (route) => {
    const url = route.request().url();
    if (url.endsWith('/data/index.json')) return route.fulfill({ headers: CORS, json: catalogIndex(catalog.items) });
    const item = url.match(/\/data\/items\/(.+)\.json$/);
    if (item) {
      const d = catalog.details[decodeURIComponent(item[1])];
      return d ? route.fulfill({ headers: CORS, json: d }) : route.fulfill({ status: 404, headers: CORS, body: 'no' });
    }
    if (url.endsWith('/dl/approve.json')) return route.fulfill({ headers: CORS, body: PLAYBOOK_ENVELOPE });
    if (url.endsWith('/dl/mini.zip')) return route.fulfill({ headers: CORS, body: state.packBytes || PACK_ZIP });
    if (url.endsWith('/dl/socaas.tgz')) return route.fulfill({ headers: CORS, body: CONNECTOR_V2 });
    if (url.endsWith('/dl/jinja.tgz')) return route.fulfill({ headers: CORS, body: Buffer.from('jinja-tgz') });
    return route.fulfill({ status: 404, headers: CORS, body: 'no' });
  });

  await page.route(/\/api\/3\/system_settings/, (route) => route.fulfill({ json: {
    'hydra:member': [
      { name: 'Some other record', uuid: '99999999-0000-0000-0000-000000000000', privateValues: {} },
      { name: 'Advanced Development Settings', uuid: 'dev-1', privateValues: { values: [Object.assign({ allow_ai_agent: true }, state.settings)] } },
    ],
  } }));
  await page.route(/\/api\/3\/widgets(\?|\/|$)/, (route) => {
    const req = route.request();
    if (req.method() === 'GET' && req.url().includes('/development/')) {
      return route.fulfill({ json: { 'hydra:member': [{ name: 'jinjaEditor', version: '1.2.4', tree: [], uuid: 'wid-1' }] } });
    }
    if (req.method() === 'PUT') { state.writes.push({ what: 'widget-publish', url: req.url() }); state.widgets = [{ name: 'jinjaEditor', version: '1.2.4', draft: false }]; return route.fulfill({ json: {} }); }
    return route.fulfill({ json: { 'hydra:member': state.widgets } });
  });
  await page.route(/\/api\/integration\/connectors\//, (route) => route.fulfill({ json: { data: state.connectors.map((c) => ({ id: c.id, name: c.name, version: c.version })), nextPage: null } }));
  await page.route(/\/api\/integration\/configuration\//, (route) => {
    const id = new URL(route.request().url()).searchParams.get('connector');
    return route.fulfill({ json: { data: (state.connectorConfigs[id] || []).map((c) => ({ config_id: c.config_id, name: c.name })) } });
  });
  await page.route(/\/api\/query\/solutionpacks/, (route) => route.fulfill({ json: { 'hydra:member': state.packs } }));
  await page.route(/\/api\/3\/workflow_collections(\?|\/|$)/, (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === 'POST') {
      const body = req.postDataJSON();
      state.writes.push({ what: 'collection-post', body });
      state.collections.push({ uuid: body.uuid, name: body.name });
      state.workflowsByUuid = Object.assign(state.workflowsByUuid || {}, { [body.uuid]: body.workflows || [] });
      return route.fulfill({ json: { uuid: body.uuid, name: body.name } });
    }
    if (req.method() === 'DELETE') {
      const uuid = url.pathname.split('/').pop();
      state.writes.push({ what: 'collection-delete', uuid, query: url.search });
      state.collections = state.collections.filter((c) => c.uuid !== uuid);
      return route.fulfill({ json: {} });
    }
    const one = url.pathname.match(/workflow_collections\/([^/?]+)$/);
    if (one) {
      const uuid = one[1];
      return route.fulfill({ json: { uuid, name: (state.collections.find((c) => c.uuid === uuid) || {}).name, workflows: (state.workflowsByUuid || {})[uuid] || [] } });
    }
    return route.fulfill({ json: { 'hydra:member': state.collections } });
  });
  await page.route(/\/api\/3\/workflows\//, (route) => { state.writes.push({ what: 'workflow-public', url: route.request().url(), body: route.request().postDataJSON() }); return route.fulfill({ json: {} }); });
  await page.route(/\/api\/3\/solutionpacks\/install/, (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const type = url.searchParams.get('$type');
    state.writes.push({ what: 'upload', type, replace: url.searchParams.get('$replace') });
    if (state.failUpload) return route.fulfill({ status: 403, json: { message: 'forbidden' } });
    if (type === 'widget') return route.fulfill({ json: { uuid: 'wid-1' } });
    if (type === 'connector') {
      state.connectors = [{ id: 8, name: 'fortinet-socaas', version: '2.0.0' }];
      state.connectorConfigs[8] = state.connectorConfigs[7];
      return route.fulfill({ json: {} });
    }
    if (type === 'connector') state.connectorConfigs[8] = state.connectorConfigs[7];
    state.packs = [{ uuid: 'p-1', name: PACK_INFO.name, version: PACK_INFO.version, draft: false }];
    return route.fulfill({ json: { name: PACK_INFO.name, version: PACK_INFO.version, importJob: { uuid: 'job-1' } } });
  });
  await page.route(/\/api\/3\/import_jobs\/job-1/, (route) => {
    const req = route.request();
    if (req.method() === 'DELETE') { state.writes.push({ what: 'discard-job' }); return route.fulfill({ json: {} }); }
    if (state.importStatus === 'Draft' && state.jobDraftPolls < 1000) { state.jobDraftPolls += 1; }
    return route.fulfill({ json: { status: state.importStatus === 'Draft' ? 'Draft' : state.importStatus, options: state.jobOptions || {} } });
  });
  await page.route(/\/api\/import\/job-1/, (route) => {
    state.writes.push({ what: route.request().method() === 'PUT' ? 'trigger' : 'generate-options' });
    return route.fulfill({ json: { status: { result: 'ok', progress: 0 } } });
  });
}

async function resolveId(request) {
  const data = await (await request.get(`${HARNESS}/_fsr/widgets`)).json();
  const w = (data.widgets || []).find((x) => x.name === 'soarshelfUpdater');
  if (!w) throw new Error('soarshelfUpdater not discovered by the harness');
  return w.id;
}

async function mountWidget(page, id, config) {
  await page.addInitScript(([widgetId, cfg]) => {
    localStorage.setItem('harness.widget', widgetId);
    localStorage.setItem('harness.ctx', 'dashboard');
    localStorage.setItem('harness:config:' + widgetId, JSON.stringify(cfg));
  }, [id, config]);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  // The harness records the mount phase; a controller error during mount fails the case here.
  await page.waitForFunction(() => {
    const s = window.__HARNESS_RENDER_STATE;
    return !!s && (s.phase === 'rendered' || s.phase === 'error');
  }, undefined, { timeout: 15000 });
  const err = await page.evaluate(() => (window.__HARNESS_RENDER_STATE || {}).lastError || null);
  if (err) throw new Error('Widget render ERRORED during mount: ' + (err.message || JSON.stringify(err)));
}

const ALL = { catalogBaseUrl: CATALOG, types: ['widget', 'connector', 'solution-pack', 'playbook'], showNotInstalled: true };
const ITEMS = [
  { slug: 'approve-before-block', type: 'playbook', title: 'Approve before block' },
  { slug: 'mini-demo-pack', type: 'solution-pack', title: 'Mini demo pack', version: '1.0.0' },
  { slug: 'fortinet-fortiguard-socaas', type: 'connector', title: 'SOCaaS', version: '2.0.0' },
  { slug: 'jinja-editor', type: 'widget', title: 'Jinja editor', version: '1.2.4' },
];
function catalogFor(extra) {
  const details = {
    'approve-before-block': DETAIL.playbook(),
    'mini-demo-pack': DETAIL.pack(),
    'fortinet-fortiguard-socaas': Object.assign(DETAIL.connector(), { version: '2.0.0' }),
    'jinja-editor': DETAIL.widget(),
  };
  return { items: ITEMS, details: Object.assign(details, extra || {}) };
}

function rowFor(page, title) {
  return page.getByTestId('su-row').filter({ hasText: title });
}

// Opens a row in the detail drawer and returns the drawer: the actions, progress and refusals live there.
async function openRow(page, title) {
  if (await page.getByTestId('su-drawer').count()) await page.getByTestId('su-drawer-close').click();
  await rowFor(page, title).click();
  return page.getByTestId('su-drawer');
}

test.describe('soarshelfUpdater', () => {
  let id;
  test.beforeAll(async ({ request }) => { id = await resolveId(request); });

  test('lists the four types with the status of each on the box', async ({ page }) => {
    const state = startState();
    await mountBox(page, state, catalogFor());
    await mountWidget(page, id, ALL);

    await expect(page.getByTestId('su-row')).toHaveCount(4);
    await expect(rowFor(page, 'Approve before block').getByTestId('su-status')).toHaveText('Not installed');
    await expect(rowFor(page, 'Mini demo pack').getByTestId('su-status')).toHaveText('Not installed');
    await expect(rowFor(page, 'SOCaaS').getByTestId('su-status')).toHaveText('Update available');
    await expect(rowFor(page, 'Jinja editor').getByTestId('su-status')).toHaveText('Not installed');
    await expect(page.getByTestId('su-kpi-updates')).toContainText('1');
  });

  test('search narrows the rows by name, summary or tag, and clears back to all', async ({ page }) => {
    const state = startState();
    await mountBox(page, state, catalogFor());
    await mountWidget(page, id, ALL);

    await page.getByTestId('su-search').fill('jinja');
    await expect(page.getByTestId('su-row')).toHaveCount(1);
    await expect(rowFor(page, 'Jinja editor')).toHaveCount(1);
    await page.getByTestId('su-search').fill('no such item here');
    await expect(page.getByTestId('su-empty-filtered')).toBeVisible();
    await page.getByTestId('su-empty-clear').click();
    await expect(page.getByTestId('su-row')).toHaveCount(4);
    await expect(page.getByTestId('su-search')).toHaveValue('');
  });

  test('type and status chips filter the table; the card view shows the same rows', async ({ page }) => {
    const state = startState();
    await mountBox(page, state, catalogFor());
    await mountWidget(page, id, ALL);

    await page.getByTestId('su-chip-widget').click();
    await expect(page.getByTestId('su-row')).toHaveCount(3);
    await page.getByTestId('su-status-update').click();
    await expect(page.getByTestId('su-row')).toHaveCount(1);
    await expect(rowFor(page, 'SOCaaS')).toHaveCount(1);
    await page.getByTestId('su-clear-filters').click();
    await expect(page.getByTestId('su-row')).toHaveCount(4);

    await page.getByTestId('su-view-cards').click();
    await expect(page.getByTestId('su-card')).toHaveCount(4);
    const socaas = page.getByTestId('su-card').filter({ hasText: 'SOCaaS' });
    await expect(socaas.getByTestId('su-status')).toHaveText('Update available');
    await expect(socaas).toContainText('Latest 2.0.0');
    await page.getByTestId('su-view-table').click();
    await expect(page.getByTestId('su-table')).toBeVisible();
  });

  test('a column header sorts by name, and a second click reverses the order', async ({ page }) => {
    const state = startState();
    await mountBox(page, state, catalogFor());
    await mountWidget(page, id, ALL);

    await expect(page.getByTestId('su-row').first()).toContainText('Approve before block');
    await page.getByTestId('su-sort-title').click();
    await expect(page.getByTestId('su-row').first()).toContainText('SOCaaS');
    await page.getByTestId('su-sort-title').click();
    await expect(page.getByTestId('su-row').first()).toContainText('Approve before block');
  });

  test('the detail drawer shows release notes and pictures, and a picture opens larger', async ({ page }) => {
    const state = startState();
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
    await page.route(`${CATALOG}/shots/**`, (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PNG, headers: CORS }));
    await mountBox(page, state, catalogFor({
      'jinja-editor': Object.assign(DETAIL.widget(), {
        screenshots: [{ file: 'shots/1.png', width: 1, height: 1, name: 'images/01-overview.png', path: '/shots/1.png' },
          { file: 'shots/2.png', width: 1, height: 1, name: 'images/02-update.png', path: '/shots/2.png' }],
        changelog: [{ version: '1.2.4', date: '2026-12-05', notes: 'Release note text for the drawer.' }],
      }),
    }));
    await mountWidget(page, id, ALL);

    const drawer = await openRow(page, 'Jinja editor');
    await expect(drawer.getByTestId('su-drawer-changes')).toContainText('Release note text for the drawer.');
    await expect(drawer.getByTestId('su-shot')).toHaveCount(2);
    await drawer.getByTestId('su-shot').nth(1).click();
    const big = page.getByTestId('su-lightbox');
    await expect(big).toBeVisible();
    expect(await big.evaluate((el) => el.parentElement === document.body)).toBe(true);
    await expect(page.getByTestId('su-lightbox-img')).toHaveAttribute('src', /\/shots\/2\.png$/);
    const hit = await page.evaluate(() => {
      const r = document.querySelector('[data-testid="su-lightbox-img"]').getBoundingClientRect();
      const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !!(el && el.closest('[data-testid="su-lightbox"]'));
    });
    expect(hit).toBe(true);
    await page.getByTestId('su-lightbox-prev').click();
    await expect(page.getByTestId('su-lightbox-img')).toHaveAttribute('src', /\/shots\/1\.png$/);
    await page.getByTestId('su-lightbox-close').click();
    await expect(big).toHaveCount(0);
    expect(await page.evaluate(() => document.body.style.overflow)).toBe('');
    await expect(drawer).toBeVisible();
    await page.getByTestId('su-drawer-close').click();
    await expect(page.getByTestId('su-drawer')).toHaveCount(0);
  });

  test('Install asks first, Cancel installs nothing, and the row button shows the same confirmation', async ({ page }) => {
    const state = startState();
    await mountBox(page, state, catalogFor());
    await mountWidget(page, id, ALL);

    const row = await openRow(page, 'Mini demo pack');
    await row.getByTestId('su-item-install').click();
    await expect(row.getByTestId('su-confirm')).toContainText('1 playbook');
    await row.getByTestId('su-confirm-cancel').click();
    await expect(row.getByTestId('su-confirm')).toHaveCount(0);
    expect(state.writes.find((w) => w.what === 'upload')).toBeUndefined();
    await page.getByTestId('su-drawer-close').click();
    const listed = page.getByTestId('su-row').filter({ hasText: 'Mini demo pack' });
    await listed.getByTestId('su-row-action').click();
    await expect(page.getByTestId('su-row-confirm')).toBeVisible();
    await page.getByTestId('su-row-confirm-go').click();
    await expect(page.getByTestId('su-row-progress')).toContainText('Installed Mini demo pack');
  });

  test('installs a playbook collection and reads back its playbooks', async ({ page }) => {
    const state = startState();
    await mountBox(page, state, catalogFor());
    await mountWidget(page, id, ALL);

    const row = await openRow(page, 'Approve before block');
    await row.getByTestId('su-item-install').click();
    await row.getByTestId('su-confirm-go').click();
    await expect(row.getByTestId('su-progress')).toHaveText('Installed 1 collection, 2 playbooks.');
    const post = state.writes.find((w) => w.what === 'collection-post');
    expect(post.body.name).toBe('Compiler Examples');
    expect(post.body.id).toBeUndefined();
    expect(post.body.workflows).toHaveLength(2);
    await expect(row.getByTestId('su-status')).toHaveText('Installed');
    await expect(row.getByTestId('su-next-step')).toHaveText(/Open collection/);
  });

  test('installs a solution pack through the import job and reads the pack back', async ({ page }) => {
    const state = startState();
    await mountBox(page, state, catalogFor());
    await mountWidget(page, id, ALL);

    const row = await openRow(page, 'Mini demo pack');
    await row.getByTestId('su-item-install').click();
    await row.getByTestId('su-confirm-go').click();
    await expect(row.getByTestId('su-progress')).toHaveText('Installed Mini demo pack 1.0.0 (1 playbook in the pack).');
    const up = state.writes.find((w) => w.what === 'upload');
    expect(up.type).toBe('solutionpack');
    expect(up.replace).toBeNull();
    expect(state.writes.find((w) => w.what === 'trigger')).toBeUndefined();
    await expect(row.getByTestId('su-status')).toHaveText('Up to date');
  });

  test('installs a widget (publish, then the live record)', async ({ page }) => {
    const state = startState();
    await mountBox(page, state, catalogFor());
    await mountWidget(page, id, ALL);

    const row = await openRow(page, 'Jinja editor');
    await row.getByTestId('su-install').click();
    await row.getByTestId('su-confirm-go').click();
    await expect(row.getByTestId('su-progress')).toHaveText('Installed. Add it to a dashboard or view from the widget library.');
    expect(state.writes.find((w) => w.what === 'widget-publish')).toBeTruthy();
  });

  test('updates a connector in one click and reports its configuration kept', async ({ page }) => {
    const state = startState();
    await mountBox(page, state, catalogFor());
    await mountWidget(page, id, ALL);

    const row = await openRow(page, 'SOCaaS');
    await row.getByTestId('su-connector-update-btn').click();
    await row.getByTestId('su-confirm-go').click();
    await expect(row.getByTestId('su-progress')).toHaveText('Updated to 2.0.0. Configurations kept: 1.');
    expect(state.writes.find((w) => w.what === 'upload' && w.type === 'connector').replace).toBe('true');
  });

  test('refuses a playbook that is already on the box until Replace is confirmed', async ({ page }) => {
    const state = startState({ collections: [{ uuid: 'c-old', name: 'Compiler Examples' }], workflowsByUuid: { 'c-old': [{ uuid: 'w-old', isPrivate: true }] } });
    await mountBox(page, state, catalogFor());
    await mountWidget(page, id, ALL);

    const row = await openRow(page, 'Approve before block');
    await expect(row.getByTestId('su-status')).toHaveText('Installed');
    await expect(row.getByTestId('su-item-install')).toHaveCount(0);
    await row.getByTestId('su-item-replace').click();
    await expect(row.getByTestId('su-item-replace-confirm')).toBeVisible();
    expect(state.writes.filter((w) => w.what === 'collection-post')).toHaveLength(0);
    await row.getByTestId('su-item-replace-no').click();
    await expect(row.getByTestId('su-item-replace-confirm')).toHaveCount(0);
    expect(state.writes.filter((w) => w.what === 'collection-delete')).toHaveLength(0);

    await row.getByTestId('su-item-replace').click();
    await row.getByTestId('su-item-replace-yes').click();
    await expect(row.getByTestId('su-progress')).toHaveText('Installed 1 collection, 2 playbooks.');
    const del = state.writes.find((w) => w.what === 'collection-delete');
    expect(del.uuid).toBe('c-old');
    expect(del.query).toContain('$hardDelete=true');
    expect(state.writes.find((w) => w.what === 'workflow-public' && w.body.isPrivate === false)).toBeTruthy();
  });

  test('refuses a pack that requires a solution pack the box does not have', async ({ page }) => {
    const state = startState();
    await mountBox(page, state, catalogFor({
      'mini-demo-pack': DETAIL.pack({ dependencies: { connectors: [], solutionPacks: [{ name: 'fortiEDRPack', version: '1.2.0' }], modules: [] } }),
    }));
    await mountWidget(page, id, ALL);

    const row = await openRow(page, 'Mini demo pack');
    await expect(row.getByTestId('su-item-deps')).toContainText('fortiEDRPack >= 1.2.0');
    await expect(row.getByTestId('su-item-install')).toHaveCount(0);
    expect(state.writes.find((w) => w.what === 'upload')).toBeUndefined();
  });

  test('refuses a package whose sha256 does not match the catalogue, and sends nothing', async ({ page }) => {
    const state = startState();
    const bad = DETAIL.pack();
    bad.download.sha256 = '0'.repeat(64);
    await mountBox(page, state, catalogFor({ 'mini-demo-pack': bad }));
    await mountWidget(page, id, ALL);

    const row = await openRow(page, 'Mini demo pack');
    await expect(row.getByTestId('su-item-note')).toContainText('sha256 mismatch');
    await expect(row.getByTestId('su-item-install')).toHaveCount(0);
    expect(state.writes.find((w) => w.what === 'upload')).toBeUndefined();
  });

  test('refuses a pack that bundles connector installers (the Import Wizard path)', async ({ page }) => {
    const state = startState({
      packBytes: zip([
        { name: 'export_x/info.json', data: JSON.stringify(PACK_INFO) },
        { name: 'export_x/connectors/fortinet-socaas-1.0.0.tgz', data: 'tgz' },
      ]),
    });
    const bundled = DETAIL.pack();
    bundled.download.sha256 = sha(state.packBytes);
    await mountBox(page, state, catalogFor({ 'mini-demo-pack': bundled }));
    await mountWidget(page, id, ALL);

    const row = await openRow(page, 'Mini demo pack');
    await expect(row.getByTestId('su-item-note')).toContainText('bundles connector or widget installers');
    await expect(row.getByTestId('su-item-install')).toHaveCount(0);
    expect(state.writes.find((w) => w.what === 'upload')).toBeUndefined();
  });

  test('refuses a pack whose import would change the schema, and discards the job', async ({ page }) => {
    test.setTimeout(60000);
    const state = startState({
      importStatus: 'Draft',
      jobOptions: null,
    });
    // Options appear only after the generate call; they carry a table rename.
    await mountBox(page, state, catalogFor());
    // Registered after the box mock, so it answers the job route first. Generating the
    // options makes the box carry a table rename.
    await page.route(/\/api\/import\/job-1/, (route) => {
      state.writes.push({ what: route.request().method() === 'PUT' ? 'trigger' : 'generate-options' });
      if (route.request().method() === 'GET') state.jobOptions = { modules: { values: [{ name: 'alerts', type: 'alerts', changes: [{ field: 'tableName', message: 'table renamed' }] }] } };
      return route.fulfill({ json: { status: { result: 'ok', progress: 0 } } });
    });
    await mountWidget(page, id, ALL);

    const row = await openRow(page, 'Mini demo pack');
    await row.getByTestId('su-item-install').click();
    await row.getByTestId('su-confirm-go').click();
    await expect(row.getByTestId('su-progress')).toContainText('would change the schema', { timeout: 45000 });
    expect(state.writes.find((w) => w.what === 'trigger')).toBeUndefined();
    expect(state.writes.find((w) => w.what === 'discard-job')).toBeTruthy();
  });

  test('shows a connector that is already at the catalogue version as up to date, with no Update', async ({ page }) => {
    const state = startState({ connectors: [{ id: 7, name: 'fortinet-socaas', version: '2.0.0' }] });
    await mountBox(page, state, catalogFor());
    await mountWidget(page, id, ALL);

    const row = await openRow(page, 'SOCaaS');
    await expect(row.getByTestId('su-status')).toHaveText('Up to date');
    await expect(row.getByTestId('su-connector-update-btn')).toHaveCount(0);
  });
});
