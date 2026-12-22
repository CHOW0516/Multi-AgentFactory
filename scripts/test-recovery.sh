#!/bin/sh
# Offline drill. Run as the postgres user in a disposable postgres:16-alpine container.
set -eu
work=$(mktemp -d)
export PGDATA="$work/pg" PGHOST="$work" PGUSER=postgres PGDATABASE=drill
export BACKUP_PATH="$work/backups" DOCUMENTS_PATH="$work/docs" BACKUP_KEEP=2
mkdir "$DOCUMENTS_PATH"
initdb -A trust -D "$PGDATA" >/dev/null
pg_ctl -D "$PGDATA" -l "$work/db.log" -o "-k $work -c listen_addresses=''" -w start
trap 'pg_ctl -D "$PGDATA" -m fast -w stop' EXIT
createdb --maintenance-db=postgres drill
sql() { psql -X -qAt -v ON_ERROR_STOP=1 -c "$1"; }
backup() { sh ./scripts/backup.sh once; }
recover() { sh ./scripts/recover.sh "$@"; }
reject() { if "$@"; then echo "Expected failure: $*" >&2; exit 1; fi; }
sql "CREATE TABLE alembic_version(version_num text);
     INSERT INTO alembic_version VALUES ('0017');
     CREATE TABLE source_documents(id int PRIMARY KEY, file_path text, file_content bytea);
     INSERT INTO source_documents VALUES (1, 'po.pdf', 'original'), (2, 'drawing.pdf', NULL), (3, 'cold.pdf', 'cold');
     CREATE TABLE orders(id int PRIMARY KEY, document_id int REFERENCES source_documents);
     INSERT INTO orders VALUES (400, 1);
     CREATE TABLE reservations(order_id int REFERENCES orders, qty int);
     INSERT INTO reservations VALUES (400, 40);
     CREATE TABLE audit_log(action text);
     INSERT INTO audit_log VALUES ('reviewed')"
printf original > "$DOCUMENTS_PATH/po.pdf"
printf legacy > "$DOCUMENTS_PATH/drawing.pdf"
backup
set -- "$BACKUP_PATH"/factory-*
name=${1##*/}
snapshot=$1
recover verify "$name"
reject recover into-empty "$name" --yes
createdb --maintenance-db=postgres drill_empty
mkdir "$work/fresh"
PGDATABASE=drill_empty DOCUMENTS_PATH="$work/fresh" recover into-empty "$name" --yes
cmp "$work/fresh/drawing.pdf" "$DOCUMENTS_PATH/drawing.pdf"
[ "$(psql -X -qAt -d drill_empty -c 'SELECT qty FROM reservations')" = 40 ]
sql "UPDATE reservations SET qty=99; DELETE FROM audit_log"
mv "$DOCUMENTS_PATH" "$work/old"
reject backup
mkdir "$DOCUMENTS_PATH"
reject backup
mv "$snapshot/documents.tar.gz" "$work/away"
reject recover replace "$name" --yes
mv "$work/away" "$snapshot/documents.tar.gz"
cp "$snapshot/factory.dump" "$work/good"
printf damage >> "$snapshot/factory.dump"
reject recover replace "$name" --yes
cp "$work/good" "$snapshot/factory.dump"
[ "$(sql 'SELECT qty FROM reservations')" = 99 ]
reject recover replace "$name"
recover replace "$name" --yes
[ "$(sql 'SELECT qty FROM reservations JOIN orders ON orders.id=order_id WHERE document_id=1')" = 40 ]
[ "$(sql 'SELECT action FROM audit_log')" = reviewed ]
[ "$(sql "SELECT convert_from(file_content,'UTF8') FROM source_documents WHERE id=3")" = cold ]
cmp "$DOCUMENTS_PATH/po.pdf" "$work/old/po.pdf"
cmp "$DOCUMENTS_PATH/drawing.pdf" "$work/old/drawing.pdf"
cp "$snapshot/factory.dump" "$BACKUP_PATH/factory-20261201-000000.dump"
cp "$snapshot/documents.tar.gz" "$BACKUP_PATH/documents-20261201-000000.tar.gz"
recover verify factory-20261201-000000.dump
printf mismatch > "$DOCUMENTS_PATH/po.pdf"
reject recover replace "$name" --yes
cp "$work/old/po.pdf" "$DOCUMENTS_PATH/po.pdf"
BACKUP_KEEP=0 reject backup
sleep 1
backup
sleep 1
backup
[ ! -d "$snapshot" ]
[ -f "$BACKUP_PATH/factory-20261201-000000.dump" ]
[ "$(sql "SELECT count(*) FROM pg_database WHERE datname LIKE 'fc_recovery_%'")" = 0 ]
echo "Recovery drill passed."
