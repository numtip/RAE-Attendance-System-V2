const assert = require('node:assert/strict');
const test = require('node:test');

process.env.JWT_SECRET = 'test-only-secret';
process.env.DATA_SOURCE = 'fixture';

const { runSsoLink, parseArgs, isValidThaiNationalId } = require('../src/imports/ssoLinkCli');
const { createFixtureIdentityLinkRepository } = require('../src/repositories/fixtureIdentityLinkRepository');

// 1-2345-67890-12-? : synthetic, checksum computed below
const withCheck = (first12) => {
  let sum = 0;
  for (let i = 0; i < 12; i += 1) sum += Number(first12[i]) * (13 - i);
  return `${first12}${(11 - (sum % 11)) % 10}`;
};
const ID_A = withCheck('110000000001');
const ID_B = withCheck('110000000002');

const person = (id, over = {}) => ({ employeeUid: `uid-${id}`, employeeId: id, email: `p${id}@example.test`, status: 'active', role: 'user', ...over });

function setup(employees, { dataSource = 'mariadb' } = {}) {
  const byId = Object.fromEntries(employees.map((e) => [e.employeeId, e]));
  const byUid = Object.fromEntries(employees.map((e) => [e.employeeUid, e]));
  const identityLinks = createFixtureIdentityLinkRepository();
  return {
    dataSource,
    config: { sso: { hmacKey: 'k'.repeat(40), appId: 'test-app' } },
    repositories: {
      identityLinks,
      employees: {
        async findByEmployeeId(id) { return byId[id] || null; },
        async findByUid(uid) { return byUid[uid] || null; },
      },
    },
  };
}
// the same shape as the real derivation without importing the ESM standard
const derive = async ({ citizenId, appId }) => `subject:${appId}:${citizenId}`.padEnd(64, '0');
const typed = (...ids) => async () => ids.shift();
const run = (c, argv, extra = {}) => runSsoLink(argv, { container: c, derive, isTty: true, ...extra });

test('dry run needs no national ID and prints codes and statuses only', async () => {
  const c = setup([person('4000'), person('4001', { email: null }), person('4002', { status: 'inactive' })]);
  const { exitCode, report } = await run(c, ['--employee-id', '4000,4001,4002,9999,4000']);
  assert.equal(exitCode, 0);
  assert.equal(report.written, false);
  assert.deepEqual(report.results.map((r) => [r.employeeId, r.status, r.reason]), [
    ['4000', 'ready', undefined], ['4001', 'refused', 'no-email'], ['4002', 'refused', 'not-active'], ['9999', 'refused', 'not-an-employee'],
  ]);
  assert.ok(!JSON.stringify(report).includes('example.test'));
});

test('--confirm needs an operator, MariaDB, an admin operator, a key and a terminal', async () => {
  assert.ok(parseArgs(['--employee-id', '1', '--confirm']).error);
  assert.ok(parseArgs(['--employee-id', '1', '--operator', 'x']).error);
  const admin = person('1000', { role: 'admin' });
  const args = ['--employee-id', '4000', '--confirm', '--operator', admin.employeeUid];

  assert.match((await run(setup([admin, person('4000')], { dataSource: 'fixture' }), args)).report.refused, /mariadb/i);
  assert.match((await run(setup([person('1000'), person('4000')]), ['--employee-id', '4000', '--confirm', '--operator', 'uid-1000'])).report.refused, /admin/);
  const noKey = setup([admin, person('4000')]); noKey.config.sso.hmacKey = 'short';
  assert.match((await run(noKey, args)).report.refused, /SSO_HMAC_KEY/);
  const noTty = await run(setup([admin, person('4000')]), args, { isTty: false, readSecret: typed(ID_A) });
  assert.match(noTty.report.refused, /terminal/);
});

test('a valid ID makes an approved link carrying the e-mail snapshot; nothing secret is reported', async () => {
  const admin = person('1000', { role: 'admin' });
  const c = setup([admin, person('4000')]);
  const { exitCode, report } = await run(c, ['--employee-id', '4000', '--confirm', '--operator', admin.employeeUid], { readSecret: typed(ID_A) });
  assert.equal(exitCode, 0);
  assert.deepEqual(report.results, [{ employeeId: '4000', status: 'linked' }]);
  const link = await c.repositories.identityLinks.findByProviderSubject('mju_sso', await derive({ citizenId: ID_A, appId: 'test-app' }));
  assert.equal(link.status, 'approved');
  assert.equal(link.employeeUid, 'uid-4000');
  assert.equal(link.emailSnapshot, 'p4000@example.test');
  assert.ok(link.approvedBy.includes('1000'));
  assert.ok(!JSON.stringify(report).includes(ID_A));

  const again = await run(c, ['--employee-id', '4000'], {});
  assert.equal(again.report.results[0].status, 'already-linked');
});

test('a mistyped ID, and an ID already linked to someone else, are refused without writing', async () => {
  const admin = person('1000', { role: 'admin' });
  const c = setup([admin, person('4000'), person('4004')]);
  const argv = (ids) => ['--employee-id', ids, '--confirm', '--operator', admin.employeeUid];

  const typo = ID_A.slice(0, 12) + String((Number(ID_A[12]) + 1) % 10);
  const bad = await run(c, argv('4000'), { readSecret: typed(typo) });
  assert.equal(bad.exitCode, 3);
  assert.equal(bad.report.results[0].reason, 'national-id-invalid');

  await run(c, argv('4000'), { readSecret: typed(ID_A) });
  const rival = await run(c, argv('4004'), { readSecret: typed(ID_A) });
  assert.equal(rival.report.results[0].reason, 'subject-already-linked');
  assert.equal(await c.repositories.identityLinks.findApprovedForEmployee('uid-4004', 1), null);

  const other = await run(c, argv('4004'), { readSecret: typed(ID_B) });
  assert.equal(other.report.results[0].status, 'linked');
});

test('the check digit rule', () => {
  assert.equal(isValidThaiNationalId(ID_A), true);
  assert.equal(isValidThaiNationalId('1234567890123'), false);
  assert.equal(isValidThaiNationalId('12345'), false);
});
