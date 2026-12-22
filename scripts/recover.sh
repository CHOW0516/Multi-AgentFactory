#!/bin/sh
# Used by the recovery service. Never run an untrusted database dump.
set -eu
umask 077
root="${BACKUP_PATH:-/backups}"
docs="${DOCUMENTS_PATH:-/data/documents}"
action="${1:-}"
name="${2:-}"
fail() { echo "RECOVERY FAILED: $*" >&2; exit 1; }
case "$action" in
    verify) ;;
    replace|into-empty) [ "${3:-}" = --yes ] || fail "restore needs --yes" ;;
    *) fail "use verify, into-empty or replace" ;;
esac
[ -n "${PGDATABASE:-}" ] || fail "missing target database"
case "$name" in ''|*[!A-Za-z0-9_.-]*) fail "invalid snapshot name";; esac
stage=$(mktemp -d)
scratch=""
cleanup() {
    if [ -n "$scratch" ]; then
        dropdb --maintenance-db=postgres "$scratch" || echo "Remove scratch database $scratch manually" >&2
    fi
    rm -rf "$stage"
}
trap cleanup EXIT
cd "$stage"
if echo "$name" | grep -Eq '^(factory|safety)-[0-9]{8}-[0-9]{6}-[A-Za-z0-9]{6}$'; then
    for part in SHA256SUMS factory.dump documents.tar.gz; do
        cp "$root/$name/$part" .
    done
    sha256sum factory.dump documents.tar.gz > actual
    cmp SHA256SUMS actual || fail "snapshot checksum mismatch"
elif echo "$name" | grep -Eq '^factory-[0-9]{8}-[0-9]{6}\.dump$'; then
    echo "Legacy pair: no original checksums. Use only a trusted backup." >&2
    stamp=${name#factory-}
    cp "$root/$name" factory.dump
    cp "$root/documents-${stamp%.dump}.tar.gz" documents.tar.gz
else
    fail "invalid snapshot name"
fi
gzip -t documents.tar.gz
tar -tzf documents.tar.gz > names
tar -tvzf documents.tar.gz > details
# Factory Commit creates flat, uniquely named regular files, never links or subdirectories.
if grep -Ev '^(\./)?([a-zA-Z0-9][a-zA-Z0-9_.-]*)?$' names || grep -Ev '^[-d]' details; then
    fail "unsupported archive entry"
fi
mkdir files
tar -xzf documents.tar.gz -C files
candidate="fc_recovery_${stage##*.}"
candidate=$(echo "$candidate" | tr '[:upper:]' '[:lower:]')
[ "$candidate" != "$PGDATABASE" ] || fail "target name collision"
createdb --maintenance-db=postgres "$candidate"
scratch=$candidate
sql() { psql -X -qAt -v ON_ERROR_STOP=1 --dbname="$1" -c "$2"; }
pg_restore --single-transaction --exit-on-error --no-owner --no-privileges --dbname="$scratch" factory.dump
revision=$(sql "$scratch" "SELECT version_num FROM alembic_version")
[ -n "$revision" ] || fail "missing schema version"
sql "$scratch" "SELECT count(*) || ' orders' FROM orders"
# Legacy dumps before migration 0017 contain file paths only.
if [ "$(sql "$scratch" "SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='source_documents' AND column_name='file_content'")" = 1 ]; then
    digest="CASE WHEN octet_length(file_content)>0 THEN encode(sha256(file_content),'hex') ELSE '-' END"
else
    digest="'-'"
fi
sql "$scratch" "SELECT file_path, $digest FROM source_documents" > originals
while IFS='|' read -r path expected; do
    case "$path" in ''|.*|*/*|*[!A-Za-z0-9_.-]*) fail "invalid document path";; esac
    if [ -s "files/$path" ]; then
        if [ "$expected" != "-" ]; then
            actual=$(sha256sum "files/$path")
            [ "${actual%% *}" = "$expected" ] || fail "database and archive disagree for $path"
        fi
    elif [ "$expected" = "-" ] || [ -e "files/$path" ]; then
        fail "missing or empty original: $path"
    fi
done < originals
echo "Verified $name, schema $revision, $(wc -l < originals) source documents."
[ "$action" != verify ] || exit 0
[ -d "$docs" ] || fail "document volume unavailable"
set --
if [ "$action" = into-empty ]; then
    [ "$(sql "$PGDATABASE" "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema'")" = 0 ] ||
        fail "target database is not empty"
    [ -z "$(ls -A "$docs")" ] || fail "target document volume is not empty"
else
    [ "$(sql "$PGDATABASE" 'SELECT version_num FROM alembic_version')" = "$revision" ] ||
        fail "schema mismatch: recover in a separate stack at the matching version"
    set -- --clean --if-exists
fi
# UUID paths are immutable. Stage only missing originals, leaving existing files untouched.
for source in files/*; do
    [ -e "$source" ] || continue
    dest="$docs/${source##*/}"
    [ ! -L "$dest" ] || fail "unexpected document link"
    if [ -e "$dest" ]; then
        cmp "$source" "$dest" || fail "conflicting cache file $dest"
    else
        tmp=$(mktemp "$docs/.recover.XXXXXX")
        cp "$source" "$tmp" && mv "$tmp" "$dest" || { rm -f "$tmp"; fail "document copy failed"; }
    fi
done
pg_restore "$@" --no-owner --no-privileges --exit-on-error --single-transaction \
    --dbname="$PGDATABASE" factory.dump
echo "Database restored from $name."
