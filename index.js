// server.js
const express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const cors = require('cors');

const app = express();
const server = http.createServer(app);
const io = socketIo(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

app.use(cors());
app.use(express.json());

const rooms = {};

io.on('connection', (socket) => {
  console.log('User connected:', socket.id);

  socket.on('join-room', ({ roomId, username }) => {
    socket.join(roomId);
    socket.username = username;
    socket.roomId = roomId;

    if (!rooms[roomId]) {
      rooms[roomId] = {};
    }

    // Get list of existing users in the room
    const existingUsers = Object.keys(rooms[roomId]).map(id => ({
      userId: id,
      username: rooms[roomId][id]
    }));

    // Send existing users to the new user
    socket.emit('existing-users', existingUsers);

    // Add new user to room
    rooms[roomId][socket.id] = username;

    // Notify existing users about the new user
    socket.to(roomId).emit('user-joined', {
      userId: socket.id,
      username: username
    });

    console.log(`${username} (${socket.id}) joined room ${roomId}`);
    console.log(`Room ${roomId} now has ${Object.keys(rooms[roomId]).length} users`);
  });

  socket.on('offer', ({ offer, to }) => {
    console.log(`Forwarding offer from ${socket.id} to ${to}`);
    io.to(to).emit('offer', {
      offer,
      from: socket.id
    });
  });

  socket.on('answer', ({ answer, to }) => {
    console.log(`Forwarding answer from ${socket.id} to ${to}`);
    io.to(to).emit('answer', {
      answer,
      from: socket.id
    });
  });

  socket.on('ice-candidate', ({ candidate, to }) => {
    io.to(to).emit('ice-candidate', {
      candidate,
      from: socket.id
    });
  });

  socket.on('disconnect', () => {
    const roomId = socket.roomId;
    const username = socket.username;

    if (roomId && rooms[roomId]) {
      delete rooms[roomId][socket.id];
      
      if (Object.keys(rooms[roomId]).length === 0) {
        delete rooms[roomId];
      } else {
        // Notify remaining users
        socket.to(roomId).emit('user-left', {
          userId: socket.id
        });
      }

      console.log(`${username} (${socket.id}) left room ${roomId}`);
    }
    console.log('User disconnected:', socket.id);
  });
});

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  console.log(`Socket.io server ready for connections`);
});