const { EXIT } = require('./facescanImportCli');
const { createIdentityResolutionService } = require('../services/identityResolutionService');

/**
 * `npm run sso:link` — give people who already exist in `employees` an APPROVED MJU SSO identity link, so they can sign in.
 *
 *   sso:link --employee-id 4000,4001 [--confirm --operator <employee_uid>]
 *
 * Dry run (default) needs no national ID: it only says which codes are ready (employee exists, active, has an e-mail, has no
 * approved link yet). `--confirm` then asks for each ready person's national ID on the terminal (echoed on that terminal so it can be checked
 * against the card, never written, never reported, refused unless stdin is a terminal), derives the same application-scoped HMAC subject the SSO login
 * derives, and creates the link as `candidate` and then `approved` by the operator, through the same service every other link
 * goes through (subject guard, one approved link per employee, one employee per subject).
 *
 * Why the owner types the ID and not a file: a wrong ID gives a link that never matches, but the RIGHT ID for the WRONG
 * employee lets that other person sign in as them. The ID must come from the person's own card, in front of the operator.
 * One national ID is one MJU identity: a second employee row for the same person cannot get its own link (the subject is
 * already linked) and this tool refuses it instead of overriding.
 *
 * The link records the employee's current e-mail as `email_snapshot`; from then on the e-mail cannot be edited in the
 * people form (409 EMPLOYEE_EMAIL_LINKED) and a login with a different e-mail is refused.
 *
 * Output is codes and statuses only: no name, e-mail, ID or subject is printed.
 */
const USAGE = 'usage: sso:link --employee-id <code>[,<code>...] [--confirm --operator <employee_uid>]';
const PROVIDER_KEY = 'mju_sso';
const SOURCE = 'operator_review';

function parseArgs(argv) {
  const options = { employeeIds: null, confirm: false, operator: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--confirm') options.confirm = true;
    else if (arg === '--employee-id' || arg === '--operator') {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith('--')) return { error: `${arg} needs a value` };
      index += 1;
      if (arg === '--operator') options.operator = next;
      else options.employeeIds = [...new Set(next.split(',').map((code) => code.trim()).filter(Boolean))];
    } else return { error: `unknown option ${arg}` };
  }
  if (!options.employeeIds || options.employeeIds.length === 0) return { error: USAGE };
  if (options.confirm && !options.operator) return { error: '--confirm needs --operator <employee_uid>' };
  if (options.operator && !options.confirm) return { error: '--operator is only used with --confirm' };
  return { options };
}

/** Thai national ID: 13 digits, last one is a mod-11 check digit. Catches a mistyped digit before it makes a dead link. */
function isValidThaiNationalId(value) {
  if (!/^[0-9]{13}$/.test(value)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i += 1) sum += Number(value[i]) * (13 - i);
  return (11 - (sum % 11)) % 10 === Number(value[12]);
}

/**
 * Reads one line from the terminal in raw mode and echoes the digits as they are typed, so the operator can check them
 * against the card before pressing Enter. The ID appears on the operator's own terminal only (and in its scrollback);
 * it is never written to a file or to the report.
 */
function readTyped(prompt) {
  return new Promise((resolve) => {
    const { stdin, stdout } = process;
    let typed = '';
    const finish = (value) => {
      stdin.removeListener('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write('\n');
      resolve(value);
    };
    function onData(chunk) {
      for (const ch of String(chunk)) {
        if (ch === '\r' || ch === '\n') return finish(typed.replace(/[^0-9]/g, ''));
        if (ch === '\u0003') { stdin.setRawMode(false); stdout.write('\n'); process.exit(130); }
        if (ch === '\u007f' || ch === '\b') {
          if (typed.length > 0) { typed = typed.slice(0, -1); stdout.write('\b \b'); }
        } else if (/[0-9]/.test(ch)) { typed += ch; stdout.write(ch); }
      }
    }
    stdout.write(prompt);
    stdin.setEncoding('utf8');
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('data', onData);
  });
}

async function runSsoLink(argv, { container, readSecret = readTyped, isTty = Boolean(process.stdin.isTTY), derive } = {}) {
  const parsed = parseArgs(argv);
  if (parsed.error) return { exitCode: EXIT.USAGE, report: { refused: parsed.error } };
  const { options } = parsed;
  const { repositories, config } = container;
  const identityLinks = repositories.identityLinks;
  const resolution = createIdentityResolutionService({ repositories });

  const provider = await identityLinks.findProviderByKey(PROVIDER_KEY);
  if (!provider || provider.status !== 'active') {
    return { exitCode: EXIT.USAGE, report: { refused: 'the MJU SSO identity provider is not active' } };
  }

  const results = [];
  for (const code of options.employeeIds) {
    const employee = await repositories.employees.findByEmployeeId(code);
    if (!employee) results.push({ employeeId: code, status: 'refused', reason: 'not-an-employee', employee: null });
    else if (employee.status && employee.status !== 'active') results.push({ employeeId: code, status: 'refused', reason: 'not-active', employee });
    else if (!employee.email) results.push({ employeeId: code, status: 'refused', reason: 'no-email', employee });
    else if (await identityLinks.findApprovedForEmployee(employee.employeeUid, provider.id)) results.push({ employeeId: code, status: 'already-linked', employee });
    else results.push({ employeeId: code, status: 'ready', employee });
  }
  const publicResults = () => results.map(({ employeeId, status, reason }) => (reason ? { employeeId, status, reason } : { employeeId, status }));

  if (!options.confirm) {
    return { exitCode: EXIT.OK, report: { mode: 'dry-run', written: false, results: publicResults() } };
  }
  if (container.dataSource !== 'mariadb') {
    return { exitCode: EXIT.USAGE, report: { refused: '--confirm needs DATA_SOURCE=mariadb' } };
  }
  const operator = await repositories.employees.findByUid(options.operator);
  if (!operator || operator.role !== 'admin' || (operator.status && operator.status !== 'active')) {
    return { exitCode: EXIT.NOT_AUTHORISED, report: { refused: 'the operator must be an active admin employee' } };
  }
  const hmacKey = config?.sso?.hmacKey || '';
  if (Buffer.byteLength(hmacKey, 'utf8') < 32) {
    return { exitCode: EXIT.USAGE, report: { refused: 'SSO_HMAC_KEY is missing or shorter than 32 bytes' } };
  }
  const ready = results.filter((r) => r.status === 'ready');
  if (ready.length > 0 && !isTty) {
    return { exitCode: EXIT.USAGE, report: { refused: 'run this in a terminal: the national ID is typed in and never read from a file or a pipe' } };
  }

  const deriveSubject = derive || require('../services/sso/mjuPortalAdapterBridge').deriveRaeSsoSubjectKey;
  const appId = config?.sso?.appId || 'rae-attendance-v2';
  const approvedBy = `operator ${operator.employeeId} via sso:link`;

  for (const item of ready) {
    const citizenId = await readSecret(`national ID for employee ${item.employeeId} (digits are shown as you type): `);
    if (!isValidThaiNationalId(citizenId)) {
      item.status = 'refused'; item.reason = 'national-id-invalid';
      continue;
    }
    const subject = await deriveSubject({ citizenId, hmacKey, appId });
    if (await identityLinks.findByProviderSubject(PROVIDER_KEY, subject)) {
      item.status = 'refused'; item.reason = 'subject-already-linked';
      continue;
    }
    try {
      const candidate = await resolution.createCandidate({
        providerKey: PROVIDER_KEY,
        providerSubject: subject,
        employeeUid: item.employee.employeeUid,
        subjectType: 'citizen_id_hmac',
        emailSnapshot: item.employee.email,
        personnelIdSnapshot: item.employee.employeeId,
        citizenIdHash: subject,
        confidence: 'high',
        source: SOURCE,
      });
      await resolution.approve(candidate.id, { approvedBy });
      item.status = 'linked';
    } catch (error) {
      item.status = 'refused'; item.reason = error.code || 'link-failed';
    }
  }
  const failed = results.some((r) => r.status === 'refused');
  return { exitCode: failed ? EXIT.FILE_REFUSED : EXIT.OK, report: { mode: 'apply', written: results.some((r) => r.status === 'linked'), results: publicResults() } };
}

module.exports = { runSsoLink, parseArgs, isValidThaiNationalId, readTyped };

if (require.main === module) {
  const { createContainer } = require('../container');
  const { closePool } = require('../db/pool');
  (async () => {
    let exitCode = 1;
    try {
      const result = await runSsoLink(process.argv.slice(2), { container: createContainer() });
      exitCode = result.exitCode;
      (exitCode === 0 ? console.log : console.error)(JSON.stringify(result.report, null, 2));
    } catch (error) {
      console.error(JSON.stringify({ failed: error?.name ?? 'Error', code: error?.code ?? null }));
    } finally {
      await closePool();
    }
    process.exit(exitCode);
  })();
}
