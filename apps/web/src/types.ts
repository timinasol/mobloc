export type Role = 'admin' | 'supervisor' | 'agent';
export type ConvStatus = 'bot' | 'queued' | 'open' | 'pending' | 'resolved';

export interface Me { id: string; name: string; email: string; role: Role; departmentIds: string[]; presence?: 'online' | 'away' | 'offline' }

export interface Conversation {
  id: string;
  number: number;
  status: ConvStatus;
  department_id: string | null;
  department_name: string | null;
  assignee_id: string | null;
  assignee_name: string | null;
  whatsapp_number_name: string;
  window_expires_at: string | null;
  can_send_free_text: boolean;
  last_message_at: string | null;
  last_message_preview: string | null;
  unread_count: number;
  created_at: string;
  contact: { id: string; wa_id: string; name: string; profile_name: string | null; phone: string | null };
  tags: Tag[];
  contact_tags: Tag[];
}

export interface Tag { id: string; name: string; color: string; conversation_count?: number; contact_count?: number }
export interface Canned {
  id: string; shortcut: string; content: string; scope: 'personal' | 'department' | 'global';
  department_id: string | null; department_name: string | null; owner_user_id: string | null; use_count: number;
}

export interface Message {
  id: string;
  conversation_id: string;
  direction: 'inbound' | 'outbound';
  sender_type: 'contact' | 'agent' | 'bot' | 'system' | 'campaign';
  sender_name: string | null;
  type: string;
  body: string | null;
  is_private: boolean;
  status: 'queued' | 'sent' | 'delivered' | 'read' | 'failed' | 'received';
  error_detail: string | null;
  created_at: string;
  media: { url: string; mime: string; size: number; name: string | null } | null;
  payload: {
    header?: string | null; footer?: string | null; buttons?: { type: TemplateButton['type']; text: string }[];
    template?: { name: string };
  } & Record<string, unknown>;
}

export interface TemplateButton { type: 'QUICK_REPLY' | 'URL' | 'PHONE_NUMBER'; text: string; url?: string; phone_number?: string }
export interface Template {
  id: string; name: string; language: string; category: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION';
  status: 'DRAFT' | 'PENDING' | 'APPROVED' | 'REJECTED' | 'PAUSED' | 'DISABLED';
  rejection_reason: string | null; quality_score: string | null; created_by_name: string | null; updated_at: string;
  parts: { headerFormat: string | null; header?: string; body: string; footer?: string; buttons: TemplateButton[];
           headerVars: number; bodyVars: number };
}
export interface WhatsappNumber { id: string; display_name: string; phone_e164: string }

export interface BusinessHours { tz?: string; days?: Partial<Record<DayKey, [string, string][]>>; holidays?: string[] }
export type DayKey = 'sun' | 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat';
export interface Department {
  id: string; name: string; is_active: boolean; member_count: number;
  auto_assign: boolean; max_open_per_agent: number; business_hours: BusinessHours; out_of_hours_msg: string | null;
}
export interface User {
  id: string; name: string; email: string; role: Role; presence: 'online' | 'away' | 'offline';
  is_active: boolean; department_ids: string[]; open_count: number;
}
export interface Counts { mine: number; queue: number; all: number }
