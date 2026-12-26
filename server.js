const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'data.json');

const USERS = {
  "abdulnafi": "an143",
  "nafia": "1234"
};

const onlineSockets = new Map(); // username -> Set(socket.id)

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

function loadData() {
  const fallback = {
    messages: [],
    nicknames: { abdulnafi: "abdul", nafia: "nafi" },
    viewerNicknames: {
      abdulnafi: { nafia: "nafi", abdulnafi: "abdul" },
      nafia: { abdulnafi: "abdul", nafia: "nafi" }
    }
  };
  try {
    if (!fs.existsSync(DATA_FILE)) {
      fs.writeFileSync(DATA_FILE, JSON.stringify(fallback, null, 2));
      return fallback;
    }
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const parsed = raw.trim() ? JSON.parse(raw) : fallback;
    return {
      messages: Array.isArray(parsed.messages) ? parsed.messages : [],
      nicknames: { ...fallback.nicknames, ...(parsed.nicknames || {}) },
      viewerNicknames: {
        abdulnafi: { ...fallback.viewerNicknames.abdulnafi, ...(parsed.viewerNicknames?.abdulnafi || {}) },
        nafia: { ...fallback.viewerNicknames.nafia, ...(parsed.viewerNicknames?.nafia || {}) }
      }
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

app.use(express.json());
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
  const userKey = (username || '').trim().toLowerCase();
  if (USERS[userKey] && USERS[userKey] === password) {
    return res.json({ success: true, username: userKey });
  }
  return res.status(401).json({ success: false, message: 'Invalid username or password!' });
});

io.on('connection', (socket) => {
  let currentUser = null;

  socket.on('join', (username) => {
    const userKey = (username || '').trim().toLowerCase();
    if (!USERS[userKey]) return;
    currentUser = userKey;

    if (!onlineSockets.has(userKey)) {
      onlineSockets.set(userKey, new Set());
    }
    onlineSockets.get(userKey).add(socket.id);

    const data = loadData();
    socket.emit('initData', {
      ...data,
      onlineUsers: getOnlineUsers()
    });

    io.emit('onlineUsersUpdate', getOnlineUsers());
  });

  socket.on('sendMessage', (msg) => {
    if (!currentUser || !msg || !msg.text || !msg.text.trim()) return;
    const data = loadData();
    const newMsg = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      sender: currentUser,
      text: msg.text.trim(),
      time: formatISTTime(),
      seen: false,
      edited: false,
      replyTo: msg.replyTo ? {
        id: msg.replyTo.id,
        sender: msg.replyTo.sender,
        text: msg.replyTo.text
      } : null
    };
    data.messages.push(newMsg);
    saveData(data);
    io.emit('newMessage', newMsg);
  });

  socket.on('editMessage', ({ id, newText }) => {
    if (!currentUser || !id || !newText || !newText.trim()) return;
    const data = loadData();
    const target = data.messages.find(m => m.id === id && m.sender === currentUser);
    if (!target) return;

    target.text = newText.trim();
    target.edited = true;
    target.editedAt = formatISTTime();
    saveData(data);
    io.emit('messageEdited', target);
  });

  socket.on('typing', (isTyping) => {
    if (!currentUser) return;
    socket.broadcast.emit('displayTyping', {
      user: currentUser,
      isTyping: Boolean(isTyping)
    });
  });

  socket.on('markSeen', (viewer) => {
    const viewerKey = (viewer || currentUser || '').trim().toLowerCase();
    if (!viewerKey) return;
    const data = loadData();
    let updated = false;
    data.messages.forEach(m => {
      if (m.sender !== viewerKey && !m.seen) {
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
    const viewerKey = (viewer || currentUser || '').trim().toLowerCase();
    if (!viewerKey) return;

    const data = loadData();
    data.viewerNicknames = data.viewerNicknames || {};
    data.viewerNicknames[viewerKey] = data.viewerNicknames[viewerKey] || {};

    const partnerKey = viewerKey === 'nafia' ? 'abdulnafi' : 'nafia';

    if (typeof myNickname === 'string' && myNickname.trim()) {
      data.viewerNicknames[viewerKey][viewerKey] = myNickname.trim();
      data.nicknames[viewerKey] = myNickname.trim();
    }
    if (typeof partnerNickname === 'string' && partnerNickname.trim()) {
      data.viewerNicknames[viewerKey][partnerKey] = partnerNickname.trim();
      data.nicknames[partnerKey] = partnerNickname.trim();
    }
    if (targetUser && typeof newName === 'string' && newName.trim()) {
      const tKey = targetUser.trim().toLowerCase();
      data.viewerNicknames[viewerKey][tKey] = newName.trim();
    }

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
