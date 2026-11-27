-- Etiquetas sem duplicar por maiúscula/minúscula; contagem de uso das respostas rápidas
ALTER TABLE tags DROP CONSTRAINT tags_name_key;
CREATE UNIQUE INDEX tags_name_ci ON tags (lower(name));
CREATE INDEX conversation_tags_tag ON conversation_tags (tag_id);
ALTER TABLE canned_responses ADD COLUMN use_count int NOT NULL DEFAULT 0;
