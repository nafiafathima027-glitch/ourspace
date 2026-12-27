const socket = io({
  reconnection: true,
  reconnectionAttempts: Infinity,
  reconnectionDelay: 1000
});

const loginScreen = document.getElementById('loginScreen');
const chatApp = document.getElementById('chatApp');
const loginForm = document.getElementById('loginForm');
const usernameInput = document.getElementById('usernameInput');
const passwordInput = document.getElementById('passwordInput');
const loginError = document.getElementById('loginError');

const partnerTitle = document.getElementById('partnerTitle');
const statusDot = document.getElementById('statusDot');
const statusText = document.getElementById('statusText');
const messagesEl = document.getElementById('messages');
const typingBar = document.getElementById('typingBar');

const bannerBar = document.getElementById('bannerBar');
const bannerText = document.getElementById('bannerText');
const cancelBannerBtn = document.getElementById('cancelBannerBtn');

const messageForm = document.getElementById('messageForm');
const messageInput = document.getElementById('messageInput');

const nicknameBtn = document.getElementById('nicknameBtn');
const nicknameModal = document.getElementById('nicknameModal');
const myNickLabel = document.getElementById('myNickLabel');
const partnerNickLabel = document.getElementById('partnerNickLabel');
const myNickInput = document.getElementById('myNickInput');
const partnerNickInput = document.getElementById('partnerNickInput');
const cancelNickBtn = document.getElementById('cancelNickBtn');
const saveNickBtn = document.getElementById('saveNickBtn');

const clearBtn = document.getElementById('clearBtn');
const logoutBtn = document.getElementById('logoutBtn');

let currentUser = null;
let partnerUser = null;
let knownUsers = [];
let messages = [];
let nicknames = {};
let viewerNicknames = {};
let onlineUsers = [];
let replyTarget = null;
let editingMsgId = null;
let typingTimer = null;

function normalizeKey(name) {
  return String(name || '').trim().toLowerCase();
}

function getPartnerKey(user) {
  const me = normalizeKey(user);
  const others = knownUsers.map(normalizeKey).filter(u => u && u !== me);
  return others[0] || me;
}

function getDefaultLabel(userKey) {
  const key = normalizeKey(userKey);
  const idx = knownUsers.map(normalizeKey).indexOf(key);
  return idx === 0 ? 'nafi' : 'abdul';
}

function getDisplayName(userKey) {
  const key = normalizeKey(userKey);
  const shared = nicknames[key];
  const viewerMap = viewerNicknames[currentUser] || {};
  return shared || viewerMap[key] || getDefaultLabel(key);
}

function updateHeader() {
  if (!currentUser) return;
  const me = normalizeKey(currentUser);
  const normalizedOnline = onlineUsers.map(normalizeKey);

  const otherOnline = normalizedOnline.find(u => u !== me);
  partnerUser = otherOnline || getPartnerKey(me);

  partnerTitle.textContent = getDisplayName(partnerUser);

  const isOnline = Boolean(otherOnline);
  statusDot.classList.toggle('online', isOnline);
  statusText.textContent = isOnline ? 'Online' : 'Offline';
}

function setReplyMode(msg) {
  editingMsgId = null;
  replyTarget = { id: msg.id, sender: msg.sender, text: msg.text };
  const senderKey = normalizeKey(msg.sender);
  const senderLabel = senderKey === currentUser ? 'You' : getDisplayName(senderKey);
  bannerText.textContent = `Replying to ${senderLabel}: "${msg.text}"`;
  bannerBar.classList.remove('hidden');
  messageInput.focus();
}

function setEditMode(msg) {
  replyTarget = null;
  editingMsgId = msg.id;
  bannerText.textContent = `Editing message: "${msg.text}"`;
  bannerBar.classList.remove('hidden');
  messageInput.value = msg.text;
  messageInput.focus();
}

function clearBanner() {
  replyTarget = null;
  editingMsgId = null;
  bannerBar.classList.add('hidden');
  bannerText.textContent = '';
}

cancelBannerBtn.addEventListener('click', () => {
  const wasEditing = Boolean(editingMsgId);
  clearBanner();
  if (wasEditing) messageInput.value = '';
});

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function scrollToMessage(targetId) {
  if (!targetId) return;
  const safeId = CSS.escape ? CSS.escape(String(targetId)) : String(targetId);
  const row = messagesEl.querySelector(`[data-msg-id="${safeId}"]`);
  if (!row) return;

  row.scrollIntoView({ behavior: 'smooth', block: 'center' });
  row.classList.remove('jump-highlight');
  void row.offsetWidth;
  row.classList.add('jump-highlight');

  setTimeout(() => {
    row.classList.remove('jump-highlight');
  }, 1500);
}

function renderMessages() {
  messagesEl.innerHTML = '';
  const lastMineIndex = [...messages].map(m => normalizeKey(m.sender)).lastIndexOf(currentUser);

  messages.forEach((msg, idx) => {
    const senderKey = normalizeKey(msg.sender);
    const isMine = senderKey === currentUser;
    const row = document.createElement('div');
    row.className = `msg-row ${isMine ? 'mine' : 'theirs'}`;
    if (msg.id) {
      row.dataset.msgId = String(msg.id);
    }

    const bubble = document.createElement('div');
    bubble.className = 'bubble';

    if (msg.replyTo) {
      const quote = document.createElement('div');
      quote.className = 'reply-quote';
      quote.title = 'Click to jump to original message';
      const qKey = normalizeKey(msg.replyTo.sender);
      const qSender = qKey === currentUser ? 'You' : getDisplayName(qKey);
      quote.innerHTML = `<div class="reply-sender">${escapeHtml(qSender)}</div><div>${escapeHtml(msg.replyTo.text)}</div>`;
      quote.addEventListener('click', () => scrollToMessage(msg.replyTo.id));
      bubble.appendChild(quote);
    }

    const textDiv = document.createElement('div');
    textDiv.className = 'msg-text';
    textDiv.textContent = msg.text;
    bubble.appendChild(textDiv);

    row.appendChild(bubble);

    const meta = document.createElement('div');
    meta.className = 'msg-meta';
    meta.textContent = msg.time || '';

    if (msg.edited) {
      const ed = document.createElement('span');
      ed.textContent = '(edited)';
      meta.appendChild(ed);
    }

    if (isMine) {
      const seenSpan = document.createElement('span');
      seenSpan.className = msg.seen ? 'seen-label' : '';
      if (idx === lastMineIndex && msg.seen) {
        seenSpan.textContent = '✓✓ Seen now';
      } else {
        seenSpan.textContent = msg.seen ? '✓✓' : '✓';
      }
      meta.appendChild(seenSpan);
    }

    row.appendChild(meta);

    const actions = document.createElement('div');
    actions.className = 'msg-actions';

    const replyBtn = document.createElement('button');
    replyBtn.type = 'button';
    replyBtn.textContent = 'Reply';
    replyBtn.addEventListener('click', () => setReplyMode(msg));
    actions.appendChild(replyBtn);

    if (isMine) {
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.textContent = 'Edit';
      editBtn.addEventListener('click', () => setEditMode(msg));
      actions.appendChild(editBtn);
    }

    row.appendChild(actions);
    messagesEl.appendChild(row);
  });

  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function notifySeenIfVisible() {
  if (!currentUser || document.hidden) return;
  const hasUnreadFromPartner = messages.some(m => normalizeKey(m.sender) !== currentUser && !m.seen);
  if (hasUnreadFromPartner) {
    socket.emit('markSeen', currentUser);
  }
}

loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  loginError.textContent = '';

  const res = await fetch('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: usernameInput.value,
      password: passwordInput.value
    })
  });

  const data = await res.json();
  if (!res.ok || !data.success) {
    loginError.textContent = data.message || 'Invalid username or password!';
    return;
  }

  currentUser = normalizeKey(data.username);
  loginScreen.classList.add('hidden');
  chatApp.classList.remove('hidden');

  socket.emit('join', currentUser);
});

socket.on('connect', () => {
  if (currentUser) {
    socket.emit('join', currentUser);
  }
});

messageForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = messageInput.value.trim();
  if (!text || !currentUser) return;

  if (editingMsgId) {
    socket.emit('editMessage', { id: editingMsgId, newText: text });
    clearBanner();
    messageInput.value = '';
    return;
  }

  socket.emit('sendMessage', {
    text,
    replyTo: replyTarget
  });

  clearBanner();
  messageInput.value = '';
  socket.emit('typing', false);
});

messageInput.addEventListener('input', () => {
  if (!currentUser) return;
  socket.emit('typing', true);
  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => {
    socket.emit('typing', false);
  }, 1200);
});

nicknameBtn.addEventListener('click', () => {
  if (!currentUser) return;
  const me = normalizeKey(currentUser);
  const partner = partnerUser || getPartnerKey(me);

  myNickLabel.textContent = 'Your Nickname';
  partnerNickLabel.textContent = 'Partner Nickname';

  myNickInput.value = getDisplayName(me);
  partnerNickInput.value = getDisplayName(partner);
  nicknameModal.classList.remove('hidden');
});

cancelNickBtn.addEventListener('click', () => {
  nicknameModal.classList.add('hidden');
});

saveNickBtn.addEventListener('click', () => {
  if (!currentUser) return;
  const me = normalizeKey(currentUser);
  socket.emit('updateNickname', {
    viewer: me,
    myNickname: myNickInput.value.trim(),
    partnerNickname: partnerNickInput.value.trim()
  });
  nicknameModal.classList.add('hidden');
});

clearBtn.addEventListener('click', () => {
  if (confirm('Clear all chat messages for both?')) {
    socket.emit('clearChat');
  }
});

logoutBtn.addEventListener('click', () => {
  location.reload();
});

document.addEventListener('visibilitychange', notifySeenIfVisible);
window.addEventListener('focus', notifySeenIfVisible);

// Socket Events
socket.on('initData', (data) => {
  knownUsers = Array.isArray(data.users) && data.users.length
    ? data.users.map(normalizeKey)
    : Object.keys(data.nicknames || {}).map(normalizeKey);
  messages = data.messages || [];
  nicknames = { ...(data.nicknames || {}) };
  viewerNicknames = data.viewerNicknames || {};
  onlineUsers = data.onlineUsers || [];
  updateHeader();
  renderMessages();
  notifySeenIfVisible();
});

socket.on('onlineUsersUpdate', (users) => {
  onlineUsers = users || [];
  updateHeader();
});

socket.on('newMessage', (msg) => {
  messages.push(msg);
  renderMessages();
  notifySeenIfVisible();
});

socket.on('messageEdited', (updatedMsg) => {
  messages = messages.map(m => (m.id === updatedMsg.id ? updatedMsg : m));
  renderMessages();
});

socket.on('displayTyping', ({ user, isTyping }) => {
  const key = normalizeKey(user);
  if (key === currentUser) return;
  const label = getDisplayName(key);
  typingBar.textContent = isTyping ? `${label} is typing...` : '';
});

socket.on('messagesSeen', (payload) => {
  messages = Array.isArray(payload) ? payload : (payload.messages || messages);
  renderMessages();
});

socket.on('nicknameUpdated', (updated) => {
  nicknames = { ...(updated || {}) };
  updateHeader();
  renderMessages();
});

socket.on('viewerNicknamesUpdated', (updated) => {
  viewerNicknames = updated || {};
  updateHeader();
  renderMessages();
});

socket.on('chatCleared', () => {
  messages = [];
  renderMessages();
});
