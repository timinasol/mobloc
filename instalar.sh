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
porta_ocupada() { ss -ltnH 2>/dev/null | awk '{print $4}' | grep -Eq "[:.]$1\$"; }
porta_livre_a_partir() { local p=$1; while porta_ocupada "$p"; do p=$((p + 1)); done; echo "$p"; }
quem_usa() { ss -ltnpH 2>/dev/null | awk -v p=":$1\$" '$4 ~ p {print $NF; exit}' | sed -nE 's/.*\("([^"]+)".*/\1/p'; }

if [ -f .env ]; then
  verde "✓ .env já existe; mantendo a configuração atual"
  # shellcheck disable=SC1091
  set -a; . ./.env; set +a
  DOMINIO=${DOMINIO:-$DOMAIN}
  MODO=${MOBLOC_MODO:-direto}
else
  pergunta DOMINIO "Domínio do sistema (ex.: atendimento.suaempresa.com.br)"
  [ -n "$DOMINIO" ] || erro "domínio é obrigatório"

  # Máquina compartilhada? Descobre se 80/443 já têm dono e sugere o modo
  SUGESTAO=1
  if porta_ocupada 80 || porta_ocupada 443; then
    SUGESTAO=2
    DONO=$(quem_usa 80); DONO=${DONO:-$(quem_usa 443)}
    amarelo "⚠ As portas 80/443 já estão em uso nesta máquina${DONO:+ (por $DONO)}."
  fi
  echo
  echo "Como este servidor vai receber acessos da internet?"
  echo "  1) Direto: portas 80 e 443 livres; o mobloc cuida do HTTPS sozinho"
  echo "  2) Atrás do nginx/Apache que JÁ roda aqui: o mobloc fica numa porta interna e"
  echo "     o proxy atual encaminha o domínio para ele (a outra aplicação não é afetada)"
  echo "  3) Cloudflare Tunnel: máquina sem IP público / atrás de roteador, sem abrir portas"
  pergunta MODO_NUM "Escolha 1, 2 ou 3" "$SUGESTAO"
  case "$MODO_NUM" in 1) MODO=direto ;; 2) MODO=proxy ;; 3) MODO=tunel ;; *) erro "opção inválida: $MODO_NUM" ;; esac
  if [ "$MODO" = direto ] && { porta_ocupada 80 || porta_ocupada 443; }; then
    erro "as portas 80/443 estão em uso; escolha o modo 2 (proxy existente) ou 3 (túnel)"
  fi

  EXTRA=""
  if [ "$MODO" != direto ]; then
    PORTA_HTTP=${PORTA_HTTP:-$(porta_livre_a_partir 8085)}
    PORTA_HTTPS=$(porta_livre_a_partir $((PORTA_HTTP + 1)))
    EXTRA=$(printf 'SITE_ADDRESS=:80\nHTTP_BIND=127.0.0.1:%s\nHTTPS_BIND=127.0.0.1:%s' "$PORTA_HTTP" "$PORTA_HTTPS")
  fi
  if [ "$MODO" = tunel ]; then
    echo "No painel da Cloudflare: Zero Trust → Networks → Tunnels → Create tunnel (cloudflared)."
    echo "Em 'Public hostname', aponte $DOMINIO para o serviço HTTP  web:80"
    pergunta CLOUDFLARE_TUNNEL_TOKEN "Token do túnel (o texto longo depois de --token)" "" secreto
    [ -n "$CLOUDFLARE_TUNNEL_TOKEN" ] || erro "o token do túnel é obrigatório no modo 3"
    EXTRA=$(printf '%s\nCOMPOSE_PROFILES=tunnel\nCLOUDFLARE_TUNNEL_TOKEN=%s' "$EXTRA" "$CLOUDFLARE_TUNNEL_TOKEN")
  fi

  pergunta META_APP_SECRET "Chave secreta do app da Meta (developers.facebook.com → Configurações do app → Básico)" "" secreto
  [ -n "$META_APP_SECRET" ] || erro "a chave secreta do app é obrigatória"
  pergunta META_VERIFY_TOKEN "Token de verificação do webhook (texto livre)" "$(openssl rand -hex 12)"
  umask 077
  {
    echo "# Gerado por instalar.sh em $(date -Iseconds). Guarde uma cópia em local seguro."
    echo "MOBLOC_MODO=$MODO"
    echo "DOMAIN=$DOMINIO"
    echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)"
    echo "JWT_SECRET=$(openssl rand -hex 32)"
    echo "# NÃO PERCA esta chave: sem ela os tokens da Meta salvos não podem ser lidos"
    echo "APP_ENCRYPTION_KEY=$(openssl rand -base64 32)"
    echo "META_APP_SECRET=$META_APP_SECRET"
    echo "META_VERIFY_TOKEN=$META_VERIFY_TOKEN"
    echo "META_GRAPH_VERSION=v23.0"
    [ -n "$EXTRA" ] && echo "$EXTRA"
  } > .env
  verde "✓ .env criado no modo '$MODO' (senhas e chaves geradas automaticamente)"
fi

# Modo proxy: gera a configuração do nginx/Apache já preenchida (não mexe no proxy sozinho)
if [ "$MODO" = proxy ]; then
  DESTINO=$(grep '^HTTP_BIND=' .env | cut -d= -f2-)
  for srv in nginx apache; do
    sed -e "s/__DOMINIO__/$DOMINIO/g" -e "s/__DESTINO__/$DESTINO/g" "deploy/$srv.conf.modelo" > "deploy/$srv-$DOMINIO.conf"
  done
  verde "✓ Configuração do proxy gerada: deploy/nginx-$DOMINIO.conf e deploy/apache-$DOMINIO.conf"
fi

# 3) DNS (aviso, não bloqueia; no túnel quem cuida do DNS é a Cloudflare)
if [ "$MODO" != tunel ]; then
  IP_PUBLICO=$(curl -fsS --max-time 5 https://api.ipify.org 2>/dev/null || true)
  IP_DNS=$(getent hosts "$DOMINIO" 2>/dev/null | awk '{print $1; exit}' || true)
  if [ -n "$IP_PUBLICO" ] && [ "$IP_DNS" != "$IP_PUBLICO" ]; then
    amarelo "⚠ $DOMINIO aponta para '${IP_DNS:-nada}', mas o IP público desta rede é $IP_PUBLICO."
    amarelo "  Crie o registro A do domínio para $IP_PUBLICO e, se a máquina estiver atrás de roteador,"
    amarelo "  redirecione as portas 80 e 443 do roteador para esta máquina. Pode continuar e corrigir depois."
  fi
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
if [ "$MODO" = proxy ]; then
  DESTINO=$(grep '^HTTP_BIND=' .env | cut -d= -f2-)
  echo
  amarelo "Falta um passo: ligar o domínio no proxy que já existe nesta máquina."
  echo "  O mobloc está respondendo só localmente em http://$DESTINO"
  echo "  nginx:   siga as linhas do topo de deploy/nginx-$DOMINIO.conf (copiar, ativar, recarregar, certbot)"
  echo "  Apache:  siga o topo de deploy/apache-$DOMINIO.conf"
  echo "  A outra aplicação continua igual: o bloco novo só responde por $DOMINIO."
fi
if [ "$MODO" = tunel ]; then
  echo; verde "Túnel: confira no painel da Cloudflare se ele aparece como HEALTHY."
fi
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
