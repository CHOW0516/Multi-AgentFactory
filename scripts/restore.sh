#!/bin/sh
# Run in a POSIX shell from the project. COMPOSE_PROJECT_NAME selects the deployment.
set -eu
cd "$(dirname "$0")/.."
recovery() { docker compose run --rm --no-deps -T recovery "$@"; }
if [ "$#" -eq 0 ]; then
    docker compose run --rm --no-deps -T --entrypoint sh recovery -c '
        cd /backups
        for item in factory-* safety-*; do
            if [ -f "$item/SHA256SUMS" ] || [ -f "$item" ]; then echo "$item"; fi
        done | sort -r'
    exit 0
fi

name=$1
case "${2:-}" in
    --verify) recovery verify "$name"; exit 0 ;;
    --yes) ;;
    *) echo "Use $0 <name> --verify to rehearse, or --yes to REPLACE data and purge pending work." >&2; exit 2 ;;
esac
# Validate before downtime. The replacement container checks its own staged copy again.
recovery verify "$name"
running=$(docker compose ps --services --status running)
echo "$running" | grep -qx rabbitmq || { echo "Start RabbitMQ before recovery." >&2; exit 1; }
set --
for service in api orchestrator agent-order agent-material agent-planning agent-quality agent-monitoring agent-maintenance workers simulator plc-adapter backup; do
    if echo "$running" | grep -qx "$service"; then set -- "$@" "$service"; fi
done
if [ "$#" -gt 0 ]; then
    echo "Stopping: $*"
    docker compose stop "$@"
fi
trap 'echo "Recovery interrupted. Inspect database and queues before restarting: $*" >&2' EXIT
# Preserve the state immediately before replacement outside normal rotation.
docker compose run --rm --no-deps -T backup safety
recovery replace "$name" --yes
queues=$(docker compose exec -T rabbitmq rabbitmqctl -q list_queues name)
for queue in $queues; do
    case "$queue" in
        agent.*|orchestrator.*|monitoring.*)
            docker compose exec -T rabbitmq rabbitmqctl -q purge_queue "$queue" >/dev/null ;;
    esac
done
if [ "$#" -gt 0 ]; then docker compose start "$@"; fi
trap - EXIT
echo "Restore finished. Reconcile external sends and physical stock against the recovery time."
