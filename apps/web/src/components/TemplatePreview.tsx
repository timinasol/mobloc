import type { TemplateButton } from '../types';

const ICON: Record<string, string> = { QUICK_REPLY: '↩', URL: '↗', PHONE_NUMBER: '📞' };

/** Simula como o cliente vê o template no WhatsApp. */
export function TemplatePreview({ header, body, footer, buttons = [], headerFormat }: {
  header?: string | null; body: string; footer?: string | null; buttons?: Pick<TemplateButton, 'type' | 'text'>[];
  headerFormat?: string | null;
}) {
  const highlight = (t: string) => t.split(/(\{\{\s*\d+\s*\}\})/g).map((part, i) =>
    /^\{\{/.test(part) ? <mark key={i} className="rounded bg-sky-100 px-0.5 text-sky-800">{part}</mark> : part);
  return (
    <div className="w-full max-w-xs">
      <div className="rounded-lg bg-white px-3 py-2 text-sm shadow-sm ring-1 ring-slate-200">
        {headerFormat && headerFormat !== 'TEXT' && (
          <div className="mb-2 grid h-24 place-items-center rounded bg-slate-100 text-xs text-slate-500">{headerFormat}</div>
        )}
        {header && <div className="mb-1 font-semibold">{highlight(header)}</div>}
        <div className="whitespace-pre-wrap break-words">{body ? highlight(body) : <span className="text-slate-400">Corpo da mensagem…</span>}</div>
        {footer && <div className="mt-1 text-xs text-slate-500">{footer}</div>}
      </div>
      {buttons.map((b, i) => (
        <div key={i} className="mt-1 rounded-lg bg-white py-1.5 text-center text-sm font-medium text-sky-600 shadow-sm ring-1 ring-slate-200">
          <span className="mr-1 text-xs">{ICON[b.type]}</span>{b.text || '…'}
        </div>
      ))}
    </div>
  );
}
