#!/usr/bin/env bash
# Ambiente de DEMONSTRAÇÃO: dados fictícios, logins prontos e simulador de cliente.
# Nenhuma conta da Meta é necessária e nada sai para o WhatsApp real.
#
#   ./demo.sh             sobe (ou atualiza) a demonstração e carrega os dados
#   ./demo.sh restaurar   volta os dados ao estado inicial (antes de cada apresentação)
#   ./demo.sh parar       desliga a demonstração (os dados ficam guardados)
#   ./demo.sh apagar      desliga e apaga tudo da demonstração
#
# No seu computador: DOMINIO=localhost (abre em https://localhost; aceite o aviso do certificado).
# Numa VPS: use um subdomínio próprio, ex.: demo.suaempresa.com.br, apontando para ela.
# Pode rodar na mesma máquina que a produção? Não: as duas usam as portas 80/443.
set -euo pipefail
cd "$(dirname "$0")"

verde() { printf '\033[32m%s\033[0m\n' "$*"; }
erro() { printf '\033[31mERRO: %s\033[0m\n' "$*" >&2; exit 1; }

export COMPOSE_PROJECT_NAME=atendimento-demo
export COMPOSE_FILE=${COMPOSE_FILE:-docker-compose.yml:docker-compose.demo.yml}
dc() { docker compose --env-file .env.demo "$@"; }

command -v docker >/dev/null 2>&1 || erro "instale o Docker antes (curl -fsSL https://get.docker.com | sh)"

case "${1:-subir}" in
  parar)     dc down; verde "Demonstração desligada."; exit 0 ;;
  apagar)    dc down -v; rm -f .env.demo; verde "Demonstração apagada."; exit 0 ;;
  restaurar) dc exec -T api node dist/cli.js reset-demo; exit 0 ;;
  subir)     ;;
  *)         erro "uso: ./demo.sh [subir|restaurar|parar|apagar]" ;;
esac

if [ ! -f .env.demo ]; then
  if [ -z "${DOMINIO:-}" ]; then read -rp "Domínio da demonstração [localhost]: " DOMINIO || true; fi
  DOMINIO=${DOMINIO:-localhost}
  umask 077
  cat > .env.demo <<EOF
# Demonstração, gerado por demo.sh em $(date -Iseconds)
DOMAIN=$DOMINIO
POSTGRES_PASSWORD=$(openssl rand -hex 16)
JWT_SECRET=$(openssl rand -hex 32)
APP_ENCRYPTION_KEY=$(openssl rand -base64 32)
META_APP_SECRET=$(openssl rand -hex 16)
META_VERIFY_TOKEN=demo
DEMO_PASSWORD=${DEMO_PASSWORD:-demo1234}
EOF
  NOVO=1
fi
DOMINIO=$(grep '^DOMAIN=' .env.demo | cut -d= -f2-)

if [ "${INSTALAR_SEM_BUILD:-}" = "1" ]; then dc up -d; else dc up -d --build; fi
echo -n "Aguardando a API"
for _ in $(seq 1 60); do
  dc exec -T api node -e "fetch('http://localhost:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null && break
  echo -n "."; sleep 2
done
echo
dc exec -T api node -e "fetch('http://localhost:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" \
  || erro "a API não respondeu. Veja: COMPOSE_PROJECT_NAME=atendimento-demo docker compose logs api"

if [ -n "${NOVO:-}" ] || [ "$(dc exec -T postgres psql -U atendimento -Atc 'SELECT count(*) FROM users')" = "0" ]; then
  dc exec -T api node dist/cli.js reset-demo
fi

SENHA=$(grep '^DEMO_PASSWORD=' .env.demo | cut -d= -f2-)
cat <<EOF

$(verde "Demonstração no ar: https://$DOMINIO")

  Entre com um clique na tela de login, ou use (senha de todos: $SENHA):
    Administrador   admin@demo.com.br
    Supervisora     supervisor@demo.com.br
    Atendentes      ana@demo.com.br · bruno@demo.com.br · carla@demo.com.br

  Roteiro sugerido:
    1. Entre como Ana numa janela e como Administrador em outra (janela anônima).
    2. No Administrador, abra "▶ Demonstração" e dispare os cenários: as mensagens chegam para a Ana em tempo real.
    3. Mostre templates, atalhos (digite / na conversa), etiquetas, transferência e a aba API.
    4. Antes da próxima apresentação: ./demo.sh restaurar
EOF
