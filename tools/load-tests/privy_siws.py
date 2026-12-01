"""Sign in to Privy as a test wallet (Sign-In With Solana), no browser, no email, no KYC.

Each test user is just an ed25519 keypair. Signing in with it creates the Privy user on first use
(with that wallet linked) and returns an access token, so tokens can be minted whenever needed.

Pure Python on purpose so it runs on ALT engines without extra packages. The ed25519 code is the
RFC 8032 reference algorithm; it's slow (~ms per signature) but we sign once per user per hour.

CLI:
  python privy_siws.py create --count 200 --app-id <privy app id> --origin https://app.preprod.mainnet.corda.xyz > wallets.json
  python privy_siws.py check  --app-id <privy app id> --origin https://app.preprod.mainnet.corda.xyz --file wallets.json
  PRIVY_APP_SECRET=... python privy_siws.py delete --app-id <privy app id> --file wallets.json
"""

import argparse
import base64
import datetime
import hashlib
import json
import os
import sys
import time

import requests

PRIVY_AUTH = "https://auth.privy.io/api/v1"

# --- base58 -------------------------------------------------------------------------------------

_B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"


def b58encode(b: bytes) -> str:
    n = int.from_bytes(b, "big")
    out = ""
    while n:
        n, r = divmod(n, 58)
        out = _B58[r] + out
    pad = len(b) - len(b.lstrip(b"\0"))
    return "1" * pad + out


def b58decode(s: str) -> bytes:
    n = 0
    for c in s:
        n = n * 58 + _B58.index(c)
    pad = len(s) - len(s.lstrip("1"))
    body = n.to_bytes((n.bit_length() + 7) // 8, "big") if n else b""
    return b"\0" * pad + body


# --- ed25519 (RFC 8032) ---------------------------------------------------------------------------

_P = 2**255 - 19
_L = 2**252 + 27742317777372353535851937790883648493
_D = -121665 * pow(121666, _P - 2, _P) % _P
_I = pow(2, (_P - 1) // 4, _P)


def _inv(x):
    return pow(x, _P - 2, _P)


def _xrecover(y):
    xx = (y * y - 1) * _inv(_D * y * y + 1)
    x = pow(xx, (_P + 3) // 8, _P)
    if (x * x - xx) % _P:
        x = x * _I % _P
    if x % 2:
        x = _P - x
    return x


_BY = 4 * _inv(5) % _P
_BX = _xrecover(_BY)
_B = (_BX, _BY, 1, _BX * _BY % _P)


def _add(p, q):
    x1, y1, z1, t1 = p
    x2, y2, z2, t2 = q
    a = (y1 - x1) * (y2 - x2) % _P
    b = (y1 + x1) * (y2 + x2) % _P
    c = t1 * 2 * _D * t2 % _P
    d = z1 * 2 * z2 % _P
    e, f, g, h = b - a, d - c, d + c, b + a
    return (e * f % _P, g * h % _P, f * g % _P, e * h % _P)


def _mul(s, p):
    q = (0, 1, 1, 0)
    while s:
        if s & 1:
            q = _add(q, p)
        p = _add(p, p)
        s >>= 1
    return q


def _encode(p):
    x, y, z, _ = p
    zi = _inv(z)
    x, y = x * zi % _P, y * zi % _P
    return (y | ((x & 1) << 255)).to_bytes(32, "little")


def _expand(seed):
    h = hashlib.sha512(seed).digest()
    a = int.from_bytes(h[:32], "little")
    a &= (1 << 254) - 8
    a |= 1 << 254
    return a, h[32:]


def public_key(seed: bytes) -> bytes:
    a, _ = _expand(seed)
    return _encode(_mul(a, _B))


def sign(seed: bytes, msg: bytes) -> bytes:
    a, prefix = _expand(seed)
    pub = _encode(_mul(a, _B))
    r = int.from_bytes(hashlib.sha512(prefix + msg).digest(), "little") % _L
    big_r = _encode(_mul(r, _B))
    h = int.from_bytes(hashlib.sha512(big_r + pub + msg).digest(), "little") % _L
    s = (r + h * a) % _L
    return big_r + s.to_bytes(32, "little")


# --- Privy SIWS ----------------------------------------------------------------------------------


def wallet_address(seed_b58: str) -> str:
    return b58encode(public_key(b58decode(seed_b58)))


def new_seed() -> str:
    return b58encode(os.urandom(32))


def jwt_exp(token: str) -> int:
    payload = token.split(".")[1]
    payload += "=" * (-len(payload) % 4)
    return int(json.loads(base64.urlsafe_b64decode(payload))["exp"])


def login(seed_b58: str, app_id: str, origin: str, session=None, timeout=15):
    """Sign in (or sign up) as this wallet. Returns (address, access_token, exp, response_body)."""
    http = session or requests
    seed = b58decode(seed_b58)
    address = b58encode(public_key(seed))
    headers = {"privy-app-id": app_id, "Origin": origin, "Content-Type": "application/json"}

    res = http.post(f"{PRIVY_AUTH}/siws/init", headers=headers, json={"address": address}, timeout=timeout)
    res.raise_for_status()
    nonce = res.json()["nonce"]

    # Same message the Privy SDK builds (createSiwsMessage in @privy-io/js-sdk-core).
    domain = origin.split("://", 1)[1]
    issued = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.") + "000Z"
    message = (
        f"{domain} wants you to sign in with your Solana account:\n{address}\n\n"
        f"You are proving you own {address}.\n\n"
        f"URI: {origin}\nVersion: 1\nChain ID: mainnet\nNonce: {nonce}\n"
        f"Issued At: {issued}\nResources:\n- https://privy.io"
    )
    signature = base64.b64encode(sign(seed, message.encode())).decode()
    res = http.post(
        f"{PRIVY_AUTH}/siws/authenticate",
        headers=headers,
        json={
            "message": message,
            "signature": signature,
            "walletClientType": "phantom",
            "connectorType": "solana_adapter",
            "mode": "login-or-sign-up",
        },
        timeout=timeout,
    )
    res.raise_for_status()
    body = res.json()
    token = body["token"]
    return address, token, jwt_exp(token), body


# --- Privy server API (needs the app secret) ---------------------------------------------------


class _NotFound(Exception):
    pass


def _admin(method, path, app_id, secret, json_body=None, timeout=15):
    auth = base64.b64encode(f"{app_id}:{secret}".encode()).decode()
    headers = {"Authorization": f"Basic {auth}", "privy-app-id": app_id, "Content-Type": "application/json"}
    for attempt in range(4):
        res = requests.request(method, f"{PRIVY_AUTH}{path}", headers=headers, json=json_body, timeout=timeout)
        if res.status_code == 404:
            raise _NotFound(path)
        if (res.status_code == 429 or res.status_code >= 500) and attempt < 3:
            time.sleep(2 ** (attempt + 1))
            continue
        res.raise_for_status()
        return res.json() if res.content else None


def delete_user(wallet, did, app_id, secret):
    """Delete the Privy user for this wallet. Returns the DID deleted, or None if it was already gone."""
    try:
        if not did:
            did = _admin("POST", "/users/wallet/address", app_id, secret, {"address": wallet})["id"]
        _admin("DELETE", f"/users/{did}", app_id, secret)
    except _NotFound:
        return None
    return did


def _read_wallets(path):
    """Accepts the full `create` output or just a list of seeds."""
    with open(path) as f:
        raw = json.load(f)
    out = []
    for w in raw:
        seed = w if isinstance(w, str) else w["seed"]
        did = None if isinstance(w, str) else w.get("did")
        out.append({"seed": seed, "wallet": wallet_address(seed), "did": did})
    return out


# --- CLI -----------------------------------------------------------------------------------------


def _cli():
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["create", "check", "delete"])
    ap.add_argument("--app-id", required=True)
    ap.add_argument("--origin", help="app origin, for create and check")
    ap.add_argument("--count", type=int, default=10)
    ap.add_argument("--file", help="wallets.json (or a list of seeds) for check and delete")
    ap.add_argument("--pause", type=float, default=0.5, help="seconds between sign-ins")
    args = ap.parse_args()
    if args.cmd in ("create", "check") and not args.origin:
        ap.error(f"{args.cmd} needs --origin")
    if args.cmd in ("check", "delete") and not args.file:
        ap.error(f"{args.cmd} needs --file")

    if args.cmd == "create":
        # Write whatever was created even if a sign-in keeps failing part way through.
        out = []
        try:
            for i in range(args.count):
                seed = new_seed()
                for attempt in range(4):
                    try:
                        address, _, _, body = login(seed, args.app_id, args.origin)
                        break
                    except requests.RequestException as e:
                        if attempt == 3:
                            raise
                        print(f"retrying after {e}", file=sys.stderr)
                        time.sleep(2 ** (attempt + 1))
                out.append({"wallet": address, "seed": seed, "did": body["user"]["id"]})
                print(f"{i + 1}/{args.count} {body['user']['id']} {address}", file=sys.stderr)
                time.sleep(args.pause)
        finally:
            json.dump(out, sys.stdout, indent=1)
    elif args.cmd == "delete":
        # Secret from the env so it stays out of shell history.
        secret = os.environ.get("PRIVY_APP_SECRET", "").strip()
        if not secret:
            sys.exit("PRIVY_APP_SECRET is not set")
        wallets = _read_wallets(args.file)
        failed = []
        for i, w in enumerate(wallets, 1):
            # One user failing mustn't stop the rest: log it and move on.
            try:
                did = delete_user(w["wallet"], w["did"], args.app_id, secret)
                status = f"deleted {did}" if did else "already gone"
            except Exception as e:  # noqa: BLE001
                failed.append(w["wallet"])
                status = f"FAILED {e}"
            print(f"{i}/{len(wallets)} {w['wallet']} {status}", file=sys.stderr)
            time.sleep(args.pause)
        if failed:
            print(f"{len(failed)} of {len(wallets)} failed, re-run to retry them:", file=sys.stderr)
            for wallet in failed:
                print(f"  {wallet}", file=sys.stderr)
            sys.exit(1)
    else:
        with open(args.file) as f:
            wallets = json.load(f)
        for w in wallets:
            address, _, exp, body = login(w["seed"], args.app_id, args.origin)
            mins = (exp - time.time()) / 60
            print(f"ok {body['user']['id']} {address} token valid {mins:.0f} min", file=sys.stderr)
            time.sleep(args.pause)


if __name__ == "__main__":
    _cli()
