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
const clearBtn = document.getElementById('clearBtn');
const logoutBtn = document.getElementById('logoutBtn');

let currentUser = null;
let partnerUser = null;
let messages = [];
let nicknames = {};
let onlineUsers = [];
let replyTarget = null;
let editingMsgId = null;
let typingTimer = null;

function normalizeKey(name) {
  return String(name || '').trim().toLowerCase();
}

function getPartnerKey(user) {
  return normalizeKey(user) === 'nafia' ? 'abdulnafi' : 'nafia';
}
function updateHeader() {
  if (!currentUser) return;
  const me = normalizeKey(currentUser);
  const normalizedOnline = onlineUsers.map(normalizeKey);

  const otherOnline = normalizedOnline.find(u => u !== me);
  partnerUser = otherOnline || getPartnerKey(me);

  const displayName = nicknames[partnerUser] || partnerUser || 'Partner';
  partnerTitle.textContent = displayName;

  const isOnline = Boolean(otherOnline);
  statusDot.classList.toggle('online', isOnline);
  statusText.textContent = isOnline ? 'Online' : 'Offline';
}

function setReplyMode(msg) {
  editingMsgId = null;
  replyTarget = { id: msg.id, sender: msg.sender, text: msg.text };
  const senderLabel = normalizeKey(msg.sender) === currentUser ? 'You' : (nicknames[normalizeKey(msg.sender)] || msg.sender);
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

function renderMessages() {
  messagesEl.innerHTML = '';
  const lastMineIndex = [...messages].map(m => normalizeKey(m.sender)).lastIndexOf(currentUser);

  messages.forEach((msg, idx) => {
    const senderKey = normalizeKey(msg.sender);
    const isMine = senderKey === currentUser;
    const row = document.createElement('div');
    row.className = `msg-row ${isMine ? 'mine' : 'theirs'}`;

    const bubble = document.createElement('div');
    bubble.className = 'bubble';

    if (msg.replyTo) {
      const quote = document.createElement('div');
      quote.className = 'reply-quote';
      const qKey = normalizeKey(msg.replyTo.sender);
      const qSender = qKey === currentUser ? 'You' : (nicknames[qKey] || msg.replyTo.sender);
      quote.innerHTML = `<div class="reply-sender">${escapeHtml(qSender)}</div><div>${escapeHtml(msg.replyTo.text)}</div>`;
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

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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

  const choice = prompt(
    `Yaaru nickname maathanum?\n1 - My Nickname (${nicknames[me] || me})\n2 - Partner Nickname (${nicknames[partner] || partner})\n\nEnter 1 or 2:`
  );

  if (choice === '1') {
    const newMyNick = prompt('Enter your new nickname:', nicknames[me] || me);
    if (newMyNick && newMyNick.trim()) {
      socket.emit('updateNickname', { targetUser: me, newName: newMyNick.trim() });
    }
  } else if (choice === '2') {
    const newPartnerNick = prompt('Enter partner new nickname:', nicknames[partner] || partner);
    if (newPartnerNick && newPartnerNick.trim()) {
      socket.emit('updateNickname', { targetUser: partner, newName: newPartnerNick.trim() });
    }
  }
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
  messages = data.messages || [];
  nicknames = data.nicknames || {};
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
  const label = nicknames[key] || user;
  typingBar.textContent = isTyping ? `${label} is typing...` : '';
});

socket.on('messagesSeen', (payload) => {
  messages = Array.isArray(payload) ? payload : (payload.messages || messages);
  renderMessages();
});

socket.on('nicknameUpdated', (updated) => {
  nicknames = updated || {};
  updateHeader();
  renderMessages();
});

socket.on('chatCleared', () => {
  messages = [];
  renderMessages();
});
