#!/usr/bin/env python3
"""Checks the GitHub settings a shareable build needs (docs/DEPLOYMENT.md, step 6).

Prints only "ok" or what's wrong, never a value: Actions logs are public.
"""
import base64, binascii, json, os, re, subprocess, sys, tempfile, urllib.request

bad = 0


def say(name, problem):
    global bad
    bad += bool(problem)
    print(f"::error::{name}: {problem}" if problem else f"{name}: ok")


def b64len(v):
    try:
        v = v.replace("-", "+").replace("_", "/").rstrip("=")
        return len(base64.b64decode(v + "=" * (-len(v) % 4), validate=True))
    except (binascii.Error, ValueError):
        return None


def public_key(sizes):
    def check(v):
        if "=" in v.rstrip("="):
            return "paste only the part after the first ="
        return None if b64len(v) in sizes else "not a public key of the right length"
    return check


def api(v):
    if v.endswith("/"):
        return "remove the / at the end"
    return None if re.fullmatch(r"https://[a-z0-9.-]+\.[a-z]+", v) else "must look like https://name.duckdns.org"


def firebase(v):
    try:
        d = json.loads(v)
    except ValueError:
        return "not a complete JSON file"
    if "private_key" in d:
        return "this is the SECRET firebase-adminsdk file; use google-services.json instead"
    try:
        names = [c["client_info"]["android_client_info"]["package_name"] for c in d["client"]]
    except (KeyError, TypeError):
        return "not a google-services.json file"
    return None if "app.sky.messenger" in names else "made for another app; the package must be app.sky.messenger"


def main():
    env = {k: os.environ.get(k, "") for k in (
        "SKY_API_URL", "SKY_TRUST_ROOT", "SKY_KT_SIGNING_KEY", "SKY_KT_VRF_KEY",
        "SKY_GOOGLE_SERVICES_JSON", "SKY_ANDROID_KEYSTORE_B64", "SKY_ANDROID_KEYSTORE_PASSWORD", "SKY_ANDROID_KEY_ALIAS")}
    checks = {"SKY_API_URL": api, "SKY_TRUST_ROOT": public_key({33}), "SKY_KT_SIGNING_KEY": public_key({32}),
              "SKY_KT_VRF_KEY": public_key({32}), "SKY_GOOGLE_SERVICES_JSON": firebase}
    for name, v in env.items():
        if not v:
            say(name, "missing")
        elif name in checks:
            say(name, checks[name](v))

    ks, pw, alias = (env[k] for k in ("SKY_ANDROID_KEYSTORE_B64", "SKY_ANDROID_KEYSTORE_PASSWORD", "SKY_ANDROID_KEY_ALIAS"))
    if ks and pw and alias:
        if not b64len("".join(ks.split())):
            say("signing key", "SKY_ANDROID_KEYSTORE_B64 isn't base64")
        else:
            with tempfile.TemporaryDirectory() as d:
                path = os.path.join(d, "k.jks")
                with open(path, "wb") as f:
                    f.write(base64.b64decode("".join(ks.split())))
                r = subprocess.run(["keytool", "-list", "-keystore", path, "-storepass:env", "SKY_ANDROID_KEYSTORE_PASSWORD",
                                    "-alias", alias], capture_output=True, text=True)
            out = r.stdout + r.stderr
            say("signing key", None if r.returncode == 0 and "PrivateKeyEntry" in out
                else "wrong password" if "password was incorrect" in out
                else "no key with that alias" if "does not exist" in out else "the file can't be opened as a keystore")

    if env["SKY_API_URL"] and not api(env["SKY_API_URL"]):
        try:
            with urllib.request.urlopen(env["SKY_API_URL"] + "/healthz", timeout=20) as r:
                say("server", None if r.read(64).strip() == b"ok" else "answered, but not with ok")
        except Exception as e:  # noqa: BLE001 - any failure means the app couldn't connect either
            say("server", f"can't be reached ({type(e).__name__})")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
