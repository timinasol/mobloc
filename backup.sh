#!/usr/bin/env bash
# Backup do banco e dos arquivos de mídia. Mantém os últimos 14 por padrão.
#   ./backup.sh                  (ou pelo cron: 0 3 * * * /caminho/backup.sh)
#   MANTER=30 DESTINO=/mnt/backup ./backup.sh
# Restaurar o banco:  gunzip -c banco-XXXX.sql.gz | docker compose exec -T postgres psql -U atendimento atendimento
# Restaurar a mídia:  docker compose exec -T api tar -xzf - -C /data < midia-XXXX.tar.gz
set -euo pipefail
cd "$(dirname "$0")"
DESTINO=${DESTINO:-./backups}
MANTER=${MANTER:-14}
QUANDO=$(date +%Y%m%d-%H%M%S)
mkdir -p "$DESTINO"
umask 077

docker compose exec -T postgres pg_dump -U atendimento --clean --if-exists atendimento | gzip > "$DESTINO/banco-$QUANDO.sql.gz"
docker compose exec -T api tar -czf - -C /data media > "$DESTINO/midia-$QUANDO.tar.gz"
cp .env "$DESTINO/env-$QUANDO" # contém a APP_ENCRYPTION_KEY, sem ela os tokens não são recuperáveis

for padrao in 'banco-*.sql.gz' 'midia-*.tar.gz' 'env-*'; do
  find "$DESTINO" -maxdepth 1 -name "$padrao" -type f | sort -r | tail -n +"$((MANTER + 1))" | xargs -r rm -f
done
echo "backup ok: $DESTINO ($(du -sh "$DESTINO" | cut -f1))"
