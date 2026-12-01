"""Load test for app.corda.xyz. Plan: docs/LOAD_TEST_PLAN.md.

Env:
  LOCUST_HOST          target, e.g. https://app.preprod.mainnet.corda.xyz
  RUN_PROFILE          smoke | load | spike | stress | soak (unset = plain -u/-r/-t)
  ENGINES              ALT engineInstances; each engine runs 1/ENGINES of the profile (default 1)
  PRIVY_APP_ID         the Privy app the target uses (check privyAppId in the page source)
  PRIVY_WALLETS        JSON from `privy_siws.py create`: [{"wallet": ..., "seed": ...}, ...]
  PRIVY_WALLETS_FILE   same, from a file (local runs)

Without test wallets only the anonymous BrowseUser runs.
"""

import itertools
import json
import math
import os
import random
import re
import time

import gevent
import gevent.lock
from locust import HttpUser, LoadTestShape, between, task

from privy_siws import login as privy_login
from privy_siws import wallet_address


def _load_wallets():
    """Accepts the full `create` output or just a list of seeds (Key Vault caps secrets at 25KB)."""
    raw = os.environ.get("PRIVY_WALLETS", "").strip()
    path = os.environ.get("PRIVY_WALLETS_FILE", "").strip()
    if not raw and path:
        with open(path) as f:
            raw = f.read()
    if not raw:
        return []
    out = []
    for w in json.loads(raw):
        seed = w if isinstance(w, str) else w.get("seed")
        if seed:
            out.append({"seed": seed, "wallet": wallet_address(seed)})
    return out


PRIVY_APP_ID = os.environ.get("PRIVY_APP_ID", "").strip()
PRIVY_WALLETS = _load_wallets()
_next_wallet = itertools.count()

# One Privy sign-in per wallet per engine, reused by every virtual user on that wallet until it's
# within 5 min of expiry (tokens last 1h), so long runs keep going without anyone re-harvesting.
_tokens = {}
_token_locks = {}
REFRESH_BEFORE_S = 300


def privy_token(env, seed, origin):
    lock = _token_locks.setdefault(seed, gevent.lock.Semaphore())
    with lock:
        cached = _tokens.get(seed)
        if cached and cached[1] - time.time() > REFRESH_BEFORE_S:
            return cached
        start = time.perf_counter()
        exc = None
        try:
            _, token, exp, _ = privy_login(seed, PRIVY_APP_ID, origin)
            _tokens[seed] = (token, exp)
        except Exception as e:  # noqa: BLE001 - reported to Locust below, then re-raised
            exc = e
        env.events.request.fire(
            request_type="PRIVY",
            name="privy_siws_login",
            response_time=(time.perf_counter() - start) * 1000,
            response_length=0,
            exception=exc,
            context={},
        )
        if exc:
            raise exc
        return _tokens[seed]

LEGAL_PAGES = [
    "/terms-of-service",
    "/privacy-policy",
    "/offering-memorandum",
    "/pricing-supplement",
    "/subscription-agreement",
    "/tokenized-loan-note",
]


def _prepare_client(client):
    # Preprod is behind Cloudflare and redirects GB visitors to /uk-notice-gate until they've read
    # it. ALT engines run in uksouth, so without this every page would just measure the gate.
    client.cookies.set("corda_uk_notice_read", "1")
    # Fixed marker so a Cloudflare WAF skip rule can let the run through bot/rate-limit rules.
    client.headers["x-corda-loadtest"] = "1"

ASSET_RE = re.compile(r'(?:src|href)="(/(?:assets/[^"]+\.(?:js|css)|styles\.css))"')


class BrowseUser(HttpUser):
    """Visitor who never signs in."""

    weight = 60
    wait_time = between(5, 15)

    def on_start(self):
        _prepare_client(self.client)
        # First hit pulls the JS/CSS like a cold browser would; after that it's cached.
        # "/" redirects to /explore, so page_home includes that hop.
        res = self.client.get("/", name="page_home")
        for asset in set(ASSET_RE.findall(res.text or "")):
            self.client.get(asset, name="static")

    @task(4)
    def home(self):
        self.client.get("/", name="page_home")

    @task(4)
    def explore(self):
        self.client.get("/explore", name="page_explore")

    @task(2)
    def legal(self):
        self.client.get(random.choice(LEGAL_PAGES), name="page_legal")

    @task(2)
    def login(self):
        self.client.get("/login", name="page_login")

    @task(1)
    def metadata(self):
        self.client.get("/metadata/epic.json", name="metadata")


class InvestorUser(HttpUser):
    """Signed-in investor. Sits on a page while the UI's polling runs, like the real app."""

    weight = 40
    wait_time = between(2, 8)
    abstract = not (PRIVY_WALLETS and PRIVY_APP_ID)

    def on_start(self):
        w = PRIVY_WALLETS[next(_next_wallet) % len(PRIVY_WALLETS)]
        self.seed, self.wallet = w["seed"], w["wallet"]
        _prepare_client(self.client)
        self.token = None
        self.bearer = {}
        self._ensure_session()

    def _ensure_session(self):
        """Fresh Privy token, swapped for the corda_session cookie whenever the token changes."""
        token, _ = privy_token(self.environment, self.seed, self.host)
        if token == self.token:
            return
        self.token = token
        self.bearer = {"Authorization": f"Bearer {token}"}
        with self.client.post(
            "/api/auth/session", headers=self.bearer, name="api_auth_session", catch_response=True
        ) as res:
            if res.status_code != 200:
                res.failure(f"session exchange failed: {res.status_code} {res.text[:80]}")

    def _dwell(self, seconds, polls):
        """Run each (interval_s, fn) poll on its interval for `seconds`, first call immediately."""
        start = time.monotonic()
        due = [0.0] * len(polls)
        while time.monotonic() - start < seconds:
            now = time.monotonic() - start
            for i, (interval, fn) in enumerate(polls):
                if now >= due[i]:
                    fn()
                    due[i] = now + interval
            gevent.sleep(0.5)

    # Polls, intervals match the hooks in apps/corda-rr/src.
    def _wallet_balances(self):
        self.client.get(f"/api/wallet-balances?owner={self.wallet}", name="api_wallet_balances")

    def _deposits(self):
        self.client.get(
            f"/api/investor-deposits?investor={self.wallet}",
            headers=self.bearer,
            name="api_investor_deposits",
        )

    def _redemptions(self):
        self.client.get(
            f"/api/investor-redemptions?investor={self.wallet}",
            headers=self.bearer,
            name="api_investor_redemptions",
        )

    def _pnl(self):
        self.client.get(
            f"/api/investor-pnl?investor={self.wallet}", headers=self.bearer, name="api_investor_pnl"
        )

    def _rewards(self):
        self._get_rewards(f"/api/rewards/points?address={self.wallet}", "api_rewards_points")

    def _get_rewards(self, path, name):
        # Preprod has rewards switched off and answers 503 rewards_unconfigured, which the UI
        # handles. Don't let that count as an error.
        with self.client.get(path, name=name, catch_response=True) as res:
            if res.status_code == 503 and "rewards_unconfigured" in res.text:
                res.success()

    def _history(self):
        self.client.get(
            f"/api/portfolio-history?investor={self.wallet}&limit=200",
            headers=self.bearer,
            name="api_portfolio_history",
        )

    @task(4)
    def vault(self):
        self._ensure_session()
        self.client.get("/vault", name="page_vault")
        self.client.get("/api/vault-accounts", name="api_vault_accounts")
        self._dwell(random.uniform(30, 90), [(10, self._wallet_balances)])

    @task(4)
    def portfolio(self):
        self._ensure_session()
        self.client.get("/portfolio", name="page_portfolio")
        self._dwell(
            random.uniform(30, 90),
            [(5, self._deposits), (5, self._redemptions), (30, self._pnl), (60, self._rewards)],
        )

    @task(2)
    def transactions(self):
        self._ensure_session()
        self.client.get("/portfolio/transactions", name="page_transactions")
        self._dwell(random.uniform(20, 60), [(4, self._history)])

    @task(1)
    def leaderboard(self):
        self._get_rewards("/api/rewards/leaderboard?page=1&pageSize=25", "api_rewards_leaderboard")


# (end_time_s, users, spawn_rate). Shape stops after the last stage.
PROFILES = {
    "smoke": [(300, 5, 1)],
    "load": [(300, 500, 2), (2100, 500, 2)],
    "spike": [(300, 100, 1), (960, 1500, 25), (1260, 100, 25)],
    "stress": [(600, 500, 5), (1200, 1000, 5), (1800, 2000, 10), (2400, 4000, 20)],
    "soak": [(300, 500, 2), (7500, 500, 2)],
}

PROFILE = os.environ.get("RUN_PROFILE", "").strip()

# ALT runs a separate Locust (LocalRunner) on every engine, so a shape in the script would run in
# full on each one. Profiles are totals; each engine takes its share. Keep ENGINES equal to
# engineInstances in the config.
ENGINES = max(1, int(os.environ.get("ENGINES", "1")))

if PROFILE:
    if PROFILE not in PROFILES:
        raise SystemExit(f"unknown RUN_PROFILE {PROFILE!r}, expected one of {sorted(PROFILES)}")

    class ProfileShape(LoadTestShape):
        stages = PROFILES[PROFILE]

        def tick(self):
            t = self.get_run_time()
            for end, users, rate in self.stages:
                if t < end:
                    return math.ceil(users / ENGINES), rate / ENGINES
            return None
