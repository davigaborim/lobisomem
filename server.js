const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static('public'));

const rooms = {}; 

function generateRoomCode() {
    let result = '';
    const characters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    for ( let i = 0; i < 4; i++ ) result += characters.charAt(Math.floor(Math.random() * characters.length));
    return rooms[result] ? generateRoomCode() : result;
}

function getRoomState(roomCode) {
    if (!rooms[roomCode]) return null;
    return {
        code: roomCode,
        players: rooms[roomCode].players,
        config: rooms[roomCode].config,
        phase: rooms[roomCode].phase,
        time: rooms[roomCode].currentTimer
    };
}

function getPublicRoomList() {
    return Object.values(rooms).map(r => ({
        code: r.code,
        hostName: r.players.find(p => p.isHost)?.name || 'Desconhecido',
        playerCount: r.players.length,
        phase: r.phase === 'lobby' ? 'Aguardando' : 'Em Jogo'
    }));
}

function broadcastRoomList() {
    io.emit('roomListUpdate', getPublicRoomList());
}

function cleanupRoom(roomCode) {
    if (!rooms[roomCode]) return;
    if (rooms[roomCode].players.length === 0) {
        clearInterval(rooms[roomCode].timerInterval);
        delete rooms[roomCode];
    } else {
        const hasHost = rooms[roomCode].players.some(p => p.isHost);
        if (!hasHost) {
            rooms[roomCode].players[0].isHost = true;
            io.to(roomCode).emit('updateLobby', getRoomState(roomCode));
        }
    }
    broadcastRoomList();
}

function resetGame(room) {
    clearInterval(room.timerInterval);
    room.phase = 'lobby';
    room.nightData = { wolfVotes: {}, wolfConfirms: {}, finalWolfTarget: null, medicTarget: null, witchSaved: false, witchSavedAll: false, witchKilled: null, medicConfirmed: false };
    room.votes = {};
    room.players.forEach(p => { 
        p.role = null; 
        p.isAlive = true; 
        p.potions = { life: true, death: true, saveAll: true }; 
    });
    io.to(room.code).emit('updateLobby', getRoomState(room.code));
    io.to(room.code).emit('gameReset');
    broadcastRoomList();
}

function checkWinCondition(room) {
    const wolves = room.players.filter(p => p.isAlive && p.role === 'Lobisomem').length;
    const others = room.players.filter(p => p.isAlive && p.role !== 'Lobisomem').length;

    if (wolves === 0) {
        io.to(room.code).emit('gameOver', { winner: 'Aldeões', message: 'Todos os lobos morreram!' });
        return true;
    }
    if (wolves >= others) {
        io.to(room.code).emit('gameOver', { winner: 'Lobisomens', message: 'Os lobos são maioria!' });
        return true;
    }
    return false;
}

function startDayDiscussion(room, deaths) {
    room.phase = 'day_discussion';
    room.votes = {};
    io.to(room.code).emit('phaseChange', { phase: 'day_discussion', players: room.players, deaths, time: room.config.discussionTime });

    room.currentTimer = room.config.discussionTime;
    clearInterval(room.timerInterval);
    room.timerInterval = setInterval(() => {
        room.currentTimer--;
        if (room.currentTimer <= 0) {
            clearInterval(room.timerInterval);
            startDayVoting(room);
        }
    }, 1000);
}

function startDayVoting(room) {
    room.phase = 'day_voting';
    io.to(room.code).emit('phaseChange', { phase: 'day_voting', players: room.players, time: 0 });
    io.to(room.code).emit('sysMsg', 'Votação Liberada!');
}

function startNight(room) {
    room.nightData = { wolfVotes: {}, wolfConfirms: {}, finalWolfTarget: null, medicTarget: null, witchSaved: false, witchSavedAll: false, witchKilled: null, medicConfirmed: false };
    
    const wolvesAlive = room.players.some(p => p.role === 'Lobisomem' && p.isAlive);
    const medicAlive = room.players.some(p => p.role === 'Médico' && p.isAlive);

    if (!wolvesAlive) {
        startWitchPhase(room);
    } else {
        room.phase = 'night_wolves';
        if (!medicAlive) room.nightData.medicConfirmed = true;
        io.to(room.code).emit('phaseChange', { phase: 'night_wolves', players: room.players });
    }
}

function checkWolvesDone(room) {
    const wolves = room.players.filter(p => p.role === 'Lobisomem' && p.isAlive);
    const allConfirmed = wolves.every(w => room.nightData.wolfConfirms[w.id]);

    if (allConfirmed) {
        const targets = Object.values(room.nightData.wolfVotes);
        if (targets.length === 0) {
            room.nightData.finalWolfTarget = null;
        } else {
            const uniqueTargets = [...new Set(targets)];
            const randomIndex = Math.floor(Math.random() * uniqueTargets.length);
            room.nightData.finalWolfTarget = uniqueTargets[randomIndex];
        }

        const medicExists = room.players.some(p => p.role === 'Médico' && p.isAlive);
        if (!medicExists || room.nightData.medicConfirmed) {
            startWitchPhase(room);
        }
    }
}

function startWitchPhase(room) {
    const witchAlive = room.players.some(p => p.role === 'Bruxa' && p.isAlive);
    if (!witchAlive) {
        resolveNight(room);
    } else {
        room.phase = 'night_witch';
        const witches = room.players.filter(p => p.role === 'Bruxa');
        witches.forEach(w => {
            if(w.socketId) io.to(w.socketId).emit('witchTurn', { victimId: room.nightData.finalWolfTarget });
        });
        io.to(room.code).emit('phaseChange', { phase: 'night_witch', players: room.players });
    }
}

function resolveNight(room) {
    let deaths = [];

    if (room.nightData.finalWolfTarget) {
        let isDead = true;
        if (room.nightData.finalWolfTarget === room.nightData.medicTarget) isDead = false;
        if (room.nightData.witchSaved) isDead = false;
        if (room.nightData.witchSavedAll) isDead = false;
        
        if (isDead) deaths.push(room.nightData.finalWolfTarget);
    }

    if (room.nightData.witchKilled) {
        deaths.push(room.nightData.witchKilled);
    }

    deaths = [...new Set(deaths)];

    deaths.forEach(id => {
        const p = room.players.find(pl => pl.id === id);
        if (p) p.isAlive = false;
    });

    if (checkWinCondition(room)) return;
    startDayDiscussion(room, deaths);
}

function processVotingResult(room) {
    const counts = {};
    Object.values(room.votes).forEach(v => counts[v] = (counts[v] || 0) + 1);
    let max = 0;
    let elected = null;

    for (const [target, count] of Object.entries(counts)) {
        if (count > max) { max = count; elected = target; }
        else if (count === max) elected = null; 
    }

    if (elected && elected !== 'skip') {
        const victim = room.players.find(p => p.id === elected);
        victim.isAlive = false;
        if (victim.role === 'Bobo') {
            io.to(room.code).emit('gameOver', { winner: 'Bobo', message: 'O Bobo venceu!' });
            return;
        }
        io.to(room.code).emit('dayResult', { message: `${victim.name} foi linchado.` });
    } else {
        io.to(room.code).emit('dayResult', { message: 'Ninguém foi linchado.' });
    }

    if (!checkWinCondition(room)) {
        setTimeout(() => startNight(room), 4000);
    }
}

// --- SOCKET HANDLERS ---

io.on('connection', (socket) => {
    socket.emit('roomListUpdate', getPublicRoomList());

    socket.on('createRoom', ({ name, playerId }) => {
        const roomCode = generateRoomCode();
        rooms[roomCode] = {
            code: roomCode, players: [],
            config: { roles: { 'Lobisomem': 0, 'Bruxa': 0, 'Médico': 0, 'Bobo': 0, 'Aldeão': 0 }, discussionTime: 120 },
            phase: 'lobby', votes: {}, timerInterval: null, currentTimer: 0, nightData: {}
        };
        const newPlayer = { id: playerId, socketId: socket.id, name, role: null, isAlive: true, isHost: true, potions: { life: true, death: true, saveAll: true } };
        rooms[roomCode].players.push(newPlayer);
        socket.join(roomCode);
        socket.data.roomCode = roomCode;
        socket.data.playerId = playerId;
        socket.emit('joined', { ...newPlayer, roomCode });
        io.to(roomCode).emit('updateLobby', getRoomState(roomCode));
        broadcastRoomList();
    });

    socket.on('joinRoom', ({ name, playerId, roomCode }) => {
        roomCode = roomCode.toUpperCase();
        const room = rooms[roomCode];
        if (!room) {
            socket.emit('error', 'Sala não encontrada!');
            socket.emit('roomListUpdate', getPublicRoomList());
            return;
        }
        const existingPlayer = room.players.find(p => p.id === playerId);
        if (existingPlayer) {
            existingPlayer.socketId = socket.id;
            socket.join(roomCode);
            socket.data.roomCode = roomCode;
            socket.data.playerId = playerId;
            socket.emit('joined', { ...existingPlayer, roomCode });
            if (room.phase !== 'lobby') socket.emit('phaseChange', { phase: room.phase, players: room.players, time: room.currentTimer });
            return;
        }
        if (room.phase !== 'lobby') { socket.emit('error', 'Jogo em andamento!'); return; }
        
        const newPlayer = { id: playerId, socketId: socket.id, name, role: null, isAlive: true, isHost: false, potions: { life: true, death: true, saveAll: true } };
        room.players.push(newPlayer);
        socket.join(roomCode);
        socket.data.roomCode = roomCode;
        socket.data.playerId = playerId;
        socket.emit('joined', { ...newPlayer, roomCode });
        io.to(roomCode).emit('updateLobby', getRoomState(roomCode));
        broadcastRoomList();
    });

    socket.on('disconnect', () => {
        const { roomCode, playerId } = socket.data;
        const room = rooms[roomCode];
        if (room && room.phase === 'lobby') {
            room.players = room.players.filter(p => p.id !== playerId);
            cleanupRoom(roomCode);
        }
    });

    const handleGameEvent = (socket, handler) => {
        const room = rooms[socket.data.roomCode];
        if (!room) return;
        handler(room, room.players.find(p => p.id === socket.data.playerId));
    };

    socket.on('updateConfig', (cfg) => handleGameEvent(socket, (room, p) => {
        if (p?.isHost) { room.config = cfg; io.to(room.code).emit('updateLobby', getRoomState(room.code)); }
    }));

    socket.on('startGame', () => handleGameEvent(socket, (room, p) => {
        if (p?.isHost) {
            let deck = [];
            for (const [role, count] of Object.entries(room.config.roles)) { for (let i = 0; i < count; i++) deck.push(role); }
            while (deck.length < room.players.length) deck.push('Aldeão');
            deck = deck.slice(0, room.players.length).sort(() => Math.random() - 0.5);
            room.players.forEach((pl, i) => { pl.role = deck[i]; pl.isAlive = true; pl.potions = { life: true, death: true, saveAll: true }; });
            startNight(room);
            broadcastRoomList();
        }
    }));

    socket.on('wolfSelect', (id) => handleGameEvent(socket, (room, p) => {
        if (p?.isAlive && p.role === 'Lobisomem' && room.phase === 'night_wolves' && !room.nightData.wolfConfirms[p.id]) {
            room.nightData.wolfVotes[p.id] = id;
            room.players.filter(pl => pl.role === 'Lobisomem').forEach(w => {
                if(w.socketId) io.to(w.socketId).emit('wolfStateUpdate', { votes: room.nightData.wolfVotes, confirms: room.nightData.wolfConfirms });
            });
        }
    }));

    socket.on('wolfConfirm', () => handleGameEvent(socket, (room, p) => {
        if (p?.isAlive && p.role === 'Lobisomem' && room.phase === 'night_wolves' && room.nightData.wolfVotes[p.id]) {
            room.nightData.wolfConfirms[p.id] = true;
            room.players.filter(pl => pl.role === 'Lobisomem').forEach(w => {
                if(w.socketId) io.to(w.socketId).emit('wolfStateUpdate', { votes: room.nightData.wolfVotes, confirms: room.nightData.wolfConfirms });
            });
            checkWolvesDone(room);
        }
    }));

    // CORRIGIDO: Passando o 'id' corretamente
    socket.on('medicAction', (id) => handleGameEvent(socket, (room, p) => {
        if (p?.isAlive && p.role === 'Médico' && room.phase === 'night_wolves') {
            room.nightData.medicTarget = id;
            room.nightData.medicConfirmed = true;
            socket.emit('actionAck', 'Protegido.');
            const wolves = room.players.filter(pl => pl.role === 'Lobisomem' && pl.isAlive);
            if(wolves.every(w => room.nightData.wolfConfirms[w.id])) startWitchPhase(room);
        }
    }));

    // CORRIGIDO: Passando 'd' (dados) corretamente
    socket.on('witchAction', (d) => handleGameEvent(socket, (room, p) => {
        if (p?.isAlive && p.role === 'Bruxa' && room.phase === 'night_witch') {
            if (d.action === 'save' && p.potions.life) { 
                room.nightData.witchSaved = true; 
                p.potions.life = false; 
            }
            else if (d.action === 'saveAll' && p.potions.saveAll) { 
                room.nightData.witchSavedAll = true; 
                p.potions.saveAll = false; 
            }
            else if (d.action === 'kill' && p.potions.death) { 
                room.nightData.witchKilled = d.targetId; 
                p.potions.death = false; 
            }
            socket.emit('witchInventory', p.potions);
            resolveNight(room);
        }
    }));

    socket.on('vote', (id) => handleGameEvent(socket, (room, p) => {
        if (p?.isAlive && room.phase === 'day_voting') {
            room.votes[p.id] = id;
            const counts = {};
            Object.values(room.votes).forEach(v => counts[v] = (counts[v]||0)+1);
            io.to(room.code).emit('voteUpdate', counts);
            if (Object.keys(room.votes).length >= room.players.filter(pl => pl.isAlive).length) processVotingResult(room);
        }
    }));

    socket.on('forceSkipDiscussion', () => handleGameEvent(socket, (room, p) => {
        if (p?.isHost && room.phase === 'day_discussion') {
            clearInterval(room.timerInterval);
            startDayVoting(room);
        }
    }));

    socket.on('resetGame', () => handleGameEvent(socket, (room, p) => {
        if (p?.isHost) resetGame(room);
    }));
});

const PORT = 3001;
server.listen(PORT, () => console.log('Server rodando na porta ' + PORT));