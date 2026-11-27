-- =====================================================================
-- Sistema de Atendimento WhatsApp (Cloud API Meta) — Esquema PostgreSQL 16
-- Empresa única, multi-departamento, multi-número.
-- =====================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS citext;     -- e-mail case-insensitive
CREATE EXTENSION IF NOT EXISTS pg_trgm;    -- busca por nome/texto

-- ---------------------------------------------------------------------
-- Tipos
-- ---------------------------------------------------------------------
CREATE TYPE user_role           AS ENUM ('admin', 'supervisor', 'agent');
CREATE TYPE agent_presence      AS ENUM ('online', 'away', 'offline');
CREATE TYPE conversation_status AS ENUM ('bot', 'queued', 'open', 'pending', 'resolved');
CREATE TYPE message_direction   AS ENUM ('inbound', 'outbound');
CREATE TYPE message_sender      AS ENUM ('contact', 'agent', 'bot', 'system', 'campaign');
CREATE TYPE message_type        AS ENUM ('text', 'image', 'audio', 'video', 'document', 'sticker',
                                         'location', 'contacts', 'interactive', 'button',
                                         'template', 'reaction', 'note', 'unsupported');
CREATE TYPE message_status      AS ENUM ('queued', 'sent', 'delivered', 'read', 'failed', 'received');
CREATE TYPE template_category   AS ENUM ('MARKETING', 'UTILITY', 'AUTHENTICATION');
CREATE TYPE template_status     AS ENUM ('DRAFT', 'PENDING', 'APPROVED', 'REJECTED', 'PAUSED', 'DISABLED');
CREATE TYPE campaign_status     AS ENUM ('draft', 'scheduled', 'running', 'paused', 'completed', 'cancelled');
CREATE TYPE recipient_status    AS ENUM ('pending', 'sent', 'delivered', 'read', 'replied', 'failed', 'skipped');
CREATE TYPE integration_kind    AS ENUM ('erp', 'crm', 'orders', 'webhook');

-- Trigger utilitário de updated_at
CREATE FUNCTION set_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

-- ---------------------------------------------------------------------
-- Organização interna
-- ---------------------------------------------------------------------
CREATE TABLE departments (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name             text NOT NULL UNIQUE,
    description      text,
    -- horário de atendimento: {"mon":[["08:00","18:00"]], ... , "tz":"America/Sao_Paulo"}
    business_hours   jsonb NOT NULL DEFAULT '{}',
    out_of_hours_msg text,
    max_open_per_agent int NOT NULL DEFAULT 8 CHECK (max_open_per_agent > 0),
    is_active        boolean NOT NULL DEFAULT true,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name             text NOT NULL,
    email            citext NOT NULL UNIQUE,
    password_hash    text NOT NULL,
    role             user_role NOT NULL DEFAULT 'agent',
    presence         agent_presence NOT NULL DEFAULT 'offline',
    presence_at      timestamptz,
    avatar_url       text,
    signature        text,                        -- assinatura opcional nas mensagens
    is_active        boolean NOT NULL DEFAULT true,
    last_login_at    timestamptz,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE department_members (
    department_id    uuid NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
    user_id          uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    is_supervisor    boolean NOT NULL DEFAULT false,
    PRIMARY KEY (department_id, user_id)
);
CREATE INDEX ON department_members (user_id);

-- ---------------------------------------------------------------------
-- Canais (números WhatsApp)
-- ---------------------------------------------------------------------
CREATE TABLE whatsapp_numbers (
    id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    display_name          text NOT NULL,
    phone_e164            text NOT NULL UNIQUE,
    phone_number_id       text NOT NULL UNIQUE,      -- ID da Meta
    waba_id               text NOT NULL,             -- WhatsApp Business Account
    -- token fica cifrado (AES-GCM na aplicação); nunca em texto puro
    access_token_enc      bytea NOT NULL,
    quality_rating        text,                      -- GREEN / YELLOW / RED
    messaging_limit_tier  text,                      -- TIER_1K, TIER_10K ...
    default_department_id uuid REFERENCES departments(id) ON DELETE SET NULL,
    is_active             boolean NOT NULL DEFAULT true,
    created_at            timestamptz NOT NULL DEFAULT now(),
    updated_at            timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------
-- Contatos
-- ---------------------------------------------------------------------
CREATE TABLE contacts (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    wa_id            text NOT NULL UNIQUE,           -- número como a Meta envia (sem +)
    phone_e164       text,
    profile_name     text,                           -- nome do perfil WhatsApp
    name             text,                           -- nome editado pela equipe
    email            citext,
    document         text,                           -- CPF/CNPJ
    external_ids     jsonb NOT NULL DEFAULT '{}',    -- {"erp":"C123","crm":"lead_9"}
    custom_fields    jsonb NOT NULL DEFAULT '{}',
    opt_in_marketing boolean NOT NULL DEFAULT false,
    opt_in_at        timestamptz,
    opt_out_at       timestamptz,
    is_blocked       boolean NOT NULL DEFAULT false,
    owner_user_id    uuid REFERENCES users(id) ON DELETE SET NULL, -- carteira
    last_inbound_at  timestamptz,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX contacts_name_trgm   ON contacts USING gin ((coalesce(name, profile_name, '')) gin_trgm_ops);
CREATE INDEX contacts_document    ON contacts (document) WHERE document IS NOT NULL;
CREATE INDEX contacts_external    ON contacts USING gin (external_ids jsonb_path_ops);

CREATE TABLE tags (
    id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name    text NOT NULL UNIQUE,
    color   text NOT NULL DEFAULT '#64748b'
);

CREATE TABLE contact_tags (
    contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    tag_id     uuid NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (contact_id, tag_id)
);
CREATE INDEX ON contact_tags (tag_id);

-- ---------------------------------------------------------------------
-- Conversas
-- ---------------------------------------------------------------------
CREATE TABLE conversations (
    id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    number               bigint GENERATED ALWAYS AS IDENTITY UNIQUE,  -- protocolo legível (#1042)
    contact_id           uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    whatsapp_number_id   uuid NOT NULL REFERENCES whatsapp_numbers(id),
    department_id        uuid REFERENCES departments(id) ON DELETE SET NULL,
    assignee_id          uuid REFERENCES users(id) ON DELETE SET NULL,
    status               conversation_status NOT NULL DEFAULT 'bot',
    priority             smallint NOT NULL DEFAULT 0,
    subject              text,
    -- janela de 24h: recalculada a cada mensagem inbound
    window_expires_at    timestamptz,
    last_message_at      timestamptz,
    last_message_preview text,
    unread_count         int NOT NULL DEFAULT 0,
    first_response_at    timestamptz,               -- p/ SLA de 1ª resposta
    queued_at            timestamptz,
    assigned_at          timestamptz,
    resolved_at          timestamptz,
    resolved_by          uuid REFERENCES users(id) ON DELETE SET NULL,
    csat_score           smallint CHECK (csat_score BETWEEN 1 AND 5),
    bot_state            jsonb NOT NULL DEFAULT '{}',  -- estado do fluxo/URA
    created_at           timestamptz NOT NULL DEFAULT now(),
    updated_at           timestamptz NOT NULL DEFAULT now()
);
-- Só uma conversa não resolvida por contato + número
CREATE UNIQUE INDEX conversations_one_active
    ON conversations (contact_id, whatsapp_number_id) WHERE status <> 'resolved';
CREATE INDEX conversations_inbox
    ON conversations (department_id, status, last_message_at DESC);
CREATE INDEX conversations_assignee
    ON conversations (assignee_id, status, last_message_at DESC) WHERE assignee_id IS NOT NULL;
CREATE INDEX conversations_contact ON conversations (contact_id, created_at DESC);

CREATE TABLE conversation_tags (
    conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    tag_id          uuid NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (conversation_id, tag_id)
);

-- Histórico de transferências/atribuições/status (auditoria + relatórios)
CREATE TABLE conversation_events (
    id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    conversation_id  uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    actor_id         uuid REFERENCES users(id) ON DELETE SET NULL,  -- null = sistema/bot
    kind             text NOT NULL,   -- assigned, transferred, status_changed, tagged, ...
    data             jsonb NOT NULL DEFAULT '{}',
    created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON conversation_events (conversation_id, created_at);

-- ---------------------------------------------------------------------
-- Mensagens
-- ---------------------------------------------------------------------
CREATE TABLE media_files (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    storage_key      text NOT NULL UNIQUE,          -- chave no S3/MinIO
    mime_type        text NOT NULL,
    size_bytes       bigint,
    sha256           text,
    original_name    text,
    wa_media_id      text,                          -- id da Meta (expira ~30 dias)
    created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE messages (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id  uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    wamid            text UNIQUE,                   -- id da Meta → idempotência do webhook
    direction        message_direction NOT NULL,
    sender_type      message_sender NOT NULL,
    sender_user_id   uuid REFERENCES users(id) ON DELETE SET NULL,
    type             message_type NOT NULL,
    body             text,
    payload          jsonb NOT NULL DEFAULT '{}',   -- conteúdo bruto (interactive, location...)
    media_id         uuid REFERENCES media_files(id) ON DELETE SET NULL,
    template_id      uuid,                          -- FK adicionada abaixo
    reply_to_id      uuid REFERENCES messages(id) ON DELETE SET NULL,
    is_private       boolean NOT NULL DEFAULT false, -- nota interna (não vai p/ WhatsApp)
    status           message_status NOT NULL,
    error_code       int,
    error_detail     text,
    sent_at          timestamptz,
    delivered_at     timestamptz,
    read_at          timestamptz,
    created_at       timestamptz NOT NULL DEFAULT now(),
    CHECK (NOT is_private OR (direction = 'outbound' AND wamid IS NULL))
);
CREATE INDEX messages_timeline ON messages (conversation_id, created_at);
CREATE INDEX messages_body_trgm ON messages USING gin (body gin_trgm_ops) WHERE body IS NOT NULL;
CREATE INDEX messages_outbound_pending ON messages (created_at)
    WHERE direction = 'outbound' AND status = 'queued';

-- ---------------------------------------------------------------------
-- Respostas rápidas
-- ---------------------------------------------------------------------
CREATE TABLE canned_responses (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shortcut         text NOT NULL,                 -- ex.: /boleto
    content          text NOT NULL,
    department_id    uuid REFERENCES departments(id) ON DELETE CASCADE, -- null = global
    owner_user_id    uuid REFERENCES users(id) ON DELETE CASCADE,       -- null = compartilhada
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX canned_unique ON canned_responses
    (shortcut, coalesce(department_id, '00000000-0000-0000-0000-000000000000'::uuid),
               coalesce(owner_user_id, '00000000-0000-0000-0000-000000000000'::uuid));

-- ---------------------------------------------------------------------
-- Templates (HSM)
-- ---------------------------------------------------------------------
CREATE TABLE templates (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    waba_id          text NOT NULL,
    meta_template_id text,
    name             text NOT NULL CHECK (name ~ '^[a-z0-9_]+$'),
    language         text NOT NULL DEFAULT 'pt_BR',
    category         template_category NOT NULL,
    status           template_status NOT NULL DEFAULT 'DRAFT',
    components       jsonb NOT NULL,                -- header/body/footer/buttons no formato Meta
    -- mapeamento de variáveis para campos: {"1":"contact.name","2":"order.number"}
    variable_map     jsonb NOT NULL DEFAULT '{}',
    rejection_reason text,
    quality_score    text,
    created_by       uuid REFERENCES users(id) ON DELETE SET NULL,
    submitted_at     timestamptz,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (waba_id, name, language)
);

ALTER TABLE messages
    ADD CONSTRAINT messages_template_fk FOREIGN KEY (template_id) REFERENCES templates(id) ON DELETE SET NULL;

-- ---------------------------------------------------------------------
-- Campanhas
-- ---------------------------------------------------------------------
CREATE TABLE campaigns (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name               text NOT NULL,
    whatsapp_number_id uuid NOT NULL REFERENCES whatsapp_numbers(id),
    template_id        uuid NOT NULL REFERENCES templates(id),
    department_id      uuid REFERENCES departments(id) ON DELETE SET NULL, -- onde caem as respostas
    status             campaign_status NOT NULL DEFAULT 'draft',
    audience_filter    jsonb NOT NULL DEFAULT '{}',  -- snapshot do filtro usado
    scheduled_at       timestamptz,
    rate_per_minute    int NOT NULL DEFAULT 60 CHECK (rate_per_minute > 0),
    started_at         timestamptz,
    finished_at        timestamptz,
    created_by         uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE campaign_recipients (
    id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    campaign_id      uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    contact_id       uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    variables        jsonb NOT NULL DEFAULT '{}',   -- valores resolvidos no momento do disparo
    status           recipient_status NOT NULL DEFAULT 'pending',
    message_id       uuid REFERENCES messages(id) ON DELETE SET NULL,
    error_code       int,
    error_detail     text,
    updated_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (campaign_id, contact_id)
);
CREATE INDEX campaign_recipients_pending ON campaign_recipients (campaign_id, id) WHERE status = 'pending';

-- ---------------------------------------------------------------------
-- Automação
-- ---------------------------------------------------------------------
-- Fluxos de bot/URA (grafo de nós editado na UI)
CREATE TABLE bot_flows (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name               text NOT NULL,
    whatsapp_number_id uuid REFERENCES whatsapp_numbers(id) ON DELETE CASCADE, -- null = todos
    definition         jsonb NOT NULL,             -- {nodes:[...], edges:[...]}
    is_active          boolean NOT NULL DEFAULT false,
    version            int NOT NULL DEFAULT 1,
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX bot_flows_one_active ON bot_flows
    (coalesce(whatsapp_number_id, '00000000-0000-0000-0000-000000000000'::uuid)) WHERE is_active;

-- Regras evento → condição → ação (ex.: "sem resposta em 10 min → reatribuir")
CREATE TABLE automation_rules (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name             text NOT NULL,
    event            text NOT NULL,   -- message.received, conversation.idle, conversation.resolved...
    conditions       jsonb NOT NULL DEFAULT '[]',
    actions          jsonb NOT NULL DEFAULT '[]',
    sort_order       int NOT NULL DEFAULT 0,
    is_active        boolean NOT NULL DEFAULT true,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON automation_rules (event) WHERE is_active;

-- ---------------------------------------------------------------------
-- Integrações (ERP / CRM / Pedidos)
-- ---------------------------------------------------------------------
CREATE TABLE integrations (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    kind             integration_kind NOT NULL,
    name             text NOT NULL UNIQUE,
    base_url         text,
    credentials_enc  bytea,                         -- cifrado na aplicação
    config           jsonb NOT NULL DEFAULT '{}',
    is_active        boolean NOT NULL DEFAULT true,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now()
);

-- Webhooks de saída: avisar ERP/CRM de eventos do atendimento
CREATE TABLE outbound_webhooks (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    integration_id   uuid REFERENCES integrations(id) ON DELETE CASCADE,
    url              text NOT NULL,
    events           text[] NOT NULL,
    secret           text NOT NULL,                 -- assinatura HMAC
    is_active        boolean NOT NULL DEFAULT true,
    created_at       timestamptz NOT NULL DEFAULT now()
);

-- Tokens para o ERP/sistema de pedidos chamar a NOSSA API (ex.: notificar pedido enviado)
CREATE TABLE api_keys (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name             text NOT NULL,
    key_prefix       text NOT NULL UNIQUE,          -- exibido na UI
    key_hash         text NOT NULL,
    scopes           text[] NOT NULL DEFAULT '{}',
    last_used_at     timestamptz,
    revoked_at       timestamptz,
    created_by       uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at       timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------
-- Infra: webhooks recebidos da Meta e auditoria
-- ---------------------------------------------------------------------
-- Payload bruto gravado ANTES de processar: responde 200 rápido à Meta e permite reprocessar
CREATE TABLE webhook_inbox (
    id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    source           text NOT NULL DEFAULT 'meta',
    payload          jsonb NOT NULL,
    received_at      timestamptz NOT NULL DEFAULT now(),
    processed_at     timestamptz,
    attempts         int NOT NULL DEFAULT 0,
    last_error       text
);
CREATE INDEX webhook_inbox_pending ON webhook_inbox (id) WHERE processed_at IS NULL;

CREATE TABLE audit_log (
    id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    actor_id         uuid REFERENCES users(id) ON DELETE SET NULL,
    action           text NOT NULL,                 -- contact.exported, template.submitted, ...
    entity           text,
    entity_id        text,
    data             jsonb NOT NULL DEFAULT '{}',
    ip               inet,
    created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON audit_log (entity, entity_id);
CREATE INDEX ON audit_log (created_at);

-- ---------------------------------------------------------------------
-- Triggers updated_at
-- ---------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT table_name FROM information_schema.columns
           WHERE table_schema = 'public' AND column_name = 'updated_at'
  LOOP
    EXECUTE format('CREATE TRIGGER %I_updated_at BEFORE UPDATE ON %I
                    FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t, t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------
-- View de apoio: conversas fora da janela de 24h (só template pode ser enviado)
-- ---------------------------------------------------------------------
CREATE VIEW v_conversation_window AS
SELECT c.id,
       c.window_expires_at,
       (c.window_expires_at IS NOT NULL AND c.window_expires_at > now()) AS can_send_free_text
FROM conversations c;
