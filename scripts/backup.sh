#!/bin/bash
# Cópia diária da base de dados e dos ficheiros carregados. Corre no serviço "backup1" do docker-compose.
# "backup.sh once" faz uma cópia imediata e termina.
set -uo pipefail
umask 077

KEEP_DAYS=${BACKUP_KEEP_DAYS:-14}
HOUR=${BACKUP_HOUR:-5}
export MYSQL_PWD="$DB_PASSWORD"

backup() {
  local name=$1 tmp=".$$.tmp"
  mariadb-dump -h "$DB_HOST" -u "$DB_USER" --single-transaction --no-tablespaces --routines --triggers "$DB_NAME" \
    | gzip > "/backups/db$tmp" || { echo "ERRO: falhou a cópia da base de dados" >&2; return 1; }
  tar -czf "/backups/uploads$tmp" -C /uploads . || { echo "ERRO: falhou a cópia dos ficheiros" >&2; return 1; }
  # A base de dados é renomeada no fim: a sua presença significa que a cópia está completa.
  mv "/backups/uploads$tmp" "/backups/uploads-$name.tar.gz" && mv "/backups/db$tmp" "/backups/db-$name.sql.gz" || return 1
  echo "Cópia concluída: $name"
  # Só apaga cópias antigas depois de uma nova ter corrido bem.
  find /backups -maxdepth 1 -type f \( -name 'db-*.sql.gz' -o -name 'uploads-*.tar.gz' \) -mtime "+$KEEP_DAYS" -delete
}

if [ "${1:-}" = once ]; then
  backup "$(date +%F_%H%M%S)"
  exit
fi

trap 'exit 0' TERM INT
while true; do
  today=$(date +%F)
  if [ ! -e "/backups/db-$today.sql.gz" ]; then
    # Na primeira utilização não espera pela hora marcada.
    if [ "$(date +%-H)" -ge "$HOUR" ] || ! ls /backups/db-*.sql.gz >/dev/null 2>&1; then
      backup "$today"
    fi
  fi
  sleep 600 & wait $!
done
