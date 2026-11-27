-- Notificações enviadas por sistemas externos (ERP, loja, cobrança) via chave de API
CREATE TABLE notifications (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    api_key_id       uuid NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
    idempotency_key  text,
    phone            text NOT NULL,
    template_id      uuid REFERENCES templates(id) ON DELETE SET NULL,
    template_name    text NOT NULL,
    conversation_id  uuid REFERENCES conversations(id) ON DELETE SET NULL,
    message_id       uuid REFERENCES messages(id) ON DELETE SET NULL,
    metadata         jsonb NOT NULL DEFAULT '{}',
    created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX notifications_idem ON notifications (api_key_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX notifications_recent ON notifications (created_at DESC);
CREATE INDEX notifications_message ON notifications (message_id);
