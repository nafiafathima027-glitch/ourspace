const socket = io();

let currentUser = null;
let partnerUser = null;
let nicknames = {};
let typingTimeout;

const loginScreen = document.getElementById('loginScreen');
const chatScreen = document.getElementById('chatScreen');
const usernameInput = document.getElementById('usernameInput');
const passwordInput = document.getElementById('passwordInput');
const loginBtn = document.getElementById('loginBtn');
const loginError = document.getElementById('loginError');

const partnerTitle = document.getElementById('partnerTitle');
const statusText = document.getElementById('statusText');
const messagesBox = document.getElementById('messagesBox');
const messageForm = document.getElementById('messageForm');
const messageInput = document.getElementById('messageInput');

const nicknameBtn = document.getElementById('nicknameBtn');
const clearBtn = document.getElementById('clearBtn');
const logoutBtn = document.getElementById('logoutBtn');

// Login Submit
loginBtn.addEventListener('click', async () => {
  const username = usernameInput.value.trim();
  const password = passwordInput.value;

  const res = await fetch('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
  const data = await res.json();

  if (!data.success) {
    loginError.textContent = data.message;
    return;
  }

  currentUser = data.username;
  partnerUser = currentUser === 'nafia' ? 'partner' : 'nafia';

  loginScreen.classList.add('hidden');
  chatScreen.classList.remove('hidden');

  socket.emit('join', currentUser);
  socket.emit('markSeen', currentUser);
});

// Load saved messages & nicknames
socket.on('initData', (data) => {
  nicknames = data.nicknames;
  updatePartnerHeader();
  renderAllMessages(data.messages);
});

function updatePartnerHeader() {
  partnerTitle.textContent = nicknames[partnerUser] || partnerUser;
}

function renderAllMessages(messages) {
  messagesBox.innerHTML = '';
  messages.forEach(appendMessage);
  messagesBox.scrollTop = messagesBox.scrollHeight;
}

function appendMessage(msg) {
  const div = document.createElement('div');
  div.className = `msg ${msg.sender === currentUser ? 'sent' : 'received'}`;
  const tickHtml =
    msg.sender === currentUser
      ? `<span class="tick ${msg.seen ? 'seen' : ''}">${msg.seen ? '✓✓' : '✓'}</span>`
      : '';

  div.innerHTML = `
    <div>${escapeHtml(msg.text)}</div>
    <div class="msg-meta">${msg.time} ${tickHtml}</div>
  `;
  messagesBox.appendChild(div);
  messagesBox.scrollTop = messagesBox.scrollHeight;
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

// Send message
messageForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = messageInput.value.trim();
  if (!text) return;

  socket.emit('sendMessage', { sender: currentUser, text });
  messageInput.value = '';
  socket.emit('typing', { user: currentUser, isTyping: false });
});

socket.on('newMessage', (msg) => {
  appendMessage(msg);
  if (msg.sender !== currentUser && !chatScreen.classList.contains('hidden')) {
    socket.emit('markSeen', currentUser);
  }
});

// Seen ticks update
socket.on('messagesSeen', (messages) => {
  renderAllMessages(messages);
});

// Typing indicator
messageInput.addEventListener('input', () => {
  socket.emit('typing', { user: currentUser, isTyping: messageInput.value.length > 0 });
  clearTimeout(typingTimeout);
  typingTimeout = setTimeout(() => {
    socket.emit('typing', { user: currentUser, isTyping: false });
  }, 1500);
});

socket.on('displayTyping', ({ user, isTyping }) => {
  if (user !== currentUser) {
    statusText.textContent = isTyping ? `typing by ${nicknames[user] || user}...` : 'Online';
  }
});

socket.on('userStatus', ({ user, status }) => {
  if (user !== currentUser) {
    statusText.textContent = status;
  }
});

// Change Nickname (Instagram style)
nicknameBtn.addEventListener('click', () => {
  const newName = prompt('Enter new nickname for your partner:', nicknames[partnerUser] || '');
  if (newName && newName.trim()) {
    socket.emit('updateNickname', { targetUser: partnerUser, newName: newName.trim() });
  }
});

socket.on('nicknameUpdated', (updatedNicknames) => {
  nicknames = updatedNicknames;
  updatePartnerHeader();
});

// Clear Chat
clearBtn.addEventListener('click', () => {
  if (confirm('Ellam messages-um permanently delete pannalaama?')) {
    socket.emit('clearChat');
  }
});

socket.on('chatCleared', () => {
  messagesBox.innerHTML = '';
});

// Logout
logoutBtn.addEventListener('click', () => {
  window.location.reload();
});
