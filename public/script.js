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

const moreMenuBtn = document.getElementById('moreMenuBtn');
const moreMenu = document.getElementById('moreMenu');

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

const deleteModal = document.getElementById('deleteModal');
const deletePreview = document.getElementById('deletePreview');
const delForMeBtn = document.getElementById('delForMeBtn');
const delForEveryoneBtn = document.getElementById('delForEveryoneBtn');
const cancelDelBtn = document.getElementById('cancelDelBtn');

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
let publicKeys = {};
let aesKey = null;
let onlineUsers = [];
let replyTarget = null;
let editingMsgId = null;
let deleteTargetMsg = null;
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

// --- Web Crypto E2EE (ECDH P-256 + AES-GCM) ---
function bytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr;
}

async function ensureLocalKeyPair(userKey) {
  const storageKey = `chatify_ecdh_${userKey}`;
  let pairJwk = null;
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved) pairJwk = JSON.parse(saved);
  } catch (_) {}

  if (!pairJwk) {
    const kp = await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveKey']
    );
    const pubJwk = await crypto.subtle.exportKey('jwk', kp.publicKey);
    const privJwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
    pairJwk = { pubJwk, privJwk };
    localStorage.setItem(storageKey, JSON.stringify(pairJwk));
  }

  const privateKey = await crypto.subtle.importKey(
    'jwk',
    pairJwk.privJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveKey']
  );

  socket.emit('registerPublicKey', pairJwk.pubJwk);
  return privateKey;
}

let myPrivateKey = null;

async function deriveSharedAesKey() {
  if (!currentUser || !myPrivateKey) return;
  const partner = getPartnerKey(currentUser);
  const partnerPub = publicKeys[partner];
  if (!partnerPub) return;

  const importedPub = await crypto.subtle.importKey(
    'jwk',
    partnerPub,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  aesKey = await crypto.subtle.deriveKey(
    { name: 'ECDH', public: importedPub },
    myPrivateKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function encryptPayload(obj) {
  if (!aesKey) return null;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(JSON.stringify(obj));
  const cipherBuffer = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, encoded);
  return {
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(cipherBuffer))
  };
}

async function decryptPayload(e2ee) {
  if (!aesKey || !e2ee || !e2ee.iv || !e2ee.ciphertext) return null;
  try {
    const iv = base64ToBytes(e2ee.iv);
    const data = base64ToBytes(e2ee.ciphertext);
    const plainBuffer = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aesKey, data);
    return JSON.parse(new TextDecoder().decode(plainBuffer));
  } catch (_) {
    return null;
  }
}

async function hydrateDecryptedMessages() {
  for (const msg of messages) {
    if (msg.e2ee && !msg._decrypted) {
      const dec = await decryptPayload(msg.e2ee);
      if (dec) {
        msg._decrypted = dec;
      }
    }
  }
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

function getMsgContent(msg) {
  if (msg._decrypted) {
    return {
      text: msg._decrypted.text || '',
      media: msg._decrypted.media || null
    };
  }
  return {
    text: msg.text || '',
    media: msg.media || null
  };
}

function setReplyMode(msg) {
  const content = getMsgContent(msg);
  editingMsgId = null;
  pendingMedia = null;
  pendingOneView = false;
  replyTarget = {
    id: msg.id,
    sender: msg.sender,
    text: content.text || (content.media ? content.media.name : 'Media')
  };
  const senderKey = normalizeKey(msg.sender);
  const senderLabel = senderKey === currentUser ? 'You' : getDisplayName(senderKey);
  bannerText.textContent = `Replying to ${senderLabel}: "${replyTarget.text}"`;
  bannerBar.classList.remove('hidden');
  messageInput.focus();
}

function setEditMode(msg) {
  const content = getMsgContent(msg);
  replyTarget = null;
  pendingMedia = null;
  pendingOneView = false;
  editingMsgId = msg.id;
  bannerText.textContent = `Editing message: "${content.text}"`;
  bannerBar.classList.remove('hidden');
  messageInput.value = content.text || '';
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

// 3-Dots Menu
moreMenuBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  moreMenu.classList.toggle('hidden');
});

document.addEventListener('click', (e) => {
  if (!moreMenu.contains(e.target) && e.target !== moreMenuBtn) {
    moreMenu.classList.add('hidden');
  }
  if (!attachMenu.contains(e.target) && e.target !== plusBtn) {
    attachMenu.classList.add('hidden');
  }
});

// Long-Press Delete Modal
function openDeleteModal(msg) {
  const content = getMsgContent(msg);
  const isMine = normalizeKey(msg.sender) === currentUser;
  deleteTargetMsg = msg;
  deletePreview.textContent = content.text || (content.media ? content.media.name : 'Message');
  delForEveryoneBtn.classList.toggle('hidden', !isMine || Boolean(msg.deletedForEveryone));
  deleteModal.classList.remove('hidden');
}

cancelDelBtn.addEventListener('click', () => {
  deleteTargetMsg = null;
  deleteModal.classList.add('hidden');
});

delForMeBtn.addEventListener('click', () => {
  if (!deleteTargetMsg) return;
  socket.emit('deleteMessage', { id: deleteTargetMsg.id, scope: 'me' });
  deleteTargetMsg = null;
  deleteModal.classList.add('hidden');
});

delForEveryoneBtn.addEventListener('click', () => {
  if (!deleteTargetMsg) return;
  socket.emit('deleteMessage', { id: deleteTargetMsg.id, scope: 'everyone' });
  deleteTargetMsg = null;
  deleteModal.classList.add('hidden');
});

function attachLongPress(el, msg) {
  let timer = null;
  const start = () => {
    clearTimeout(timer);
    timer = setTimeout(() => openDeleteModal(msg), 550);
  };
  const cancel = () => clearTimeout(timer);

  el.addEventListener('touchstart', start, { passive: true });
  el.addEventListener('touchend', cancel);
  el.addEventListener('touchmove', cancel);
  el.addEventListener('mousedown', (e) => {
    if (e.button === 0) start();
  });
  el.addEventListener('mouseup', cancel);
  el.addEventListener('mouseleave', cancel);
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    openDeleteModal(msg);
  });
}

// Attachments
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
  const visibleMessages = messages.filter(m => !(Array.isArray(m.deletedFor) && m.deletedFor.includes(currentUser)));
  const lastMineIndex = [...visibleMessages].map(m => normalizeKey(m.sender)).lastIndexOf(currentUser);

  visibleMessages.forEach((msg, idx) => {
    const senderKey = normalizeKey(msg.sender);
    const isMine = senderKey === currentUser;
    const row = document.createElement('div');
    row.className = `msg-row ${isMine ? 'mine' : 'theirs'}`;
    if (msg.id) row.dataset.msgId = String(msg.id);

    const bubble = document.createElement('div');
    bubble.className = 'bubble';

    if (msg.deletedForEveryone || msg.oneViewConsumed) {
      const del = document.createElement('div');
      del.className = 'deleted-text';
      del.textContent = msg.oneViewConsumed ? 'Opened once (expired)' : 'This message was deleted';
      bubble.appendChild(del);
    } else {
      const content = getMsgContent(msg);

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

      if (content.media) {
        const mediaBox = document.createElement('div');
        mediaBox.className = 'media-box';

        if (content.media.oneView) {
          if (content.media.viewed || !content.media.dataUrl) {
            const expired = document.createElement('div');
            expired.className = 'oneview-expired';
            expired.textContent = 'Opened once (expired)';
            mediaBox.appendChild(expired);
          } else if (isMine) {
            const mineNote = document.createElement('div');
            mineNote.className = 'oneview-expired';
            mineNote.textContent = `One-View sent (${escapeHtml(content.media.name)})`;
            mediaBox.appendChild(mineNote);
          } else {
            const viewBtn = document.createElement('button');
            viewBtn.type = 'button';
            viewBtn.className = 'oneview-btn';
            viewBtn.textContent = `View once: ${content.media.name}`;
            viewBtn.addEventListener('click', () => {
              activeOneViewMsgId = msg.id;
              openViewer(`One-View • ${content.media.name}`, content.media);
            });
            mediaBox.appendChild(viewBtn);
          }
        } else if (content.media.dataUrl && content.media.mimeType && content.media.mimeType.startsWith('image/')) {
          const img = document.createElement('img');
          img.className = 'media-img';
          img.src = content.media.dataUrl;
          img.alt = content.media.name;
          img.addEventListener('click', () => openViewer(content.media.name, content.media));
          mediaBox.appendChild(img);
        } else if (content.media.dataUrl) {
          const link = document.createElement('a');
          link.className = 'file-chip';
          link.href = content.media.dataUrl;
          link.download = content.media.name;
          link.textContent = `📎 ${content.media.name}`;
          mediaBox.appendChild(link);
        }

        bubble.appendChild(mediaBox);
      }

      if (content.text) {
        const textDiv = document.createElement('div');
        textDiv.className = 'msg-text';
        textDiv.textContent = content.text;
        bubble.appendChild(textDiv);
      } else if (msg.e2ee && !msg._decrypted) {
        const locked = document.createElement('div');
        locked.className = 'deleted-text';
        locked.textContent = '🔒 Waiting for partner encryption key...';
        bubble.appendChild(locked);
      }
    }

    row.appendChild(bubble);
    attachLongPress(row, msg);

    const meta = document.createElement('div');
    meta.className = 'msg-meta';
    meta.textContent = msg.time || '';

    if (msg.edited && !msg.deletedForEveryone) {
      const ed = document.createElement('span');
      ed.textContent = '(edited)';
      meta.appendChild(ed);
    }

    if (isMine && !msg.deletedForEveryone) {
      const seenSpan = document.createElement('span');
      seenSpan.className = msg.seen ? 'seen-label' : '';
      seenSpan.textContent = (idx === lastMineIndex && msg.seen) ? '✓✓ Seen now' : (msg.seen ? '✓✓' : '✓');
      meta.appendChild(seenSpan);
    }

    row.appendChild(meta);

    if (!msg.deletedForEveryone && !msg.oneViewConsumed) {
      const actions = document.createElement('div');
      actions.className = 'msg-actions';

      const replyBtn = document.createElement('button');
      replyBtn.type = 'button';
      replyBtn.textContent = 'Reply';
      replyBtn.addEventListener('click', () => setReplyMode(msg));
      actions.appendChild(replyBtn);

      if (isMine && getMsgContent(msg).text) {
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.textContent = 'Edit';
        editBtn.addEventListener('click', () => setEditMode(msg));
        actions.appendChild(editBtn);
      }

      row.appendChild(actions);
    }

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
  myPrivateKey = await ensureLocalKeyPair(currentUser);
  await deriveSharedAesKey();
});

socket.on('connect', async () => {
  if (currentUser) {
    socket.emit('join', currentUser);
    myPrivateKey = await ensureLocalKeyPair(currentUser);
    await deriveSharedAesKey();
  }
});

messageForm.addEventListener('submit', async (e) => {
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
    const encEdit = await encryptPayload({ text, media: null });
    socket.emit('editMessage', { id: editId, newText: text, e2ee: encEdit });
    return;
  }

  const encMsg = await encryptPayload({ text, media: payloadMedia });

  socket.emit('sendMessage', {
    text: encMsg ? '' : text,
    media: encMsg ? null : payloadMedia,
    e2ee: encMsg,
    oneViewMeta: payloadMedia && payloadMedia.oneView ? { oneView: true } : null,
    replyTo: payloadReply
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
  moreMenu.classList.add('hidden');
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
  moreMenu.classList.add('hidden');
  if (confirm('Clear all chat messages for both?')) {
    socket.emit('clearChat');
  }
});

logoutBtn.addEventListener('click', () => {
  moreMenu.classList.add('hidden');
  location.reload();
});

document.addEventListener('visibilitychange', notifySeenIfVisible);
window.addEventListener('focus', notifySeenIfVisible);

// Socket Events
socket.on('initData', async (data) => {
  knownUsers = Array.isArray(data.users) && data.users.length
    ? data.users.map(normalizeKey)
    : Object.keys(data.nicknames || {}).map(normalizeKey);
  messages = data.messages || [];
  nicknames = { ...(data.nicknames || {}) };
  viewerNicknames = data.viewerNicknames || {};
  publicKeys = data.publicKeys || {};
  onlineUsers = data.onlineUsers || [];

  await deriveSharedAesKey();
  await hydrateDecryptedMessages();

  updateHeader();
  renderMessages();
  notifySeenIfVisible();
});

socket.on('publicKeysUpdated', async (keys) => {
  publicKeys = keys || {};
  await deriveSharedAesKey();
  await hydrateDecryptedMessages();
  renderMessages();
});

socket.on('onlineUsersUpdate', (users) => {
  onlineUsers = users || [];
  updateHeader();
});

socket.on('newMessage', async (msg) => {
  if (msg.e2ee) {
    msg._decrypted = await decryptPayload(msg.e2ee);
  }
  messages.push(msg);
  renderMessages();
  notifySeenIfVisible();
});

socket.on('oneViewConsumed', ({ messageId }) => {
  messages = messages.map(m => {
    if (m.id !== messageId) return m;
    return {
      ...m,
      oneViewConsumed: true,
      e2ee: null,
      _decrypted: null,
      media: m.media ? { ...m.media, viewed: true, dataUrl: null } : null
    };
  });
  renderMessages();
});

socket.on('messageEdited', async (updatedMsg) => {
  if (updatedMsg.e2ee) {
    updatedMsg._decrypted = await decryptPayload(updatedMsg.e2ee);
  }
  messages = messages.map(m => (m.id === updatedMsg.id ? updatedMsg : m));
  renderMessages();
});

socket.on('messageDeleted', ({ id, scope, user }) => {
  if (scope === 'everyone') {
    messages = messages.map(m => (m.id === id
      ? { ...m, deletedForEveryone: true, text: '', media: null, e2ee: null, _decrypted: null }
      : m));
  } else if (scope === 'me' && user === currentUser) {
    messages = messages.map(m => {
      if (m.id !== id) return m;
      const list = Array.isArray(m.deletedFor) ? m.deletedFor : [];
      return { ...m, deletedFor: [...new Set([...list, currentUser])] };
    });
  }
  renderMessages();
});

socket.on('displayTyping', ({ user, isTyping }) => {
  const key = normalizeKey(user);
  if (key === currentUser) return;
  const label = getDisplayName(key);
  typingBar.textContent = isTyping ? `${label} is typing...` : '';
});

socket.on('messagesSeen', (payload) => {
  const incoming = Array.isArray(payload) ? payload : (payload.messages || messages);
  const oldDecrypted = new Map(messages.filter(m => m._decrypted).map(m => [m.id, m._decrypted]));
  messages = incoming.map(m => (oldDecrypted.has(m.id) ? { ...m, _decrypted: oldDecrypted.get(m.id) } : m));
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
