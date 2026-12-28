const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

const SUITS = ['Denari', 'Coppe', 'Spade', 'Bastoni'];
const RANKS = [
  { name: 'Asso', short: '1', val: 16, stoppaRank: 1 },
  { name: '2', short: '2', val: 12, stoppaRank: 2 },
  { name: '3', short: '3', val: 13, stoppaRank: 3 },
  { name: '4', short: '4', val: 14, stoppaRank: 4 },
  { name: '5', short: '5', val: 15, stoppaRank: 5 },
  { name: '6', short: '6', val: 18, stoppaRank: 6 },
  { name: '7', short: '7', val: 21, stoppaRank: 7 },
  { name: 'Fante', short: '8', val: 10, stoppaRank: 8 },
  { name: 'Cavallo', short: '9', val: 10, stoppaRank: 9 },
  { name: 'Re', short: '10', val: 10, stoppaRank: 10 }
];

const GAME_MODES = {
  '4': { totalGiri: 4, startingFiches: 1000, maxBet: 200, label: '4 Giri (1.000 fiches, Max 200)' },
  '8': { totalGiri: 8, startingFiches: 3000, maxBet: 300, label: '8 Giri (3.000 fiches, Max 300)' },
  '12': { totalGiri: 12, startingFiches: 5000, maxBet: 500, label: '12 Giri (5.000 fiches, Max 500)' }
};

const PHASES = [
  { id: 'misera1', name: '1ª Misera (3 carte)', type: 'misera', cardsToDeal: 3, dealerAnte: 20 },
  { id: 'misera2', name: '2ª Misera (3 carte)', type: 'misera', cardsToDeal: 3, dealerAnte: 20 },
  { id: 'misera3', name: '3ª Misera (3 carte)', type: 'misera', cardsToDeal: 3, dealerAnte: 20 },
  { id: 'misera4', name: '4ª Misera (1 carta)', type: 'misera', cardsToDeal: 1, dealerAnte: 20 },
  { id: 'puntogrosso', name: 'Punto Grosso (10 carte)', type: 'puntogrosso', cardsToDeal: 0, dealerAnte: 120 },
  { id: 'stoppata', name: 'Stoppata Finale', type: 'stoppata', cardsToDeal: 0, dealerAnte: 0 }
];

const rooms = {};

function createDeck() {
  const deck = new Array();
  for (const suit of SUITS) {
    for (const r of RANKS) {
      deck.push({ id: `${r.name}_${suit}`, suit, name: r.name, short: r.short, val: r.val, stoppaRank: r.stoppaRank });
    }
  }
  for (let pass = 0; pass < 3; pass++) {
    for (let i = deck.length - 1; i > 0; i--) {
      const j = crypto.randomInt(0, i + 1);
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
  }
  const cutPoint = crypto.randomInt(5, deck.length - 5);
  return deck.slice(cutPoint).concat(deck.slice(0, cutPoint));
}

function evaluatePunto(cards) {
  if (!cards || cards.length === 0) return { score: 0, label: 'Nessun punto', bestSuit: null, winningCards: new Array() };
  let bestScore = 0;
  let bestSuit = null;
  let winningCards = new Array();
  for (const suit of SUITS) {
    const sortedSuit = cards
      .filter(c => c.suit === suit)
      .sort((a, b) => b.val - a.val)
      .slice(0, 3);
    const sum = sortedSuit.reduce((acc, c) => acc + c.val, 0);
    if (sum > bestScore) {
      bestScore = sum;
      bestSuit = suit;
      winningCards = sortedSuit;
    }
  }
  return { score: bestScore, label: `${bestScore} punti (${bestSuit})`, bestSuit, winningCards };
}

function getPhaseCardsForPlayer(room, p) {
  const phase = PHASES[room.phaseIndex];
  if (!phase) return p.hand;
  return phase.type === 'misera' ? p.hand : p.allCards;
}

function getRoomStateForPlayer(room, playerId) {
  const isShowdown = room.step === 'phase_end' && room.showdownWinnerId;
  const phase = PHASES[room.phaseIndex] || null;
  return {
    code: room.code, started: room.started,
    modeKey: room.modeKey, totalGiri: room.totalGiri, currentGiro: room.currentGiro,
    startingFiches: room.startingFiches, maxBet: room.maxBet,
    phaseIndex: room.phaseIndex, phase,
    step: room.step, pot: room.pot, currentBet: room.currentBet,
    turnIndex: room.turnIndex, dealerIndex: room.dealerIndex,
    turnDeadline: room.turnDeadline || null,
    tableCards: room.tableCards, currentStoppaRank: room.currentStoppaRank,
    mustPlayTwoAfterAces: room.mustPlayTwoAfterAces,
    showdownWinnerId: room.showdownWinnerId,
    lastPotWinnerId: room.lastPotWinnerId || null,
    lastPotWonAmount: room.lastPotWonAmount || 0,
    stoppaWinnerId: room.stoppaWinnerId || null,
    stoppaPayments: room.stoppaPayments || new Array(),
    phaseLogs: room.logs.slice(room.phaseLogStart || 0),
    players: room.players.map(p => {
      const cardsForEval = getPhaseCardsForPlayer(room, p);
      const evalInfo = evaluatePunto(cardsForEval);
      let visibleHand = new Array();
      if (p.id === playerId) {
        visibleHand = p.hand;
      } else if (isShowdown && p.id === room.showdownWinnerId) {
        visibleHand = (phase && phase.type === 'misera') ? evalInfo.winningCards : p.hand;
      }
      const revealInfo = (p.id === playerId) || (isShowdown && p.id === room.showdownWinnerId);
      return {
        id: p.id, name: p.name, isBot: p.isBot, fiches: p.fiches,
        folded: p.folded, betInRound: p.betInRound, cardCount: p.hand.length,
        hand: visibleHand,
        puntoInfo: revealInfo ? evalInfo : null,
        allCards: (p.id === playerId) ? p.allCards : new Array()
      };
    })
  };
}

function broadcastRoom(room) {
  room.players.forEach(p => { if (!p.isBot) io.to(p.id).emit('state_update', getRoomStateForPlayer(room, p.id)); });
}

function addLog(room, msg) {
  room.logs.push(msg);
  if (room.logs.length > 80) {
    room.logs.shift();
    if (room.phaseLogStart > 0) room.phaseLogStart--;
  }
}

function clearRoomTimer(room) {
  if (room.turnTimer) {
    clearTimeout(room.turnTimer);
    room.turnTimer = null;
  }
  room.turnDeadline = null;
}
function scheduleHumanTimer(room, extraDelay = 0) {
  clearRoomTimer(room);
  const DURATION = 30000;

  if (room.step === 'betting') {
    const current = room.players[room.turnIndex];
    if (!current || current.isBot || current.folded) return;
    room.turnDeadline = Date.now() + extraDelay + DURATION;
    room.turnTimer = setTimeout(() => {
      if (room.step === 'betting' && room.players[room.turnIndex]?.id === current.id) {
        handleBetAction(room, current.id, 'fold');
      }
    }, extraDelay + DURATION);
  } else if (room.step === 'stoppata_play') {
    const current = room.players[room.turnIndex];
    if (!current || current.isBot) return;
    room.turnDeadline = Date.now() + extraDelay + DURATION;
    room.turnTimer = setTimeout(() => {
      if (room.step === 'stoppata_play' && room.players[room.turnIndex]?.id === current.id) {
        let validCard = null;
        if (room.mustPlayTwoAfterAces) {
          validCard = current.hand.find(c => c.stoppaRank === 1 || c.stoppaRank === 2);
        } else if (room.currentStoppaRank === 0) {
          validCard = new Array(...current.hand).sort((a, b) => a.stoppaRank - b.stoppaRank)[0];
        } else {
          validCard = current.hand.find(c => c.stoppaRank === room.currentStoppaRank + 1);
        }
        if (validCard) handlePlayStoppataCard(room, current.id, validCard.id);
      }
    }, extraDelay + DURATION);
  }
}

function checkSpecialStoppataHands(room) {
  const threeTwosPlayers = new Array();
  const specialClaimants = new Array();

  room.players.forEach(p => {
    const twosCount = p.hand.filter(c => c.stoppaRank === 2).length;
    const kingsCount = p.hand.filter(c => c.stoppaRank === 10).length;
    const figuresCount = p.hand.filter(c => c.stoppaRank >= 8).length;

    if (twosCount >= 3) {
      threeTwosPlayers.push(p);
    }
    if (kingsCount === 4) {
      specialClaimants.push({ player: p, label: 'Stoppa di mano (4 Re)' });
    } else if (figuresCount === 0) {
      specialClaimants.push({ player: p, label: 'Pezzente (senza figure)' });
    }
  });

  if (threeTwosPlayers.length > 0) {
    const names = threeTwosPlayers.map(p => p.name).join(', ');
    addLog(room, `⚡ ${names} dichiara 3 DUE! La Stoppata salta di netto e nessuno paga nulla!`);
    room.step = room.currentGiro >= room.totalGiri ? 'match_end' : 'giro_end';
    clearRoomTimer(room);
    broadcastRoom(room);
    return true;
  }

  if (specialClaimants.length > 0) {
    const claimantIds = new Set(specialClaimants.map(c => c.player.id));
    const payers = room.players.filter(p => !claimantIds.has(p.id));
    const payments = new Array();
    const details = new Array();

    specialClaimants.forEach(c => {
      addLog(room, `🌟 ${c.player.name} dichiara ${c.label}!`);
    });

    if (specialClaimants.length === 1) {
      const winner = specialClaimants[0].player;
      payers.forEach(payer => {
        const paid = Math.min(50, payer.fiches);
        payer.fiches -= paid;
        winner.fiches += paid;
        if (paid > 0) {
          payments.push({ fromId: payer.id, toId: winner.id, amount: paid });
          details.push(`${payer.name} -${paid} → ${winner.name}`);
        }
      });
    } else {
      payers.forEach((payer, idx) => {
        const recipient = specialClaimants[idx % specialClaimants.length].player;
        const paid = Math.min(50, payer.fiches);
        payer.fiches -= paid;
        recipient.fiches += paid;
        if (paid > 0) {
          payments.push({ fromId: payer.id, toId: recipient.id, amount: paid });
          details.push(`${payer.name} -${paid} → ${recipient.name}`);
        }
      });
    }

    room.stoppaPayments = payments;
    if (specialClaimants.length === 1) room.stoppaWinnerId = specialClaimants[0].player.id;
    const summary = details.length > 0 ? ` Pagamenti: ${details.join(', ')}.` : '';
    addLog(room, `La Stoppata Finale salta di netto!${summary}`);
    room.step = room.currentGiro >= room.totalGiri ? 'match_end' : 'giro_end';
    clearRoomTimer(room);
    broadcastRoom(room);
    return true;
  }

  return false;
}

function startPhase(room) {
  const phase = PHASES[room.phaseIndex];
  room.pot = 0; room.currentBet = 0; room.tableCards = new Array();
  room.currentStoppaRank = 0; room.mustPlayTwoAfterAces = false;
  room.showdownWinnerId = null; room.lastPotWinnerId = null; room.lastPotWonAmount = 0;
  room.stoppaWinnerId = null; room.stoppaPayments = new Array();

  if (room.phaseIndex === 0) {
    room.deck = createDeck();
    room.knownCardsByPlayer = {};
    room.players.forEach(p => { p.allCards = new Array(); p.hand = new Array(); });
  }

    room.players.forEach(p => {
    p.folded = false; p.betInRound = 0; p.actedInBetting = false; p.hand = new Array();
  });

  if (phase.cardsToDeal > 0) {
    const totalPlayers = room.players.length;
    for (let c = 0; c < phase.cardsToDeal; c++) {
      for (let offset = 1; offset <= totalPlayers; offset++) {
        const idx = (room.dealerIndex + offset) % totalPlayers;
        const card = room.deck.shift();
        if (card) {
          room.players[idx].hand.push(card);
          room.players[idx].allCards.push(card);
        }
      }
    }
  } else {
    room.players.forEach(p => {
      p.hand = new Array(...p.allCards);
    });
  }

  room.phaseLogStart = room.logs.length;

  if (phase.type === 'stoppata') {
    addLog(room, `--- Giro ${room.currentGiro}/${room.totalGiri} • ${phase.name} ---`);
    if (checkSpecialStoppataHands(room)) return;
    room.turnIndex = (room.dealerIndex + 1) % room.players.length;
    room.step = 'stoppata_play';
    addLog(room, `Inizia la Stoppata Finale con 10 carte! Scala consecutiva +1 senza vincolo di seme.`);
    scheduleHumanTimer(room, 1200);
    broadcastRoom(room);
    checkBotTurn(room, 1200);
    return;
  }

  const dealer = room.players[room.dealerIndex];
  if (dealer && phase.dealerAnte > 0) {
    const ante = Math.min(phase.dealerAnte, dealer.fiches);
    dealer.fiches -= ante;
    dealer.betInRound = ante;
    dealer.actedInBetting = false;
    room.pot = ante;
    room.currentBet = ante;
  }

  room.turnIndex = (room.dealerIndex + 1) % room.players.length;
  const anteMsg = phase.dealerAnte > 0 ? `Invito Mazziere (${dealer.name}): ${phase.dealerAnte} fiches` : `Nessun invito`;
  addLog(room, `--- Giro ${room.currentGiro}/${room.totalGiri} • ${phase.name} (${anteMsg}) ---`);
  room.step = 'betting';

  const dealDelay = phase.cardsToDeal > 0 ? (phase.cardsToDeal * room.players.length * 520 + 1000) : 1200;
  scheduleHumanTimer(room, dealDelay);
  broadcastRoom(room);
  checkBotTurn(room, dealDelay);
}

function advanceBettingTurn(room) {
  const active = room.players.filter(p => !p.folded);
  if (active.length === 1) {
    const winner = active[0];
    const wonAmount = room.pot;
    winner.fiches += wonAmount;
    addLog(room, `${winner.name} incassa ${wonAmount} fiches senza mostrare il punto!`);
    room.pot = 0; room.showdownWinnerId = null;
    room.lastPotWinnerId = winner.id; room.lastPotWonAmount = wonAmount;
    room.step = 'phase_end';
    clearRoomTimer(room);
    broadcastRoom(room);
    return;
  }
  const allMatched = active.every(p => p.actedInBetting && (p.betInRound === room.currentBet || p.fiches === 0 || p.betInRound >= room.maxBet));
  if (allMatched) { resolvePuntoShowdown(room); return; }
  do { room.turnIndex = (room.turnIndex + 1) % room.players.length; } while (room.players[room.turnIndex].folded);
  scheduleHumanTimer(room);
  broadcastRoom(room);
  checkBotTurn(room);
}

function resolvePuntoShowdown(room) {
  const total = room.players.length;
  const orderedActive = new Array();
  for (let offset = 1; offset <= total; offset++) {
    const idx = (room.dealerIndex + offset) % total;
    if (!room.players[idx].folded) orderedActive.push(room.players[idx]);
  }
  let bestPlayer = orderedActive[0];
  let bestEval = evaluatePunto(getPhaseCardsForPlayer(room, bestPlayer));
  for (let i = 1; i < orderedActive.length; i++) {
    const p = orderedActive[i];
    const ev = evaluatePunto(getPhaseCardsForPlayer(room, p));
    if (ev.score > bestEval.score) { bestEval = ev; bestPlayer = p; }
  }
  const wonAmount = room.pot;
  bestPlayer.fiches += wonAmount;

  const phase = PHASES[room.phaseIndex];
  if (phase && phase.type === 'misera') {
    if (!room.knownCardsByPlayer[bestPlayer.id]) room.knownCardsByPlayer[bestPlayer.id] = new Array();
    (bestEval.winningCards || new Array()).forEach(c => {
      if (!room.knownCardsByPlayer[bestPlayer.id].some(kc => kc.id === c.id)) {
        room.knownCardsByPlayer[bestPlayer.id].push(c);
      }
    });
  }

  addLog(room, `${bestPlayer.name} vince lo Showdown con ${bestEval.label} (+${wonAmount} fiches)!`);
  room.pot = 0; room.showdownWinnerId = bestPlayer.id;
  room.lastPotWinnerId = bestPlayer.id; room.lastPotWonAmount = wonAmount;
  room.step = 'phase_end';
  clearRoomTimer(room);
  broadcastRoom(room);
}

function handleBetAction(room, playerId, action, targetTotalAmount = 0) {
  if (room.step !== 'betting') return;
  const p = room.players[room.turnIndex];
  if (!p || p.id !== playerId) return;
  p.actedInBetting = true;

  if (action === 'fold') {
    p.folded = true;
    addLog(room, `${p.name} passa.`);
  } else if (action === 'check_call') {
    const toCall = Math.min(room.currentBet - p.betInRound, p.fiches);
    p.fiches -= toCall; p.betInRound += toCall; room.pot += toCall;
    addLog(room, `${p.name} chiama (${toCall} fiches).`);
  } else if (action === 'raise') {
    let desiredTotal = parseInt(targetTotalAmount, 10) || (room.currentBet + 5);
    if (desiredTotal < room.maxBet) {
      desiredTotal = Math.ceil(desiredTotal / 5) * 5;
    }
    desiredTotal = Math.max(room.currentBet + 5, Math.min(room.maxBet, desiredTotal));
    const toPut = Math.min(desiredTotal - p.betInRound, p.fiches);
    if (toPut <= 0) {
      addLog(room, `${p.name} chiama.`);
    } else {
      p.fiches -= toPut; p.betInRound += toPut; room.pot += toPut;
      if (p.betInRound > room.currentBet) {
        room.currentBet = p.betInRound;
        room.players.forEach(pl => { if (pl.id !== p.id && !pl.folded) pl.actedInBetting = false; });
      }
      addLog(room, `${p.name} rilancia a ${room.currentBet}${room.currentBet === room.maxBet ? ' (MAX)' : ''}!`);
    }
  }
  advanceBettingTurn(room);
}
function findNextConsecutiveTurn(room, fromPlayerIndex, targetRank) {
  const total = room.players.length;
  for (let offset = 0; offset < total; offset++) {
    const idx = (fromPlayerIndex + offset) % total;
    if (room.players[idx].hand.some(c => c.stoppaRank === targetRank)) return idx;
  }
  return -1;
}

function resolveStoppaPayments(room, winner) {
  const payments = new Array();
  room.players.forEach(p => {
    if (p.id === winner.id) return;
    const rem = p.hand.length;
    let amount = 0;
    if (rem === 10) amount = 50;
    else amount = Math.floor(rem / 2) * 10;
    const paid = Math.min(amount, p.fiches);
    p.fiches -= paid;
    winner.fiches += paid;
    if (paid > 0) payments.push({ fromId: p.id, toId: winner.id, amount: paid });
  });
  return payments;
}

function handlePlayStoppataCard(room, playerId, cardId) {
  if (room.step !== 'stoppata_play') return;
  const pIndex = room.players.findIndex(p => p.id === playerId);
  if (pIndex !== room.turnIndex) return;
  const p = room.players[pIndex];
  const cardIdx = p.hand.findIndex(c => c.id === cardId);
  if (cardIdx === -1) return;
  const card = p.hand[cardIdx];

  if (room.mustPlayTwoAfterAces) {
    if (card.stoppaRank !== 1 && card.stoppaRank !== 2) return;
  } else if (room.currentStoppaRank !== 0 && card.stoppaRank !== room.currentStoppaRank + 1) {
    return;
  }

  p.hand.splice(cardIdx, 1);
  room.tableCards.push({ playerId: p.id, playerName: p.name, card });
  addLog(room, `${p.name} cala ${card.name} di ${card.suit}.`);

  if (p.hand.length === 0) {
    const payments = resolveStoppaPayments(room, p);
    room.stoppaWinnerId = p.id;
    room.stoppaPayments = payments;
    const totalWon = payments.reduce((sum, pay) => sum + pay.amount, 0);
    addLog(room, `🏆 ${p.name} FA STOPPA! Incassa ${totalWon} fiches dagli avversari!`);
    room.step = room.currentGiro >= room.totalGiri ? 'match_end' : 'giro_end';
    clearRoomTimer(room);
    broadcastRoom(room);
    return;
  }

  if (room.mustPlayTwoAfterAces) {
    if (card.stoppaRank === 1) {
      const hasMoreAces = p.hand.some(c => c.stoppaRank === 1);
      if (hasMoreAces) {
        room.turnIndex = pIndex;
        scheduleHumanTimer(room);
        broadcastRoom(room);
        checkBotTurn(room);
        return;
      }
      room.mustPlayTwoAfterAces = false;
      room.currentStoppaRank = 1;
      const twoIdx = findNextConsecutiveTurn(room, pIndex, 2);
      if (twoIdx !== -1) {
        room.turnIndex = twoIdx;
        scheduleHumanTimer(room);
        broadcastRoom(room);
        checkBotTurn(room);
        return;
      }
      room.currentStoppaRank = 0;
      room.turnIndex = pIndex;
      addLog(room, `${p.name} chiude la scala sugli Assi (nessun 2 al tavolo) e riparte a mano libera!`);
      scheduleHumanTimer(room);
      broadcastRoom(room);
      checkBotTurn(room);
      return;
        } else {
      const hasMoreTwos = p.hand.some(c => c.stoppaRank === 2);
      if (hasMoreTwos) {
        room.turnIndex = pIndex;
        scheduleHumanTimer(room);
        broadcastRoom(room);
        checkBotTurn(room);
        return;
      }
      room.mustPlayTwoAfterAces = false;
      room.currentStoppaRank = 2;
      const threeIdx = findNextConsecutiveTurn(room, pIndex, 3);
      if (threeIdx !== -1) {
        room.turnIndex = threeIdx;
        scheduleHumanTimer(room);
        broadcastRoom(room);
        checkBotTurn(room);
        return;
      }
      room.currentStoppaRank = 0;
      room.turnIndex = pIndex;
      addLog(room, `${p.name} chiude la scala sul 2 (nessun 3 al tavolo) e riparte a mano libera!`);
      scheduleHumanTimer(room);
      broadcastRoom(room);
      checkBotTurn(room);
      return;
    }
  }

  if (room.currentStoppaRank === 0 && card.stoppaRank === 1) {
    const hasMoreAces = p.hand.some(c => c.stoppaRank === 1);
    const hasTwoInHand = p.hand.some(c => c.stoppaRank === 2);
    if (hasMoreAces && hasTwoInHand) {
      room.mustPlayTwoAfterAces = true;
      room.turnIndex = pIndex;
      scheduleHumanTimer(room);
      broadcastRoom(room);
      checkBotTurn(room);
      return;
    }
  }

  if (card.stoppaRank === 10) {
    room.currentStoppaRank = 0;
    room.turnIndex = pIndex;
    addLog(room, `${p.name} cala il Re e riparte a mano libera!`);
    scheduleHumanTimer(room);
    broadcastRoom(room);
    checkBotTurn(room);
    return;
  }

    if (card.stoppaRank === 2 && p.hand.some(c => c.stoppaRank === 2)) {
    room.currentStoppaRank = 1;
    room.turnIndex = pIndex;
    scheduleHumanTimer(room);
    broadcastRoom(room);
    checkBotTurn(room);
    return;
  }

  const nextRank = card.stoppaRank + 1;
  const nextIdx = findNextConsecutiveTurn(room, pIndex, nextRank);

  if (nextIdx !== -1) {
    room.currentStoppaRank = card.stoppaRank;
    room.turnIndex = nextIdx;
    scheduleHumanTimer(room);
    broadcastRoom(room);
    checkBotTurn(room);
  } else {
    room.currentStoppaRank = 0;
    room.turnIndex = pIndex;
    addLog(room, `${p.name} chiude la scala sul ${card.name} (nessun ${nextRank} al tavolo) e riparte a mano libera!`);
    scheduleHumanTimer(room);
    broadcastRoom(room);
    checkBotTurn(room);
  }
}

function getMaxKnownOpponentScore(room, botId) {
  let maxKnown = 0;
  room.players.forEach(other => {
    if (other.id !== botId && !other.folded) {
      const known = room.knownCardsByPlayer?.[other.id] || new Array();
      if (known.length > 0) {
        const ev = evaluatePunto(known);
        if (ev.score > maxKnown) maxKnown = ev.score;
      }
    }
  });
  return maxKnown;
}

function chooseBotBetAction(room, bot) {
  const phase = PHASES[room.phaseIndex];
  const ev = evaluatePunto(getPhaseCardsForPlayer(room, bot));
  const toCall = Math.max(0, room.currentBet - bot.betInRound);
  const isDealer = room.players[room.dealerIndex]?.id === bot.id;
  const personality = bot.personality || 'balanced';
  const rand = Math.random();
  const canRaise = bot.fiches > toCall && room.currentBet < room.maxBet;

  if (phase.id === 'misera4') {
    if (ev.score >= 18) {
      if (canRaise && (personality === 'aggressive' || rand < 0.65)) {
        const step = personality === 'aggressive' ? 25 : 15;
        return { action: 'raise', amount: Math.min(room.maxBet, room.currentBet + step) };
      }
      return { action: 'check_call', amount: 0 };
    }
    if (ev.score >= 15) {
      return (toCall <= 25 || (isDealer && toCall <= 40)) ? { action: 'check_call', amount: 0 } : { action: 'fold', amount: 0 };
    }
    if (personality === 'aggressive' && canRaise && toCall <= 20 && rand < 0.22) {
      return { action: 'raise', amount: Math.min(room.maxBet, room.currentBet + 20) };
    }
    return { action: 'fold', amount: 0 };
  }

  if (phase.type === 'misera') {
    if (ev.score < 23) {
      const bluffChance = personality === 'aggressive' ? 0.20 : (personality === 'balanced' ? 0.06 : 0.0);
      if (canRaise && toCall <= 20 && rand < bluffChance) {
        return { action: 'raise', amount: Math.min(room.maxBet, room.currentBet + 20) };
      }
      return (isDealer && toCall === 0) ? { action: 'check_call', amount: 0 } : { action: 'fold', amount: 0 };
    }
    const closeness = Math.max(0, Math.min(1.4, (ev.score - 23) / 17));
    const persMult = personality === 'aggressive' ? 1.25 : (personality === 'cautious' ? 0.80 : 1.0);
    const raiseProb = Math.min(0.95, Math.max(0.05, (closeness - 0.35) * persMult));
    const slowPlay = ev.score >= 48 && rand < 0.22;

    if (canRaise && !slowPlay && rand < raiseProb) {
      const step = Math.max(5, Math.round((10 + closeness * 25) * persMult / 5) * 5);
      return { action: 'raise', amount: Math.min(room.maxBet, room.currentBet + step) };
    }
    const maxWillingCall = Math.round((20 + closeness * 70) * persMult);
    return (toCall <= maxWillingCall || (isDealer && toCall <= maxWillingCall + 15))
      ? { action: 'check_call', amount: 0 }
      : { action: 'fold', amount: 0 };
  }

  const knownMax = getMaxKnownOpponentScore(room, bot.id);
  if (knownMax > ev.score) {
    return toCall === 0 ? { action: 'check_call', amount: 0 } : { action: 'fold', amount: 0 };
  }
  if (ev.score >= 49) {
    const slowPlay = ev.score >= 54 && rand < 0.25;
    if (canRaise && !slowPlay) {
      const step = personality === 'aggressive' ? 50 : 30;
      return { action: 'raise', amount: Math.min(room.maxBet, room.currentBet + step) };
    }
    return { action: 'check_call', amount: 0 };
  }
  if (ev.score >= 42) {
    const maxWillingCall = personality === 'aggressive' ? 220 : (personality === 'balanced' ? 160 : 120);
    if (toCall <= maxWillingCall || (isDealer && toCall <= 60)) {
      if (personality === 'aggressive' && canRaise && ev.score >= 46 && rand < 0.3) {
        return { action: 'raise', amount: Math.min(room.maxBet, room.currentBet + 25) };
      }
      return { action: 'check_call', amount: 0 };
    }
    return { action: 'fold', amount: 0 };
  }
  if (personality === 'aggressive' && canRaise && toCall <= 120 && rand < 0.18) {
    return { action: 'raise', amount: Math.min(room.maxBet, room.currentBet + 40) };
  }
  return toCall === 0 ? { action: 'check_call', amount: 0 } : { action: 'fold', amount: 0 };
}

function checkBotTurn(room, extraDelay = 0) {
  if (!room.started) return;
  const current = room.players[room.turnIndex];
  if (!current || !current.isBot) return;

  const delay = (room.step === 'stoppata_play' ? 2400 : 3500) + extraDelay;
  setTimeout(() => {
    if (!room.started || room.players[room.turnIndex]?.id !== current.id) return;
    if (room.step === 'betting') {
      const decision = chooseBotBetAction(room, current);
      handleBetAction(room, current.id, decision.action, decision.amount);
    } else if (room.step === 'stoppata_play') {
      let chosen = null;
      if (room.mustPlayTwoAfterAces) {
        chosen = current.hand.find(c => c.stoppaRank === 1) || current.hand.find(c => c.stoppaRank === 2);
      } else if (room.currentStoppaRank === 0) {
        const sorted = new Array(...current.hand).sort((a, b) => a.stoppaRank - b.stoppaRank);
        chosen = sorted[0];
      } else {
        chosen = current.hand.find(c => c.stoppaRank === room.currentStoppaRank + 1);
      }
      if (chosen) handlePlayStoppataCard(room, current.id, chosen.id);
    }
    }, delay);
}

io.on('connection', socket => {
  socket.on('join_room', ({ roomCode, playerName, modeKey }) => {
    const code = (roomCode || 'TAVOLO1').trim().toUpperCase();
    const chosenMode = GAME_MODES[modeKey] ? modeKey : '4';
    const modeCfg = GAME_MODES[chosenMode];

    if (!rooms[code]) {
      rooms[code] = {
        code, started: false,
        modeKey: chosenMode, totalGiri: modeCfg.totalGiri,
        startingFiches: modeCfg.startingFiches, maxBet: modeCfg.maxBet,
        currentGiro: 1, phaseIndex: 0, step: 'lobby',
        pot: 0, currentBet: 0, turnIndex: 0, dealerIndex: 0,
        turnTimer: null, turnDeadline: null,
        tableCards: new Array(), currentStoppaRank: 0, mustPlayTwoAfterAces: false,
        showdownWinnerId: null, lastPotWinnerId: null, lastPotWonAmount: 0,
        stoppaWinnerId: null, stoppaPayments: new Array(),
        deck: new Array(), knownCardsByPlayer: {},
        logs: new Array(), phaseLogStart: 0, players: new Array()
      };
    }
    const room = rooms[code];
    if (room.players.length >= 4) { socket.emit('error_msg', 'Tavolo al completo (max 4 giocatori).'); return; }
    socket.join(code);
    socket.roomCode = code;
    room.players.push({
      id: socket.id, name: (playerName || 'Giocatore').trim().slice(0, 16),
      isBot: false, fiches: room.startingFiches, folded: false,
      betInRound: 0, actedInBetting: false, hand: new Array(), allCards: new Array()
    });
    addLog(room, `${playerName || 'Giocatore'} è entrato al tavolo.`);
    broadcastRoom(room);
  });

  socket.on('add_bot', () => {
    const room = rooms[socket.roomCode];
    if (!room || room.started || room.players.length >= 4) return;
    const botNames = ['Don Peppino', 'Gullit', 'Rijkaard', 'Van Basten'];
    const name = botNames[room.players.length % botNames.length] + ' (Bot)';
    room.players.push({
      id: `bot_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name, isBot: true, personality: ['cautious', 'balanced', 'aggressive'][room.players.length % 3], fiches: room.startingFiches, folded: false,
      betInRound: 0, actedInBetting: false, hand: new Array(), allCards: new Array()
    });
    addLog(room, `${name} si è seduto al tavolo.`);
    broadcastRoom(room);
  });

  socket.on('start_game', () => {
    const room = rooms[socket.roomCode];
    if (!room || room.players.length < 2) return;
    room.started = true; room.currentGiro = 1; room.phaseIndex = 0;
    room.dealerIndex = 0; room.logs = new Array(); room.phaseLogStart = 0;
    room.players.forEach(p => { p.fiches = room.startingFiches; });
    startPhase(room);
  });

  socket.on('bet_action', ({ action, amount }) => {
    const room = rooms[socket.roomCode];
    if (!room) return;
    handleBetAction(room, socket.id, action, amount);
  });

  socket.on('play_card', ({ cardId }) => {
    const room = rooms[socket.roomCode];
    if (!room) return;
    handlePlayStoppataCard(room, socket.id, cardId);
  });

  socket.on('next_phase', () => {
    const room = rooms[socket.roomCode];
    if (!room) return;
    clearRoomTimer(room);
    if (room.step === 'phase_end') {
      room.phaseIndex++;
      if (room.phaseIndex < PHASES.length) startPhase(room);
      else {
        room.step = room.currentGiro >= room.totalGiri ? 'match_end' : 'giro_end';
        broadcastRoom(room);
      }
    } else if (room.step === 'giro_end') {
      room.currentGiro++; room.phaseIndex = 0;
      room.dealerIndex = (room.dealerIndex + 1) % room.players.length;
      startPhase(room);
    } else if (room.step === 'match_end') {
      room.currentGiro = 1; room.phaseIndex = 0;
      room.dealerIndex = (room.dealerIndex + 1) % room.players.length;
      room.logs = new Array(); room.phaseLogStart = 0;
      room.players.forEach(p => { p.fiches = room.startingFiches; });
      startPhase(room);
    }
  });

  socket.on('change_mode', ({ modeKey }) => {
    const room = rooms[socket.roomCode];
    if (!room) return;
    clearRoomTimer(room);
    const chosenMode = GAME_MODES[modeKey] ? modeKey : room.modeKey;
    const modeCfg = GAME_MODES[chosenMode];
    room.modeKey = chosenMode;
    room.totalGiri = modeCfg.totalGiri;
    room.startingFiches = modeCfg.startingFiches;
    room.maxBet = modeCfg.maxBet;
    room.started = false;
    room.step = 'lobby';
    room.currentGiro = 1;
    room.phaseIndex = 0;
    room.pot = 0;
    room.currentBet = 0;
    room.tableCards = new Array();
    room.showdownWinnerId = null;
    room.lastPotWinnerId = null;
    room.lastPotWonAmount = 0;
    room.stoppaWinnerId = null;
    room.stoppaPayments = new Array();
    room.players.forEach(p => {
      p.fiches = room.startingFiches;
      p.folded = false;
      p.betInRound = 0;
      p.hand = new Array();
      p.allCards = new Array();
    });
    broadcastRoom(room);
  });

  socket.on('chat_message', ({ text }) => {
    const room = rooms[socket.roomCode];
    if (!room) return;
    const sender = room.players.find(p => p.id === socket.id);
    if (!sender) return;
    const clean = String(text || '').trim().slice(0, 160);
    if (!clean) return;
    const time = new Date().toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
    io.to(room.code).emit('chat_message', { sender: sender.name, text: clean, time });
  });

  socket.on('disconnect', () => {
    const room = rooms[socket.roomCode];
    if (!room) return;
    const idx = room.players.findIndex(p => p.id === socket.id);
    if (idx !== -1) {
      const removed = room.players[idx];
      room.players.splice(idx, 1);
      addLog(room, `${removed.name} ha lasciato il tavolo.`);
      if (room.players.filter(p => !p.isBot).length === 0) {
        clearRoomTimer(room);
        delete rooms[room.code];
        return;
      }
      if (room.dealerIndex >= room.players.length) room.dealerIndex = 0;
      if (room.turnIndex >= room.players.length) room.turnIndex = 0;
      broadcastRoom(room);
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server La stoppa avviato su http://localhost:${PORT}`));
