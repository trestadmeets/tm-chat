#!/bin/sh
# Skapar Synapses databasroll och databas (C-sortering, som Synapse kräver). Kan köras om.
set -eu
psql -v ON_ERROR_STOP=1 -v pw="$SYNAPSE_DB_PASSWORD" <<'SQL'
SELECT 'CREATE ROLE synapse LOGIN' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'synapse')\gexec
ALTER ROLE synapse WITH LOGIN PASSWORD :'pw';
SELECT 'CREATE DATABASE synapse OWNER synapse ENCODING ''UTF8'' LC_COLLATE ''C'' LC_CTYPE ''C'' TEMPLATE template0'
  WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'synapse')\gexec
SQL
