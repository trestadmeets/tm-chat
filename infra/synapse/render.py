"""Fyller i Synapse-mallarna med värden från miljön. Saknas ett värde avbryts det.

Användning: python render.py <utmapp>
Används både i utveckling och i Docker-avbildningen (bara standardbiblioteket).
"""
import os
import re
import shutil
import sys
from pathlib import Path

here = Path(__file__).resolve().parent
if len(sys.argv) < 2:
    sys.exit("Ange utmapp.")
out = Path(sys.argv[1])

env = {
    "SYNAPSE_DATA_DIR": str(out),
    "SYNAPSE_BIND": "127.0.0.1",
    "SYNAPSE_DB_HOST": "127.0.0.1",
    "SYNAPSE_DB_NAME": "synapse",
    "SYNAPSE_DB_USER": "synapse",
    "MATRIX_BOT_LOCALPART": "trestad",
    "MATRIX_APPSERVICE_URL": "null",
    "SYNAPSE_RC_LOGIN_PER_SECOND": "0.17",
    "SYNAPSE_RC_LOGIN_BURST": "10",
    "SYNAPSE_RC_LOGIN_ADDRESS_PER_SECOND": "5",
    "SYNAPSE_RC_LOGIN_ADDRESS_BURST": "200",
    **{k: v for k, v in os.environ.items() if v},
}
if "MATRIX_SERVER_NAME" in env:
    # Används i en reguljär uttryck i YAML med dubbla citattecken: \\. blir \. för Synapse.
    env.setdefault("MATRIX_SERVER_NAME_REGEX", re.sub(r"([.*+?^${}()|\[\]\\])", r"\\\\\1", env["MATRIX_SERVER_NAME"]))

missing = set()


def fill(text: str) -> str:
    def one(m: re.Match) -> str:
        k = m.group(1)
        if k not in env:
            missing.add(k)
            return ""
        return env[k]

    return re.sub(r"\$\{([A-Z0-9_]+)\}", one, text)


files = {"homeserver.yaml": "homeserver.template.yaml", "appservice.yaml": "appservice.template.yaml"}
rendered = {to: fill((here / src).read_text("utf-8")) for to, src in files.items()}
if missing:
    sys.exit("Saknade värden: " + ", ".join(sorted(missing)))

(out / "media").mkdir(parents=True, exist_ok=True)
for to, text in rendered.items():
    p = out / to
    p.write_text(text, "utf-8")
    p.chmod(0o600)
shutil.copyfile(here / "log.yaml", out / "log.yaml")
print(f"Synapse-konfiguration skriven till {out}")
