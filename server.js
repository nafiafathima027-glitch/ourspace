const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 25 * 1024 * 1024
});

const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'data.json');

// Replace with your updated lowercase usernames & passwords
const USERS = {
  "nafia": "1234",
  "abdul": "an143"
};

const USER_KEYS = Object.keys(USERS);
const onlineSockets = new Map(); // username -> Set(socket.id)

function normalizeKey(name) {
  return String(name || '').trim().toLowerCase();
}

function getPartnerKey(userKey) {
  const me = normalizeKey(userKey);
  return USER_KEYS.find(u => normalizeKey(u) !== me) || me;
}

function formatISTTime() {
  return new Date().toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  });
}

function getOnlineUsers() {
  return Array.from(onlineSockets.keys());
}

function buildDefaultNicknames() {
  const map = {};
  USER_KEYS.forEach((u, idx) => {
    map[normalizeKey(u)] = idx === 0 ? 'nafi' : 'abdul';
  });
  return map;
}

function buildDefaultViewerNicknames(baseNicknames) {
  const result = {};
  USER_KEYS.forEach((viewer) => {
    const vKey = normalizeKey(viewer);
    result[vKey] = { ...baseNicknames };
  });
  return result;
}

function loadData() {
  const defaultNicknames = buildDefaultNicknames();
  const fallback = {
    messages: [],
    nicknames: defaultNicknames,
    viewerNicknames: buildDefaultViewerNicknames(defaultNicknames),
    publicKeys: {}
  };

  try {
    if (!fs.existsSync(DATA_FILE)) {
      fs.writeFileSync(DATA_FILE, JSON.stringify(fallback, null, 2));
      return fallback;
    }

    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const parsed = raw.trim() ? JSON.parse(raw) : fallback;

    const mergedNicknames = { ...defaultNicknames, ...(parsed.nicknames || {}) };
    const mergedViewerNicknames = buildDefaultViewerNicknames(mergedNicknames);

    if (parsed.viewerNicknames && typeof parsed.viewerNicknames === 'object') {
      Object.keys(parsed.viewerNicknames).forEach((viewer) => {
        const vKey = normalizeKey(viewer);
        mergedViewerNicknames[vKey] = {
          ...(mergedViewerNicknames[vKey] || {}),
          ...(parsed.viewerNicknames[viewer] || {})
        };
      });
    }

    return {
      messages: Array.isArray(parsed.messages) ? parsed.messages : [],
      nicknames: mergedNicknames,
      viewerNicknames: mergedViewerNicknames,
      publicKeys: parsed.publicKeys && typeof parsed.publicKeys === 'object' ? parsed.publicKeys : {}
    };
  } catch (err) {
    console.error('loadData error:', err);
    return fallback;
  }
}

function saveData(data) {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
  } catch (err) {
    console.error('saveData error:', err);
  }
}

app.use(express.json({ limit: '25mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => {
  const publicIndex = path.join(__dirname, 'public', 'index.html');
  const rootIndex = path.join(__dirname, 'index.html');
  if (fs.existsSync(publicIndex)) return res.sendFile(publicIndex);
  if (fs.existsSync(rootIndex)) return res.sendFile(rootIndex);
  res.status(404).send('index.html missing');
});

app.post('/api/login', (req, res) => {
  const { username, password } = req.body;
  const userKey = normalizeKey(username);
  if (USERS[userKey] && USERS[userKey] === password) {
    return res.json({ success: true, username: userKey });
  }
  return res.status(401).json({ success: false, message: 'Invalid username or password!' });
});

io.on('connection', (socket) => {
  let currentUser = null;

  socket.on('join', (username) => {
    const userKey = normalizeKey(username);
    if (!USERS[userKey]) return;
    currentUser = userKey;

    if (!onlineSockets.has(userKey)) {
      onlineSockets.set(userKey, new Set());
    }
    onlineSockets.get(userKey).add(socket.id);

    const data = loadData();
    socket.emit('initData', {
      ...data,
      users: USER_KEYS,
      onlineUsers: getOnlineUsers()
    });

    io.emit('onlineUsersUpdate', getOnlineUsers());
  });

  socket.on('registerPublicKey', (jwk) => {
    if (!currentUser || !jwk || typeof jwk !== 'object') return;
    const data = loadData();
    data.publicKeys = data.publicKeys || {};
    data.publicKeys[currentUser] = jwk;
    saveData(data);
    io.emit('publicKeysUpdated', data.publicKeys);
  });

  socket.on('sendMessage', (msg, ack) => {
    try {
      if (!currentUser || !msg) return;

      // Accepts E2EE payload ({ iv, ciphertext }) or fallback media/text
      const e2ee = msg.e2ee && msg.e2ee.iv && msg.e2ee.ciphertext ? {
        iv: String(msg.e2ee.iv),
        ciphertext: String(msg.e2ee.ciphertext)
      } : null;

      const cleanText = e2ee ? '' : (msg.text || '').trim();
      const media = (!e2ee && msg.media && typeof msg.media.dataUrl === 'string' && msg.media.dataUrl.startsWith('data:')) ? {
        name: String(msg.media.name || 'photo.jpg').slice(0, 120),
        mimeType: String(msg.media.mimeType || 'image/jpeg').slice(0, 100),
        size: Number(msg.media.size || 0),
        dataUrl: msg.media.dataUrl,
        oneView: Boolean(msg.media.oneView),
        viewed: false
      } : null;

      if (!e2ee && !cleanText && !media) {
        if (typeof ack === 'function') ack({ ok: false, reason: 'empty' });
        return;
      }

      const data = loadData();
      const newMsg = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        sender: currentUser,
        e2ee,
        text: cleanText,
        media,
        oneViewMeta: msg.oneViewMeta || null,
        time: formatISTTime(),
        seen: false,
        edited: false,
        deletedForEveryone: false,
        deletedFor: [],
        replyTo: msg.replyTo ? {
          id: msg.replyTo.id,
          sender: normalizeKey(msg.replyTo.sender),
          text: msg.replyTo.text
        } : null
      };
      data.messages.push(newMsg);
      saveData(data);
      io.emit('newMessage', newMsg);
      if (typeof ack === 'function') ack({ ok: true });
    } catch (err) {
      console.error('sendMessage error:', err);
      if (typeof ack === 'function') ack({ ok: false, reason: 'server_error' });
    }
  });

  socket.on('openOneViewMedia', ({ messageId }) => {
    if (!currentUser || !messageId) return;
    const data = loadData();
    const target = data.messages.find(m => m.id === messageId);
    if (!target) return;

    if (normalizeKey(target.sender) !== currentUser) {
      if (target.media && target.media.oneView) {
        target.media.viewed = true;
        target.media.viewedAt = formatISTTime();
        target.media.dataUrl = null;
      }
      target.oneViewConsumed = true;
      target.e2ee = null;
      saveData(data);
      io.emit('oneViewConsumed', {
        messageId: target.id,
        viewedBy: currentUser,
        viewedAt: formatISTTime()
      });
    }
  });

  socket.on('editMessage', ({ id, newText, e2ee }) => {
    if (!currentUser || !id) return;
    const data = loadData();
    const target = data.messages.find(m => m.id === id && normalizeKey(m.sender) === currentUser);
    if (!target || target.deletedForEveryone) return;

    if (e2ee && e2ee.iv && e2ee.ciphertext) {
      target.e2ee = { iv: String(e2ee.iv), ciphertext: String(e2ee.ciphertext) };
      target.text = '';
    } else if (typeof newText === 'string' && newText.trim()) {
      target.text = newText.trim();
    } else {
      return;
    }

    target.edited = true;
    target.editedAt = formatISTTime();
    saveData(data);
    io.emit('messageEdited', target);
  });

  socket.on('deleteMessage', ({ id, scope }) => {
    if (!currentUser || !id) return;
    const data = loadData();
    const target = data.messages.find(m => m.id === id);
    if (!target) return;

    target.deletedFor = Array.isArray(target.deletedFor) ? target.deletedFor : [];

    if (scope === 'everyone' && normalizeKey(target.sender) === currentUser) {
      target.deletedForEveryone = true;
      target.text = '';
      target.media = null;
      target.e2ee = null;
      saveData(data);
      io.emit('messageDeleted', { id, scope: 'everyone' });
    } else {
      if (!target.deletedFor.includes(currentUser)) {
        target.deletedFor.push(currentUser);
      }
      saveData(data);
      socket.emit('messageDeleted', { id, scope: 'me', user: currentUser });
    }
  });

  socket.on('typing', (isTyping) => {
    if (!currentUser) return;
    socket.broadcast.emit('displayTyping', {
      user: currentUser,
      isTyping: Boolean(isTyping)
    });
  });

  socket.on('markSeen', (viewer) => {
    const viewerKey = normalizeKey(viewer || currentUser);
    if (!viewerKey) return;
    const data = loadData();
    let updated = false;
    data.messages.forEach(m => {
      if (normalizeKey(m.sender) !== viewerKey && !m.seen) {
        m.seen = true;
        updated = true;
      }
    });
    if (updated) {
      saveData(data);
      io.emit('messagesSeen', {
        viewer: viewerKey,
        messages: data.messages
      });
    }
  });

  socket.on('updateNickname', ({ viewer, myNickname, partnerNickname, targetUser, newName }) => {
    const viewerKey = normalizeKey(viewer || currentUser);
    if (!viewerKey) return;

    const data = loadData();
    data.nicknames = data.nicknames || {};
    data.viewerNicknames = data.viewerNicknames || {};

    const partnerKey = getPartnerKey(viewerKey);

    if (typeof myNickname === 'string' && myNickname.trim()) {
      data.nicknames[viewerKey] = myNickname.trim();
    }

    if (typeof partnerNickname === 'string' && partnerNickname.trim()) {
      data.nicknames[partnerKey] = partnerNickname.trim();
    }

    if (targetUser && typeof newName === 'string' && newName.trim()) {
      const tKey = normalizeKey(targetUser);
      data.nicknames[tKey] = newName.trim();
    }

    USER_KEYS.forEach((u) => {
      const k = normalizeKey(u);
      data.viewerNicknames[k] = { ...data.nicknames };
    });

    saveData(data);
    io.emit('nicknameUpdated', data.nicknames);
    io.emit('viewerNicknamesUpdated', data.viewerNicknames);
  });

  socket.on('clearChat', () => {
    if (!currentUser) return;
    const data = loadData();
    data.messages = [];
    saveData(data);
    io.emit('chatCleared');
  });

  socket.on('disconnect', () => {
    if (currentUser && onlineSockets.has(currentUser)) {
      const set = onlineSockets.get(currentUser);
      set.delete(socket.id);
      if (set.size === 0) {
        onlineSockets.delete(currentUser);
      }
      io.emit('onlineUsersUpdate', getOnlineUsers());
      socket.broadcast.emit('displayTyping', { user: currentUser, isTyping: false });
    }
  });
});

process.on('uncaughtException', (err) => console.error('UNCAUGHT EXCEPTION:', err));
process.on('unhandledRejection', (err) => console.error('UNHANDLED REJECTION:', err));

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Chatify server running on port ${PORT}`);
});const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 25 * 1024 * 1024
});

const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'data.json');

// Replace with your updated lowercase usernames & passwords
const USERS = {
  "nafia": "1234",
  "abdul": "an143"
};

const USER_KEYS = Object.keys(USERS);
const onlineSockets = new Map(); // username -> Set(socket.id)

function normalizeKey(name) {
  return String(name || '').trim().toLowerCase();
}

function getPartnerKey(userKey) {
  const me = normalizeKey(userKey);
  return USER_KEYS.find(u => normalizeKey(u) !== me) || me;
}

function formatISTTime() {
  return new Date().toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  });
}

function getOnlineUsers() {
  return Array.from(onlineSockets.keys());
}

function buildDefaultNicknames() {
  const map = {};
  USER_KEYS.forEach((u, idx) => {
    map[normalizeKey(u)] = idx === 0 ? 'nafi' : 'abdul';
  });
  return map;
}

function buildDefaultViewerNicknames(baseNicknames) {
  const result = {};
  USER_KEYS.forEach((viewer) => {
    const vKey = normalizeKey(viewer);
    result[vKey] = { ...baseNicknames };
  });
  return result;
}

function loadData() {
  const defaultNicknames = buildDefaultNicknames();
  const fallback = {
    messages: [],
    nicknames: defaultNicknames,
    viewerNicknames: buildDefaultViewerNicknames(defaultNicknames),
    publicKeys: {}
  };

  try {
    if (!fs.existsSync(DATA_FILE)) {
      fs.writeFileSync(DATA_FILE, JSON.stringify(fallback, null, 2));
      return fallback;
    }

    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const parsed = raw.trim() ? JSON.parse(raw) : fallback;

    const mergedNicknames = { ...defaultNicknames, ...(parsed.nicknames || {}) };
    const mergedViewerNicknames = buildDefaultViewerNicknames(mergedNicknames);

    if (parsed.viewerNicknames && typeof parsed.viewerNicknames === 'object') {
      Object.keys(parsed.viewerNicknames).forEach((viewer) => {
        const vKey = normalizeKey(viewer);
        mergedViewerNicknames[vKey] = {
          ...(mergedViewerNicknames[vKey] || {}),
          ...(parsed.viewerNicknames[viewer] || {})
        };
      });
    }

    return {
      messages: Array.isArray(parsed.messages) ? parsed.messages : [],
      nicknames: mergedNicknames,
      viewerNicknames: mergedViewerNicknames,
      publicKeys: parsed.publicKeys && typeof parsed.publicKeys === 'object' ? parsed.publicKeys : {}
    };
  } catch (err) {
    console.error('loadData error:', err);
    return fallback;
  }
}

function saveData(data) {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
  } catch (err) {
    console.error('saveData error:', err);
  }
}

app.use(express.json({ limit: '25mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => {
  const publicIndex = path.join(__dirname, 'public', 'index.html');
  const rootIndex = path.join(__dirname, 'index.html');
  if (fs.existsSync(publicIndex)) return res.sendFile(publicIndex);
  if (fs.existsSync(rootIndex)) return res.sendFile(rootIndex);
  res.status(404).send('index.html missing');
});

app.post('/api/login', (req, res) => {
  const { username, password } = req.body;
  const userKey = normalizeKey(username);
  if (USERS[userKey] && USERS[userKey] === password) {
    return res.json({ success: true, username: userKey });
  }
  return res.status(401).json({ success: false, message: 'Invalid username or password!' });
});

io.on('connection', (socket) => {
  let currentUser = null;

  socket.on('join', (username) => {
    const userKey = normalizeKey(username);
    if (!USERS[userKey]) return;
    currentUser = userKey;

    if (!onlineSockets.has(userKey)) {
      onlineSockets.set(userKey, new Set());
    }
    onlineSockets.get(userKey).add(socket.id);

    const data = loadData();
    socket.emit('initData', {
      ...data,
      users: USER_KEYS,
      onlineUsers: getOnlineUsers()
    });

    io.emit('onlineUsersUpdate', getOnlineUsers());
  });

  socket.on('registerPublicKey', (jwk) => {
    if (!currentUser || !jwk || typeof jwk !== 'object') return;
    const data = loadData();
    data.publicKeys = data.publicKeys || {};
    data.publicKeys[currentUser] = jwk;
    saveData(data);
    io.emit('publicKeysUpdated', data.publicKeys);
  });

  socket.on('sendMessage', (msg, ack) => {
    try {
      if (!currentUser || !msg) return;

      // Accepts E2EE payload ({ iv, ciphertext }) or fallback media/text
      const e2ee = msg.e2ee && msg.e2ee.iv && msg.e2ee.ciphertext ? {
        iv: String(msg.e2ee.iv),
        ciphertext: String(msg.e2ee.ciphertext)
      } : null;

      const cleanText = e2ee ? '' : (msg.text || '').trim();
      const media = (!e2ee && msg.media && typeof msg.media.dataUrl === 'string' && msg.media.dataUrl.startsWith('data:')) ? {
        name: String(msg.media.name || 'photo.jpg').slice(0, 120),
        mimeType: String(msg.media.mimeType || 'image/jpeg').slice(0, 100),
        size: Number(msg.media.size || 0),
        dataUrl: msg.media.dataUrl,
        oneView: Boolean(msg.media.oneView),
        viewed: false
      } : null;

      if (!e2ee && !cleanText && !media) {
        if (typeof ack === 'function') ack({ ok: false, reason: 'empty' });
        return;
      }

      const data = loadData();
      const newMsg = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        sender: currentUser,
        e2ee,
        text: cleanText,
        media,
        oneViewMeta: msg.oneViewMeta || null,
        time: formatISTTime(),
        seen: false,
        edited: false,
        deletedForEveryone: false,
        deletedFor: [],
        replyTo: msg.replyTo ? {
          id: msg.replyTo.id,
          sender: normalizeKey(msg.replyTo.sender),
          text: msg.replyTo.text
        } : null
      };
      data.messages.push(newMsg);
      saveData(data);
      io.emit('newMessage', newMsg);
      if (typeof ack === 'function') ack({ ok: true });
    } catch (err) {
      console.error('sendMessage error:', err);
      if (typeof ack === 'function') ack({ ok: false, reason: 'server_error' });
    }
  });

  socket.on('openOneViewMedia', ({ messageId }) => {
    if (!currentUser || !messageId) return;
    const data = loadData();
    const target = data.messages.find(m => m.id === messageId);
    if (!target) return;

    if (normalizeKey(target.sender) !== currentUser) {
      if (target.media && target.media.oneView) {
        target.media.viewed = true;
        target.media.viewedAt = formatISTTime();
        target.media.dataUrl = null;
      }
      target.oneViewConsumed = true;
      target.e2ee = null;
      saveData(data);
      io.emit('oneViewConsumed', {
        messageId: target.id,
        viewedBy: currentUser,
        viewedAt: formatISTTime()
      });
    }
  });

  socket.on('editMessage', ({ id, newText, e2ee }) => {
    if (!currentUser || !id) return;
    const data = loadData();
    const target = data.messages.find(m => m.id === id && normalizeKey(m.sender) === currentUser);
    if (!target || target.deletedForEveryone) return;

    if (e2ee && e2ee.iv && e2ee.ciphertext) {
      target.e2ee = { iv: String(e2ee.iv), ciphertext: String(e2ee.ciphertext) };
      target.text = '';
    } else if (typeof newText === 'string' && newText.trim()) {
      target.text = newText.trim();
    } else {
      return;
    }

    target.edited = true;
    target.editedAt = formatISTTime();
    saveData(data);
    io.emit('messageEdited', target);
  });

  socket.on('deleteMessage', ({ id, scope }) => {
    if (!currentUser || !id) return;
    const data = loadData();
    const target = data.messages.find(m => m.id === id);
    if (!target) return;

    target.deletedFor = Array.isArray(target.deletedFor) ? target.deletedFor : [];

    if (scope === 'everyone' && normalizeKey(target.sender) === currentUser) {
      target.deletedForEveryone = true;
      target.text = '';
      target.media = null;
      target.e2ee = null;
      saveData(data);
      io.emit('messageDeleted', { id, scope: 'everyone' });
    } else {
      if (!target.deletedFor.includes(currentUser)) {
        target.deletedFor.push(currentUser);
      }
      saveData(data);
      socket.emit('messageDeleted', { id, scope: 'me', user: currentUser });
    }
  });

  socket.on('typing', (isTyping) => {
    if (!currentUser) return;
    socket.broadcast.emit('displayTyping', {
      user: currentUser,
      isTyping: Boolean(isTyping)
    });
  });

  socket.on('markSeen', (viewer) => {
    const viewerKey = normalizeKey(viewer || currentUser);
    if (!viewerKey) return;
    const data = loadData();
    let updated = false;
    data.messages.forEach(m => {
      if (normalizeKey(m.sender) !== viewerKey && !m.seen) {
        m.seen = true;
        updated = true;
      }
    });
    if (updated) {
      saveData(data);
      io.emit('messagesSeen', {
        viewer: viewerKey,
        messages: data.messages
      });
    }
  });

  socket.on('updateNickname', ({ viewer, myNickname, partnerNickname, targetUser, newName }) => {
    const viewerKey = normalizeKey(viewer || currentUser);
    if (!viewerKey) return;

    const data = loadData();
    data.nicknames = data.nicknames || {};
    data.viewerNicknames = data.viewerNicknames || {};

    const partnerKey = getPartnerKey(viewerKey);

    if (typeof myNickname === 'string' && myNickname.trim()) {
      data.nicknames[viewerKey] = myNickname.trim();
    }

    if (typeof partnerNickname === 'string' && partnerNickname.trim()) {
      data.nicknames[partnerKey] = partnerNickname.trim();
    }

    if (targetUser && typeof newName === 'string' && newName.trim()) {
      const tKey = normalizeKey(targetUser);
      data.nicknames[tKey] = newName.trim();
    }

    USER_KEYS.forEach((u) => {
      const k = normalizeKey(u);
      data.viewerNicknames[k] = { ...data.nicknames };
    });

    saveData(data);
    io.emit('nicknameUpdated', data.nicknames);
    io.emit('viewerNicknamesUpdated', data.viewerNicknames);
  });

  socket.on('clearChat', () => {
    if (!currentUser) return;
    const data = loadData();
    data.messages = [];
    saveData(data);
    io.emit('chatCleared');
  });

  socket.on('disconnect', () => {
    if (currentUser && onlineSockets.has(currentUser)) {
      const set = onlineSockets.get(currentUser);
      set.delete(socket.id);
      if (set.size === 0) {
        onlineSockets.delete(currentUser);
      }
      io.emit('onlineUsersUpdate', getOnlineUsers());
      socket.broadcast.emit('displayTyping', { user: currentUser, isTyping: false });
    }
  });
});

process.on('uncaughtException', (err) => console.error('UNCAUGHT EXCEPTION:', err));
process.on('unhandledRejection', (err) => console.error('UNHANDLED REJECTION:', err));

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Chatify server running on port ${PORT}`);
});
