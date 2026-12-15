import { useEffect, useRef, useState, useMemo } from 'react';
import api from '../api.js';
import { emitSocket, useSocketEvent } from '../socket.js';
import { Avatar, Badge, Button, cx, Spinner, Empty } from '../ui.jsx';
import { STATUS_LABELS, SLA_LABELS, clockTime, fullTime, timeAgo } from '../format.js';

function within24h(conv) {
  if (!conv?.lastIncomingAt) return false;
  return Date.now() - new Date(conv.lastIncomingAt).getTime() < 24 * 3600 * 1000;
}

function MediaMessage({ msg }) {
  const [url, setUrl] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    if (msg.media_url) {
      api
        .blobUrl(msg.media_url)
        .then((u) => alive && setUrl(u))
        .catch(() => alive && setFailed(true));
    }
    return () => {
      alive = false;
    };
  }, [msg.media_url]);

  if (msg.kind === 'image') {
    if (url) return <img src={url} alt="" className="max-h-64 max-w-full rounded-lg" />;
    return <span className="text-xs text-slate-400">{failed ? 'Image unavailable' : 'Loading image…'}</span>;
  }
  if (msg.kind === 'audio') {
    if (url) return <audio controls src={url} className="w-64 max-w-full" />;
    return <span className="text-xs text-slate-400">🎙 Voice note</span>;
  }
  if (msg.kind === 'video') {
    if (url) return <video controls src={url} className="max-h-64 max-w-full rounded-lg" />;
    return <span className="text-xs text-slate-400">🎬 Video</span>;
  }
  if (msg.kind === 'document' || msg.kind === 'template' || msg.media_url) {
    return (
      <a
        href={url || '#'}
        target={url ? '_blank' : undefined}
        rel="noreferrer"
        className="inline-flex items-center gap-2 text-sm font-medium text-emerald-700 underline"
      >
        📄 {msg.media_filename || 'Document'}
      </a>
    );
  }
  return null;
}

function StatusDot({ status }) {
  const map = {
    pending: ['⏳', 'Pending'],
    sent: ['✓', 'Sent'],
    delivered: ['✓✓', 'Delivered'],
    read: ['✓✓', 'Read'],
    failed: ['⚠', 'Failed'],
    received: ['', ''],
  };
  const [icon, label] = map[status] || ['', ''];
  if (!icon) return null;
  return (
    <span className={cx('text-[10px]', status === 'read' ? 'text-sky-500' : 'text-slate-400')} title={label}>
      {icon}
    </span>
  );
}

export default function ChatWindow({
  conv,
  messages,
  loadingMessages,
  members,
  templates,
  onSend,
  onNote,
  onPatch,
  onAssign,
  onClaim,
  onLoadOlder,
  onOpenList,
  canAssign,
}) {
  const [text, setText] = useState('');
  const [mode, setMode] = useState('reply'); // reply | note
  const [template, setTemplate] = useState('');
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [typingUsers, setTypingUsers] = useState({});
  const bottomRef = useRef(null);
  const fileRef = useRef(null);
  const typingTimer = useRef(null);

  const windowOpen = useMemo(() => within24h(conv), [conv]);
  const isNote = mode === 'note';

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages?.length]);

  useEffect(() => {
    setText('');
    setFile(null);
    setTemplate('');
    setMode('reply');
  }, [conv?.id]);

  // staff typing presence
  const emitTyping = (isTyping) => {
    if (conv) emitSocket('typing', { conversationId: conv.id, isTyping });
  };
  const onTextChange = (v) => {
    setText(v);
    emitTyping(true);
    clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(() => emitTyping(false), 2500);
  };

  useSocketEvent('typing', ({ conversationId, userId, name, isTyping }) => {
    if (conversationId !== conv?.id || userId === undefined) return;
    setTypingUsers((prev) => {
      const next = { ...prev };
      if (isTyping) next[userId] = { name, at: Date.now() };
      else delete next[userId];
      return next;
    });
  });

  if (!conv) {
    return (
      <div className="flex h-full min-w-0 flex-1 items-center justify-center bg-slate-50">
        <Empty icon="💬" title="Select a conversation" hint="Pick a chat from the list to start reading and replying." />
      </div>
    );
  }

  const send = async () => {
    if (busy) return;
    const body = text.trim();
    if (!body && !file && !template) return;
    setBusy(true);
    try {
      let payload = {};
      if (isNote) {
        payload = { body };
      } else if (template) {
        payload = { templateName: template, templateLanguage: 'en', templateParams: body ? [body] : [] };
      } else {
        payload = { body };
        if (file) {
          const data = await new Promise((resolve, reject) => {
            const r = new FileReader();
            r.onload = () => resolve(r.result);
            r.onerror = reject;
            r.readAsDataURL(file);
          });
          payload.media = { data, mime: file.type || 'application/octet-stream', filename: file.name };
        }
      }
      if (isNote) await onNote(payload.body);
      else await onSend(payload);
      setText('');
      setFile(null);
      setTemplate('');
      emitTyping(false);
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  };

  const typingNames = Object.values(typingUsers)
    .filter((t) => Date.now() - t.at < 5000)
    .map((t) => t.name.split(' ')[0]);

  const slaColor =
    conv.slaStatus === 'breached_l2' ? 'red' : conv.slaStatus === 'breached_l1' ? 'amber' : conv.slaStatus === 'waiting' ? 'blue' : null;

  const assignable = members.filter((m) => m.role === 'member' && (!conv.teamId || m.teamId === conv.teamId));

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col bg-slate-100">
      {/* Header */}
      <div className="flex items-center gap-3 border-b border-slate-200 bg-white px-3 py-2.5 lg:px-4">
        <button onClick={onOpenList} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 lg:hidden">
          ←
        </button>
        <Avatar name={conv.customer?.name || conv.customer?.phone} size="sm" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-sm font-bold text-slate-800">
              {conv.customer?.name || conv.customer?.phone}
            </span>
            <Badge color={slaColor || 'slate'} pulse={conv.slaStatus?.startsWith('breached')}>
              {SLA_LABELS[conv.slaStatus]}
            </Badge>
            {conv.pendingEscalation && (
              <Badge color={conv.pendingEscalation.level === 2 ? 'red' : 'amber'}>
                Escalation L{conv.pendingEscalation.level} · {timeAgo(conv.pendingEscalation.breachedAt)}
              </Badge>
            )}
          </div>
          <p className="truncate text-[11px] text-slate-400">
            {conv.customer?.phone} · last customer message {timeAgo(conv.lastIncomingAt)}
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          {conv.status === 'unassigned' && !conv.assignedTo && (
            <Button size="sm" variant="primary" onClick={onClaim}>
              🧺 Claim
            </Button>
          )}
          <select
            value={conv.status}
            onChange={(e) => onPatch({ status: e.target.value })}
            className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-medium text-slate-600 focus:outline-none"
            title="Conversation status"
          >
            {['unassigned', 'open', 'pending', 'resolved'].map((s) => (
              <option key={s} value={s} disabled={s === 'unassigned'}>
                {STATUS_LABELS[s]}
              </option>
            ))}
          </select>
          {canAssign && (
            <select
              value={conv.assignedTo || ''}
              onChange={(e) => e.target.value && onAssign(e.target.value)}
              className="hidden max-w-36 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-600 focus:outline-none sm:block"
              title="Reassign (admin / super admin)"
            >
              <option value="">Unassigned</option>
              {assignable.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Window-closed banner */}
      {!windowOpen && !isNote && (
        <div className="flex flex-wrap items-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-800">
          <span>⏳</span>
          <span>
            The <strong>24-hour customer service window</strong> has closed — replies must use an approved template.
          </span>
          <button className="font-semibold underline" onClick={() => setMode('reply')}>
            Use a template ↓
          </button>
        </div>
      )}

      {/* Messages */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-4 lg:px-6">
        {loadingMessages && messages.length === 0 && (
          <div className="flex justify-center p-6">
            <Spinner />
          </div>
        )}
        {messages.length > 0 && (
          <button
            onClick={onLoadOlder}
            className="mx-auto mb-3 block rounded-full border border-slate-300 bg-white px-3 py-1 text-[11px] text-slate-500 hover:bg-slate-50"
          >
            Load older messages
          </button>
        )}
        <div className="mx-auto flex max-w-3xl flex-col gap-2.5">
          {messages.map((m, i) => {
            const prev = messages[i - 1];
            const showTime = !prev || new Date(m.created_at) - new Date(prev.created_at) > 5 * 60 * 1000;
            const out = m.direction === 'outbound';
            const note = m.is_internal;

            return (
              <div key={m.id}>
                {showTime && (
                  <div className="my-2 text-center text-[10px] font-medium uppercase tracking-wide text-slate-400">
                    {fullTime(m.created_at)}
                  </div>
                )}
                <div className={cx('flex', out ? 'justify-end' : 'justify-start')}>
                  <div
                    className={cx(
                      'max-w-[80%] px-3.5 py-2 text-sm shadow-sm',
                      note ? 'bubble-note' : out ? 'bubble-out' : 'bubble-in'
                    )}
                    title={fullTime(m.created_at)}
                  >
                    <div className="flex items-end gap-2">
                      <div className="min-w-0">
                        {note && (
                          <div className="mb-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-700">
                            📝 Internal note · {m.sender_name || 'staff'}
                          </div>
                        )}
                        {m.kind === 'template' && (
                          <div className="mb-0.5 text-[10px] font-bold uppercase tracking-wide text-emerald-700">
                            📨 Template: {m.template_name}
                          </div>
                        )}
                        {m.body && <p className="whitespace-pre-wrap break-words text-slate-800">{m.body}</p>}
                        {m.media_url && (
                          <div className="mt-1">
                            <MediaMessage msg={m} />
                          </div>
                        )}
                        {m.status === 'failed' && (
                          <p className="mt-1 text-[10px] font-medium text-red-500">Failed to send{m.error ? `: ${m.error}` : ''}</p>
                        )}
                      </div>
                      {out && !note && <StatusDot status={m.status} />}
                    </div>
                    <div className={cx('mt-1 text-right text-[10px] text-slate-400', out && 'text-emerald-800/50')}>
                      {clockTime(m.created_at)}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}

          {typingNames.length > 0 && (
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <span className="rounded-full bg-white px-3 py-1.5 shadow-sm">
                ✍️ {typingNames.join(', ')} {typingNames.length === 1 ? 'is' : 'are'} typing…
              </span>
            </div>
          )}
          <div ref={bottomRef} />
        </div>
      </div>

      {/* Composer */}
      <div className="border-t border-slate-200 bg-white px-3 py-2.5 lg:px-6">
        <div className="mx-auto flex max-w-3xl items-end gap-2">
          <div className="flex overflow-hidden rounded-lg border border-slate-200 text-xs font-semibold">
            <button
              onClick={() => setMode('reply')}
              className={cx('px-2.5 py-2', mode === 'reply' ? 'bg-emerald-600 text-white' : 'bg-white text-slate-500')}
              title="Reply to customer"
            >
              Reply
            </button>
            <button
              onClick={() => setMode('note')}
              className={cx('px-2.5 py-2', mode === 'note' ? 'bg-amber-500 text-white' : 'bg-white text-slate-500')}
              title="Internal note (never sent to the customer)"
            >
              Note
            </button>
          </div>

          <div className="relative min-w-0 flex-1">
            <textarea
              value={text}
              onChange={(e) => onTextChange(e.target.value)}
              onKeyDown={onKeyDown}
              rows={1}
              placeholder={
                isNote
                  ? 'Internal note for the team…'
                  : windowOpen
                    ? 'Type a reply… (Enter to send)'
                    : '24h window closed — pick a template below'
              }
              disabled={!isNote && !windowOpen && !template}
              className="max-h-32 w-full resize-none rounded-lg border border-slate-300 px-3 py-2.5 text-sm focus:border-emerald-500 focus:outline-none"
            />
          </div>

          {!isNote && (
            <>
              <select
                value={template}
                onChange={(e) => setTemplate(e.target.value)}
                className="hidden max-w-40 rounded-lg border border-slate-200 bg-white px-2 py-2.5 text-xs text-slate-600 focus:outline-none md:block"
                title="Quick-reply / approved template"
              >
                <option value="">Template…</option>
                {templates
                  .filter((t) => t.is_active !== false)
                  .map((t) => (
                    <option key={`${t.name}-${t.language}`} value={t.name}>
                      {t.name} ({t.language})
                    </option>
                  ))}
              </select>
              <input
                ref={fileRef}
                type="file"
                accept="image/*,audio/*,video/*,.pdf,.doc,.docx,.txt"
                className="hidden"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
              <button
                onClick={() => fileRef.current?.click()}
                disabled={!windowOpen}
                className="rounded-lg border border-slate-200 p-2.5 text-slate-500 hover:bg-slate-50 disabled:opacity-40"
                title="Attach media (inside 24h window)"
              >
                📎
              </button>
            </>
          )}

          <Button onClick={send} disabled={busy || (!text.trim() && !file && !template)} className="shrink-0">
            {busy ? <Spinner /> : isNote ? 'Add note' : 'Send'}
          </Button>
        </div>
        {file && (
          <p className="mx-auto mt-1.5 max-w-3xl text-xs text-slate-500">
            📎 {file.name}{' '}
            <button className="text-red-500 underline" onClick={() => setFile(null)}>
              remove
            </button>
          </p>
        )}
        <p className="mx-auto mt-1 max-w-3xl text-[10px] text-slate-400">
          {conv.assignee ? (
            <>
              Assigned to <strong>{conv.assignee.name}</strong>
            </>
          ) : (
            'Unassigned'
          )}
          {' · '}
          {windowOpen ? 'inside 24h window' : 'outside 24h window'}
        </p>
      </div>
    </div>
  );
}
