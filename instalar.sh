#!/usr/bin/env bash
# Instalador do Atendimento WhatsApp numa VPS Linux (Ubuntu/Debian).
#   sudo ./instalar.sh
# Pode rodar de novo com segurança: não sobrescreve o .env nem os dados existentes.
# Respostas podem vir de variáveis de ambiente (instalação automatizada):
#   DOMINIO, ADMIN_NOME, ADMIN_EMAIL, ADMIN_SENHA, META_APP_SECRET, META_VERIFY_TOKEN,
#   NUMERO_NOME, NUMERO_TELEFONE, PHONE_NUMBER_ID, WABA_ID, META_ACCESS_TOKEN
set -euo pipefail
cd "$(dirname "$0")"

verde() { printf '\033[32m%s\033[0m\n' "$*"; }
amarelo() { printf '\033[33m%s\033[0m\n' "$*"; }
erro() { printf '\033[31mERRO: %s\033[0m\n' "$*" >&2; exit 1; }
pergunta() { # pergunta VAR "texto" [padrão] [secreto]
  local var=$1 texto=$2 padrao=${3:-} secreto=${4:-}
  if [ -n "${!var:-}" ]; then return; fi
  local resp=""
  if [ -n "$secreto" ]; then read -rsp "$texto: " resp || true; echo; else read -rp "$texto${padrao:+ [$padrao]}: " resp || true; fi
  printf -v "$var" '%s' "${resp:-$padrao}"
}

echo "== Atendimento WhatsApp: instalação =="

# 1) Docker
if ! command -v docker >/dev/null 2>&1; then
  amarelo "Docker não encontrado. Instalando pelo script oficial (get.docker.com)…"
  [ "$(id -u)" -eq 0 ] || erro "rode com sudo para instalar o Docker"
  curl -fsSL https://get.docker.com | sh
fi
docker compose version >/dev/null 2>&1 || erro "o plugin 'docker compose' não está disponível"
verde "✓ Docker pronto"

# 2) Configuração (.env)
if [ -f .env ]; then
  verde "✓ .env já existe; mantendo a configuração atual"
  # shellcheck disable=SC1091
  set -a; . ./.env; set +a
  DOMINIO=${DOMINIO:-$DOMAIN}
else
  pergunta DOMINIO "Domínio do sistema (ex.: atendimento.suaempresa.com.br)"
  [ -n "$DOMINIO" ] || erro "domínio é obrigatório"
  pergunta META_APP_SECRET "Chave secreta do app da Meta (developers.facebook.com → Configurações do app → Básico)" "" secreto
  [ -n "$META_APP_SECRET" ] || erro "a chave secreta do app é obrigatória"
  pergunta META_VERIFY_TOKEN "Token de verificação do webhook (texto livre)" "$(openssl rand -hex 12)"
  umask 077
  cat > .env <<EOF
# Gerado por instalar.sh em $(date -Iseconds). Guarde uma cópia em local seguro.
DOMAIN=$DOMINIO
POSTGRES_PASSWORD=$(openssl rand -hex 24)
JWT_SECRET=$(openssl rand -hex 32)
# NÃO PERCA esta chave: sem ela os tokens da Meta salvos não podem ser lidos
APP_ENCRYPTION_KEY=$(openssl rand -base64 32)
META_APP_SECRET=$META_APP_SECRET
META_VERIFY_TOKEN=$META_VERIFY_TOKEN
META_GRAPH_VERSION=v23.0
EOF
  verde "✓ .env criado (senhas e chaves geradas automaticamente)"
fi

# 3) DNS (aviso, não bloqueia)
IP_PUBLICO=$(curl -fsS --max-time 5 https://api.ipify.org 2>/dev/null || true)
IP_DNS=$(getent hosts "$DOMINIO" 2>/dev/null | awk '{print $1; exit}' || true)
if [ -n "$IP_PUBLICO" ] && [ "$IP_DNS" != "$IP_PUBLICO" ]; then
  amarelo "⚠ $DOMINIO aponta para '${IP_DNS:-nada}', mas este servidor é $IP_PUBLICO."
  amarelo "  O HTTPS só funciona depois que o DNS apontar para cá (registro A). Pode continuar e corrigir depois."
fi

# 4) Subir os serviços
if [ "${INSTALAR_SEM_BUILD:-}" = "1" ]; then docker compose up -d; else docker compose up -d --build; fi
echo -n "Aguardando a API ficar pronta"
for _ in $(seq 1 60); do
  if docker compose exec -T api node -e "fetch('http://localhost:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; then
    echo; verde "✓ API no ar (banco migrado)"; break
  fi
  echo -n "."; sleep 2
done
docker compose exec -T api node -e "fetch('http://localhost:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" \
  || erro "a API não respondeu. Veja: docker compose logs api"

# 5) Administrador
TEM_ADMIN=$(docker compose exec -T postgres psql -U atendimento -Atc "SELECT count(*) FROM users WHERE role = 'admin'")
if [ "$TEM_ADMIN" = "0" ]; then
  pergunta ADMIN_NOME "Nome do administrador"
  pergunta ADMIN_EMAIL "E-mail do administrador"
  pergunta ADMIN_SENHA "Senha do administrador (mín. 8)" "" secreto
  [ ${#ADMIN_SENHA} -ge 8 ] || erro "a senha precisa de pelo menos 8 caracteres"
  docker compose exec -T api node dist/cli.js create-admin --name "$ADMIN_NOME" --email "$ADMIN_EMAIL" --password "$ADMIN_SENHA" >/dev/null
  docker compose exec -T api node dist/cli.js create-department --name Atendimento >/dev/null
  verde "✓ Administrador $ADMIN_EMAIL criado (e o departamento 'Atendimento')"
else
  verde "✓ Já existe administrador"
fi

# 6) Número do WhatsApp (opcional)
TEM_NUMERO=$(docker compose exec -T postgres psql -U atendimento -Atc "SELECT count(*) FROM whatsapp_numbers WHERE is_active")
if [ "$TEM_NUMERO" = "0" ]; then
  pergunta CADASTRAR "Cadastrar o número do WhatsApp agora? (s/n)" "s"
  if [ "${CADASTRAR:-s}" = "s" ]; then
    pergunta PHONE_NUMBER_ID "Phone number ID (WhatsApp → Configuração da API)"
    pergunta WABA_ID "ID da conta do WhatsApp Business (WABA ID)"
    pergunta NUMERO_TELEFONE "Telefone com DDI (ex.: +5531999999999)"
    pergunta NUMERO_NOME "Nome para exibir no sistema" "Principal"
    pergunta META_ACCESS_TOKEN "Token de acesso (de preferência permanente, de usuário do sistema)" "" secreto
    DEPTO=$(docker compose exec -T postgres psql -U atendimento -Atc "SELECT name FROM departments ORDER BY created_at LIMIT 1")
    docker compose exec -T -e META_ACCESS_TOKEN="$META_ACCESS_TOKEN" api node dist/cli.js add-number \
      --name "$NUMERO_NOME" --phone "$NUMERO_TELEFONE" --phone-number-id "$PHONE_NUMBER_ID" --waba-id "$WABA_ID" \
      ${DEPTO:+--department "$DEPTO"} >/dev/null
    verde "✓ Número cadastrado (token guardado cifrado)"
  fi
fi

VERIFY=$(grep '^META_VERIFY_TOKEN=' .env | cut -d= -f2-)
cat <<EOF

$(verde "Instalação concluída!")

  Acesse:            https://$DOMINIO
  Webhook da Meta:   https://$DOMINIO/webhooks/meta
  Verify token:      $VERIFY
  Campos a assinar:  messages, message_template_status_update

Próximos passos:
  1. Na Meta (WhatsApp → Configuração → Webhook), cadastre a URL e o verify token acima.
  2. Entre no sistema → Templates → "Sincronizar com a Meta".
  3. Administração: crie os atendentes e configure os departamentos.
  4. Agende o backup diário:  (crontab -l; echo "0 3 * * * $(pwd)/backup.sh") | crontab -
EOF
