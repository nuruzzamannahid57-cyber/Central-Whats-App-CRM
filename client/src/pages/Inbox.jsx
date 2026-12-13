import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import api from '../api.js';
import { useAuth, useRole } from '../auth.jsx';
import { useSocketEvent, connectSocket } from '../socket.js';
import ConversationList from '../inbox/ConversationList.jsx';
import ChatWindow from '../inbox/ChatWindow.jsx';
import CustomerPanel from '../inbox/CustomerPanel.jsx';
import { Toast } from '../ui.jsx';

const DEFAULT_FILTERS = { status: '', sla: '', memberId: '', tagId: '', q: '', unassignedOnly: '' };

export default function Inbox() {
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { boot } = useAuth();
  const { isMember, isAdmin, isSuper } = useRole();

  const [filters, setFilters] = useState(() => ({
    ...DEFAULT_FILTERS,
    memberId: searchParams.get('memberId') || '',
    status: searchParams.get('status') || '',
  }));
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [conv, setConv] = useState(null);
  const [messages, setMessages] = useState([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [toast, setToast] = useState(null);
  const [mobileChat, setMobileChat] = useState(false);
  const membersRef = useRef([]);
  membersRef.current = boot?.data?.members ?? [];

  const members = boot?.data?.members ?? [];
  const tags = boot?.data?.tags ?? [];
  const templates = boot?.data?.templates ?? [];

  const showToast = useCallback((message, type = 'ok') => setToast({ message, type }), []);

  // ---------- list ----------
  const fetchList = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (filters.status) params.set('status', filters.status);
      if (filters.sla) params.set('sla', filters.sla);
      if (filters.memberId && filters.memberId !== 'mine') params.set('memberId', filters.memberId);
      if (filters.memberId === 'mine') params.set('mine', '1');
      if (filters.tagId) params.set('tagId', filters.tagId);
      if (filters.q) params.set('q', filters.q);
      if (filters.unassignedOnly) params.set('unassignedOnly', '1');
      params.set('pageSize', '50');
      const data = await api.get(`/api/conversations?${params}`);
      setItems(data.items);
      setTotal(data.total);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setLoading(false);
    }
  }, [filters, showToast]);

  useEffect(() => {
    const t = setTimeout(fetchList, filters.q ? 300 : 0);
    return () => clearTimeout(t);
  }, [fetchList, filters.q]);

  // ---------- detail ----------
  const fetchDetail = useCallback(
    async (convId) => {
      if (!convId) {
        setConv(null);
        setMessages([]);
        return;
      }
      try {
        const data = await api.get(`/api/conversations/${convId}`);
        setConv(data.conversation);
        api.post(`/api/conversations/${convId}/read`).catch(() => {});
        setLoadingMessages(true);
        const msgs = await api.get(`/api/conversations/${convId}/messages?limit=100`);
        setMessages(msgs.messages);
        setItems((prev) => prev.map((c) => (c.id === convId ? { ...c, ...mapConv(data.conversation), unreadCount: 0 } : c)));
      } catch (err) {
        if (err.status === 404) {
          showToast('Conversation not found (it may be outside your visibility)', 'warn');
          navigate('/');
        } else {
          showToast(err.message, 'error');
        }
      } finally {
        setLoadingMessages(false);
      }
    },
    [navigate, showToast]
  );

  useEffect(() => {
    fetchDetail(id);
    setMobileChat(!!id);
  }, [id, fetchDetail]);

  // ---------- real-time ----------
  useEffect(() => {
    connectSocket();
  }, []);

  const refreshForEvent = useCallback(
    (payload) => {
      fetchList();
      if (payload?.conversationId && payload.conversationId === id) {
        if (payload.conversation) setConv((c) => (c ? { ...c, ...mapConv(payload.conversation) } : c));
        if (payload.message) {
          setMessages((prev) => (prev.some((m) => m.id === payload.message.id) ? prev : [...prev, payload.message]));
        }
      }
    },
    [fetchList, id]
  );

  useSocketEvent('conversation:updated', refreshForEvent);
  useSocketEvent('message:new', refreshForEvent);
  useSocketEvent('sla:updated', (p) => {
    fetchList();
    if (p?.conversationId === id) fetchDetail(id);
  });
  useSocketEvent('message:status', (p) => {
    if (p?.conversationId !== id) return;
    setMessages((prev) => prev.map((m) => (m.wamid === p.wamid || m.id === p.messageId ? { ...m, status: p.status } : m)));
  });

  // ---------- actions ----------
  const onSend = async (payload) => {
    const data = await api.post(`/api/conversations/${id}/messages`, payload);
    setMessages((prev) => (prev.some((m) => m.id === data.message.id) ? prev : [...prev, data.message]));
    setConv((c) => (c ? { ...c, ...mapConv(data.conversation) } : c));
    fetchList();
  };

  const onNote = async (body) => {
    const data = await api.post(`/api/conversations/${id}/notes`, { body });
    setMessages((prev) => [...prev, data.note]);
  };

  const onPatch = async (patch) => {
    try {
      const data = await api.patch(`/api/conversations/${id}`, patch);
      setConv((c) => (c ? { ...c, ...mapConv(data.conversation) } : c));
      fetchList();
      showToast(`Status → ${patch.status}`);
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const onAssign = async (memberId) => {
    try {
      const data = await api.post(`/api/conversations/${id}/assign`, { memberId });
      setConv((c) => (c ? { ...c, ...mapConv(data.conversation) } : c));
      fetchList();
      showToast('Conversation reassigned (SLA clock stopped)');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const onClaim = async () => {
    try {
      const data = await api.post(`/api/conversations/${id}/claim`);
      setConv((c) => (c ? { ...c, ...mapConv(data.conversation) } : c));
      fetchList();
      showToast('Claimed! The chat is now yours');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const onTagAdd = async (tagId) => {
    try {
      await api.post(`/api/conversations/${id}/tags`, { tagId });
      const data = await api.get(`/api/conversations/${id}`);
      setConv(data.conversation);
      fetchList();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const onTagRemove = async (tagId) => {
    try {
      await api.del(`/api/conversations/${id}/tags/${tagId}`);
      const data = await api.get(`/api/conversations/${id}`);
      setConv(data.conversation);
      fetchList();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const loadOlder = async () => {
    if (!messages.length) return;
    const before = messages[0].created_at;
    const data = await api.get(`/api/conversations/${id}/messages?before=${encodeURIComponent(before)}&limit=50`);
    setMessages((prev) => [...data.messages, ...prev]);
  };

  const selectConv = (convId) => navigate(`/inbox/${convId}`);
  const closeMobileChat = () => {
    setMobileChat(false);
    navigate('/');
  };

  const showMemberFilter = isAdmin || isSuper;
  const showClaimQueue = isMember;

  return (
    <div className="flex h-full min-h-0">
      <div className={cx('h-full w-full shrink-0 md:w-80 lg:w-96', mobileChat && 'hidden md:block')}>
        <ConversationList
          items={items}
          loading={loading}
          selectedId={id}
          onSelect={selectConv}
          filters={filters}
          setFilters={setFilters}
          members={members}
          tags={tags}
          showMemberFilter={showMemberFilter}
          onClaimFilter={showClaimQueue}
        />
      </div>

      <div className={cx('min-w-0 flex-1', !mobileChat && 'hidden md:flex')}>
        <ChatWindow
          conv={conv}
          messages={messages}
          loadingMessages={loadingMessages}
          members={members}
          templates={templates}
          onSend={onSend}
          onNote={onNote}
          onPatch={onPatch}
          onAssign={onAssign}
          onClaim={onClaim}
          onLoadOlder={loadOlder}
          onOpenList={closeMobileChat}
          canAssign={isAdmin || isSuper}
        />
      </div>

      <CustomerPanel
        conv={conv}
        tags={tags}
        onTagAdd={onTagAdd}
        onTagRemove={onTagRemove}
        canEditTags={!isMember || conv?.assignedTo === boot?.data?.user?.id}
        canEditCustomer={!isMember || conv?.assignedTo === boot?.data?.user?.id}
      />

      <Toast toast={toast} onClose={() => setToast(null)} />
      <span className="hidden">{total}</span>
    </div>
  );
}

/** Server payload (snake) → conversation shape used in the list (camel). */
function mapConv(c) {
  if (!c) return c;
  if ('assignedTo' in c) return c;
  return {
    id: c.id,
    status: c.status,
    slaStatus: c.sla_status,
    unreadCount: c.unread_count,
    assignedTo: c.assigned_to,
    lastIncomingAt: c.last_incoming_at,
    lastAgentReplyAt: c.last_agent_reply_at,
    resolvedAt: c.resolved_at,
  };
}

function cx(...parts) {
  return parts.filter(Boolean).join(' ');
}
