/**
 * Everything the regulator questions in PROT-3242 ask for, pulled per investor and
 * printed as a checklist plus a CSV row.
 *
 * It answers "can we capture this", so a source that is absent prints MISSING with the
 * status that said so, rather than being quietly left out of the report.
 *
 *   cp scripts/.env.example scripts/.env   # then fill it in; it is gitignored
 *   cd apps/corda-rr && npx vite-node ../../scripts/investor-dossier.ts -- did:privy:… \
 *     [--out dossier.md] [--csv dossier.csv]
 *
 * The subject may be a Privy DID or an email address. Read-only throughout.
 */
import { createHmac } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** `scripts/.env`, which is gitignored. Anything already in the environment wins, so a
 *  one-off run can override the file without editing it. Vite's envPrefix means a .env is
 *  not loaded for these names on our behalf. */
function loadEnvFile(path: string) {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return;
  }
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 1) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed
      .slice(eq + 1)
      .trim()
      .replace(/^["']|["']$/g, '');
    if (value && !process.env[key]) process.env[key] = value;
  }
}

// vite-node provides __dirname. The module URL meta-property cannot be used here because
// tsconfig.idl.json type-checks this file as CommonJS, which rejects it (TS1343).
loadEnvFile(resolve(__dirname, '.env'));

const PRIVY_BASE = process.env.PRIVY_API_BASE_URL ?? 'https://auth.privy.io';
const SUMSUB_BASE = process.env.SUMSUB_API_BASE_URL ?? 'https://api.sumsub.com';

type Verdict = 'PRESENT' | 'MISSING' | 'PARTIAL';
type Finding = {
  question: string;
  verdict: Verdict;
  value: string;
  source: string;
};

const findings: Finding[] = [];
const sources: Array<{ title: string; body: unknown }> = [];
function record(question: string, source: string, value: string | null, verdict?: Verdict) {
  findings.push({
    question,
    source,
    value: value ?? '—',
    verdict: verdict ?? (value ? 'PRESENT' : 'MISSING'),
  });
}

function env(name: string): string {
  const value = (process.env[name] ?? '').trim();
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

// ── Privy ────────────────────────────────────────────────────────────────────

async function privy(path: string, init?: RequestInit) {
  const appId = env('PRIVY_APP_ID');
  const auth = Buffer.from(`${appId}:${env('PRIVY_APP_SECRET')}`).toString('base64');
  const res = await fetch(`${PRIVY_BASE}${path}`, {
    ...init,
    headers: {
      authorization: `Basic ${auth}`,
      'privy-app-id': appId,
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`privy ${path} → ${res.status}: ${body.slice(0, 300)}`);
  return JSON.parse(body);
}

type PrivyUser = {
  id: string;
  created_at?: number;
  linked_accounts?: Array<{
    type: string;
    address?: string;
    chain_type?: string;
    /** How control was proven: the wallet it came from and the connector used. */
    wallet_client_type?: string;
    connector_type?: string;
    verified_at?: number;
    first_verified_at?: number;
    latest_verified_at?: number;
  }>;
};

async function resolveUser(subject: string): Promise<PrivyUser> {
  if (subject.startsWith('did:privy:')) {
    return privy(`/api/v1/users/${encodeURIComponent(subject)}`);
  }
  const found = await privy('/api/v1/users/search', {
    method: 'POST',
    body: JSON.stringify({ emails: [subject] }),
  });
  const matches: PrivyUser[] = found?.data ?? found?.users ?? [];
  if (!matches.length) throw new Error(`no Privy user for ${subject}`);
  // Taking the first would report on whichever account Privy happened to return, and an
  // email can outlive the account it was on.
  if (matches.length > 1) {
    const listed = matches.map((m) => `  ${m.id}  created ${iso(m.created_at) ?? '?'}`).join('\n');
    throw new Error(`${matches.length} Privy users share ${subject}; name one by DID:\n${listed}`);
  }
  return matches[0];
}

// ── Sumsub ───────────────────────────────────────────────────────────────────

/** Signature is HMAC-SHA256-HEX(secret, ts + METHOD + path + body). */
async function sumsub(path: string): Promise<{ status: number; body: unknown }> {
  const ts = Math.floor(Date.now() / 1000).toString();
  const sig = createHmac('sha256', env('SUMSUB_SECRET_KEY'))
    .update(ts + 'GET' + path)
    .digest('hex');
  const res = await fetch(`${SUMSUB_BASE}${path}`, {
    headers: {
      'X-App-Token': env('SUMSUB_APP_TOKEN'),
      'X-App-Access-Sig': sig,
      'X-App-Access-Ts': ts,
      accept: 'application/json',
    },
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* leave as text so a failure still prints something readable */
  }
  return { status: res.status, body };
}

const iso = (unix: unknown) => (typeof unix === 'number' && unix > 0 ? new Date(unix * 1000).toISOString() : null);

// ── Report ───────────────────────────────────────────────────────────────────

function deepFind(value: unknown, keys: string[], depth = 0): string | null {
  if (depth > 6 || value === null || typeof value !== 'object') return null;
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (keys.includes(k) && (typeof v === 'string' || typeof v === 'number')) return String(v);
    const nested = deepFind(v, keys, depth + 1);
    if (nested) return nested;
  }
  return null;
}

async function main() {
  const args = process.argv.slice(2).filter((a) => a !== '--');
  const csvAt = args.indexOf('--csv');
  const csvPath = csvAt >= 0 ? args[csvAt + 1] : null;
  const outAt = args.indexOf('--out');
  const outPath = outAt >= 0 ? args[outAt + 1] : null;
  const csvValueAt = csvAt >= 0 ? csvAt + 1 : -1;
  const outValueAt = outAt >= 0 ? outAt + 1 : -1;
  const positional = args.filter((a, i) => !a.startsWith('--') && i !== csvValueAt && i !== outValueAt);
  if (positional.length !== 1) {
    throw new Error(`give exactly one Privy DID or email${positional.length ? `, not ${positional.length}: ${positional.join(' ')}` : ''}`);
  }
  const subject = positional[0];
  // Checked here rather than upstream, where a bad subject comes back as a Privy schema dump.
  if (!subject.startsWith('did:privy:') && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(subject)) {
    throw new Error(`"${subject}" is neither a did:privy: identifier nor an email address`);
  }

  const vault = env('VAULT_ADDRESS');
  const user = await resolveUser(subject);
  sources.push({ title: 'Privy user', body: user });
  const accounts = user.linked_accounts ?? [];

  console.log(`\nPrivy DID   ${user.id}`);
  console.log(`created     ${iso(user.created_at) ?? '—'}`);
  console.log(`vault       ${vault}\n`);

  // 2, 3, 4. Terms, eligibility category and document acknowledgements live in the investor
  // records database; see "Reading one investor" in helm/investor-records-migrations/README.md.
  const RECORDS = 'investor_records (not queried by this script)';
  record('T&S accepted: timestamp + version', `${RECORDS}: terms_acceptance`, null, 'MISSING');
  record('Eligibility category selected', `${RECORDS}: investor.kyc_subject_type`, null, 'MISSING');
  record('Document acknowledgements, per set, with timestamps', `${RECORDS}: deposit_acknowledgement`, null, 'MISSING');

  // 6a. Wallets linked, and when Privy verified them.
  const wallets = accounts.filter((a) => a.type === 'wallet' && a.chain_type === 'solana');
  record(
    'Wallet address(es) linked',
    'privy.linked_accounts[type=wallet,chain=solana]',
    wallets.map((w) => `${w.address} (linked ${iso(w.first_verified_at ?? w.verified_at) ?? '?'})`).join('; ') || null
  );
  record(
    'Proof-of-control method for the wallet',
    'privy.linked_accounts[].connector_type/wallet_client_type/first_verified_at',
    wallets
      .map(
        (w) => `${w.address}: signature via ${w.wallet_client_type ?? '?'} (${w.connector_type ?? '?'}) at ${iso(w.first_verified_at ?? w.verified_at) ?? '?'}`
      )
      .join('; ') || null
  );

  record('KYC approved for this vault (our own record)', `${RECORDS}: vault_access`, null, 'MISSING');

  // 1 & 5. Sumsub: jurisdiction, IP, screening results, refresh dates.
  for (const [label, externalUserId] of [
    ['individual', `${user.id}-${vault}`],
    ['company', `${user.id}-company-${vault}`],
  ] as const) {
    const { status, body } = await sumsub(`/resources/applicants/-;externalUserId=${encodeURIComponent(externalUserId)}/one`);
    if (status !== 200) {
      console.log(`sumsub ${label}: no applicant (HTTP ${status})`);
      continue;
    }
    const a = body as Record<string, any>;
    sources.push({ title: `Sumsub applicant (${label})`, body: a });
    console.log(`sumsub ${label}: applicantId=${a.id} level=${a.review?.levelName} review=${a.review?.reviewStatus}`);

    record(
      `Declared jurisdiction (${label})`,
      'sumsub.applicant questionnaire / fixedInfo.country',
      deepFind(a, ['country', 'countryOfBirth', 'jurisdiction'])
    );
    // The address is on the consent record, not at the top level, where only the country is.
    const consentIps: string[] = (a.agreement?.items ?? [])
      .map((item: { ip?: string; acceptedAt?: string }) => (item.ip ? `${item.ip} @ ${item.acceptedAt ?? '?'}` : null))
      .filter(Boolean);
    record(
      `Detected IP and IP country (${label})`,
      'sumsub.applicant.ipCountry + agreement.items[].ip',
      [a.ipCountry, ...consentIps].filter(Boolean).join(' | ') || null,
      a.ipCountry && consentIps.length ? 'PRESENT' : a.ipCountry ? 'PARTIAL' : 'MISSING'
    );
    record(`Screening / review result (${label})`, 'sumsub.applicant.review.reviewResult', a.review?.reviewResult?.reviewAnswer ?? null);
    record(`Verification level (${label})`, 'sumsub.applicant.review.levelName', a.review?.levelName ?? null);
    record(
      `Consent recorded by Sumsub (${label})`,
      'sumsub.applicant.agreement',
      a.agreement?.acceptedAt ? `${a.agreement.acceptedAt} via ${a.agreement.source ?? '?'}` : null
    );
    record(`Review / refresh date (${label})`, 'sumsub.applicant.review.createDate', a.review?.createDate ?? a.createDate ?? null);

    const steps = await sumsub(`/resources/applicants/${a.id}/requiredIdDocsStatus`);
    if (steps.status === 200) sources.push({ title: `Sumsub steps (${label})`, body: steps.body });
    if (steps.status === 200 && steps.body && typeof steps.body === 'object') {
      const names = Object.keys(steps.body as Record<string, unknown>);
      record(`Verification steps completed (${label})`, 'sumsub.requiredIdDocsStatus', names.join(', ') || null);
    } else {
      record(`Verification steps completed (${label})`, `sumsub.requiredIdDocsStatus (HTTP ${steps.status})`, null);
    }
  }

  console.log('\n── PROT-3242 checklist ───────────────────────────────────────');
  for (const f of findings) {
    const mark = f.verdict === 'PRESENT' ? '✓' : f.verdict === 'PARTIAL' ? '~' : '✗';
    console.log(`${mark} ${f.verdict.padEnd(7)} ${f.question}`);
    console.log(`            ${f.source}`);
    console.log(`            ${f.value}`);
  }

  record('AML / sanctions screening of the wallet address', 'Hypernative (not queried by this script)', null, 'MISSING');

  const missing = findings.filter((f) => f.verdict !== 'PRESENT');
  console.log(`\n${findings.length - missing.length}/${findings.length} answerable from code today.`);

  if (outPath) {
    const mark = (v: Verdict) => (v === 'PRESENT' ? 'yes' : v === 'PARTIAL' ? 'partial' : 'no');
    const lines = [
      `# Investor dossier — ${user.id}`,
      '',
      'Contains personal data. Handle accordingly.',
      '',
      `| Field | Value |`,
      `| --- | --- |`,
      `| Privy DID | \`${user.id}\` |`,
      `| Account created | ${iso(user.created_at) ?? '—'} |`,
      `| Vault | \`${vault}\` |`,
      `| Produced | ${new Date().toISOString()} |`,
      '',
      '## Regulator questions (PROT-3242)',
      '',
      '| Answerable | Question | Value | Source |',
      '| --- | --- | --- | --- |',
      ...findings.map((f) => `| ${mark(f.verdict)} | ${f.question} | ${f.value.replace(/\|/g, '\\|')} | \`${f.source}\` |`),
      '',
      `${findings.length - missing.length} of ${findings.length} answerable from code today.`,
      '',
      '## Evidence as returned by each service',
      '',
      ...sources.flatMap(({ title, body }) => [`### ${title}`, '', '```json', JSON.stringify(body, null, 2), '```', '']),
    ];
    writeFileSync(outPath, `${lines.join('\n')}\n`);
    console.log(`wrote ${outPath}`);
  }

  if (csvPath) {
    const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;
    const csv = [
      ['did', 'question', 'verdict', 'source', 'value'].join(','),
      ...findings.map((f) => [user.id, f.question, f.verdict, f.source, f.value].map(esc).join(',')),
    ].join('\n');
    writeFileSync(csvPath, `${csv}\n`);
    console.log(`\nwrote ${csvPath}`);
  }
}

main().catch((error) => {
  console.error(`\nfailed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
