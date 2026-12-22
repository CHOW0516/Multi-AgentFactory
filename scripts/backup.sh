#!/bin/sh
# PostgreSQL 16 Alpine. Only complete, verified pairs become visible to readers.
set -eu
umask 077
root="${BACKUP_PATH:-/backups}"
docs="${DOCUMENTS_PATH:-/data/documents}"
keep="${BACKUP_KEEP:-72}"

fail() { echo "BACKUP FAILED: $*" >&2; exit 1; }

take_backup() (
    case "$keep" in ''|0*|*[!0-9]*) fail "BACKUP_KEEP must be a positive integer";; esac
    [ "$keep" -le 1000000 ] || fail "BACKUP_KEEP is too large"
    [ -d "$docs" ] || fail "document volume unavailable"
    mkdir -p "$root"
    exec 9>"$root/.backup.lock"
    flock -n 9 || fail "another backup is running"
    stage=$(mktemp -d "$root/.building.XXXXXX")
    trap 'rm -rf "$stage"' EXIT
    stamp=$(date -u +%Y%m%d-%H%M%S)
    name="${1:-factory}-$stamp-${stage##*.}"
    # A healthy PostgreSQL server can still be empty while migrations are starting.
    revision=$(psql -X -qAt -v ON_ERROR_STOP=1 -c 'SELECT version_num FROM alembic_version')
    [ -n "$revision" ] || fail "database not initialized"
    psql -X -qAt -v ON_ERROR_STOP=1 -c \
        'SELECT file_path FROM source_documents WHERE coalesce(octet_length(file_content),0)=0' > "$stage/required"
    pg_dump --format=custom --file="$stage/factory.dump"
    pg_restore --file=/dev/null --exit-on-error "$stage/factory.dump"
    tar -czf "$stage/documents.tar.gz" -C "$docs" .
    gzip -t "$stage/documents.tar.gz"
    tar -tzf "$stage/documents.tar.gz" > "$stage/names"
    while IFS= read -r path; do
        case "$path" in ''|.*|*/*|*[!A-Za-z0-9_.-]*) fail "invalid legacy document path";; esac
        [ -s "$docs/$path" ] && grep -qxF "./$path" "$stage/names" || fail "original missing from storage: $path"
    done < "$stage/required"
    rm "$stage/required" "$stage/names"
    (cd "$stage" && sha256sum factory.dump documents.tar.gz > SHA256SUMS && sha256sum -c SHA256SUMS)
    [ ! -e "$root/$name" ] || fail "duplicate snapshot name"
    mv "$stage" "$root/$name"
    trap - EXIT
    echo "Backup complete: $name (UTC)"
    # Never rotate legacy files, incomplete snapshots or pre-restore safety copies.
    [ "${1:-factory}" = factory ] || exit 0
    cd "$root"
    for dir in factory-????????-??????-??????; do
        [ ! -L "$dir" ] || continue
        echo "$dir" | grep -Eq '^factory-[0-9]{8}-[0-9]{6}-[A-Za-z0-9]{6}$' || continue
        [ -f "$dir/SHA256SUMS" ] && [ -f "$dir/factory.dump" ] && [ -f "$dir/documents.tar.gz" ] || continue
        printf '%s\n' "$dir"
    done | sort -r | tail -n "+$((keep + 1))" | while IFS= read -r old; do
        [ "$old" != "$name" ] || continue
        rm -f "$old/factory.dump" "$old/documents.tar.gz" "$old/SHA256SUMS"
        rmdir "$old"
    done
)

case "${1:-once}" in
    once) take_backup ;;
    safety) take_backup safety ;;
    schedule)
        cron_line="${BACKUP_CRON:-0 * * * *}"
        printf '%s\n' "$cron_line" | grep -Eq '^[0-9*/, -]+$' || fail "invalid numeric cron schedule"
        # BusyBox crond inherits the container environment. Never turn secrets into shell code.
        echo "$cron_line /bin/sh /scripts/backup.sh once >> /proc/1/fd/1 2>&1" > /etc/crontabs/root
        take_backup
        exec crond -f -l 8
        ;;
    *) echo "usage: backup.sh once|schedule|safety" >&2; exit 2 ;;
esac
