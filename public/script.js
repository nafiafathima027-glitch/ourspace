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

const plusBtn = document.getElementById('plusBtn');
const attachMenu = document.getElementById('attachMenu');
const pickNormalBtn = document.getElementById('pickNormalBtn');
const pickOneViewBtn = document.getElementById('pickOneViewBtn');
const filePicker = document.getElementById('filePicker');

const nicknameBtn = document.getElementById('nicknameBtn');
const nicknameModal = document.getElementById('nicknameModal');
const myNickLabel = document.getElementById('myNickLabel');
const partnerNickLabel = document.getElementById('partnerNickLabel');
const myNickInput = document.getElementById('myNickInput');
const partnerNickInput = document.getElementById('partnerNickInput');
const cancelNickBtn = document.getElementById('cancelNickBtn');
const saveNickBtn = document.getElementById('saveNickBtn');

const mediaViewerModal = document.getElementById('mediaViewerModal');
const viewerTitle = document.getElementById('viewerTitle');
const viewerBody = document.getElementById('viewerBody');
const closeViewerBtn = document.getElementById('closeViewerBtn');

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
let pendingMedia = null;
let pendingOneView = false;
let activeOneViewMsgId = null;
let typingTimer = null;

const MAX_FILE_BYTES = 12 * 1024 * 1024;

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
  return idx === 0 ? 'Nafi' : 'Abdul';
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
  pendingMedia = null;
  pendingOneView = false;
  replyTarget = { id: msg.id, sender: msg.sender, text: msg.text || (msg.media ? msg.media.name : '') };
  const senderKey = normalizeKey(msg.sender);
  const senderLabel = senderKey === currentUser ? 'You' : getDisplayName(senderKey);
  bannerText.textContent = `Replying to ${senderLabel}: "${replyTarget.text}"`;
  bannerBar.classList.remove('hidden');
  messageInput.focus();
}

function setEditMode(msg) {
  replyTarget = null;
  pendingMedia = null;
  pendingOneView = false;
  editingMsgId = msg.id;
  bannerText.textContent = `Editing message: "${msg.text}"`;
  bannerBar.classList.remove('hidden');
  messageInput.value = msg.text || '';
  messageInput.focus();
}

function clearBanner() {
  replyTarget = null;
  editingMsgId = null;
  pendingMedia = null;
  pendingOneView = false;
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

function openViewer(title, media) {
  viewerTitle.textContent = title;
  viewerBody.innerHTML = '';

  if (media.mimeType && media.mimeType.startsWith('image/')) {
    const img = document.createElement('img');
    img.src = media.dataUrl;
    img.alt = media.name;
    viewerBody.appendChild(img);
  } else {
    const link = document.createElement('a');
    link.href = media.dataUrl;
    link.download = media.name;
    link.className = 'file-chip';
    link.textContent = `Download ${media.name}`;
    viewerBody.appendChild(link);
  }
  mediaViewerModal.classList.remove('hidden');
}

closeViewerBtn.addEventListener('click', () => {
  mediaViewerModal.classList.add('hidden');
  viewerBody.innerHTML = '';
  if (activeOneViewMsgId) {
    socket.emit('openOneViewMedia', { messageId: activeOneViewMsgId });
    activeOneViewMsgId = null;
  }
});

plusBtn.addEventListener('click', () => {
  attachMenu.classList.toggle('hidden');
});

pickNormalBtn.addEventListener('click', () => {
  pendingOneView = false;
  attachMenu.classList.add('hidden');
  filePicker.click();
});

pickOneViewBtn.addEventListener('click', () => {
  pendingOneView = true;
  attachMenu.classList.add('hidden');
  filePicker.click();
});

document.addEventListener('click', (e) => {
  if (!attachMenu.contains(e.target) && e.target !== plusBtn) {
    attachMenu.classList.add('hidden');
  }
});

function compressImageFile(file, maxSide = 1280, quality = 0.8) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);

    img.onload = () => {
      URL.revokeObjectURL(url);
      let { width, height } = img;
      if (width > maxSide || height > maxSide) {
        if (width > height) {
          height = Math.round((height * maxSide) / width);
          width = maxSide;
        } else {
          width = Math.round((width * maxSide) / height);
          height = maxSide;
        }
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, width, height);

      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      resolve({
        name: file.name.replace(/\.[^.]+$/, '') + '.jpg',
        mimeType: 'image/jpeg',
        size: Math.round((dataUrl.length * 3) / 4),
        dataUrl,
        oneView: pendingOneView
      });
    };

    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Image load failed'));
    };

    img.src = url;
  });
}

filePicker.addEventListener('change', async () => {
  const file = filePicker.files && filePicker.files[0];
  filePicker.value = '';
  if (!file) return;

  try {
    if (file.type && file.type.startsWith('image/')) {
      pendingMedia = await compressImageFile(file);
    } else {
      if (file.size > MAX_FILE_BYTES) {
        alert('File size 12MB-kulla irukkanum.');
        return;
      }
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      pendingMedia = {
        name: file.name,
        mimeType: file.type || 'application/octet-stream',
        size: file.size,
        dataUrl,
        oneView: pendingOneView
      };
    }

    editingMsgId = null;
    replyTarget = null;
    bannerText.textContent = `${pendingOneView ? 'One-View' : 'Attached'}: ${pendingMedia.name}`;
    bannerBar.classList.remove('hidden');
    messageInput.focus();
  } catch (err) {
    console.error(err);
    alert('Photo/file load panna mudiyala, innoru vaatti try pannunga.');
  }
});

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

    if (msg.media) {
      const mediaBox = document.createElement('div');
      mediaBox.className = 'media-box';

      if (msg.media.oneView) {
        if (msg.media.viewed || !msg.media.dataUrl) {
          const expired = document.createElement('div');
          expired.className = 'oneview-expired';
          expired.textContent = 'Opened once (expired)';
          mediaBox.appendChild(expired);
        } else if (isMine) {
          const mineNote = document.createElement('div');
          mineNote.className = 'oneview-expired';
          mineNote.textContent = `One-View sent (${escapeHtml(msg.media.name)})`;
          mediaBox.appendChild(mineNote);
        } else {
          const viewBtn = document.createElement('button');
          viewBtn.type = 'button';
          viewBtn.className = 'oneview-btn';
          viewBtn.textContent = `View once: ${msg.media.name}`;
          viewBtn.addEventListener('click', () => {
            activeOneViewMsgId = msg.id;
            openViewer(`One-View • ${msg.media.name}`, msg.media);
          });
          mediaBox.appendChild(viewBtn);
        }
      } else if (msg.media.dataUrl && msg.media.mimeType && msg.media.mimeType.startsWith('image/')) {
        const img = document.createElement('img');
        img.className = 'media-img';
        img.src = msg.media.dataUrl;
        img.alt = msg.media.name;
        img.addEventListener('click', () => openViewer(msg.media.name, msg.media));
        mediaBox.appendChild(img);
      } else if (msg.media.dataUrl) {
        const link = document.createElement('a');
        link.className = 'file-chip';
        link.href = msg.media.dataUrl;
        link.download = msg.media.name;
        link.textContent = `📎 ${msg.media.name}`;
        mediaBox.appendChild(link);
      }

      bubble.appendChild(mediaBox);
    }

    if (msg.text) {
      const textDiv = document.createElement('div');
      textDiv.className = 'msg-text';
      textDiv.textContent = msg.text;
      bubble.appendChild(textDiv);
    }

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

    if (isMine && msg.text) {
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
  if (!currentUser || (!text && !pendingMedia)) return;

  const payloadMedia = pendingMedia;
  const payloadReply = replyTarget;
  const wasEditing = Boolean(editingMsgId);
  const editId = editingMsgId;

  clearBanner();
  messageInput.value = '';
  socket.emit('typing', false);

  if (wasEditing) {
    if (!text) return;
    socket.emit('editMessage', { id: editId, newText: text });
    return;
  }

  socket.emit('sendMessage', {
    text,
    replyTo: payloadReply,
    media: payloadMedia
  }, (res) => {
    if (res && !res.ok) {
      alert('Send aagala, konjam neram kazhichu try pannunga.');
    }
  });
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

socket.on('oneViewConsumed', ({ messageId }) => {
  messages = messages.map(m => {
    if (m.id !== messageId || !m.media) return m;
    return { ...m, media: { ...m.media, viewed: true, dataUrl: null } };
  });
  renderMessages();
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
