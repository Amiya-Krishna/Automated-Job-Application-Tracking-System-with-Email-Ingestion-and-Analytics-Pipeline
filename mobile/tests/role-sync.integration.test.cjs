/**
 * Integration + contract verification for Mobile App role separation,
 * backend capabilities sync, server-backed bookmarks/notes/reminders/filters,
 * tracking history, Admin console APIs, and role-guarded deep links.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const { loadTs, root } = require('./helpers/load-ts.cjs');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('deep-links and notification targets strictly enforce user vs admin boundaries', () => {
  const dl = loadTs(path.join(root, 'utils/deep-links.ts'));

  // Admins must never be routed to candidate-only screens
  for (const href of ['/resumes', '/tailor?versionId=4', '/resume-insights', '/saved-jobs', '/applications', '/application/9', '/analytics', '/reminders', '/jobs', '/engine-applications']) {
    assert.equal(dl.isHrefAllowedForRole(href, 'admin'), false, `Admin should be blocked from ${href}`);
    assert.equal(dl.isHrefAllowedForRole(href, 'user'), true, `User should reach ${href}`);
  }

  // Users must never be routed to Admin-only routes
  for (const href of ['/admin-jobs', '/admin-users', '/admin/add-job']) {
    assert.equal(dl.isHrefAllowedForRole(href, 'user'), false, `User should be blocked from ${href}`);
    assert.equal(dl.isHrefAllowedForRole(href, 'admin'), true, `Admin should reach ${href}`);
  }

  // Shared routes allowed for both roles
  for (const href of ['/job/15', '/job-history', '/notifications', '/companies', '/sources', '/account/gmail', '/account/settings']) {
    assert.equal(dl.isHrefAllowedForRole(href, 'user'), true, `Shared ${href} allowed for user`);
    assert.equal(dl.isHrefAllowedForRole(href, 'admin'), true, `Shared ${href} allowed for admin`);
  }

  // Push notification resolver respects role
  assert.equal(dl.resolveNotificationTarget({ target: { pathname: '/application/[id]', params: { id: '5' } } }, 'user'), '/application/5');
  assert.equal(dl.resolveNotificationTarget({ target: { pathname: '/application/[id]', params: { id: '5' } } }, 'admin'), null);
  assert.equal(dl.resolveNotificationTarget({ target: { pathname: '/resumes' } }, 'admin'), null);
  assert.equal(dl.resolveNotificationTarget({ target: { pathname: '/job/[id]', params: { id: '12' } } }, 'admin'), '/job/12');
  assert.equal(dl.resolveDeepLink('tracktrail://reminders').href, '/reminders');
});

test('fallback capabilities mirror backend separation and never expose admin features to users', () => {
  const { buildFallbackCapabilities } = loadTs(path.join(root, 'types/capabilities.ts'));
  const userCaps = buildFallbackCapabilities('user');
  const adminCaps = buildFallbackCapabilities('admin');

  assert.equal(userCaps.role, 'user');
  assert.equal(userCaps.features.resumes, true);
  assert.equal(userCaps.features.bookmarks, true);
  assert.equal(userCaps.features.reminders, true);
  assert.equal(userCaps.features.candidateProfile, true);
  assert.equal(userCaps.features.adminOverview, false);
  assert.equal(userCaps.features.adminUsers, false);

  assert.equal(adminCaps.role, 'admin');
  assert.equal(adminCaps.features.resumes, false);
  assert.equal(adminCaps.features.resumeTailoring, false);
  assert.equal(adminCaps.features.candidateProfile, false);
  assert.equal(adminCaps.features.bookmarks, false);
  assert.equal(adminCaps.features.applications, false);
  assert.equal(adminCaps.features.reminders, false);
  assert.equal(adminCaps.features.personalAnalytics, false);
  assert.equal(adminCaps.features.adminOverview, true);
  assert.equal(adminCaps.features.adminUsers, true);
  assert.equal(adminCaps.features.adminJobs, true);
  assert.equal(adminCaps.features.adminProfile, true);
});

test('source-level navigation, hooks, and screen guards isolate Admin and User capabilities cleanly', () => {
  const layout = read('app/_layout.tsx');
  assert.match(layout, /guard=\{status === 'authenticated' && !isAdmin\}[\s\S]*<Stack\.Screen name="resumes"/);
  assert.match(layout, /guard=\{status === 'authenticated' && !isAdmin\}[\s\S]*<Stack\.Screen name="tailor"/);
  assert.match(layout, /guard=\{status === 'authenticated' && !isAdmin\}[\s\S]*name="reminders"/);
  assert.match(layout, /guard=\{status === 'authenticated' && isAdmin\}[\s\S]*<Stack\.Screen name="admin"/);

  const tabsLayout = read('app/(drawer)/(tabs)/_layout.tsx');
  assert.match(tabsLayout, /name="jobs" hidden=\{isAdmin\}/);
  assert.match(tabsLayout, /name="applications" hidden=\{isAdmin\}/);
  assert.match(tabsLayout, /name="admin-jobs" hidden=\{!isAdmin\}/);
  assert.match(tabsLayout, /name="admin-users" hidden=\{!isAdmin\}/);

  const drawerLayout = read('app/(drawer)/_layout.tsx');
  assert.match(drawerLayout, /<Drawer\.Protected guard=\{!isAdmin\}>[\s\S]*name="saved-jobs"/);

  for (const hookFile of [
    'hooks/use-profile.ts',
    'hooks/use-resume.ts',
    'hooks/use-analytics.ts',
    'hooks/use-applications.ts',
    'hooks/use-jobs.ts',
    'hooks/use-saved-jobs.ts',
    'hooks/use-notes.ts',
    'hooks/use-reminders.ts',
    'hooks/use-filters.ts',
    'hooks/use-dashboard.ts',
  ]) {
    assert.match(read(hookFile), /!isAdmin/, `${hookFile} must gate queries against admin role`);
  }

  // Settings uses role-specific profile and supports Change Password & Logout All
  const settings = read('app/account/settings.tsx');
  assert.match(settings, /isAdmin \? adminProfile : profile/);
  assert.match(settings, /\/account\/change-password/);
  assert.match(settings, /logoutEverywhere/);
});

test('mobile services communicate accurately with live backend role, bookmark, note, reminder, filter, tracking, and admin endpoints', async () => {
  const store = { role: 'user', bookmarks: [{ bookmarkId: 1, jobId: 9, id: 9, title: 'Backend Dev', company: 'Globex', visibility: 'GLOBAL', isBookmarked: true }] };

  const json = (res, status, payload) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
  };
  const readJson = (req) =>
    new Promise((resolve) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); }
      });
    });

  const server = http.createServer(async (req, res) => {
    const pathname = (req.url || '/').split('?')[0];
    const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readJson(req) : {};
    const isAdmin = req.headers.token === 'admin-tok' || req.headers.authorization === 'Bearer admin-tok';

    if (req.method === 'GET' && pathname === '/api/auth/capabilities') {
      return json(res, 200, {
        data: {
          role: isAdmin ? 'admin' : 'user',
          portal: isAdmin ? 'admin' : 'user',
          features: {
            userDashboard: !isAdmin,
            matchedJobs: !isAdmin,
            bookmarks: !isAdmin,
            applications: !isAdmin,
            jobNotes: !isAdmin,
            reminders: !isAdmin,
            resumes: !isAdmin,
            resumeTailoring: !isAdmin,
            candidateProfile: !isAdmin,
            personalAnalytics: !isAdmin,
            gmailImport: true,
            companies: true,
            sources: true,
            notifications: true,
            adminOverview: isAdmin,
            adminUsers: isAdmin,
            adminJobs: isAdmin,
            adminDiscovery: isAdmin,
            adminProfile: isAdmin,
            adminDeleteCompanies: isAdmin,
            adminDeleteSources: isAdmin,
          },
          trackedStatuses: ['Interested', 'Applied', 'Interview Scheduled', 'Assessment', 'Offer Received', 'Rejected', 'Withdrawn'],
        },
      });
    }
    if (req.method === 'POST' && pathname === '/api/auth/change-password') {
      return json(res, 200, { message: 'Password updated', accessToken: 'new-access-tok' });
    }
    if (req.method === 'POST' && pathname === '/api/auth/logout-all') {
      return json(res, 200, { message: 'Signed out everywhere', revoked: 2 });
    }
    if (req.method === 'GET' && pathname === '/api/bookmarks') {
      return json(res, 200, { data: store.bookmarks });
    }
    if (req.method === 'POST' && pathname.startsWith('/api/bookmarks/')) {
      const jobId = Number(pathname.split('/').pop());
      return json(res, 201, { data: { id: 2, jobId, savedAt: '2026-12-01T00:00:00Z' } });
    }
    if (req.method === 'DELETE' && pathname.startsWith('/api/bookmarks/')) {
      return json(res, 200, { message: 'Removed' });
    }
    if (req.method === 'POST' && pathname.startsWith('/api/jobs/track/')) {
      return json(res, 201, { data: { id: 77, company: 'Globex', role: 'Backend Dev', status: body.status || 'Interested' } });
    }
    if (req.method === 'GET' && /^\/api\/jobs\/\d+\/history$/.test(pathname)) {
      return json(res, 200, { data: [{ id: 1, previousStatus: 'Interested', newStatus: 'Applied', note: null, createdAt: '2026-12-01T00:00:00Z' }] });
    }
    if (req.method === 'GET' && pathname === '/api/notes') {
      return json(res, 200, { data: [{ id: 5, jobId: 9, trackedJobId: null, category: 'prep', content: 'Review CAP theorem', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' }] });
    }
    if (req.method === 'POST' && pathname === '/api/notes') {
      return json(res, 201, { data: { id: 6, ...body, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' } });
    }
    if (req.method === 'DELETE' && pathname.startsWith('/api/notes/')) {
      return json(res, 200, { message: 'Deleted' });
    }
    if (req.method === 'GET' && pathname === '/api/reminders') {
      return json(res, 200, { data: [{ id: 11, title: 'Follow up', type: 'follow_up', dueAt: '2027-01-01T10:00:00Z', completed: false, notes: null, jobId: 9, trackedJobId: null, createdAt: '2026-12-01T00:00:00Z' }], meta: { upcoming: 1, overdue: 0, completed: 0 } });
    }
    if (req.method === 'POST' && pathname === '/api/reminders') {
      return json(res, 201, { data: { id: 12, ...body, completed: false, createdAt: '2026-12-01T00:00:00Z' } });
    }
    if (req.method === 'PATCH' && pathname.startsWith('/api/reminders/')) {
      return json(res, 200, { data: { id: Number(pathname.split('/').pop()), completed: Boolean(body.completed) } });
    }
    if (req.method === 'DELETE' && pathname.startsWith('/api/reminders/')) {
      return json(res, 200, { message: 'Deleted' });
    }
    if (req.method === 'GET' && pathname === '/api/filters') {
      return json(res, 200, { data: [{ id: 3, name: 'Remote Node', filters: { q: 'Node', remoteType: 'remote' }, createdAt: '2026-12-01T00:00:00Z' }] });
    }
    if (req.method === 'POST' && pathname === '/api/filters') {
      return json(res, 201, { data: { id: 4, ...body, createdAt: '2026-12-01T00:00:00Z' } });
    }
    if (req.method === 'DELETE' && pathname.startsWith('/api/filters/')) {
      return json(res, 200, { message: 'Deleted' });
    }
    if (req.method === 'GET' && pathname === '/api/dashboard/summary') {
      return json(res, 200, { data: { totalVisibleJobs: 12, totalMatchedJobs: 5, adminGlobalJobsCount: 8, bookmarkedCount: 1, manualJobsCount: 2, emailJobsCount: 1, extensionJobsCount: 1, pipeline: { interested: 1, applied: 2, interview: 1, assessment: 0, offer: 0, rejected: 0, withdrawn: 0 }, recentVisibleJobs: [], recentTrackedApplications: [], upcomingReminders: [], overdueReminders: [], personalActivity: [] } });
    }
    if (req.method === 'GET' && pathname === '/api/admin/overview') {
      return json(res, 200, { data: { users: 4, totalUsers: 4, admins: 1, totalAdmins: 1, activeUsers: 4, blockedUsers: 0, jobs: 10, totalJobs: 10, adminCreatedJobs: 6, globalJobs: 6, userCreatedJobs: 4, privateJobs: 4, emailJobs: 1, extensionJobs: 1, manualJobs: 2, discoveryJobs: 6, companies: 3, sources: 5, discoveryRuns: 2, recentUsers: [], recentJobs: [], recentActivities: [], jobSourceDistribution: [] } });
    }
    if (req.method === 'GET' && pathname === '/api/admin/profile') {
      return json(res, 200, { data: { id: 1, name: 'Root Admin', email: 'admin@tracktrail.test', role: 'admin', status: 'ACTIVE', createdAt: '2026-01-01T00:00:00Z', security: { activeSessions: 1, lastActiveAt: null, tokenVersion: 0, passwordProtection: 'bcrypt' } } });
    }
    if (req.method === 'GET' && pathname === '/api/admin/users') {
      return json(res, 200, { data: [{ id: 2, name: 'Alice', email: 'alice@test.com', role: 'user', status: 'ACTIVE', createdAt: '2026-01-01T00:00:00Z' }], meta: { total: 1, totalUsers: 1, totalAdmins: 0, activeUsers: 1, blockedUsers: 0, page: 1, pageSize: 50 } });
    }
    if (req.method === 'GET' && pathname === '/api/admin/jobs') {
      return json(res, 200, { data: [{ id: 9, title: 'Backend Dev', company: 'Globex', location: 'Remote', visibility: 'GLOBAL', createdByRole: 'ADMIN' }], meta: { total: 1, page: 1, pageSize: 50 } });
    }
    if (req.method === 'POST' && pathname === '/api/admin/jobs') {
      return json(res, 201, { data: { id: 20, ...body, visibility: 'GLOBAL', createdByRole: 'ADMIN' }, duplicate: false });
    }
    if (req.method === 'GET' && pathname === '/api/jobs/history') {
      return json(res, 200, {
        data: [{ id: 9, title: 'Backend Dev', company: 'Globex', visibility: 'GLOBAL', createdByRole: 'ADMIN', sourceType: 'DISCOVERY', createdAt: '2026-12-01T00:00:00Z', isOwner: false, ownerLabel: 'Admin / System', canDelete: isAdmin, canRestore: false }],
        grouped: [{ year: 2026, totalCount: 1, months: [{ month: 12, monthName: 'December', totalCount: 1, jobs: [{ id: 9, title: 'Backend Dev', company: 'Globex', visibility: 'GLOBAL', createdByRole: 'ADMIN', sourceType: 'DISCOVERY', createdAt: '2026-12-01T00:00:00Z', isOwner: false, ownerLabel: 'Admin / System', canDelete: isAdmin, canRestore: false }] }] }],
        facets: { years: [{ year: 2026, count: 1, months: [{ month: 12, monthName: 'December', count: 1 }] }], owners: [] },
        stats: { totalActiveJobs: 1, totalGlobalJobs: 1, totalPrivateJobs: 0, jobsThisMonth: 1, jobsThisYear: 1 },
        meta: { page: 1, pageSize: 25, total: 1, totalPages: 1, sort: 'newest', isAdmin, onlyDeleted: false },
      });
    }
    if (req.method === 'DELETE' && /^\/api\/jobs\/history\/\d+$/.test(pathname)) {
      const targetId = Number(pathname.split('/').pop());
      if (!isAdmin && targetId === 9) {
        return json(res, 403, { message: 'Only administrators can delete Admin-created global jobs.', code: 'forbidden_job_delete' });
      }
      return json(res, 200, { message: 'Job deleted', data: { id: targetId, title: 'Backend Dev', company: 'Globex', visibility: 'GLOBAL', deletedAt: '2026-12-05T00:00:00Z', softDeleted: true } });
    }
    if (req.method === 'POST' && /^\/api\/jobs\/history\/\d+\/restore$/.test(pathname)) {
      if (!isAdmin) return json(res, 403, { message: 'Admin access required' });
      const targetId = Number(pathname.split('/')[4]);
      return json(res, 200, { message: 'Job restored', data: { id: targetId, title: 'Backend Dev', restored: true } });
    }
    return json(res, 404, { message: `Unhandled ${req.method} ${pathname}` });
  });

  await new Promise((r) => server.listen(0, r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const prevApiUrl = process.env.EXPO_PUBLIC_API_URL;
  process.env.EXPO_PUBLIC_API_URL = `${origin}/api`;

  const configPath = path.join(root, 'services/config.ts');
  const apiPath = path.join(root, 'services/api.ts');
  delete require.cache[configPath];
  delete require.cache[apiPath];
  require.cache[configPath] = {
    id: configPath,
    filename: configPath,
    loaded: true,
    exports: {
      API_BASE_URL: `${origin}/api`,
      API_ORIGIN: origin,
      API_CONFIG_OK: true,
      API_TIMEOUT_MS: 5000,
      API_HEALTH_URL: `${origin}/health`,
      getAppInfo: () => ({ version: '1.0.0', platform: 'test' }),
      validateApiUrl: () => ({ url: `${origin}/api`, origin, error: null }),
    },
  };

  const secureMem = new Map();
  let currentToken = 'user-tok';
  const origLoad = Module._load;
  Module._load = function (req, parent, isMain) {
    if (req === '@/services/config' || req === configPath) {
      return require.cache[configPath].exports;
    }
    if (req === 'expo-secure-store') {
      return {
        AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 0,
        getItemAsync: async (k) => (k === 'auth_token' ? currentToken : secureMem.get(k) ?? null),
        setItemAsync: async (k, v) => { secureMem.set(k, v); },
        deleteItemAsync: async (k) => { secureMem.delete(k); },
      };
    }
    if (req === '@react-native-async-storage/async-storage') {
      return { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} };
    }
    if (req === 'expo-network') {
      return { getNetworkStateAsync: async () => ({ isConnected: true, isInternetReachable: true }) };
    }
    if (req === 'expo-constants') {
      return { default: { expoConfig: { version: '1.0.0' } }, expoConfig: { version: '1.0.0' } };
    }
    return origLoad.call(this, req, parent, isMain);
  };

  try {
    global.__DEV__ = true;
    loadTs(apiPath);
    const tokenStore = require(path.join(root, 'services/tokenStore.ts'));
    await tokenStore.setToken('user-tok');

    const { getCapabilities } = loadTs(path.join(root, 'services/capabilities.ts'));
    const { getSavedJobs, saveJob, unsaveJob } = loadTs(path.join(root, 'services/savedJobs.ts'));
    const { trackEngineJob, getApplicationHistory } = loadTs(path.join(root, 'services/applications.ts'));
    const { listNotes, createNote, deleteNote } = loadTs(path.join(root, 'services/notes.ts'));
    const { listReminders, createReminder, updateReminder, deleteReminder } = loadTs(path.join(root, 'services/reminders.ts'));
    const { listSavedFilters, createSavedFilter, deleteSavedFilter } = loadTs(path.join(root, 'services/filters.ts'));
    const { getUserDashboardSummary } = loadTs(path.join(root, 'services/dashboard.ts'));
    const { changePassword, logoutAll } = loadTs(path.join(root, 'services/auth.ts'));
    const { getAdminOverview, getAdminProfile, listAdminUsers, listAdminJobs, createAdminJob } = loadTs(path.join(root, 'services/admin.ts'));

    // User flow
    const uCaps = await getCapabilities();
    assert.equal(uCaps.role, 'user');
    assert.equal(uCaps.features.bookmarks, true);

    const bms = await getSavedJobs();
    assert.equal(bms.length, 1);
    assert.equal(bms[0].companies.name, 'Globex');
    await saveJob(15);
    await unsaveJob(15);

    const tracked = await trackEngineJob(9, { status: 'Interested' });
    assert.equal(tracked.id, 77);
    const hist = await getApplicationHistory(77);
    assert.equal(hist[0].newStatus, 'Applied');

    const notes = await listNotes({ jobId: 9 });
    assert.equal(notes.length, 1);
    const newNote = await createNote({ jobId: 9, content: 'Prepare system design' });
    assert.equal(newNote.id, 6);
    await deleteNote(6);

    const remRes = await listReminders({ filter: 'all' });
    assert.equal(remRes.meta.upcoming, 1);
    const createdRem = await createReminder({ title: 'Send thank you', type: 'follow_up', dueAt: '2027-01-05T10:00:00Z' });
    assert.equal(createdRem.id, 12);
    await updateReminder(12, { completed: true });
    await deleteReminder(12);

    const presets = await listSavedFilters();
    assert.equal(presets.length, 1);
    await createSavedFilter('Remote Global', { visibility: 'GLOBAL', remoteType: 'remote' });
    await deleteSavedFilter(4);

    const dash = await getUserDashboardSummary();
    assert.equal(dash.totalVisibleJobs, 12);
    assert.equal(dash.bookmarkedCount, 1);

    const pwRes = await changePassword({ currentPassword: 'old', newPassword: 'newPassword123' });
    assert.equal(pwRes.accessToken, 'new-access-tok');
    const loAll = await logoutAll();
    assert.equal(loAll.revoked, 2);

    // Switch token to Admin
    currentToken = 'admin-tok';
    await tokenStore.setToken('admin-tok');
    const aCaps = await getCapabilities();
    assert.equal(aCaps.role, 'admin');
    assert.equal(aCaps.features.adminOverview, true);
    assert.equal(aCaps.features.resumes, false);

    const adminOver = await getAdminOverview();
    assert.equal(adminOver.totalUsers, 4);
    const adminProf = await getAdminProfile();
    assert.equal(adminProf.role, 'admin');
    const users = await listAdminUsers({ status: 'ACTIVE' });
    assert.equal(users.data.length, 1);
    const aJobs = await listAdminJobs({ visibility: 'GLOBAL' });
    assert.equal(aJobs.data.length, 1);
    const createdGlobal = await createAdminJob({ title: 'Staff Engineer', company: 'Acme' });
    assert.equal(createdGlobal.data.visibility, 'GLOBAL');

    // Job History RBAC & soft delete checks across roles
    const { getJobHistory, deleteHistoryJob, restoreHistoryJob } = loadTs(path.join(root, 'services/jobHistory.ts'));
    currentToken = 'user-tok';
    await tokenStore.setToken('user-tok');
    const uHist = await getJobHistory({ sort: 'newest' });
    assert.equal(uHist.grouped[0].year, 2026);
    assert.equal(uHist.grouped[0].months[0].jobs[0].canDelete, false);
    await assert.rejects(() => deleteHistoryJob(9), (err) => err.status === 403);

    currentToken = 'admin-tok';
    await tokenStore.setToken('admin-tok');
    const aHist = await getJobHistory({ sort: 'newest' });
    assert.equal(aHist.grouped[0].months[0].jobs[0].canDelete, true);
    const delRes = await deleteHistoryJob(9, 'Expired listing');
    assert.equal(delRes.data.softDeleted, true);
    const resRes = await restoreHistoryJob(9);
    assert.equal(resRes.data.restored, true);
  } finally {
    Module._load = origLoad;
    if (prevApiUrl === undefined) delete process.env.EXPO_PUBLIC_API_URL;
    else process.env.EXPO_PUBLIC_API_URL = prevApiUrl;
    server.close();
  }
});

test('mobile Analytics, Admin badge removal, and Job History navigation invariants', () => {
  assert.equal(
    fs.existsSync(path.join(root, 'app/(drawer)/(tabs)/analytics.tsx')),
    false,
    'Duplicate tabs analytics route must remain removed so /analytics resolves cleanly to drawer analytics',
  );
  const analyticsSrc = read('app/(drawer)/analytics.tsx');
  assert.match(analyticsSrc, /useWindowDimensions/);
  assert.match(analyticsSrc, /<BarChart/);
  assert.match(analyticsSrc, /<DonutChart/);

  const adminJobsSrc = read('app/(drawer)/(tabs)/admin-jobs.tsx');
  assert.doesNotMatch(adminJobsSrc, /pillText.*visibility/);
  const jobDetailSrc = read('app/job/[id].tsx');
  assert.match(jobDetailSrc, /!isAdmin/);
  assert.match(jobDetailSrc, /Required Skills/);
  assert.match(jobDetailSrc, /Qualifications and Eligibility/);
  assert.match(jobDetailSrc, /Required Documents/);
  assert.match(jobDetailSrc, /Benefits and Perks/);
  assert.match(jobDetailSrc, /Work Arrangement/);
  assert.match(jobDetailSrc, /Compensation/);

  assert.equal(fs.existsSync(path.join(root, 'app/(drawer)/job-history.tsx')), true);
  const jobHistorySrc = read('app/(drawer)/job-history.tsx');
  // Normal users never see Global/Personal badge or raw Admin / System provenance on job history cards
  assert.doesNotMatch(jobHistorySrc, /!isAdmin[\s\S]{0,400}isPrivate \? 'Personal' : 'Global'/);
  assert.match(jobHistorySrc, /Application deadline:/);
  const drawerLayout = read('app/(drawer)/_layout.tsx');
  assert.match(drawerLayout, /<Drawer\.Screen name="job-history"/);
  const drawerContent = read('components/drawer-content.tsx');
  assert.equal((drawerContent.match(/href:\s*'\/job-history'/g) || []).length, 2);
});
