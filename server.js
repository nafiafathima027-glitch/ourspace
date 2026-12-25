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

// Username & Password
const USERS = {
  "Abdulnafi": "an143",
  "Abdulnafi": "an143"
};

function loadData() {
  const fallback = { messages: [], nicknames: { nafia: "Nafia", partner: "Partner" } };
  try {
    if (!fs.existsSync(DATA_FILE)) {
      fs.writeFileSync(DATA_FILE, JSON.stringify(fallback, null, 2));
      return fallback;
    }
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    return raw.trim() ? JSON.parse(raw) : fallback;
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
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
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
    currentUser = username;
    socket.emit('initData', loadData());
    socket.broadcast.emit('userStatus', { user: username, status: 'Online' });
  });

  socket.on('sendMessage', (msg) => {
    const data = loadData();
    const newMsg = {
      id: Date.now().toString(),
      sender: msg.sender,
      text: msg.text,
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      seen: false
    };
    data.messages.push(newMsg);
    saveData(data);
    io.emit('newMessage', newMsg);
  });

  socket.on('typing', (data) => {
    socket.broadcast.emit('displayTyping', data);
  });

  socket.on('markSeen', (viewer) => {
    const data = loadData();
    let updated = false;
    data.messages.forEach(m => {
      if (m.sender !== viewer && !m.seen) {
        m.seen = true;
        updated = true;
      }
    });
    if (updated) {
      saveData(data);
      io.emit('messagesSeen', data.messages);
    }
  });

  socket.on('updateNickname', ({ targetUser, newName }) => {
    const data = loadData();
    data.nicknames[targetUser] = newName;
    saveData(data);
    io.emit('nicknameUpdated', data.nicknames);
  });

  socket.on('clearChat', () => {
    const data = loadData();
    data.messages = [];
    saveData(data);
    io.emit('chatCleared');
  });

  socket.on('disconnect', () => {
    if (currentUser) {
      socket.broadcast.emit('userStatus', { user: currentUser, status: 'Offline' });
    }
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Chatify server running on port ${PORT}`);
});
