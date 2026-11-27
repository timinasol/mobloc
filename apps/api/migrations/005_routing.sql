-- Distribuição automática por departamento e controle de rodízio por atendente
ALTER TABLE departments ADD COLUMN auto_assign boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN last_assigned_at timestamptz;
CREATE INDEX conversations_queue ON conversations (department_id, queued_at) WHERE status = 'queued' AND assignee_id IS NULL;
