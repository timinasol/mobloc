-- Mídia: controle do upload para a Meta (o id de mídia da Meta vale ~30 dias e é por número)
ALTER TABLE media_files
    ADD COLUMN whatsapp_number_id   uuid REFERENCES whatsapp_numbers(id) ON DELETE SET NULL,
    ADD COLUMN wa_media_uploaded_at timestamptz;

CREATE INDEX messages_media ON messages (media_id) WHERE media_id IS NOT NULL;
