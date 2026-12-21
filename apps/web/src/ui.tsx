import { useState, type ReactNode } from 'react';

/**
 * Bloco recolhido: só mostra o título e uma linha de resumo. O conteúdo (e as consultas dele) só existe depois de abrir,
 * então a página inicial fica leve e limpa. Nada é apagado: os detalhes continuam a um clique.
 */
export function Section({ title, summary, children }: { title: string; summary?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="section" open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>
        <span className="section-title">{title}</span>
        {summary && <span className="section-sum">{summary}</span>}
      </summary>
      {open && <div className="section-body stack">{children}</div>}
    </details>
  );
}

/** Bolinha de semáforo: verde (tranquilo), amarelo (atenção), vermelho (risco). */
export function Light({ level }: { level: 'ok' | 'warn' | 'bad' | 'unknown' }) {
  const label = { ok: 'tranquilo', warn: 'atenção', bad: 'risco', unknown: 'sem dados' }[level];
  return <span className={`light ${level}`} role="img" aria-label={label} title={label} />;
}
