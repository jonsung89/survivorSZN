const { createRemoteJWKSet, jwtVerify } = require('jose');
const { db } = require('../db/supabase');

// Firebase project ID - same as in auth middleware
const FIREBASE_PROJECT_ID = 'survivorszn';

// Google's public keys for Firebase Auth
const JWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')
);

// In-memory storage for online users
// Structure: { leagueId: Map<socketId, { userId, displayName }> }
const onlineUsers = new Map();

// Global connected users: userId → Set<socketId>
const globalConnectedUsers = new Map();

// Track which leagues each socket is in
const socketLeagues = new Map();

// Typing indicators: { leagueId: Map<userId, displayName> }
const typingUsers = new Map();

function setupSocketHandlers(io) {
  // Authentication middleware - uses same jose verification as REST API
  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth.token;
      if (!token) {
        return next(new Error('Authentication required'));
      }

      // Verify token using jose (same as auth middleware)
      const { payload } = await jwtVerify(token, JWKS, {
        issuer: `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`,
        audience: FIREBASE_PROJECT_ID
      });

      // Get user from database
      const user = await db.getOne(
        'SELECT id, display_name, profile_image_url FROM users WHERE firebase_uid = $1',
        [payload.sub]
      );

      if (!user) {
        return next(new Error('User not found'));
      }

      socket.userId = user.id;
      socket.displayName = user.display_name || 'Anonymous';
      socket.profileImageUrl = user.profile_image_url || null;
      socket.firebaseUid = payload.sub;
      
      next();
    } catch (error) {
      console.error('Socket auth error:', error.message);
      next(new Error('Authentication failed'));
    }
  });

  io.on('connection', (socket) => {
    console.log(`User connected: ${socket.displayName} (${socket.userId})`);

    // Track global connected user
    if (!globalConnectedUsers.has(socket.userId)) {
      globalConnectedUsers.set(socket.userId, new Set());
    }
    globalConnectedUsers.get(socket.userId).add(socket.id);

    // Join a league room
    socket.on('join-league', async (leagueId) => {
      try {
        // Verify user is member of league
        const membership = await db.getOne(
          'SELECT id FROM league_members WHERE league_id = $1 AND user_id = $2',
          [leagueId, socket.userId]
        );

        if (!membership) {
          socket.emit('error', { message: 'Not a member of this league' });
          return;
        }

        // Join the room
        socket.join(`league:${leagueId}`);

        // Track this socket's leagues
        if (!socketLeagues.has(socket.id)) {
          socketLeagues.set(socket.id, new Set());
        }
        socketLeagues.get(socket.id).add(leagueId);

        // Add to online users for this league
        if (!onlineUsers.has(leagueId)) {
          onlineUsers.set(leagueId, new Map());
        }
        onlineUsers.get(leagueId).set(socket.id, {
          userId: socket.userId,
          displayName: socket.displayName
        });

        // Broadcast updated online users to league
        broadcastOnlineUsers(io, leagueId);

        console.log(`${socket.displayName} joined league ${leagueId}`);
      } catch (error) {
        console.error('Join league error:', error);
        socket.emit('error', { message: 'Failed to join league' });
      }
    });

    // Leave a league room
    socket.on('leave-league', (leagueId) => {
      leaveLeague(socket, io, leagueId);
    });

    // Send chat message (with GIF, reply, and metadata support)
    socket.on('chat-message', async ({ leagueId, message, replyTo, gif, messageType, metadata }) => {
      try {
        // Allow empty message if there's a GIF or metadata (bracket share, etc.)
        if ((!message || message.trim().length === 0) && !gif && !metadata) return;
        if (message && message.length > 1000) {
          socket.emit('error', { message: 'Message too long' });
          return;
        }

        // Check for chat ban
        const ban = await db.getOne(
          `SELECT id FROM chat_bans
           WHERE user_id = $1 AND (league_id = $2 OR league_id IS NULL)
           AND (expires_at IS NULL OR expires_at > NOW())
           LIMIT 1`,
          [socket.userId, leagueId]
        );

        if (ban) {
          socket.emit('error', { message: 'You are banned from chatting' });
          return;
        }

        // Verify membership
        const membership = await db.getOne(
          'SELECT id FROM league_members WHERE league_id = $1 AND user_id = $2',
          [leagueId, socket.userId]
        );

        if (!membership) {
          socket.emit('error', { message: 'Not a member of this league' });
          return;
        }

        // Save message to database
        const msgType = messageType || 'user';
        const result = await db.getOne(
          `INSERT INTO chat_messages (league_id, user_id, message, gif, reply_to, message_type, metadata)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id, created_at, reactions`,
          [
            leagueId,
            socket.userId,
            message ? message.trim() : null,
            gif ? JSON.stringify(gif) : null,
            replyTo ? JSON.stringify(replyTo) : null,
            msgType,
            metadata ? JSON.stringify(metadata) : null
          ]
        );

        // Broadcast to league room
        io.to(`league:${leagueId}`).emit('new-message', {
          id: result.id,
          leagueId,
          userId: socket.userId,
          user_id: socket.userId,
          displayName: socket.displayName,
          display_name: socket.displayName,
          profileImageUrl: socket.profileImageUrl,
          message: message ? message.trim() : null,
          gif: gif || null,
          replyTo: replyTo || null,
          reactions: result.reactions || {},
          messageType: msgType,
          message_type: msgType,
          metadata: metadata || null,
          createdAt: result.created_at,
          created_at: result.created_at
        });

        // Process mentions and create notifications
        if (message) {
          await processMentions(io, {
            leagueId,
            messageId: result.id,
            senderId: socket.userId,
            senderName: socket.displayName,
            messageText: message.trim()
          });
        }

        // Clear typing indicator
        clearTyping(socket, io, leagueId);
      } catch (error) {
        console.error('Chat message error:', error);
        socket.emit('error', { message: 'Failed to send message' });
      }
    });

    // Handle reactions
    socket.on('react', async ({ leagueId, messageId, emoji }) => {
      try {
        // Get current reactions
        const message = await db.getOne(
          'SELECT reactions FROM chat_messages WHERE id = $1 AND league_id = $2',
          [messageId, leagueId]
        );

        if (!message) {
          socket.emit('error', { message: 'Message not found' });
          return;
        }

        let reactions = message.reactions || {};

        // Toggle user's reaction
        if (reactions[emoji]?.includes(socket.userId)) {
          // Remove reaction
          reactions[emoji] = reactions[emoji].filter(id => id !== socket.userId);
          if (reactions[emoji].length === 0) {
            delete reactions[emoji];
          }
        } else {
          // Add reaction
          reactions[emoji] = [...(reactions[emoji] || []), socket.userId];
        }

        // Update database
        await db.run(
          'UPDATE chat_messages SET reactions = $1 WHERE id = $2',
          [JSON.stringify(reactions), messageId]
        );

        // Broadcast to league
        io.to(`league:${leagueId}`).emit('reaction-update', { 
          messageId, 
          reactions 
        });
      } catch (error) {
        console.error('Reaction error:', error);
        socket.emit('error', { message: 'Failed to add reaction' });
      }
    });

    // Handle message deletion (soft delete - marks as deleted)
    socket.on('delete-message', async ({ leagueId, messageId }) => {
      try {
        // Verify ownership - user can only delete their own messages
        const message = await db.getOne(
          'SELECT id, user_id FROM chat_messages WHERE id = $1 AND league_id = $2',
          [messageId, leagueId]
        );

        if (!message) {
          socket.emit('error', { message: 'Message not found' });
          return;
        }

        if (message.user_id !== socket.userId) {
          socket.emit('error', { message: 'Can only delete your own messages' });
          return;
        }

        // Soft delete - update message to show it was deleted
        await db.run(
          `UPDATE chat_messages 
           SET message = NULL, gif = NULL, deleted_at = NOW(), deleted_by = 'user'
           WHERE id = $1`,
          [messageId]
        );

        // Broadcast update to league
        io.to(`league:${leagueId}`).emit('message-updated', { 
          messageId, 
          message: null,
          gif: null,
          deletedAt: new Date().toISOString(),
          deletedBy: 'user'
        });
      } catch (error) {
        console.error('Delete message error:', error);
        socket.emit('error', { message: 'Failed to delete message' });
      }
    });

    // Handle commissioner message removal
    socket.on('moderate-message', async ({ leagueId, messageId }) => {
      try {
        // Verify user is commissioner
        const league = await db.getOne(
          'SELECT commissioner_id FROM leagues WHERE id = $1',
          [leagueId]
        );

        if (!league || league.commissioner_id !== socket.userId) {
          socket.emit('error', { message: 'Only the commissioner can moderate messages' });
          return;
        }

        // Verify message exists
        const message = await db.getOne(
          'SELECT id FROM chat_messages WHERE id = $1 AND league_id = $2',
          [messageId, leagueId]
        );

        if (!message) {
          socket.emit('error', { message: 'Message not found' });
          return;
        }

        // Soft delete - mark as removed by commissioner
        await db.run(
          `UPDATE chat_messages 
           SET message = NULL, gif = NULL, deleted_at = NOW(), deleted_by = 'commissioner'
           WHERE id = $1`,
          [messageId]
        );

        // Broadcast update to league
        io.to(`league:${leagueId}`).emit('message-updated', { 
          messageId, 
          message: null,
          gif: null,
          deletedAt: new Date().toISOString(),
          deletedBy: 'commissioner'
        });
      } catch (error) {
        console.error('Moderate message error:', error);
        socket.emit('error', { message: 'Failed to remove message' });
      }
    });

    // Poll vote
    socket.on('poll-vote', async ({ leagueId, messageId, optionIds }) => {
      try {
        const message = await db.getOne(
          `SELECT id, user_id, metadata, message_type FROM chat_messages WHERE id = $1 AND league_id = $2`,
          [messageId, leagueId]
        );
        if (!message || message.message_type !== 'poll') {
          socket.emit('error', { message: 'Poll not found' });
          return;
        }
        const metadata = typeof message.metadata === 'string' ? JSON.parse(message.metadata) : message.metadata;
        if (metadata.status !== 'active') {
          socket.emit('error', { message: 'Poll has ended' });
          return;
        }
        // Validate option IDs exist
        const validIds = metadata.options.map(o => o.id);
        if (!optionIds.every(id => validIds.includes(id))) {
          socket.emit('error', { message: 'Invalid option' });
          return;
        }
        // Enforce single answer if configured
        if (!metadata.config.allowMultiple && optionIds.length > 1) {
          socket.emit('error', { message: 'Only one answer allowed' });
          return;
        }
        metadata.votes[socket.userId] = optionIds;
        await db.run(
          'UPDATE chat_messages SET metadata = $1 WHERE id = $2',
          [JSON.stringify(metadata), messageId]
        );
        io.to(`league:${leagueId}`).emit('poll-update', { messageId, metadata });
      } catch (error) {
        console.error('Poll vote error:', error);
        socket.emit('error', { message: 'Failed to vote' });
      }
    });

    // Poll add option
    socket.on('poll-add-option', async ({ leagueId, messageId, optionText }) => {
      try {
        const message = await db.getOne(
          `SELECT id, metadata, message_type FROM chat_messages WHERE id = $1 AND league_id = $2`,
          [messageId, leagueId]
        );
        if (!message || message.message_type !== 'poll') {
          socket.emit('error', { message: 'Poll not found' });
          return;
        }
        const metadata = typeof message.metadata === 'string' ? JSON.parse(message.metadata) : message.metadata;
        if (metadata.status !== 'active' || !metadata.config.allowAddOptions) {
          socket.emit('error', { message: 'Cannot add options to this poll' });
          return;
        }
        const trimmed = optionText.trim();
        if (!trimmed || trimmed.length > 100) {
          socket.emit('error', { message: 'Invalid option text' });
          return;
        }
        if (metadata.options.some(o => o.text.toLowerCase() === trimmed.toLowerCase())) {
          socket.emit('error', { message: 'Option already exists' });
          return;
        }
        const newId = 'opt_' + Math.random().toString(36).slice(2, 8);
        metadata.options.push({ id: newId, text: trimmed, addedBy: socket.userId });
        await db.run(
          'UPDATE chat_messages SET metadata = $1 WHERE id = $2',
          [JSON.stringify(metadata), messageId]
        );
        io.to(`league:${leagueId}`).emit('poll-update', { messageId, metadata });
      } catch (error) {
        console.error('Poll add option error:', error);
        socket.emit('error', { message: 'Failed to add option' });
      }
    });

    // Poll end
    socket.on('poll-end', async ({ leagueId, messageId }) => {
      try {
        const message = await db.getOne(
          `SELECT id, user_id, metadata, message_type FROM chat_messages WHERE id = $1 AND league_id = $2`,
          [messageId, leagueId]
        );
        if (!message || message.message_type !== 'poll') {
          socket.emit('error', { message: 'Poll not found' });
          return;
        }
        const metadata = typeof message.metadata === 'string' ? JSON.parse(message.metadata) : message.metadata;
        if (metadata.status !== 'active') {
          socket.emit('error', { message: 'Poll already ended' });
          return;
        }
        // Only poll creator or commissioner can end
        const league = await db.getOne('SELECT commissioner_id FROM leagues WHERE id = $1', [leagueId]);
        if (message.user_id !== socket.userId && league?.commissioner_id !== socket.userId) {
          socket.emit('error', { message: 'Only poll creator or commissioner can end the poll' });
          return;
        }
        metadata.status = 'ended';
        metadata.endedBy = socket.userId;
        metadata.endedAt = new Date().toISOString();
        await db.run(
          'UPDATE chat_messages SET metadata = $1 WHERE id = $2',
          [JSON.stringify(metadata), messageId]
        );
        io.to(`league:${leagueId}`).emit('poll-update', { messageId, metadata });
      } catch (error) {
        console.error('Poll end error:', error);
        socket.emit('error', { message: 'Failed to end poll' });
      }
    });

    // Typing indicator
    socket.on('typing-start', (leagueId) => {
      if (!typingUsers.has(leagueId)) {
        typingUsers.set(leagueId, new Map());
      }
      typingUsers.get(leagueId).set(socket.userId, socket.displayName);
      
      socket.to(`league:${leagueId}`).emit('typing-update', {
        users: Array.from(typingUsers.get(leagueId).values())
      });
    });

    socket.on('typing-stop', (leagueId) => {
      clearTyping(socket, io, leagueId);
    });

    // Handle disconnect
    socket.on('disconnect', () => {
      console.log(`User disconnected: ${socket.displayName}`);

      // Remove from global connected users
      if (globalConnectedUsers.has(socket.userId)) {
        globalConnectedUsers.get(socket.userId).delete(socket.id);
        if (globalConnectedUsers.get(socket.userId).size === 0) {
          globalConnectedUsers.delete(socket.userId);
        }
      }

      // Remove from all leagues
      const leagues = socketLeagues.get(socket.id);
      if (leagues) {
        leagues.forEach(leagueId => {
          leaveLeague(socket, io, leagueId);
        });
        socketLeagues.delete(socket.id);
      }
    });
  });
}

function leaveLeague(socket, io, leagueId) {
  socket.leave(`league:${leagueId}`);
  
  // Remove from online users
  if (onlineUsers.has(leagueId)) {
    onlineUsers.get(leagueId).delete(socket.id);
    if (onlineUsers.get(leagueId).size === 0) {
      onlineUsers.delete(leagueId);
    }
  }

  // Remove from typing
  clearTyping(socket, io, leagueId);

  // Remove from socket leagues tracking
  if (socketLeagues.has(socket.id)) {
    socketLeagues.get(socket.id).delete(leagueId);
  }

  // Broadcast updated online users
  broadcastOnlineUsers(io, leagueId);
}

function clearTyping(socket, io, leagueId) {
  if (typingUsers.has(leagueId)) {
    typingUsers.get(leagueId).delete(socket.userId);
    io.to(`league:${leagueId}`).emit('typing-update', {
      users: Array.from(typingUsers.get(leagueId).values())
    });
  }
}

// Process @mentions in a message and create notifications
async function processMentions(io, { leagueId, messageId, senderId, senderName, messageText }) {
  try {
    // Get all league members with their display names
    const members = await db.getAll(
      `SELECT u.id, u.display_name 
       FROM league_members lm
       JOIN users u ON lm.user_id = u.id
       WHERE lm.league_id = $1 AND u.id != $2`,
      [leagueId, senderId]
    );

    if (!members || members.length === 0) return;

    // Get league name for notification
    const league = await db.getOne(
      'SELECT name FROM leagues WHERE id = $1',
      [leagueId]
    );

    // Check for @everyone — notify all members
    const isEveryone = /@everyone(?:\s|$|[.,!?])/i.test(messageText);

    // Find mentioned users by matching @displayName patterns
    const mentionedUsers = [];

    if (isEveryone) {
      mentionedUsers.push(...members);
    } else {
      for (const member of members) {
        const displayName = member.display_name;
        if (!displayName) continue;

        // Check if this user's name appears after @ in the message (case insensitive)
        const mentionPattern = new RegExp(`@${escapeRegex(displayName)}(?:\\s|$|[.,!?])`, 'i');
        if (mentionPattern.test(messageText)) {
          mentionedUsers.push(member);
        }
      }
    }

    if (mentionedUsers.length === 0) return;

    // Create preview (truncate message)
    const preview = messageText.length > 100 
      ? messageText.substring(0, 100) + '...' 
      : messageText;

    // Create notifications for each mentioned user
    for (const user of mentionedUsers) {
      // Insert notification
      const notification = await db.getOne(
        `INSERT INTO notifications (user_id, type, league_id, message_id, from_user_id, from_user_name, preview, league_name)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id, created_at`,
        [user.id, 'mention', leagueId, messageId, senderId, senderName, preview, league?.name]
      );

      // Emit real-time notification to the mentioned user
      // We need to find their socket(s) and emit directly
      emitToUser(io, user.id, 'notification', {
        id: notification.id,
        type: 'mention',
        leagueId,
        messageId,
        fromUserId: senderId,
        fromUserName: senderName,
        preview,
        leagueName: league?.name,
        read: false,
        createdAt: notification.created_at
      });
    }

    console.log(`Created ${mentionedUsers.length} mention notification(s) for message ${messageId}`);
  } catch (error) {
    console.error('Process mentions error:', error);
    // Don't throw - notifications failing shouldn't break message sending
  }
}

// Helper to escape regex special characters
function escapeRegex(string) {
  return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Emit event to all sockets belonging to a specific user
function emitToUser(io, userId, event, data) {
  // Find all sockets for this user across all leagues
  for (const [leagueId, leagueUsers] of onlineUsers.entries()) {
    for (const [socketId, userData] of leagueUsers.entries()) {
      if (userData.userId === userId) {
        io.to(socketId).emit(event, data);
      }
    }
  }
}

function broadcastOnlineUsers(io, leagueId) {
  const leagueUsers = onlineUsers.get(leagueId);
  
  // Get unique users (one user can have multiple tabs)
  const uniqueUsers = new Map();
  if (leagueUsers) {
    leagueUsers.forEach(user => {
      if (!uniqueUsers.has(user.userId)) {
        uniqueUsers.set(user.userId, user.displayName);
      }
    });
  }

  const onlineList = Array.from(uniqueUsers.entries()).map(([userId, displayName]) => ({
    userId,
    displayName
  }));

  io.to(`league:${leagueId}`).emit('online-users', onlineList);
}

// Export for use in game update service
function broadcastGameUpdate(io, leagueId, gameData) {
  io.to(`league:${leagueId}`).emit('game-update', gameData);
}

/**
 * Setup public /scores namespace for live score updates.
 * No authentication required — scores are public data.
 */
function setupScoresNamespace(io) {
  const scoresNs = io.of('/scores');

  scoresNs.on('connection', (socket) => {
    socket.on('subscribe-scores', (sportId, options) => {
      if (typeof sportId === 'string' && sportId.length < 20) {
        if (options?.compact === true) socket.join(`compact-scores:${sportId}`);
        socket.join(`scores:${sportId}`);
      }
    });

    socket.on('unsubscribe-scores', (sportId) => {
      if (typeof sportId === 'string' && sportId.length < 20) {
        socket.leave(`scores:${sportId}`);
        socket.leave(`compact-scores:${sportId}`);
      }
    });
  });

  return scoresNs;
}

function getOnlineUserCount() {
  return globalConnectedUsers.size;
}

function getOnlineUserIds() {
  return Array.from(globalConnectedUsers.keys());
}

module.exports = { setupSocketHandlers, setupScoresNamespace, broadcastGameUpdate, onlineUsers, getOnlineUserCount, getOnlineUserIds };