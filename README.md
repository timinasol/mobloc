# Atendimento WhatsApp

Sistema interno de atendimento sobre a **API oficial do WhatsApp (Cloud API da Meta)**: vários números, vários departamentos, fila, transferência e notas internas.

```
apps/api   NestJS 12 + PostgreSQL + BullMQ/Redis   → API REST, webhook da Meta, Socket.IO e worker
apps/web   React 19 + Vite + Tailwind + TanStack Query → tela dos atendentes
```

## Como funciona

```
Meta ──webhook──▶ API ──grava webhook_inbox──▶ fila wa-inbound ──▶ worker ──▶ Postgres
                   │                                                   │
navegador ◀─Socket.IO── API ◀──────────── Redis pub/sub ◀──────────────┘
navegador ──POST mensagem──▶ API ──fila wa-outbound──▶ worker ──▶ Graph API da Meta
```

- O webhook só valida a assinatura (`X-Hub-Signature-256`), grava o payload bruto e responde 200. O processamento fica no worker, com retentativas. Uma varredura reenfileira o que tiver ficado para trás.
- Webhooks repetidos não duplicam mensagens, porque `wamid` é único. Status atrasados (`sent` depois de `read`) não fazem a mensagem regredir.
- A janela de 24h é calculada a cada mensagem recebida. Com ela fechada, a API recusa texto livre (`409 WINDOW_CLOSED`).
- Mídia recebida é baixada pelo worker (a URL da Meta expira em minutos) e guardada no volume `media`. O navegador acessa por link assinado e com validade. Arquivos que não são imagem, vídeo, áudio ou PDF são sempre baixados, nunca abertos no navegador.
- Anexos do atendente seguem os limites da Meta: imagem JPG/PNG até 5 MB e vídeo/áudio até 16 MB vão como mídia nativa; o resto, ou o que passar do limite, vai como documento (até 100 MB).
- Templates: o sistema valida as regras da Meta antes de enviar (variáveis em sequência, sem variável no início ou no fim, exemplos, limites de tamanho e de botões), então o erro aparece na hora e em português. O status chega pelo webhook, e o worker sincroniza a cada 30 minutos para pegar o que foi criado direto no Gerenciador do WhatsApp.
- Distribuição automática (por departamento): a conversa vai para o atendente "Disponível" com menos atendimentos abertos e, no empate, para quem recebeu há mais tempo. Respeita o limite por pessoa, e conversas "aguardando cliente" não contam. Uma trava no Postgres impede que dois workers entreguem a mesma conversa. A fila anda sozinha quando alguém fica disponível, encerra, transfere ou põe uma conversa em espera, e há uma varredura a cada 20 s como garantia.
- Horário de atendimento por departamento (com intervalos e feriados, horário de Brasília), com resposta automática fora do horário enviada uma vez por conversa.
- Celulares brasileiros com e sem o 9º dígito são tratados como o mesmo contato. A Meta às vezes identifica o cliente sem o 9.
- Os tokens da Meta ficam cifrados no banco (AES-256-GCM, chave em `APP_ENCRYPTION_KEY`).

## Desenvolvimento local

Pré-requisitos: Node 22+ e Docker (ou Postgres 16 e Redis 7 instalados).

```bash
docker compose -f docker-compose.dev.yml up -d
cp .env.example apps/api/.env          # preencha JWT_SECRET, APP_ENCRYPTION_KEY, META_*
                                       # e descomente META_GRAPH_URL=http://localhost:4010

cd apps/api && npm ci && npm run build
set -a; . ./.env; set +a
npm run cli -- migrate
npm run cli -- create-admin --name "Seu Nome" --email voce@empresa.com --password 'senha-forte'
npm run cli -- create-department --name Vendas
META_ACCESS_TOKEN=qualquer npm run cli -- add-number --name Principal --phone +5531000000000 \
  --phone-number-id 100000000000001 --waba-id WABA-FAKE --department Vendas

npm start                 # terminal 1: API em :3000
npm run worker            # terminal 2: worker
PHONE_NUMBER_ID=100000000000001 npm run fake-meta   # terminal 3: simulador da Meta em :4010

cd ../web && npm ci && npm run dev   # terminal 4: http://localhost:5173
```

Para simular um cliente mandando mensagem:

```bash
curl -X POST localhost:4010/simulate -H 'content-type: application/json' \
  -d '{"from":"5531988887777","name":"Maria","text":"Oi, tudo bem?"}'
```

Para simular foto ou PDF, use `"image":true` ou `"document":true` no JSON. O simulador também responde aos envios como a Graph API e devolve os status "entregue" e "lida".

### Testes

```bash
cd apps/api
TEST_DATABASE_ADMIN_URL=postgres://atendimento:atendimento@localhost:5432/postgres \
TEST_REDIS_URL=redis://localhost:6379/15 npm test
```

São 53 testes ponta a ponta, mais 3 de horário de atendimento, com Postgres e Redis reais. Eles cobrem a verificação e a assinatura do webhook, a criação de conversa, os eventos em tempo real, a deduplicação, a visibilidade por departamento, o envio, os status, as notas internas, a confirmação de leitura, as falhas permanentes, a janela de 24h, a transferência, as permissões, a reabertura, a mídia (download, link assinado, falha, envio de imagem e PDF) e os templates (validação, criação, aprovação por webhook, envio com a janela fechada, nova conversa, 9º dígito, sincronização e exclusão), as respostas rápidas e as etiquetas (escopos, permissões, filtro, tempo real) a distribuição automática (rodízio, limite, pausa, vaga liberada, resposta fora do horário) e a API de notificações (chaves, idempotência, erros com código, opt-out, revogação).

## Conectando à Meta de verdade

1. Em developers.facebook.com, abra o app e vá em **WhatsApp → Configuração da API**. Anote o `phone_number_id`, o `WABA ID` e o token (o temporário serve para testar; em produção use um token permanente de usuário do sistema).
2. Cadastre o número: `META_ACCESS_TOKEN=<token> npm run cli -- add-number ...` (para trocar o token depois, use `set-token`).
3. No .env, `META_APP_SECRET` recebe a chave secreta do app e `META_VERIFY_TOKEN` recebe um texto que você escolhe. Remova `META_GRAPH_URL`.
4. Em **WhatsApp → Configuração → Webhook**, cadastre a URL `https://SEU_DOMINIO/webhooks/meta` com o mesmo verify token e assine os campos **messages** e **message_template_status_update** (o segundo avisa quando a Meta aprova ou rejeita um template).
   A Meta exige HTTPS público. Em desenvolvimento, use um túnel (cloudflared ou ngrok).

## Produção (VPS)

Requisitos: VPS Linux (Ubuntu 22.04+ ou Debian 12), 4 vCPU e 8 GB de RAM para cerca de 30 atendentes, portas 80 e 443 abertas, e o DNS do domínio (registro A) apontando para a VPS.

```bash
git clone <repositório> atendimento && cd atendimento
sudo ./instalar.sh
```

O instalador instala o Docker se faltar e gera todas as senhas e chaves no `.env`. Ele pergunta o domínio, a chave secreta do app da Meta, o administrador e o número do WhatsApp. Depois sobe tudo, e o Caddy emite o certificado HTTPS sozinho. No fim ele mostra a URL e o verify token para cadastrar o webhook na Meta. Pode rodar de novo sem medo: o `.env` e os dados existentes são mantidos.

### Servidor local ou máquina que já tem outra aplicação

O `instalar.sh` verifica se as portas 80/443 já têm dono e sugere o modo certo:

| Modo | Quando usar | Como fica |
|---|---|---|
| **1. Direto** | portas 80/443 livres e IP público | o mobloc atende o domínio e emite o HTTPS sozinho |
| **2. Atrás do proxy existente** | já existe nginx/Apache nas portas 80/443 | o mobloc fica só em `127.0.0.1:8085` (ou na próxima porta livre); o instalador gera `deploy/nginx-<domínio>.conf` e `deploy/apache-<domínio>.conf` prontos, com WebSocket e anexos de 100 MB. Você copia, ativa e roda o `certbot`. O bloco novo só responde pelo domínio do mobloc, e os outros sites não mudam |
| **3. Cloudflare Tunnel** | máquina sem IP público, atrás de roteador, ou quando não dá para abrir portas | o túnel sai da máquina para a Cloudflare, sem abrir porta no roteador, e o HTTPS vem pronto. Precisa do domínio na Cloudflare (plano gratuito serve). No painel: Zero Trust → Networks → Tunnels, com o *public hostname* apontando para `http://web:80` |

- **Outra aplicação com Postgres ou Redis:** não há conflito. Os do mobloc ficam só dentro da rede do Docker, sem porta publicada.
- **A Meta precisa alcançar o webhook por HTTPS público.** Nos modos 1 e 2, crie o registro DNS do domínio para o IP público e, se a máquina estiver atrás de roteador, redirecione as portas 80 e 443 dele para a máquina. No modo 3, nada disso é necessário.
- **Acesso pela rede interna (modos 1 e 2):** se o domínio não abrir de dentro da empresa, mas abrir pelo 4G, o roteador não suporta *NAT loopback*. Cadastre o domínio no DNS interno (ou no `hosts` das máquinas) apontando para o IP local do servidor. No modo 3 isso não acontece.
- **Recursos:** reserve uns 2 GB de RAM livres para o mobloc com até 30 atendentes. Confira com `docker stats`.
- **Demonstração na mesma máquina:** o `demo.sh` também percebe as portas ocupadas e sobe numa porta livre (ex.: `http://IP-DA-MÁQUINA:8090`), separado da produção.

**Backup:** `./backup.sh` salva o banco, a mídia e o `.env` em `./backups` e mantém os últimos 14. Agende no cron (o instalador mostra o comando) e copie a pasta para fora da VPS. **Sem a `APP_ENCRYPTION_KEY` do `.env`, os tokens salvos não podem ser decifrados.** As instruções de restauração estão no topo do `backup.sh`.

**Atualizar:** `git pull && docker compose up -d --build`. As migrações do banco rodam sozinhas quando a API sobe.

**Comandos úteis:** `docker compose logs -f api worker` (logs), `docker compose ps` (estado), `docker compose exec api node dist/cli.js set-token --phone-number-id ...` com `META_ACCESS_TOKEN` no ambiente (trocar o token da Meta).

> Se o `docker compose up` falhar com `429 Too Many Requests`, o Docker Hub limitou downloads anônimos daquele IP. Espere alguns minutos ou faça `docker login`.

## Demonstração para clientes

```bash
./demo.sh              # sobe com dados fictícios; pergunta o domínio (padrão: localhost)
./demo.sh restaurar    # volta ao estado inicial, use antes de cada apresentação
./demo.sh parar        # desliga (./demo.sh apagar remove tudo)
```

- **Não precisa de conta na Meta.** Um simulador ocupa o lugar dela e nada sai para o WhatsApp real. Há uma trava: o sistema não sobe em modo demonstração apontando para a Meta de verdade.
- A tela de login mostra **logins de um clique**: Administrador, Supervisora e três atendentes. A senha de todos é `demo1234`; para trocar, defina `DEMO_PASSWORD` antes do primeiro `./demo.sh`.
- Vem com a empresa fictícia "SolarMax Energia": 8 conversas em estados diferentes (fila, em atendimento, aguardando cliente com a janela fechada, encerrada, aviso automático do ERP), foto, notas internas, templates (aprovados, em análise e rejeitado), etiquetas, atalhos e distribuição automática ligada em Vendas.
- **▶ Demonstração** (admin e supervisora) é o simulador de cliente: cenários prontos e mensagem livre, com foto ou PDF. A mensagem passa pelo mesmo caminho de uma real.
- Use um domínio próprio para a demonstração (ex.: `demo.suaempresa.com.br`) numa VPS separada da produção, porque as duas usam as portas 80/443. No seu computador, `localhost` funciona; aceite o aviso de certificado do navegador.

## API de notificações

Para o ERP, a loja ou o sistema de cobrança enviarem avisos automáticos (pedido enviado, boleto, agendamento) usando templates aprovados. A chave é criada em **API** (só administradores) e aparece uma única vez.

```bash
curl -X POST https://SEU_DOMINIO/api/v1/notifications \
  -H "Authorization: Bearer atd_..." -H "Content-Type: application/json" \
  -d '{"phone":"31988887777","name":"Maria","template":"pedido_enviado",
       "variables":["Maria","#8812","BR123456789"],"idempotencyKey":"pedido-8812-enviado"}'
```

- Resposta `202` com `id`. O status fica em `GET /api/v1/notifications/{id}`: `queued` → `sent` → `delivered` → `read`, ou `failed` com `error`.
- `idempotencyKey` (ou o cabeçalho `Idempotency-Key`): repetir a chamada não reenvia. A resposta é `200` com o mesmo aviso.
- Opcionais: `headerVariables`, `language`, `department` (nome), `whatsappNumberId` e `metadata` (JSON seu, devolvido na consulta). `variables` também aceita objeto: `{"1":"Maria","2":"#8812"}`.
- Erros trazem `code`: `TEMPLATE_NOT_FOUND`, `TEMPLATE_NOT_APPROVED`, `INVALID_VARIABLES`, `INVALID_PHONE`, `CONTACT_OPTED_OUT` (marketing para quem saiu), `CONTACT_BLOCKED` e `RATE_LIMITED` (600/min por chave).
- O aviso aparece na conversa do cliente como "automático (nome da chave)". Ninguém é atribuído até o cliente responder; quando ele responde, a conversa entra na fila do departamento.

## Status

**Pronto (Fase 1: núcleo do atendimento)**
- Login com perfis (admin, supervisor, atendente) e atendentes vendo só os seus departamentos
- Recebimento de texto, foto, vídeo, áudio, documento, figurinha, localização, botões e reações
- Mídia exibida na conversa (imagem, player de vídeo e áudio, cartão de documento)
- Envio de anexos pelo 📎, colando ou arrastando, com legenda
- Templates: tela com pré-visualização ao vivo, envio para aprovação, status (em análise, aprovado, rejeitado com motivo), sincronização e exclusão
- Respostas rápidas: `/atalho` no campo de mensagem, navegação pelo teclado, variáveis `{nome}`, `{nome_completo}`, `{atendente}` e `{protocolo}`. Podem ser pessoais, do departamento ou da empresa, e as mais usadas aparecem primeiro
- API de notificações para sistemas externos, com chaves revogáveis, idempotência e histórico na tela "API"
- Modo demonstração (`demo.sh`): dados fictícios, logins de um clique e simulador de cliente
- Instalador (`instalar.sh`) e backup com restauração testada (`backup.sh`)
- Distribuição automática, botão Disponível/Em pausa e aviso "Nova conversa para você"
- Horário de atendimento e resposta automática fora do expediente (Administração → Configurar departamento)
- Etiquetas coloridas no cliente (VIP, Revendedor) e no atendimento (Orçamento, Reclamação), com filtro na lista
- Retomar conversa com a janela fechada usando template, "Nova conversa" por telefone e "Chamar o cliente de novo" em conversas encerradas
- Inbox em tempo real com as abas Minhas, Fila e Todas, busca por nome, telefone ou #protocolo e filtro por departamento
- Assumir, transferir (departamento e/ou atendente, com nota), pendente e encerrar
- Resposta em texto, nota interna, ✓/✓✓/lida, erro de envio visível e confirmação de leitura para o cliente
- Carteira (o contato com dono cai direto com o atendente dele), histórico de atendimentos do contato
- Administração de usuários e departamentos, notificação do navegador

**Próximos passos**
1. Integrações: painel do contato com dados do ERP, do CRM e dos pedidos (depende dos sistemas usados)
2. Templates com cabeçalho de imagem/documento e botões de link com variável
3. Campanhas, relatórios (tempo de 1ª resposta, TMA, CSAT) e bot de triagem
