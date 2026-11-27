import { fileSize } from '../format';
import type { Message } from '../types';

const PENDING: Record<string, string> = {
  image: '📷 Imagem', video: '🎥 Vídeo', audio: '🎤 Áudio', document: '📄 Documento', sticker: '🖼️ Figurinha',
};

/** Renderiza a mídia de uma mensagem (ou o estado "baixando"/"indisponível"). */
export function MediaContent({ m }: { m: Message }) {
  if (!(m.type in PENDING)) return null;
  if (!m.media) {
    const failed = m.direction === 'inbound' && m.error_detail;
    return (
      <div className={`flex items-center gap-2 rounded-md px-3 py-4 text-sm ${failed ? 'bg-red-50 text-red-700' : 'bg-slate-100 text-slate-500'}`}>
        <span>{PENDING[m.type]}</span>
        <span className="text-xs">{failed ? '— indisponível' : '— carregando…'}</span>
      </div>
    );
  }
  const { url, mime, size, name } = m.media;
  if (m.type === 'image' || m.type === 'sticker') {
    return (
      <a href={url} target="_blank" rel="noreferrer" className="block">
        <img src={url} alt={m.body ?? 'Imagem'} loading="lazy"
             className={m.type === 'sticker' ? 'size-32 object-contain' : 'max-h-80 max-w-full rounded-md object-cover'} />
      </a>
    );
  }
  if (m.type === 'video') return <video src={url} controls preload="metadata" className="max-h-80 max-w-full rounded-md" />;
  if (m.type === 'audio') return <audio src={url} controls preload="metadata" className="w-64 max-w-full" />;
  return (
    <a href={`${url}&download`} className="flex items-center gap-3 rounded-md bg-white/70 px-3 py-2 ring-1 ring-slate-200 hover:bg-white">
      <span className="grid size-9 shrink-0 place-items-center rounded bg-slate-100 text-[10px] font-semibold text-slate-500 uppercase">
        {mime === 'application/pdf' ? 'PDF' : (name?.split('.').pop() ?? 'ARQ').slice(0, 4)}
      </span>
      <span className="min-w-0">
        <span className="block truncate text-sm font-medium">{name ?? 'Documento'}</span>
        <span className="text-xs text-slate-500">{fileSize(size)} · baixar</span>
      </span>
    </a>
  );
}
