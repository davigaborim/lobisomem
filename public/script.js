const socket = io();

// Config
const ROLES_INFO = {
    'Lobisomem': { icon: '🐺', label: 'Lobisomem' },
    'Bruxa': { icon: '🧙‍♀️', label: 'Bruxa' },
    'Médico': { icon: '🩺', label: 'Médico' },
    'Bobo': { icon: '🤡', label: 'Bobo' },
    'Aldeão': { icon: '🧑‍🌾', label: 'Aldeão' }
};

// State
let myId = null;
let myRole = null;
let amIHost = false;
let currentPhase = 'lobby';
let currentRoomCode = null;
let totalPlayersInLobby = 0;
let selectedId = null;
let myPotions = { life: true, death: true, saveAll: true }; 
let witchVictim = null; 
let discussionTimer = 0;
let timerInterval = null;
let wolfVotesLocal = {}; 
let wolfConfirmsLocal = {}; 
let hasVoted = false; 
let medicDone = false; // Controle local do médico

// Minigame
let currentMathProblem = null;

function showScreen(screenId) {
    document.querySelectorAll('.screen').forEach(el => el.classList.add('hidden'));
    const target = document.getElementById(screenId);
    if(target) target.classList.remove('hidden');
}

window.onload = function() {
    const savedId = localStorage.getItem('werewolf_playerId');
    const savedName = localStorage.getItem('werewolf_playerName');
    const savedRoom = localStorage.getItem('werewolf_roomCode');
    if (savedId && savedName && savedRoom) {
        socket.emit('joinRoom', { name: savedName, playerId: savedId, roomCode: savedRoom });
    } else {
        showScreen('login-screen');
    }
};

function generateIdAndSave(name) {
    let existingId = localStorage.getItem('werewolf_playerId');
    if (!existingId) {
        existingId = 'p_' + Date.now() + Math.random().toString(36).substr(2, 5);
        localStorage.setItem('werewolf_playerId', existingId);
    }
    localStorage.setItem('werewolf_playerName', name);
    return existingId;
}

// --- LOBBY ---
socket.on('roomListUpdate', (rooms) => {
    const container = document.getElementById('rooms-list-container');
    if (!container) return; 
    if (rooms.length === 0) {
        container.innerHTML = '<p style="color:#666; font-size:0.9rem; padding:10px">Nenhuma sala pública.</p>';
        return;
    }
    container.innerHTML = rooms.map(room => `
        <div class="room-item" onclick="joinSpecificRoom('${room.code}')" 
             style="background:#202024; padding:12px; border-radius:8px; cursor:pointer; border:1px solid #323238; display:flex; justify-content:space-between; align-items:center; transition:0.2s">
            <div style="text-align:left">
                <div style="font-weight:bold; color:var(--primary); font-size:1rem">${room.hostName}</div>
                <div style="font-size:0.75rem; color:#888; margin-top:2px">Status: ${room.phase}</div>
            </div>
            <div style="background:#333; padding:5px 12px; border-radius:6px; font-weight:bold; font-size:0.9rem">
                ${room.playerCount} 👤
            </div>
        </div>
    `).join('');
});

function createRoom() {
    const name = document.getElementById('username').value.trim();
    if(!name) return alert("Digite seu nickname!");
    const id = generateIdAndSave(name);
    socket.emit('createRoom', { name, playerId: id });
}

function joinSpecificRoom(code) {
    const name = document.getElementById('username').value.trim();
    if(!name) return alert("Digite seu nickname!");
    const id = generateIdAndSave(name);
    localStorage.setItem('werewolf_roomCode', code);
    socket.emit('joinRoom', { name, playerId: id, roomCode: code });
}

// --- SOCKET HANDLERS ---
socket.on('error', (msg) => { alert(msg); localStorage.removeItem('werewolf_roomCode'); showScreen('login-screen'); });

socket.on('joined', (p) => {
    myId = p.id; amIHost = p.isHost; currentRoomCode = p.roomCode;
    localStorage.setItem('werewolf_roomCode', currentRoomCode);
    document.getElementById('room-code-display').innerText = currentRoomCode;
    showScreen('lobby-screen');
});

socket.on('updateLobby', (data) => {
    totalPlayersInLobby = data.players.length;
    document.getElementById('player-count-display').innerText = `(${totalPlayersInLobby})`;
    const list = document.getElementById('player-list-lobby');
    if(list) list.innerHTML = data.players.map(p => `<div class="player-card" style="cursor:default; height:auto; min-width:100px;"><div style="font-size:1.5rem">👤</div><div style="font-weight:bold; font-size:0.9rem; margin-top:5px">${p.name}</div>${p.isHost?'<span style="color:var(--primary); font-size:0.7rem; font-weight:bold">👑 HOST</span>':''}</div>`).join('');
    const me = data.players.find(p => p.id === myId);
    if(me) { 
        amIHost = me.isHost; 
        document.getElementById('host-controls').classList.toggle('hidden', !amIHost);
        document.getElementById('waiting-msg').classList.toggle('hidden', amIHost);
        if (amIHost) calcVillagers(); else if(data.config) document.getElementById('villager-calc').innerText = data.config.roles['Aldeão'];
    }
});

socket.on('phaseChange', (data) => {
    currentPhase = data.phase;
    selectedId = null; witchVictim = null; wolfVotesLocal = {}; wolfConfirmsLocal = {}; hasVoted = false; medicDone = false; currentMathProblem = null;
    const me = data.players.find(p => p.id === myId);
    if(!me) return;
    myRole = me.role;
    myPotions = me.potions || {life:true, death:true, saveAll:true};
    clearInterval(timerInterval);
    if (data.time > 0) startTimer(data.time); else document.getElementById('timer-display').innerText = "";
    showScreen('game-screen');
    renderGame(data.players);
});

socket.on('sysMsg', (msg) => alert(msg));
socket.on('dayResult', (data) => alert(data.message));
socket.on('gameReset', () => location.reload());
socket.on('gameOver', (data) => {
    document.getElementById('game-over-screen').classList.remove('hidden');
    document.getElementById('winner-text').innerText = `${data.winner} Venceram!`;
    document.getElementById('winner-sub').innerText = data.message;
});

socket.on('wolfStateUpdate', (data) => { wolfVotesLocal = data.votes; wolfConfirmsLocal = data.confirms; renderGame(null); });
socket.on('witchTurn', (data) => { witchVictim = data.victimId; renderActionArea(); });
socket.on('voteUpdate', (counts) => {
    document.querySelectorAll('.vote-badge').forEach(el => el.remove());
    for(const [id, count] of Object.entries(counts)) {
        if(id !== 'skip') {
            const card = document.querySelector(`.player-card[data-id="${id}"]`);
            if(card) {
                const badge = document.createElement('div');
                badge.className = 'vote-badge';
                badge.style.cssText = "background:red; color:white; width:22px; height:22px; border-radius:50%; position:absolute; top:-8px; right:-8px; font-size:0.8rem; font-weight:bold; display:flex; justify-content:center; align-items:center; border:2px solid #222";
                badge.innerText = count;
                card.appendChild(badge);
            }
        }
    }
});

// --- FUNÇÕES DE AÇÃO (RESOLVEM O ERRO DE CLIQUE) ---
function sendMedicAction() {
    if (selectedId) {
        socket.emit('medicAction', selectedId);
        medicDone = true;
        renderActionArea();
    }
}

function sendWitchAction(action) {
    const payload = { action: action };
    if (action === 'kill') {
        if(!selectedId) return alert("Selecione um jogador para matar!");
        payload.targetId = selectedId;
    }
    socket.emit('witchAction', payload);
}

// --- RENDERIZAÇÃO ---
function renderGame(players) {
    const badge = document.getElementById('phase-badge');
    if (currentPhase.includes('night')) { badge.innerText = "NOITE"; badge.className = "phase-badge phase-night"; } 
    else { badge.innerText = "DIA"; badge.className = "phase-badge phase-day"; }

    const rInfo = ROLES_INFO[myRole] || {icon:'❓', label: myRole};
    document.getElementById('my-role-display').innerHTML = `<span style="font-size:1.3rem; margin-right:5px">${rInfo.icon}</span>${rInfo.label}`;
    
    const grid = document.getElementById('players-grid');
    if (players) {
        grid.innerHTML = '';
        players.forEach(p => {
            const div = document.createElement('div');
            div.className = `player-card ${!p.isAlive ? 'dead' : ''}`;
            div.setAttribute('data-id', p.id);
            div.onclick = () => handlePlayerClick(p.id, p.isAlive);
            
            // Ícone do parceiro lobo
            let extraIcon = '';
            if (myRole === 'Lobisomem' && p.role === 'Lobisomem' && p.id !== myId) {
                extraIcon = '<span style="font-size:0.8rem; display:block; color:var(--danger)">🐺 Parceiro</span>';
            }

            div.innerHTML = `<div style="font-size:2rem">${p.isAlive ? '🙂' : '💀'}</div><div style="font-weight:600; font-size:0.9rem; margin-top:5px">${p.name}</div>${extraIcon}<div class="wolf-tag" style="font-size:0.6rem; color:var(--danger); min-height:15px; font-weight:bold; margin-top:2px"></div>`;
            grid.appendChild(div);
        });
    }

    document.querySelectorAll('.player-card').forEach(c => {
        c.classList.remove('selected'); c.style.border = '2px solid var(--border)';
        const tag = c.querySelector('.wolf-tag'); if(tag) tag.innerText = '';
    });

    if (selectedId) {
        const c = document.querySelector(`.player-card[data-id="${selectedId}"]`);
        if(c) c.classList.add('selected');
    }

    if (currentPhase === 'night_wolves' && myRole === 'Lobisomem') {
        for (const [wid, targetId] of Object.entries(wolfVotesLocal)) {
            const card = document.querySelector(`.player-card[data-id="${targetId}"]`);
            if (card) {
                const isConfirmed = wolfConfirmsLocal[wid];
                card.style.borderColor = isConfirmed ? 'var(--danger)' : '#e5505088';
                card.style.borderStyle = isConfirmed ? 'solid' : 'dashed';
                const tag = card.querySelector('.wolf-tag'); if(tag) tag.innerText = isConfirmed ? 'ALVO' : 'VOTO';
            }
        }
    } 
    renderActionArea();
}

function renderActionArea() {
    const area = document.getElementById('action-area');
    area.innerHTML = '';
    const myCard = document.querySelector(`.player-card[data-id="${myId}"]`);
    if (myCard && myCard.classList.contains('dead')) { area.innerHTML = '<p style="color:#666">Você está morto. 👻</p>'; return; }

    // ALDEÃO MINIGAME
    if (currentPhase.includes('night') && myRole === 'Aldeão') {
        const prob = generateMathProblem();
        area.innerHTML = `<div style="text-align:center"><p style="color:#888; font-size:0.9rem; margin-bottom:10px">Exercite a mente...</p><div style="font-size:1.5rem; font-weight:bold; margin-bottom:10px">${prob.question}</div><input type="number" id="math-input" style="width:100px; padding:5px; text-align:center"><button class="btn-secondary" onclick="checkMathAnswer()">Responder</button></div>`;
        return;
    }

    if (currentPhase === 'day_discussion') {
        area.innerHTML = `<p>Discussão.</p>`;
        if (amIHost) area.innerHTML += `<button class="btn-danger" style="margin-top:10px" onclick="socket.emit('forceSkipDiscussion')">⚠️ ENCERRAR AGORA</button>`;
    }
    else if (currentPhase === 'day_voting') {
        area.innerHTML = `<div><button id="btn-votar" ${!selectedId || hasVoted ? 'disabled' : ''} style="${hasVoted ? 'background:gray; cursor:not-allowed' : ''}" onclick="hasVoted=true; socket.emit('vote', selectedId); renderActionArea()">${hasVoted ? 'VOTO REGISTRADO' : 'VOTAR'}</button><button class="btn-secondary" ${hasVoted ? 'disabled' : ''} onclick="hasVoted=true; socket.emit('vote', 'skip'); renderActionArea()">PULAR</button></div>`;
    }
    
    // MÉDICO
    else if (currentPhase === 'night_wolves' && myRole === 'Médico') {
        if (medicDone) {
            area.innerHTML = `<p style="color:#2ecc71">Paciente protegido.</p>`;
        } else {
            area.innerHTML = selectedId ? `<button style="background:#2cb67d" onclick="sendMedicAction()">PROTEGER 🛡️</button>` : `<p>Selecione alguém para proteger.</p>`;
        }
    }
    // LOBISOMEM
    else if (currentPhase === 'night_wolves' && myRole === 'Lobisomem') {
        const confirmed = wolfConfirmsLocal[myId];
        area.innerHTML = confirmed ? `<p style="color:var(--secondary)">Confirmado.</p>` : (selectedId ? `<button class="btn-danger" onclick="socket.emit('wolfConfirm')">ATACAR 🩸</button>` : `<p>Selecione alguém.</p>`);
    }
    // BRUXA (AQUI ESTAVA O ERRO DE CLIQUE)
    else if (currentPhase === 'night_witch' && myRole === 'Bruxa') {
        let html = `<div style="display:flex; flex-direction:column; gap:10px; width:100%; align-items:center">`;
        if (witchVictim) {
            const victimDiv = document.querySelector(`.player-card[data-id="${witchVictim}"]`);
            const vName = victimDiv ? victimDiv.children[1].innerText : "Alguém";
            html += `<div>Alvo: <strong style="color:var(--danger)">${vName}</strong></div>`;
            if (myPotions.life) html += `<button style="background:#2cb67d" onclick="sendWitchAction('save')">SALVAR (Vida) 🧪</button>`;
        } else { html += `<div>Sem mortes.</div>`; }

        if (myPotions.saveAll) html += `<button style="background:#8257e5; border:1px solid #fff" onclick="sendWitchAction('saveAll')">✨ SALVAR TODOS (1 Uso) ✨</button>`;

        if (myPotions.death) {
            if (selectedId) html += `<button class="btn-danger" onclick="sendWitchAction('kill')">MATAR ☠️</button>`;
            else html += `<p style="font-size:0.8rem; color:#666">Selecione para matar (opcional)</p>`;
        }
        html += `<button class="btn-secondary" onclick="sendWitchAction('skip')">PULAR</button></div>`;
        area.innerHTML = html;
    } 
    else {
        // Mensagem de espera se não for meu turno
        if(currentPhase === 'night_wolves') area.innerHTML = "<p>Aguardando os Lobos... 🐺</p>";
        else if(currentPhase === 'night_witch') area.innerHTML = "<p>Aguardando a Bruxa... 🧙‍♀️</p>";
        else area.innerHTML = "<p>Dormindo... 🌙</p>";
    }
}

function handlePlayerClick(id, isAlive) {
    if (!isAlive) return;
    if (currentPhase === 'night_wolves' && myRole === 'Lobisomem' && wolfConfirmsLocal[myId]) return;
    if (currentPhase === 'night_wolves' && myRole === 'Médico' && medicDone) return;
    selectedId = (selectedId === id) ? null : id;
    if (currentPhase === 'night_wolves' && myRole === 'Lobisomem' && selectedId) socket.emit('wolfSelect', id);
    renderGame(null); 
}

// Config e Minigame Math
function calcVillagers() {
    if (!amIHost) return;
    const wolves = parseInt(document.getElementById('conf-wolf').value)||0; const witch = parseInt(document.getElementById('conf-witch').value)||0; const medic = parseInt(document.getElementById('conf-medic').value)||0; const fool = parseInt(document.getElementById('conf-fool').value)||0;
    const villagers = Math.max(0, totalPlayersInLobby - (wolves + witch + medic + fool));
    document.getElementById('villager-calc').innerText = villagers;
    sendConfig();
}
function sendConfig() {
    const villagers = parseInt(document.getElementById('villager-calc').innerText)||0;
    const roles = { 'Lobisomem': parseInt(document.getElementById('conf-wolf').value)||0, 'Bruxa': parseInt(document.getElementById('conf-witch').value)||0, 'Médico': parseInt(document.getElementById('conf-medic').value)||0, 'Bobo': parseInt(document.getElementById('conf-fool').value)||0, 'Aldeão': villagers };
    socket.emit('updateConfig', { roles, discussionTime: parseInt(document.getElementById('conf-time').value)||120 });
}
function startTimer(seconds) {
    discussionTimer = seconds; const display = document.getElementById('timer-display'); display.innerText = `${discussionTimer}s`;
    timerInterval = setInterval(() => { discussionTimer--; display.innerText = `${discussionTimer}s`; if (discussionTimer <= 0) clearInterval(timerInterval); }, 1000);
}
function generateMathProblem() {
    if (currentMathProblem) return currentMathProblem;
    const a = Math.floor(Math.random() * 50); const b = Math.floor(Math.random() * 50);
    currentMathProblem = { question: `${a} + ${b} = ?`, answer: a + b }; return currentMathProblem;
}
function checkMathAnswer() {
    const input = document.getElementById('math-input');
    if (parseInt(input.value) === currentMathProblem.answer) { alert("Correto! Respeito +1"); currentMathProblem = null; renderActionArea(); } 
    else { alert("Errado!"); input.value = ""; input.focus(); }
}