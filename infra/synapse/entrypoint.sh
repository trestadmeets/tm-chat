#!/bin/sh
# Skapar konfigurationen i /data, en signeringsnyckel första gången, och startar Synapse.
set -eu
python /trestad/render.py /data
if [ ! -f /data/signing.key ]; then
  python -m synapse.app.homeserver -c /data/homeserver.yaml --generate-keys
fi
chown -R 991:991 /data
exec gosu 991:991 python -m synapse.app.homeserver -c /data/homeserver.yaml
