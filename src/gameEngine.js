/**
 * BloomType - Core Game Engine
 * A magical garden typing adventure for kids
 */
import { getLessonByLevel, getFingerHint } from './lessonLevels.js';
import { finalizeLevelSession, gameState, loadProfile, saveProfile } from './state.js';
import { say, getChapter, PET_NAME_DEFAULT } from './story.js';
import { checkAchievements as checkAchievementsNew } from './achievements.js';
import { evaluateQuests, bumpStreakIfToday } from './quests.js';
import { playAmbient, playSound, stopAmbient, initAudio } from './audio.js';
import { getWeakKeys } from './drills.js';
import { recordKeyPractice } from './spacedRep.js';
import { formatNumber, localizeAvatarName, localizeFingerLabel, t } from './i18n.js';
import { localizeAchievement, localizeChapter, localizeLesson, localizeQuest } from './contentTranslations.js';
import { highlightTargetKey, showKeyFeedback, announce } from './gamePresentation.js';
import { GameWord } from './gameWord.js';
import { getLevelScoreBonus, resetGameSession } from './gameSession.js';
import { createGameInputController, trapDialogFocus } from './gameInput.js';
import { createCanvasEffects } from './gameCanvas.js';
import { createMeadow } from './v2/meadow.js';
import { discoverForLevel } from './fieldGuide.js';
import { recordPractice } from './practiceLog.js';
import { isRelaxed } from './accessibility.js';
import { foxVoiceAllowed, isFoxNudge, isFoxStreak } from './foxMoments.js';

// ===== CONSTANTS =====
const COLORS = {
  primary: '#8B5CF6',
  primaryLight: '#A78BFA',
  accent: '#EC4899',
  success: '#34D399',
  danger: '#EF4444',
  warning: '#FBBF24',
};

const reducedMotionQuery = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-reduced-motion: reduce)')
  : null;

function prefersReducedMotion() {
  return reducedMotionQuery?.matches === true;
}

// ===== TOUCH DETECTION =====
function isTouchDevice() {
  return (
    ('ontouchstart' in window) ||
    (navigator.maxTouchPoints > 0) ||
    (navigator.msMaxTouchPoints > 0)
  );
}

// ===== LESSON RESOLVER =====
function currentLesson() {
  if (gameState.drillLesson) return gameState.drillLesson;
  return localizeLesson(getLessonByLevel(gameState.level));
}

// ===== GAME STATE =====
const canvas = document.getElementById('game-canvas');
const ctx = canvas.getContext('2d');
const {
  drawGarden,
  drawPet,
  drawQuietGradient,
  drawTexturedParticles,
  drawWords,
  loadSceneImages,
  reloadPet,
  setPetFrame,
  spawnConfetti,
  spawnParticles,
  updateParticles,
} = createCanvasEffects({
  context: ctx,
  state: gameState,
  prefersReducedMotion,
  getPetImage,
});

const meadow = createMeadow({
  context: ctx,
  state: gameState,
  prefersReducedMotion,
  getKeyboardTop: () => {
    const keyboard = document.getElementById('virtual-keyboard-game');
    const top = keyboard?.getBoundingClientRect().top;
    return top > 0 ? top : gameState.canvasH * 0.83;
  },
});

// How far through the current level or session the learner is (0–1).
function levelProgress() {
  const target = gameState.dailyMoment?.active
    ? (gameState.dailyMoment.wordsTarget || 12)
    : (currentLesson()?.wordsPerLevel || 10);
  return Math.min(1, (gameState.wordsCompleted || 0) / target);
}

// After a finished word the next one arrives quickly, so fast typists
// never sit waiting with nothing to type.
const NEXT_WORD_DELAY_MS = 450;

let animationId = null;
let lastFrameTime = 0;

// The fox's pre-recorded encouragement (src/foxVoice.js). The module and its
// clips load only when the fox has something to say, never when muted.
let fox = null;
let foxStartPending = false;
let missesThisWord = 0;
// Bumped whenever the fox must go quiet (quit, new level, leaving play), so
// a line still loading from a slow network is dropped instead of playing later.
let foxSession = 0;
// iOS plays sound only if a tap started it. The tap that starts a level primes
// this one element, and every fox line reuses it.
const SILENT_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
let foxAudio = null;
function primeFoxAudio() {
  if (!foxVoiceAllowed(gameState.profile) || typeof Audio === 'undefined') return;
  foxAudio ??= new Audio();
  foxAudio.src = SILENT_WAV;
  foxAudio.play()?.catch?.(() => {});
}
function foxSay(moment) {
  if (!foxVoiceAllowed(gameState.profile)) return;
  const session = foxSession;
  import('./foxVoice.js').then((m) => {
    if (session !== foxSession) return;
    fox = m.foxVoice({ createAudio: (src) => {
      const audio = foxAudio ?? new Audio();
      audio.src = src;
      return audio;
    } });
    fox.say(moment, { onLine: (text) => {
      showPetBubble(`🦊 ${text}`, 2600);
      m.announceFoxLine(text);
      if (!prefersReducedMotion()) meadow.cheer();
    } });
  }).catch(() => {});
}
export function stopFoxVoice() { foxSession++; fox?.stop(); }

// Run exactly one animation loop. Starting a new game cancels any loop that
// is still scheduled, so loops never pile up across games.
function startLoop() {
  if (animationId !== null) cancelAnimationFrame(animationId);
  // Every game start begins with a fresh, damaged meadow.
  meadow.load();
  meadow.reset();
  lastFrameTime = 0;
  animationId = requestAnimationFrame(gameLoop);
}

function stopLoop() {
  if (animationId !== null) cancelAnimationFrame(animationId);
  animationId = null;
}

// Keep at most this many flowers in the saved garden so the profile stays
// well under the localStorage quota. `gardenTotal` keeps the full count.
const MAX_SAVED_GARDEN = 500;

function resizeCanvas() {
  if (!canvas.parentElement) return;
  const rect = canvas.parentElement.getBoundingClientRect();
  // Use visual viewport height on mobile (accounts for virtual keyboard)
  const vh = window.visualViewport ? window.visualViewport.height : rect.height;
  const vw = window.visualViewport ? window.visualViewport.width : rect.width;
  
  canvas.width = vw * window.devicePixelRatio;
  canvas.height = vh * window.devicePixelRatio;
  canvas.style.width = vw + 'px';
  canvas.style.height = vh + 'px';
  ctx.setTransform(window.devicePixelRatio, 0, 0, window.devicePixelRatio, 0, 0);
  gameState.canvasW = vw;
  gameState.canvasH = vh;
}

// ===== GAME LOOP =====
function gameLoop(timestamp) {
  if (gameState.screen === 'game' && gameState.levelComplete && meadow.isCelebrating()) {
    // Keep the restored meadow alive behind the level-complete card.
    meadow.draw(1, gameState.wordsCompleted || 0);
    // With reduced motion the scene is still, so one frame is enough.
    animationId = prefersReducedMotion() ? null : requestAnimationFrame(gameLoop);
    return;
  }
  if (gameState.screen !== 'game' || gameState.gameOver) {
    animationId = null;
    return;
  }

  if (gameState.paused) {
    animationId = requestAnimationFrame(gameLoop);
    return;
  }
  if (foxStartPending) {
    foxStartPending = false;
    foxSay('start');
  }

  const deltaTime = lastFrameTime ? Math.min((timestamp - lastFrameTime) / 1000, 0.05) : 0.016;
  lastFrameTime = timestamp;
  gameState.currentTime = timestamp;

  // Clear canvas
  ctx.clearRect(0, 0, gameState.canvasW, gameState.canvasH);

  // T22: detect "target idle" — kid has an active target word but hasn't
  // pressed a key in 3.5s. Their combo is about to break and they're
  // disengaged. Switch the pet to the 'hurt' state (wilted/sad) with a
  // "Don't forget me!" bubble to nudge them back. The state reverts to
  // idle on next correct keystroke (handled in onCorrectKeystroke via
  // clearPetWorried).
  checkPetIdleWarning();

  // T19: in T15 overlay mode, the canvas is a quiet gradient backdrop.
  // No mushrooms, no forest, no vines, no falling particles. The word
  // (HTML overlay) and the pet (HTML overlay) are the only focal points.
  // The canvas still exists for animation continuity but draws nothing
  // that competes with them.
  if (typeof window !== 'undefined' && window.__bloomtypeT15Overlay) {
    if (meadow.isReady()) meadow.draw(levelProgress(), gameState.wordsCompleted || 0);
    else drawQuietGradient();
    updateWords(deltaTime);
    // No drawWords (overlay), no drawPet (HTML pet), no particles.
    checkLevelComplete();
    animationId = requestAnimationFrame(gameLoop);
    return;
  }

  // Draw garden (parallax background + flowers)
  drawGarden();

  // Draw animated pet
  drawPet();

  // Update & draw words
  updateWords(deltaTime);
  drawWords();

  // Update & draw textured particles
  updateParticles(deltaTime);
  drawTexturedParticles();

  // Check level completion
  checkLevelComplete();

  animationId = requestAnimationFrame(gameLoop);
}

function updateWords(deltaTime) {
  // Spawn new words — T15: cap at 1 active word for the "one word at a time" pedagogy.
  const lesson = currentLesson();
  const now = gameState.currentTime;
  const adaptiveSpawnRate = lesson.spawnRate / gameState.adaptiveSpeed;

  const hasWordsLeft = gameState.dailyMoment?.active ||
    gameState.wordsSpawned < lesson.wordsPerLevel;
  const nextWordDue = now - gameState.lastSpawn > adaptiveSpawnRate ||
    (gameState.nextSpawnAt > 0 && now >= gameState.nextSpawnAt);
  if (gameState.activeWords.length < 1 && hasWordsLeft && nextWordDue) {
    spawnWord();
    gameState.lastSpawn = now;
    gameState.nextSpawnAt = 0;
  }

  // Adaptive difficulty check every 5 seconds
  if (now - gameState.lastAdaptiveCheck > 5000) {
    gameState.lastAdaptiveCheck = now;
    const total = gameState.totalKeystrokes;
    const accuracy = total > 0 ? (gameState.correctKeystrokes / total) * 100 : 100;
    const wpm = gameState.levelWPM;
    
    if (accuracy < 70 && wpm < 10) {
      gameState.adaptiveSpeed = Math.max(0.5, gameState.adaptiveSpeed - 0.15);
    } else if (accuracy > 85 && wpm > 20) {
      gameState.adaptiveSpeed = Math.min(1.5, gameState.adaptiveSpeed + 0.1);
    }
  }

  // Update existing words
  for (let i = gameState.activeWords.length - 1; i >= 0; i--) {
    const word = gameState.activeWords[i];
    word.update(deltaTime);

    // Check if word hit bottom
    if (word.isAtBottom()) {
      if (word.isTarget) {
        loseHealth();
        gameState.targetWord = null;
        gameState.targetIndex = 0;
        updateTargetDisplay();
      }
      gameState.activeWords.splice(i, 1);
    }
  }

  // Set next word as target if no active target
  if (!gameState.targetWord && gameState.activeWords.length > 0) {
    const nextWord = gameState.activeWords.find(w => !w.isTarget) || gameState.activeWords[0];
    if (nextWord && !nextWord.isTarget) {
      nextWord.isTarget = true;
      gameState.targetWord = nextWord;
      gameState.targetIndex = 0;
      missesThisWord = 0;
      updateTargetDisplay();
      updateKeyboardHighlight();
      speakWord(nextWord.text);
      // One message: the word just finished (if any), then the new word.
      announce(`${wordDoneMessage} ${t('practice.type', { word: nextWord.text })}`.trim());
      wordDoneMessage = '';
    }
  }
}

function spawnWord() {
  const lesson = currentLesson();
  const words = lesson.words;
  const text = words[Math.floor(Math.random() * words.length)];
  
  // Relaxed mode: the word waits for the child instead of falling.
  const speed = isRelaxed(gameState.profile) ? 0 : lesson.speed * gameState.adaptiveSpeed;
  const word = new GameWord(text, speed);
  // Set font BEFORE measuring so pills fit words
  ctx.font = '700 26px Nunito, sans-serif';
  word.width = ctx.measureText(text).width + 40;
  
  // Find non-overlapping x position (try up to 20 times)
  const minGap = word.width + 30;
  let bestX = 80 + Math.random() * (gameState.canvasW - 200);
  for (let attempt = 0; attempt < 20; attempt++) {
    let ok = true;
    for (const w of gameState.activeWords) {
      if (Math.abs(bestX - w.x) < minGap) { ok = false; break; }
    }
    if (ok) break;
    bestX = 80 + Math.random() * (gameState.canvasW - 200);
  }
  word.x = bestX;
  
  // Varied y position so words don't stack vertically
  word.y = 100 + Math.random() * 100;
  
  gameState.activeWords.push(word);
  gameState.wordsSpawned++;
}

function showShiftHint() {
  const hint = document.getElementById('shift-hint');
  if (hint) {
    hint.classList.remove('hidden');
    hint.textContent = t('game.shift');
    setTimeout(() => hint.classList.add('hidden'), 1500);
  }
}

const { handleKey, handleMobileInput } = createGameInputController({
  state: gameState,
  getLesson: currentLesson,
  measureTypedWidth(text) {
    ctx.font = '700 26px Nunito, sans-serif';
    return ctx.measureText(text).width;
  },
  onCorrectKeystroke,
  onWrongKeystroke,
  completeWord,
  skipWord,
  togglePause,
  showShiftHint,
  updateTargetDisplay,
  updateKeyboardHighlight,
});

function onCorrectKeystroke(key) {
  // Track per-key accuracy
  const k = key.toLowerCase();
  if (!gameState.keyAccuracy[k]) gameState.keyAccuracy[k] = { correct: 0, wrong: 0 };
  gameState.keyAccuracy[k].correct++;

  // Spaced repetition tracking
  recordKeyPractice(gameState.profile, k, true);

  playSound('correct');
  showKeyFeedback(key, true);
  // T26: tactile feedback on every keystroke — pressed key glows + scales
  // for 200ms (covers ALL keys, not just the target), target word pulses
  // green, +1 floater rises above the score.
  pulsePressedKey(key);
  pulseTargetWord();
  showPlusOneFloater();
  highlightTargetKey(gameState.targetWord?.text?.[gameState.targetIndex]);
  updateWPM();

  // T22: per-keystroke pet pulse. The .correct class triggers a 350ms
  // brightness+scale flash on the pet face. We don't swap pet state on
  // every keystroke (would be too chaotic) — the state swaps still happen
  // on word_complete / loseHealth via showPetReaction. The pulse is
  // removed/restarted by toggling the class off then on.
  pulsePetFace('correct');
  // T22: cancel any active "worried" reaction and reset the idle timer —
  // the kid is back on track.
  lastCorrectKeystrokeAt = performance.now();
  clearPetWorried();
}

function onWrongKeystroke(key) {
  // Track per-key accuracy
  const k = key.toLowerCase();
  if (!gameState.keyAccuracy[k]) gameState.keyAccuracy[k] = { correct: 0, wrong: 0 };
  gameState.keyAccuracy[k].wrong++;

  // Spaced repetition tracking
  recordKeyPractice(gameState.profile, k, false);

  playSound('wrong');
  showKeyFeedback(key, false);
  // T26: pressed-pulse on the wrong key + a sharper 200ms red flash so the
  // kid feels a "nope" without it reading as punishment.
  pulsePressedKey(key);
  flashWrongKey(key);
  gameState.combo = 0;
  updateCombo();
  meadow.notice();
  if (isFoxNudge(++missesThisWord)) foxSay('miss');
  if (gameState.targetWord) {
    gameState.targetWord.shake = 1;
  }
  updateHearts();
  updateWPM();

  // Screen shake on wrong answer
  if (!prefersReducedMotion()) {
    document.body.classList.add('screen-shake');
    setTimeout(() => document.body.classList.remove('screen-shake'), 400);
  }

  // T22: pet shake + short "Try again!" bubble. Held briefly so the kid
  // sees the pet react, then the bubble clears itself after 900ms (shorter
  // than showPetReaction's 2200ms default — wrong-key feedback should be
  // quick so it doesn't pile up if the kid is mistyping).
  pulsePetFace('wrong');
  showPetBubble(t('pet.tryAgain'), 900);
  announce(`${t('pet.tryAgain')} ${gameState.targetWord?.text?.[gameState.targetIndex] || ''}`);
  // T22: a wrong key still proves the kid is present. Reset the idle
  // timer so the "Don't forget me!" bubble doesn't fire immediately after.
  lastCorrectKeystrokeAt = performance.now();
  clearPetWorried();
}

/** T22: toggle a one-shot animation class on the gameplay pet face.
 *  We re-trigger the animation by removing the class, forcing a reflow,
 *  and re-adding it — the standard CSS animation-restart pattern. */
function pulsePetFace(cls) {
  const petFace = document.getElementById('pet-img');
  if (!petFace) return;
  petFace.classList.remove('correct', 'wrong', 'celebrate');
  // Force reflow so the next add re-fires the animation
  void petFace.offsetWidth;
  petFace.classList.add(cls);
  setTimeout(() => petFace.classList.remove(cls), 500);
}

/** T22: show a short speech bubble above the pet without swapping the
 *  pet state. Used for per-keystroke feedback (Try again!, Great!) where
 *  the bubble text changes faster than the 2200ms timer in showPetReaction. */
function showPetBubble(text, duration = 2200) {
  const bubbleEl = document.getElementById('pet-bubble');
  if (!bubbleEl) return;
  bubbleEl.textContent = text;
  bubbleEl.classList.add('visible');
  // Reuse the same fade timer shape as showPetReaction so the bubble
  // doesn't stack if multiple pulses fire close together.
  if (bubbleEl._hideTimer) clearTimeout(bubbleEl._hideTimer);
  bubbleEl._hideTimer = setTimeout(() => bubbleEl.classList.remove('visible'), duration);
}

function updateWPM() {
  if (!gameState.levelStartTime) return;
  const elapsedMin = (gameState.currentTime - gameState.levelStartTime) / 60000;
  if (elapsedMin < 0.01) return;
  
  // WPM = (characters / 5) / minutes
  const chars = gameState.correctKeystrokes;
  gameState.levelWPM = Math.round((chars / 5) / elapsedMin);
  
  // Accuracy
  const total = gameState.totalKeystrokes;
  gameState.levelAccuracy = total > 0 ? Math.round((gameState.correctKeystrokes / total) * 100) : 100;
  
  const wpmEl = document.getElementById('wpm');
  if (wpmEl) wpmEl.textContent = gameState.levelWPM;
}

let wordDoneMessage = '';

function completeWord() {
  const word = gameState.targetWord;
  if (!word) return;
  
  // Effects
  playSound('word');
  spawnParticles(word.x + word.width/2, word.y, 15);
  
  // Score — base × focus multiplier (0.5x to 1.0x) × (1 + combo/10)
  const focusMultiplier = word.getScoreMultiplier();
  const baseScore = word.text.length * 10;
  const focusBonus = Math.round(baseScore * (focusMultiplier - 0.5));
  const comboBonus = gameState.combo * 5;
  const levelBonus = getLevelScoreBonus(gameState.level);
  const totalPoints = baseScore + focusBonus + comboBonus + levelBonus;
  gameState.score += totalPoints;
  gameState.totalFocusBonus = (gameState.totalFocusBonus || 0) + focusBonus;
  gameState.lastFocus = Math.round(word.focus);
  
  // Show score popup (with focus indicator if bonus was earned)
  showScorePopup(totalPoints, word.x + word.width/2, word.y);
  if (focusBonus > 0) {
    setTimeout(() => showScorePopup(
      `+${focusBonus} focus`,
      word.x + word.width/2, word.y - 40
    ), 200);
  }
  
  // Show word popup
  showWordPopup(word.text);
  
  // Combo
  gameState.combo++;
  gameState.maxCombo = Math.max(gameState.maxCombo, gameState.combo);
  if (gameState.combo >= 2) playSound('combo');
  // T26: COMBO x5 / x10 / x15 milestone callout floats up for 800ms.
  showComboFloater(gameState.combo);
  if (isFoxStreak(gameState.combo)) foxSay('streak');
  
  // Stats
  gameState.wordsTyped++;
  gameState.wordsCompleted++;
  // Said together with the next word (or replaced by the level-complete news).
  wordDoneMessage = t('a11y.wordDone', { word: word.text, count: gameState.wordsCompleted, total: wordsTarget() });
  gameState.nextSpawnAt = gameState.currentTime + NEXT_WORD_DELAY_MS;
  meadow.cheer();
  
  // Check achievements
  checkAchievements();
  
  // Pet reaction — T22 acceptance: each state must be visually distinct.
  // T22 fix: the 'fire' PNG reads as defeated/faded, not celebratory, so
  // combo-5 now uses the 'celebrate' state (sparkles, open mouth, raised
  // arms). Word completion under combo-5 still bumps the bubble text so
  // the kid still gets the milestone callout.
  if (gameState.combo >= 5) {
    showPetReaction('celebrate', t('game.combo', { count: gameState.combo }));
  } else {
    showPetReaction('happy');
  }

  // F1 Daily Moment: end the session if wordsTarget is hit
  if (gameState.dailyMoment?.active &&
      gameState.wordsCompleted >= (gameState.dailyMoment.wordsTarget || 12)) {
    // defer to the next tick so this completeWord() finishes cleanly
    setTimeout(() => endDailyMoment({ reason: 'wordsTarget' }), 0);
  }
  
  // Plant flower in garden (session + persistent)
  const types = ['flower', 'sunflower', 'daisy', 'tulip', 'rose'];
  const flowerType = types[Math.floor(Math.random() * types.length)];
  const groundY = gameState.canvasH - 175;
  const flowerX = Math.max(60, Math.min(gameState.canvasW - 60, word.x));
  const flowerData = {
    type: flowerType,
    x: flowerX,
    y: groundY,
    scale: 0.5 + Math.random() * 0.5,
    bloomProgress: 1,
    plantedAt: new Date().toISOString(),
    level: gameState.level,
    word: word.text,
  };
  gameState.garden.push(flowerData);
  if (!gameState.profile.garden) gameState.profile.garden = [];
  gameState.profile.gardenTotal = (gameState.profile.gardenTotal ?? gameState.profile.garden.length) + 1;
  gameState.profile.garden.push(flowerData);
  if (gameState.profile.garden.length > MAX_SAVED_GARDEN) {
    gameState.profile.garden.splice(0, gameState.profile.garden.length - MAX_SAVED_GARDEN);
  }
  saveProfile();
  
  // Remove word
  const idx = gameState.activeWords.indexOf(word);
  if (idx >= 0) gameState.activeWords.splice(idx, 1);
  
  // Reset target
  gameState.targetWord = null;
  gameState.targetIndex = 0;
  updateTargetDisplay();
  updateKeyboardHighlight();
  
  // Update UI
  updateHUD();
}

function skipWord() {
  if (!gameState.targetWord) return;
  
  gameState.skipsUsed = (gameState.skipsUsed || 0) + 1;
  
  const idx = gameState.activeWords.indexOf(gameState.targetWord);
  if (idx >= 0) gameState.activeWords.splice(idx, 1);
  
  gameState.targetWord.isTarget = false;
  gameState.targetWord = null;
  gameState.targetIndex = 0;
  gameState.combo = 0;
  // A skipped word is replaced, not counted: levels finish only by typing.
  gameState.wordsSpawned = Math.max(0, gameState.wordsSpawned - 1);
  
  updateTargetDisplay();
  updateKeyboardHighlight();
  updateCombo();
}

function loseHealth() {
  // F1 Daily Moment: no game-over, no health loss. Words just disappear.
  if (gameState.dailyMoment?.active) {
    if (gameState.targetWord) {
      const idx = gameState.activeWords.indexOf(gameState.targetWord);
      if (idx >= 0) gameState.activeWords.splice(idx, 1);
      gameState.targetWord = null;
      gameState.targetIndex = 0;
      updateTargetDisplay();
      updateKeyboardHighlight();
    }
    return;
  }

  gameState.health--;
  gameState.combo = 0;
  playSound('heart');
  spawnParticles(gameState.canvasW/2, gameState.canvasH - 100, 15, COLORS.danger);
  showPetReaction('hurt');
  updateHearts();
  updateCombo();

  if (gameState.health <= 0) {
    gameOver();
  }
}

function gameOver() {
  gameState.gameOver = true;
  stopLoop();
  stopAmbient();
  finalizeLevelSession({ completed: false });
  showGameOver();
}

// ===== UI UPDATES =====
// Words to finish: Daily Moment 12, lessons wordsPerLevel, else 5.
function wordsTarget() {
  if (gameState.mode === 'dailyMoment' || gameState.dailyMoment?.active) return gameState.dailyMoment?.wordsTarget || 12;
  return currentLesson()?.wordsPerLevel || 5;
}

function updateHUD() {
  const scoreEl = document.getElementById('score');
  const levelEl = document.getElementById('level');
  const accuracyEl = document.getElementById('accuracy');

  if (scoreEl) scoreEl.textContent = formatNumber(gameState.score);
  // Weak-key drills use the level 'drill', which isn't a number.
  if (levelEl) levelEl.textContent = typeof gameState.level === 'number' ? formatNumber(gameState.level) : '🎯';

  if (accuracyEl) {
    const accuracy = gameState.totalKeystrokes > 0
      ? Math.round((gameState.correctKeystrokes / gameState.totalKeystrokes) * 100)
      : 100;
    accuracyEl.textContent = accuracy + '%';
  }

  // Focus mechanic: show the last focus score (the multiplier indicator)
  const focusScoreEl = document.getElementById('focus-score');
  if (focusScoreEl) {
    const lastFocus = gameState.lastFocus;
    focusScoreEl.textContent = (typeof lastFocus === 'number') ? lastFocus : 100;
    // Color the focus score green for high, red for low
    const focusDisplay = document.getElementById('focus-display');
    if (focusDisplay && typeof lastFocus === 'number') {
      const hue = Math.round((lastFocus / 100) * 120);
      focusDisplay.style.color = `hsl(${hue}, 80%, 45%)`;
    }
  }

  // T30: live gameplay HUD pill — WPM, accuracy, words-done.
  // The pill is the only new on-screen element; the existing
  // score/level/wpm/focus nodes stay display:none (T19 decision).
  const liveWpmEl = document.getElementById('live-wpm');
  const liveAccEl = document.getElementById('live-accuracy');
  const liveWordsEl = document.getElementById('live-words');
  const liveWordsTargetEl = document.getElementById('live-words-target');
  if (liveWpmEl) liveWpmEl.textContent = gameState.levelWPM || 0;
  if (liveAccEl) {
    const acc = gameState.totalKeystrokes > 0
      ? Math.round((gameState.correctKeystrokes / gameState.totalKeystrokes) * 100)
      : 100;
    liveAccEl.textContent = acc;
  }
  if (liveWordsEl) liveWordsEl.textContent = gameState.wordsCompleted || 0;
  if (liveWordsTargetEl) {
    const target = wordsTarget();
    liveWordsTargetEl.textContent = target;
    // T30: also update the inline progress bar
    const fillEl = document.getElementById('live-progress-fill');
    if (fillEl) {
      const pct = target > 0 ? Math.min(100, ((gameState.wordsCompleted || 0) / target) * 100) : 0;
      fillEl.style.width = pct + '%';
    }
  }

  updateCombo();
  updateProgressBar();
}

function updateCombo() {
  const comboEl = document.getElementById('combo-count');
  const comboDisplay = document.getElementById('combo-display');
  if (!comboEl || !comboDisplay) return;
  
  comboEl.textContent = gameState.combo;
  
  const hasCombo = gameState.combo >= 2;
  comboDisplay.classList.toggle('active', hasCombo);
  
  if (hasCombo) {
    const color = gameState.combo >= 5 ? COLORS.accent : COLORS.warning;
    comboDisplay.style.color = color;
  }
}

function updateHearts() {
  const lesson = currentLesson();
  const maxHearts = lesson.health || 5;
  for (let i = 1; i <= 5; i++) {
    const heart = document.getElementById(`heart-${i}`);
    if (!heart) continue;
    const show = i <= maxHearts;
    heart.style.display = show ? '' : 'none';
    if (show) {
      heart.textContent = i <= gameState.health ? '❤' : '♡';
      heart.classList.toggle('lost', i > gameState.health);
    }
  }
}

function updateProgressBar() {
  const fillEl = document.getElementById('level-progress-fill');
  if (!fillEl) return;
  const lesson = currentLesson();
  const pct = lesson.wordsPerLevel > 0 
    ? (gameState.wordsCompleted / lesson.wordsPerLevel) * 100 
    : 0;
  fillEl.style.width = Math.min(pct, 100) + '%';

  const barEl = document.getElementById('level-progress-bar');
  if (barEl) {
    barEl.setAttribute('aria-valuenow', Math.round(Math.min(pct, 100)));
  }
}

function updateTargetDisplay() {
  const targetWord = document.getElementById('target-word');
  const targetTyped = document.getElementById('target-typed');
  const fingerHint = document.getElementById('finger-hint');
  const fingerHintText = document.getElementById('finger-hint-text');
  const fingerHintArrow = document.getElementById('finger-hint-arrow');

  if (!targetWord) return;

  if (gameState.targetWord) {
    // T15: render the word as spans with per-character state (typed/next/finger-zone)
    const word = gameState.targetWord.text || '';
    const typed = gameState.targetIndex || 0;
    const lower = word.toLowerCase();
    let html = '';
    for (let i = 0; i < word.length; i++) {
      const ch = word[i];
      const lowerCh = lower[i];
      const isTyped = i < typed;
      const isNext = i === typed;
      // Finger zone: left if a/s/d/f/g/q/w/e/r/t/z/x/c/v/b, right otherwise
      const isLeft = 'asdfgqwertzxcvb'.includes(lowerCh);
      const zoneClass = isNext ? (isLeft ? 'finger-left' : 'finger-right') : '';
      const stateClass = isTyped ? 'typed' : (isNext ? 'next' : '');
      html += `<span class="tw-char ${stateClass} ${zoneClass}" aria-hidden="true">${ch}</span>`;
    }
    // Screen readers get the whole word, not one letter at a time.
    targetWord.innerHTML = `<span class="sr-only">${word}</span>${html}`;

    if (targetTyped) targetTyped.textContent = word.slice(0, typed);

    // Finger hint under the word
    if (fingerHint && fingerHintText) {
      const nextCh = lower[typed];
      const isLeft = 'asdfgqwertzxcvb'.includes(nextCh);
      if (nextCh) {
        const hint = getFingerHint(nextCh);
        const label = hint ? localizeFingerLabel(hint.label) : t(isLeft ? 'finger.leftHand' : 'finger.rightHand');
        fingerHintText.textContent = t('game.useFinger', { finger: label });
        if (fingerHintArrow) fingerHintArrow.textContent = isLeft ? '👈' : '👉';
        fingerHint.classList.remove('hidden');
      } else {
        fingerHint.classList.add('hidden');
      }
    }
  } else {
    targetWord.innerHTML = '';
    if (targetTyped) targetTyped.textContent = '';
    if (fingerHint) fingerHint.classList.add('hidden');
  }
}

function updateKeyboardHighlight() {
  const nextChar = gameState.targetWord?.text?.[gameState.targetIndex];
  highlightTargetKey(nextChar);
}

// ===== T26: PER-KEYPRESS FEEDBACK =====
// On every keystroke (correct or wrong) the pressed key gets a 200ms
// glow + 1.1x scale, on top of the existing color tint from .key.correct /
// .key.wrong. The .pressed class triggers the CSS animation; we remove it
// after 200ms so the key returns to its resting state. Both the practice
// keyboard and the game keyboard light up because we querySelectorAll.
function pulsePressedKey(key) {
  if (!key) return;
  const els = document.querySelectorAll(`.key[data-key="${key.toLowerCase()}"]`);
  els.forEach(el => {
    el.classList.remove('pressed');
    // Force reflow so re-adding the class re-fires the animation.
    void el.offsetWidth;
    el.classList.add('pressed');
    setTimeout(() => el.classList.remove('pressed'), 200);
  });
}

// Brief pulse on the target word card (canvas word's `glow` is already
// driven by Word.update). We just bump it for 100ms so the word brightens
// and the green glow blob behind it pulses.
function pulseTargetWord() {
  if (gameState.targetWord) {
    gameState.targetWord.glow = Math.max(gameState.targetWord.glow, 1.0);
  }
}

// Brief red flash on the wrong key (200ms) — different from .wrong which
// is a 300ms color tint. The flash is a stronger "nope" cue.
function flashWrongKey(key) {
  if (!key) return;
  const els = document.querySelectorAll(`.key[data-key="${key.toLowerCase()}"]`);
  els.forEach(el => {
    el.classList.remove('flash-wrong');
    void el.offsetWidth;
    el.classList.add('flash-wrong');
    setTimeout(() => el.classList.remove('flash-wrong'), 200);
  });
}

// "+1" floater above the target word card. T19 stripped the score HUD
// (`.hud-score { display: none }`) for the one-word pedagogy, so we can't
// anchor to #score — instead we anchor to .target-word, which is the single
// thing the kid is looking at. Floats up 32px and fades out in 800ms.
function showPlusOneFloater() {
  if (prefersReducedMotion()) return;
  const el = document.createElement('div');
  el.className = 'plus-one-floater';
  el.textContent = '+1';
  const target = document.querySelector('.target-word') || document.getElementById('score');
  if (target) {
    const rect = target.getBoundingClientRect();
    el.style.left = (rect.left + rect.width / 2) + 'px';
    el.style.top  = (rect.top - 4) + 'px';
  } else {
    el.style.left = '50%';
    el.style.top  = '30%';
  }
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 800);
}

// Combo milestone callout. Fires at combos 5, 10, 15 — matches the brief.
const COMBO_MILESTONES = new Set([5, 10, 15]);
function showComboFloater(combo) {
  if (prefersReducedMotion()) return;
  if (!COMBO_MILESTONES.has(combo)) return;
  const el = document.createElement('div');
  el.className = 'combo-floater';
  el.textContent = t('game.combo', { count: combo });
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 800);
}

// Soft pink 300ms screen flash on level complete — replaces the existing
// white 0.8s flash. Pink (var(--accent)) reads as celebratory, not jarring.
function showLevelFlash() {
  if (prefersReducedMotion()) return;
  const flash = document.createElement('div');
  flash.className = 'level-flash';
  document.body.appendChild(flash);
  setTimeout(() => flash.remove(), 320);
}

// ===== WORD POPUP =====
function showWordPopup(word) {
  const popup = document.getElementById('word-popup');
  const emojiEl = document.getElementById('word-popup-emoji');
  const textEl = document.getElementById('word-popup-text');
  if (!popup || !emojiEl || !textEl) return;
  
  const emojis = {
    flower: '🌸', sunflower: '🌻', cat: '🐱', dog: '🐶', sun: '☀️',
    star: '⭐', moon: '🌙', tree: '🌳', bird: '🐦', rose: '🌹',
    heart: '❤️', fish: '🐟', ball: '⚽', car: '🚗', book: '📚'
  };
  emojiEl.textContent = emojis[word.toLowerCase()] || '✨';
  textEl.textContent = word;
  popup.classList.remove('hidden');
  
  setTimeout(() => popup.classList.add('hidden'), 1200);
}

// ===== SCORE POPUP =====
function showScorePopup(points, x, y) {
  if (prefersReducedMotion()) return;
  const popup = document.createElement('div');
  popup.textContent = `+${points}`;
  popup.style.cssText = `
    position: fixed;
    left: ${x}px;
    top: ${y}px;
    color: #FFD700;
    font-family: 'Fredoka One', cursive;
    font-size: 1.8rem;
    font-weight: 800;
    text-shadow: 0 0 20px rgba(255,215,0,0.6);
    z-index: 25;
    pointer-events: none;
    animation: scoreFloat 1s ease-out forwards;
  `;
  document.body.appendChild(popup);
  
  setTimeout(() => popup.remove(), 1000);
}

// ===== PET REACTIONS =====
import { getPetPath } from './assets.js';

let petCurrentState = 'idle';
// T22: timestamp of the last correct keystroke, used by the idle warning
// detector. Initialized when the level starts so a kid who joins late
// doesn't immediately see the "Don't forget me!" bubble.
let lastCorrectKeystrokeAt = 0;
let petIdleWarningActive = false;
const PET_IDLE_WARN_MS = 3500;

function getPetImage(state = petCurrentState) {
  const avatar = gameState.profile?.avatar || '🌸';
  return getPetPath(avatar, state);
}

function setPetImage() {
  const petImg = document.getElementById('pet-img');
  if (petImg) {
    petImg.src = getPetImage();
    const avatar = gameState.profile?.avatar || '🌸';
    petImg.alt = t('a11y.petAlt', { name: localizeAvatarName(avatar) });
  }
}

function showPetReaction(type, text = '') {
  const bubbleEl = document.getElementById('pet-bubble');
  // Map reaction type -> pet state
  let newState;
  switch(type) {
    case 'happy':
    case 'correct':
      newState = 'happy';
      break;
    case 'fire':
      newState = 'fire';
      break;
    case 'hurt':
    case 'wrong':
      newState = 'hurt';
      break;
    case 'celebrate':
    case 'levelComplete':
      newState = 'celebrate';
      break;
    case 'idle':
    default:
      newState = 'idle';
  }

  // Update state and refresh DOM image (menu avatar)
  petCurrentState = newState;
  setPetImage();

  // Set pet animation frame (in-canvas pet)
  setPetFrame(newState);
  
  if (!bubbleEl) return;
  
  // Use story personality lines if no custom text provided
  if (!text) {
    switch(type) {
      case 'happy':
      case 'correct':
        text = say('correct');
        break;
      case 'fire':
        text = say('combo5');
        break;
      case 'hurt':
      case 'wrong':
        text = say('wrong');
        break;
      case 'celebrate':
      case 'levelComplete':
        text = say('levelComplete');
        break;
      case 'encouragement':
        text = say('encouragement');
        break;
      case 'idle':
      default:
        text = say('idle');
    }
  }
  
  bubbleEl.textContent = text || t('pet.saysType');
  
  if (bubbleEl.textContent) {
    bubbleEl.classList.add('visible');
    setTimeout(() => bubbleEl.classList.remove('visible'), 2200);
  }

  setTimeout(() => {
    setPetFrame('idle');
  }, 2200);
}

/** T22: detect when the kid is idle with a target word on screen. Their
 *  combo is about to break and they may have lost focus. Switch the pet
 *  to the 'hurt' state (wilted/sad) with a "Don't forget me!" bubble
 *  until the next correct keystroke clears it. Runs every frame from
 *  the game loop. */
function checkPetIdleWarning() {
  // Skip if the game is paused/over or the level is complete — the pet
  // shouldn't nag during the celebration overlay.
  if (gameState.paused || gameState.gameOver || gameState.levelComplete) {
    return;
  }
  // Lazy init: on the first frame after a level start, lastCorrectKeystrokeAt
  // is still 0 from the previous level (or first boot). Set it to "now" so
  // the kid gets the full PET_IDLE_WARN_MS window before the bubble fires.
  if (lastCorrectKeystrokeAt === 0) {
    lastCorrectKeystrokeAt = performance.now();
    return;
  }
  // Need an active target word — if there isn't one, the kid isn't being
  // asked to type anything, so no nag.
  if (!gameState.targetWord) {
    if (petIdleWarningActive) clearPetWorried();
    return;
  }
  const now = performance.now();
  if (!petIdleWarningActive && (now - lastCorrectKeystrokeAt) > PET_IDLE_WARN_MS) {
    petIdleWarningActive = true;
    // Swap to the 'hurt' state (wilted, one eye closed, sad) — reads as
    // "the pet misses you" rather than the defeated/ghosted 'fire' PNG.
    // The .worried CSS filter (hue shift + desaturate) adds urgency on
    // top so the pet doesn't look totally broken.
    showPetReaction('hurt', t('pet.dontForget'));
    const petFace = document.getElementById('pet-img');
    if (petFace) petFace.classList.add('worried');
  }
}

/** T22: clear the idle-warning state when the kid types again. Called
 *  from onCorrectKeystroke. The 'hurt' state set in checkPetIdleWarning
 *  will time out back to idle via the 2200ms timer inside showPetReaction;
 *  we just remove the .worried filter and reset the timestamp. */
function clearPetWorried() {
  if (!petIdleWarningActive && !document.getElementById('pet-img')?.classList.contains('worried')) {
    return;
  }
  petIdleWarningActive = false;
  lastCorrectKeystrokeAt = performance.now();
  const petFace = document.getElementById('pet-img');
  if (petFace) petFace.classList.remove('worried');
}

// Called when the player picks a new avatar. Invalidate cached pet images
// and refresh both the DOM avatar and the canvas in-canvas pet.
export function onAvatarChanged() {
  setPetImage();
  reloadPet(petCurrentState);
}

// ===== LEVEL MANAGEMENT =====
function checkLevelComplete() {
  // Daily Moment ends on its own timer or word target, never as a level.
  if (gameState.dailyMoment?.active) return;
  const lesson = currentLesson();
  // Level is done when all words have been spawned and none remain active
  if (gameState.wordsSpawned >= lesson.wordsPerLevel && 
      gameState.activeWords.length === 0 &&
      !gameState.gameOver) {
    levelComplete();
  }
}

function levelComplete() {
  if (gameState.drillLesson?.isDrill) {
    finishDrill();
    return;
  }

  gameState.gameOver = true;
  gameState.levelComplete = true;
  playSound('level');
  foxSay('complete');

  // T26: soft pink 300ms screen flash (was: harsh white 800ms). Pink reads
  // as celebratory, not jarring — and 300ms is short enough to feel snappy
  // on the level-complete overlay that follows.
  showLevelFlash();
  
  // Save progress
  if (!gameState.profile.completedLevels) {
    gameState.profile.completedLevels = [];
  }
  const wasFirstCompletion = !gameState.profile.completedLevels.includes(gameState.level);
  if (wasFirstCompletion) {
    gameState.profile.completedLevels.push(gameState.level);
  }
  pendingFieldGuideCard = discoverForLevel(gameState.profile, gameState.level);
  gameState.profile.totalStars += 10;
  
  // Check pet evolution
  const newStage = checkEvolution();
  
  finalizeLevelSession({ completed: true });
  
  // Evaluate daily quests
  const newlyCompletedQuests = evaluateQuests(gameState.profile, gameState);
  for (const q of newlyCompletedQuests) {
    // Show mini toast for quest completion (reuses achievement toast element)
    const localizedQuest = localizeQuest(q);
    achievementQueue.push({ title: `📅 ${t('daily.questDone')}`, desc: localizedQuest.desc, icon: q.icon });
  }
  if (newlyCompletedQuests.length > 0) {
    showNextAchievement();
    saveProfile();
  }

  // Show celebration
  if (window.__bloomtypeT15Overlay && meadow.isReady()) meadow.celebrate();
  showLevelComplete();
  showPetReaction('celebrate', t('game.levelComplete'));
  spawnConfetti(gameState.canvasW/2, gameState.canvasH/2, 50);
  spawnParticles(gameState.canvasW/2, gameState.canvasH/2, 30);
  
  // Show evolution overlay if unlocked
  if (newStage && wasFirstCompletion) {
    setTimeout(() => showEvolutionOverlay(newStage), 800);
  }
}

function finishDrill() {
  const wordsCompleted = gameState.wordsCompleted;
  const elapsedMs = Math.max(0, performance.now() - (gameState.levelStartTime || performance.now()));
  const elapsedMin = Math.max(elapsedMs / 60_000, 1 / 60);
  const wpm = Math.round((gameState.correctKeystrokes / 5) / elapsedMin);
  const accuracy = gameState.totalKeystrokes > 0
    ? Math.round((gameState.correctKeystrokes / gameState.totalKeystrokes) * 100)
    : 100;

  gameState.gameOver = true;
  stopLoop();
  stopAmbient();
  gameState.drillLesson = null;
  recordPractice(gameState.profile, elapsedMs);
  saveProfile();

  const toast = document.getElementById('achievement-toast');
  if (toast) {
    document.getElementById('toast-icon').textContent = '🎯';
    document.getElementById('toast-title').textContent = t('drill.complete');
    document.getElementById('toast-desc').textContent = t(
      wordsCompleted === 1 ? 'drill.summaryOne' : 'drill.summaryMany',
      { count: wordsCompleted, wpm, accuracy },
    );
    toast.classList.remove('hidden');
    announce(`${toast.querySelector('#toast-title').textContent} ${toast.querySelector('#toast-desc').textContent}`, { queue: true });
    setTimeout(() => toast.classList.add('hidden'), 4000);
  }

  playSound('word');
  showScreen('menu');
  window.__petHeroState = 'celebrate';
  if (typeof window.__refreshMenuStats === 'function') window.__refreshMenuStats();
}

function checkEvolution() {
  const completed = gameState.profile.completedLevels?.length || 0;
  let newStage = null;
  
  // Stage 2 at level 3 completion, Stage 3 at level 7 completion
  if (completed >= 7 && gameState.profile.petEvolution < 3) {
    gameState.profile.petEvolution = 3;
    if (!gameState.profile.seenEvolutions?.includes(3)) {
      if (!gameState.profile.seenEvolutions) gameState.profile.seenEvolutions = [];
      gameState.profile.seenEvolutions.push(3);
      newStage = 3;
    }
  } else if (completed >= 3 && gameState.profile.petEvolution < 2) {
    gameState.profile.petEvolution = 2;
    if (!gameState.profile.seenEvolutions?.includes(2)) {
      if (!gameState.profile.seenEvolutions) gameState.profile.seenEvolutions = [];
      gameState.profile.seenEvolutions.push(2);
      newStage = 2;
    }
  }
  return newStage;
}

function showEvolutionOverlay(stage) {
  const overlay = document.getElementById('evolution-overlay');
  if (!overlay) return;
  
  const stageData = {
    2: { emoji: '🌿', title: t('evolution.2.title'), desc: t('evolution.2.desc'), line: t('evolution.2.line') },
    3: { emoji: '👑', title: t('evolution.3.title'), desc: t('evolution.3.desc'), line: t('evolution.3.line') }
  };
  
  const data = stageData[stage];
  if (!data) return;
  
  const imgEl = document.getElementById('evolution-stage-img');
  const titleEl = document.getElementById('evolution-title');
  const descEl = document.getElementById('evolution-desc');
  const lineEl = document.getElementById('evolution-pet-line');
  
  if (imgEl) imgEl.textContent = data.emoji;
  if (titleEl) titleEl.textContent = data.title;
  if (descEl) descEl.textContent = data.desc;
  if (lineEl) lineEl.textContent = data.line;
  
  document.getElementById('level-overlay')?.setAttribute('aria-hidden', 'true');
  overlay.classList.remove('hidden');
  overlay.setAttribute('aria-hidden', 'false');
  document.getElementById('btn-evolution-continue')?.focus();
  
  // Extra confetti for evolution
  spawnConfetti(gameState.canvasW/2, gameState.canvasH/2, 80);
}

// ===== ACHIEVEMENT SYSTEM =====
let achievementQueue = [];
let achievementShowing = false;

function showNextAchievement() {
  if (achievementShowing || achievementQueue.length === 0) return;
  achievementShowing = true;
  const { title, desc, icon } = achievementQueue.shift();
  
  const toast = document.getElementById('achievement-toast');
  if (toast) {
    document.getElementById('toast-icon').textContent = icon;
    document.getElementById('toast-title').textContent = title;
    document.getElementById('toast-desc').textContent = desc;
    toast.classList.remove('hidden');
    announce(`${title} ${desc}`, { queue: true });
    setTimeout(() => {
      toast.classList.add('hidden');
      achievementShowing = false;
      setTimeout(showNextAchievement, 200);
    }, 3000);
  } else {
    achievementShowing = false;
  }
}

function checkAchievements() {
  if (!gameState.profile.achievements) gameState.profile.achievements = [];
  
  const newlyUnlocked = checkAchievementsNew(gameState.profile, gameState);
  
  for (const achievement of newlyUnlocked) {
    const ach = localizeAchievement(achievement);
    achievementQueue.push({ title: ach.title, desc: ach.desc, icon: ach.icon });
  }
  
  if (achievementQueue.length > 0) {
    showNextAchievement();
    saveProfile();
  }
}

// ===== DAILY MOMENT (F1) =====
// Soft 60s typing session. No game-over, no hearts, no level score — just
// streak/quest progress and a gentle "session complete" landing. Reuses
// the existing game engine: words fall, focus mechanic, completeWord.
let dailyMomentCountdownId = null;

export function startDailyMoment() {
  wordDoneMessage = '';
  initAudio();
  playAmbient();

  // Use the player's current level (or level 1 if they've never played)
  const level = (gameState.profile?.completedLevels?.length
    ? Math.max(1, ...gameState.profile.completedLevels)
    : 1);
  const lesson = getLessonByLevel(level);

  resetGameSession(gameState, {
    level,
    health: 999,
    dailyMoment: {
      active: true,
      startTime: performance.now(),
      durationMs: 60_000,
      wordsTarget: 12,
      lessonSpeed: lesson?.speed || 0.4,
      lessonWords: (lesson?.words || []).slice(),
    },
  });
  achievementQueue = [];
  achievementShowing = false;

  // Show game screen
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  document.getElementById('game-screen').classList.add('active');

  // Show a soft chapter-style intro card (no level badge)
  const chapterOverlay = document.getElementById('chapter-intro');
  if (chapterOverlay) {
    const titleEl = chapterOverlay.querySelector('.chapter-title');
    const subtitleEl = chapterOverlay.querySelector('.chapter-subtitle');
    const introEl = chapterOverlay.querySelector('.chapter-intro-text');
    const petLineEl = chapterOverlay.querySelector('.chapter-pet-line');
    if (titleEl) titleEl.textContent = t('daily.title');
    if (subtitleEl) subtitleEl.textContent = t('daily.subtitle');
    if (introEl) introEl.textContent = t('daily.intro');
    if (petLineEl) petLineEl.textContent = t('pet.dailySupport');
    chapterOverlay.classList.remove('hidden');
    chapterOverlay.setAttribute('aria-hidden', 'false');
    gameState.paused = true;
    document.getElementById('btn-chapter-continue')?.focus();
  }

  resizeCanvas();
  setPetImage();
  preloadImages();
  spawnWord();
  updateHUD();
  updateHearts();
  updateTargetDisplay();
  updateLessonInfo();

  // Hide level-complete / gameover overlays if they were open
  ['level-overlay', 'gameover-overlay'].forEach((id) => {
    const overlay = document.getElementById(id);
    overlay?.classList.add('hidden');
    overlay?.setAttribute('aria-hidden', 'true');
  });

  // Replace the level badge with a soft "Daily Moment" label
  const badge = document.getElementById('difficulty-badge');
  if (badge) badge.textContent = `⚡ ${t('daily.title')}`;

  startLoop();

  // Mobile input for soft keyboard (same as startGame)
  const mobileInput = document.getElementById('mobile-input');
  if (mobileInput && ('ontouchstart' in window || navigator.maxTouchPoints > 0)) {
    mobileInput.focus();
  }

}

function stopDailyMomentTimers() {
  if (dailyMomentCountdownId) { clearInterval(dailyMomentCountdownId); dailyMomentCountdownId = null; }
}

function beginDailyMomentCountdown() {
  gameState.dailyMoment.startTime = performance.now();
  gameState.dailyMoment.pausedAt = null;
  stopDailyMomentTimers();
  // The countdown interval also ends the session, so time spent paused
  // (which shifts startTime forward) never counts against the 60 seconds.
  dailyMomentCountdownId = setInterval(updateDailyMomentHUD, 250);
  updateDailyMomentHUD();
}

function updateDailyMomentHUD() {
  if (!gameState.dailyMoment?.active || gameState.paused) return;
  const elapsed = performance.now() - gameState.dailyMoment.startTime;
  if (isRelaxed(gameState.profile)) {
    // No clock in relaxed mode: the session ends when the words are done.
    const wpmEl = document.getElementById('wpm');
    if (wpmEl) wpmEl.textContent = `${gameState.wordsCompleted}/${gameState.dailyMoment.wordsTarget}`;
    return;
  }
  const remaining = Math.max(0, gameState.dailyMoment.durationMs - elapsed);
  if (remaining <= 0) {
    endDailyMoment({ reason: 'timeUp' });
    return;
  }
  const seconds = Math.ceil(remaining / 1000);
  const wpmEl = document.getElementById('wpm');
  // Reuse the WPM slot to show time + words so we don't add new HUD chrome
  if (wpmEl) wpmEl.textContent = `${seconds}s · ${gameState.wordsCompleted}/${gameState.dailyMoment.wordsTarget}`;
}

export function endDailyMoment({ reason } = {}) {
  if (!gameState.dailyMoment?.active) return;
  void reason;

  // Clear timers
  stopDailyMomentTimers();

  // Capture stats
  const wordsCompleted = gameState.wordsCompleted;
  const elapsedMs = performance.now() - (gameState.dailyMoment.startTime || performance.now());
  const elapsedMin = Math.max(elapsedMs / 60_000, 1 / 60);
  const wpm = Math.round((gameState.correctKeystrokes / 5) / elapsedMin);
  const accuracy = gameState.totalKeystrokes > 0
    ? Math.round((gameState.correctKeystrokes / gameState.totalKeystrokes) * 100)
    : 100;

  recordPractice(gameState.profile, elapsedMs);
  // Persist + bump streak if today
  gameState.profile.lastDailyMomentDate = new Date().toISOString();
  // F2: Daily Moment completion counts toward the streak (same rule as
  // getTodaysQuests). Without this the prominent streak counter never
  // moves when the kid uses the F1 entry point.
  try { bumpStreakIfToday(gameState.profile); } catch {}
  // Bump daily-quest progress for the type_words quest (if it exists)
  try {
    evaluateQuests(gameState.profile, { ...gameState, screen: 'game', level: gameState.level });
  } catch {}
  saveProfile();

  // Soft landing: stop the loop, route back to menu, show a toast
  stopLoop();
  stopAmbient();
  gameState.dailyMoment.active = false;
  gameState.gameOver = true; // suppress the normal level/gameover overlays

  // Hide the chapter intro if it was still up
  const chapterOverlay = document.getElementById('chapter-intro');
  chapterOverlay?.classList.add('hidden');
  chapterOverlay?.setAttribute('aria-hidden', 'true');

  const toast = document.getElementById('achievement-toast');
  if (toast) {
    document.getElementById('toast-icon').textContent = '⚡';
    document.getElementById('toast-title').textContent = t('daily.complete');
    document.getElementById('toast-desc').textContent = t(
      wordsCompleted === 1 ? 'daily.summaryOne' : 'daily.summaryMany',
      { count: wordsCompleted, wpm, accuracy },
    );
    toast.classList.remove('hidden');
    announce(`${toast.querySelector('#toast-title').textContent} ${toast.querySelector('#toast-desc').textContent}`, { queue: true });
    setTimeout(() => toast.classList.add('hidden'), 4000);
  }

  // Play a gentle completion sound (reuse "word" arpeggio at lower gain)
  playSound('word');

  // Return to menu
  showScreen('menu');
  // The menu's updateMenuStats is in main.js; use a global tick if available.
  // F3: signal the home pet to celebrate once the menu re-renders.
  window.__petHeroState = 'celebrate';
  if (typeof window.__refreshMenuStats === 'function') window.__refreshMenuStats();
}

// ===== START GAME =====
export function startGame(level = 1) {
  wordDoneMessage = '';
  initAudio();
  playAmbient();
  stopFoxVoice();
  primeFoxAudio();
  foxStartPending = true;

  const lesson = getLessonByLevel(level);
  
  resetGameSession(gameState, { level, health: lesson.health || 5 });
  achievementQueue = [];
  achievementShowing = false;
  
  // Show game screen
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  document.getElementById('game-screen').classList.add('active');
  
  const shouldShowFingerGuide = level === 1 && !gameState.profile?.seenFingerGuide;

  // Show chapter intro overlay for non-replayed levels. The first-time finger
  // guide takes precedence so two modal dialogs are never exposed at once.
  const chapter = localizeChapter(getChapter(level), level);
  const chapterOverlay = document.getElementById('chapter-intro');
  if (chapterOverlay && chapter && !shouldShowFingerGuide && !gameState.profile?.completedLevels?.includes(level)) {
    const titleEl = chapterOverlay.querySelector('.chapter-title');
    const subtitleEl = chapterOverlay.querySelector('.chapter-subtitle');
    const introEl = chapterOverlay.querySelector('.chapter-intro-text');
    const petLineEl = chapterOverlay.querySelector('.chapter-pet-line');
    if (titleEl) titleEl.textContent = chapter.title;
    if (subtitleEl) subtitleEl.textContent = chapter.subtitle;
    if (introEl) introEl.textContent = chapter.intro;
    if (petLineEl) petLineEl.textContent = `"${chapter.petLine}" — ${PET_NAME_DEFAULT}`;
    chapterOverlay.classList.remove('hidden');
    chapterOverlay.setAttribute('aria-hidden', 'false');
    gameState.paused = true;
    document.getElementById('btn-chapter-continue')?.focus();
  }
  
  // Show finger guide on level 1 for first-time players
  if (shouldShowFingerGuide) {
    const guide = document.getElementById('finger-guide');
    if (guide) {
      guide.classList.remove('hidden');
      guide.setAttribute('aria-hidden', 'false');
      gameState.paused = true;
      document.getElementById('btn-close-finger-guide')?.focus();
      gameState.profile.seenFingerGuide = true;
      saveProfile();
    }
  }
  
  // Initialize
  resizeCanvas();
  setPetImage();
  
  // Preload all image assets before starting
  preloadImages();
  
  spawnWord();
  updateHUD();
  updateHearts();
  updateTargetDisplay();
  updateLessonInfo();
  
  // Start loop
  startLoop();
  
  // Focus mobile input for virtual keyboard (touch devices only — on desktop
  // it would steal keyboard focus from the real game handler).
  const mobileInput = document.getElementById('mobile-input');
  if (mobileInput && isTouchDevice()) mobileInput.focus();
}

export function startDrillMode(drillLesson) {
  wordDoneMessage = '';
  initAudio();
  playAmbient();
  resetGameSession(gameState, {
    level: 'drill',
    health: drillLesson.health || 5,
    drillLesson,
  });
  achievementQueue = [];
  achievementShowing = false;
  
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  document.getElementById('game-screen').classList.add('active');
  
  resizeCanvas();
  setPetImage();
  preloadImages();
  
  // Force first word with drill lesson data
  const text = drillLesson.words[Math.floor(Math.random() * drillLesson.words.length)];
  const word = new GameWord(text, isRelaxed(gameState.profile) ? 0 : drillLesson.speed);
  ctx.font = '700 26px Nunito, sans-serif';
  word.width = ctx.measureText(text).width + 40;
  word.x = 80 + Math.random() * (gameState.canvasW - 200);
  word.y = 100 + Math.random() * 100;
  gameState.activeWords.push(word);
  gameState.wordsSpawned++;
  
  updateHUD();
  updateHearts();
  updateTargetDisplay();
  updateLessonInfo();
  
  startLoop();
  
  // Focus mobile input for virtual keyboard (touch devices only)
  const mobileInput = document.getElementById('mobile-input');
  if (mobileInput && isTouchDevice()) mobileInput.focus();
  else document.getElementById('game-screen')?.focus();
}

function preloadImages() {
  // The Meadow scene loads its own art; the classic garden art is unused.
  if (window.__bloomtypeT15Overlay) return Promise.resolve([]);
  const images = [];
  
  // Collect all image URLs
  const bgUrls = ['assets/pro/bg/sky.png','assets/pro/bg/trees.png','assets/pro/bg/hills.png','assets/pro/bg/grass.png'];
  const petUrls = ['assets/pro/pet/idle.png','assets/pro/pet/happy.png','assets/pro/pet/hurt.png','assets/pro/pet/celebrate.png','assets/pro/pet/fire.png'];
  const flowerUrls = ['assets/pro/flowers/bud.png','assets/pro/flowers/sprout.png'];
  const particleUrls = ['assets/pro/particles/sparkle.png'];
  
  [...bgUrls, ...petUrls, ...flowerUrls, ...particleUrls].forEach(url => {
    const img = new Image();
    img.src = url;
    images.push(new Promise((resolve) => {
      img.onload = resolve;
      img.onerror = resolve;
      setTimeout(resolve, 1000); // Timeout after 1s
    }));
  });
  
  return Promise.all(images);
}

let pauseOpener = null;

export function togglePause() {
  gameState.paused = !gameState.paused;
  // Paused time is not practice time, for WPM or the teacher's minutes.
  if (gameState.paused) {
    gameState.pausedAt = performance.now();
  } else if (gameState.pausedAt) {
    if (gameState.levelStartTime) gameState.levelStartTime += performance.now() - gameState.pausedAt;
    gameState.pausedAt = 0;
  }
  const moment = gameState.dailyMoment;
  if (moment?.active && dailyMomentCountdownId) {
    if (gameState.paused) {
      moment.pausedAt = performance.now();
    } else if (moment.pausedAt) {
      moment.startTime += performance.now() - moment.pausedAt;
      moment.pausedAt = null;
    }
  }
  const overlay = document.getElementById('pause-overlay');
  if (gameState.paused) {
    // Remember what opened the pause card (the button, or the game itself
    // for Esc) so closing it puts focus back there.
    pauseOpener = document.activeElement;
    overlay.classList.remove('hidden');
    overlay.setAttribute('aria-hidden', 'false');
    canvas.classList.add('blurred');
    document.getElementById('btn-resume')?.focus();
  } else {
    overlay.classList.add('hidden');
    overlay.setAttribute('aria-hidden', 'true');
    canvas.classList.remove('blurred');
    const opener = pauseOpener?.isConnected && pauseOpener.getClientRects().length && !overlay.contains(pauseOpener)
      ? pauseOpener : document.getElementById('game-screen');
    pauseOpener = null;
    opener?.focus();
  }
}

// Leave a game from the pause menu: stop the loop, music, and any Daily
// Moment timer. An abandoned Daily Moment earns no streak or rewards.
export function quitGame() {
  if (gameState.paused) togglePause();
  if (gameState.dailyMoment?.active) {
    stopDailyMomentTimers();
    gameState.dailyMoment.active = false;
  }
  gameState.gameOver = true;
  stopLoop();
  stopAmbient();
  stopFoxVoice();
  showScreen('menu');
}

function showGameOver() {
  const score = document.getElementById('final-score');
  const combo = document.getElementById('final-combo');
  const words = document.getElementById('final-words');
  const overlay = document.getElementById('gameover-overlay');
  if (score) score.textContent = gameState.score;
  if (combo) combo.textContent = gameState.maxCombo;
  if (words) words.textContent = gameState.wordsTyped;
  if (overlay) {
    overlay.classList.remove('hidden');
    overlay.setAttribute('aria-hidden', 'false');
    document.getElementById('btn-retry')?.focus();
  }
  
  // Show drill button if there are weak keys
  const drillBtn = document.getElementById('btn-drill');
  if (drillBtn) {
    const weakKeys = getWeakKeys(gameState.keyAccuracy, 3);
    drillBtn.classList.toggle('hidden', weakKeys.length === 0);
  }
  
  showPetReaction('hurt', t('game.over'));
}

export function levelStars(accuracy) {
  if (accuracy >= 95) return 3;
  if (accuracy >= 80) return 2;
  return 1;
}

function countUp(el, target) {
  if (!el) return;
  if (prefersReducedMotion() || target <= 0) {
    el.textContent = target;
    return;
  }
  const start = performance.now();
  const step = (now) => {
    const k = Math.min(1, (now - start) / 900);
    el.textContent = Math.round(target * (1 - (1 - k) ** 3));
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// The Field Guide card discovered by the level that just ended, if any.
let pendingFieldGuideCard = null;

function showLevelComplete() {
  const num = document.getElementById('level-complete-num');
  const score = document.getElementById('level-score');
  const words = document.getElementById('level-words');
  const combo = document.getElementById('level-combo');
  const overlay = document.getElementById('level-overlay');
  const nextBtn = document.getElementById('btn-next-level');
  const cardTitle = overlay?.querySelector('h2');
  
  const isFinal = gameState.level >= 10;
  
  if (num) num.textContent = gameState.level;
  if (score) score.textContent = gameState.score;
  if (words) words.textContent = gameState.wordsCompleted;
  if (combo) combo.textContent = gameState.maxCombo;
  
  // Stars reward care, not speed: 3 for 95%+ accuracy, 2 for 80%+.
  const total = gameState.totalKeystrokes || 0;
  const accuracy = total > 0 ? (gameState.correctKeystrokes / total) * 100 : 100;
  const stars = levelStars(accuracy);
  const starsEl = overlay?.querySelector('.level-stars');
  if (starsEl) {
    starsEl.innerHTML = [1, 2, 3].map((n) => `<span class="level-star${n <= stars ? ' earned' : ''}" style="--i:${n}">★</span>`).join('');
    starsEl.setAttribute('role', 'img');
    starsEl.setAttribute('aria-label', t('game.starsEarned', { count: stars }));
  }
  const subtitle = document.getElementById('level-complete-sub');
  if (subtitle) subtitle.textContent = t('game.levelCompleteNamed', { level: gameState.level });
  countUp(score, gameState.score);
  const newCard = document.getElementById('level-new-card');
  if (newCard) {
    newCard.hidden = !pendingFieldGuideCard;
    if (pendingFieldGuideCard) {
      document.getElementById('level-new-card-img').src = pendingFieldGuideCard.image;
      document.getElementById('level-new-card-name').textContent = t(`fieldguide.${pendingFieldGuideCard.id}.name`);
    }
    pendingFieldGuideCard = null;
  }

  if (isFinal) {
    if (cardTitle) cardTitle.textContent = `🎉 ${t('game.complete')}`;
    if (nextBtn) { nextBtn.textContent = `🏆 ${t('game.quit')}`; nextBtn.classList.add('final'); }
  } else {
    if (cardTitle) cardTitle.textContent = `🌼 ${t('game.meadowRestored')}`;
    if (nextBtn) { nextBtn.textContent = `${t('game.next')} →`; nextBtn.classList.remove('final'); }
  }
  
  if (overlay) {
    overlay.classList.remove('hidden');
    overlay.setAttribute('aria-hidden', 'false');
    nextBtn?.focus();
    announce(`${t('game.levelCompleteNamed', { level: gameState.level })} ${t('game.starsEarned', { count: stars })}`, { queue: true });
  }
}

function speakWord(word) {
  if (!('speechSynthesis' in window)) return;
  if (gameState.profile?.voiceEnabled === false) return;
  
  const speak = () => {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(word);
    utterance.rate = 0.85;
    utterance.pitch = 1.2;
    window.speechSynthesis.speak(utterance);
  };
  // Never talk over the fox: read the word once it has finished.
  if (fox) fox.whenQuiet(speak); else speak();
}

// ===== INIT =====
function updateLessonInfo() {
  const lesson = currentLesson();
  const infoEl = document.getElementById('lesson-info');
  if (infoEl) {
    infoEl.textContent = lesson.subtitle;
    infoEl.style.display = 'block';
    setTimeout(() => { infoEl.style.display = 'none'; }, 4000);
  }
}

export function init() {
  loadProfile();
  resizeCanvas();
  // The Meadow overlay never draws the classic garden, so skip its ~6 MB of art.
  if (!window.__bloomtypeT15Overlay) loadSceneImages();
  // Expose for testing
  window.gameState = gameState;
  window.bloomtypeMeadow = { is3d: () => meadow.is3d() };
  // Desktop keyboard
  document.addEventListener('keydown', trapDialogFocus, true);
  document.addEventListener('keydown', handleKey);
  document.getElementById('btn-chapter-continue')?.addEventListener('click', () => {
    const overlay = document.getElementById('chapter-intro');
    overlay?.classList.add('hidden');
    overlay?.setAttribute('aria-hidden', 'true');
    gameState.paused = false;
    if (gameState.dailyMoment?.active) beginDailyMomentCountdown();
    document.getElementById('game-screen')?.focus();
  });
  // Mobile virtual keyboard
  const mobileInput = document.getElementById('mobile-input');
  if (mobileInput) {
    mobileInput.addEventListener('input', handleMobileInput);
    mobileInput.addEventListener('blur', () => {
      if (gameState.screen === 'game' && !gameState.gameOver && !gameState.paused) {
        setTimeout(() => mobileInput.focus(), 50);
      }
    });
  }
  // Visual viewport resize for mobile keyboard
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', () => {
      if (gameState.screen === 'game') resizeCanvas();
    });
  }
  window.addEventListener('resize', resizeCanvas);
}

export function showScreen(name) {
  if (name !== 'game') stopFoxVoice();
  gameState.screen = name;
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  const target = document.getElementById(`${name}-screen`);
  if (target) {
    target.classList.add('active');
    const focusTargets = {
      menu: 'btn-start',
      'lesson-select': 'btn-lesson-back',
      // Typing areas are role=application so screen readers pass keys through.
      practice: 'practice-area',
      profile: 'btn-profile-back',
      garden: 'btn-garden-back',
      game: 'game-screen',
    };
    document.getElementById(focusTargets[name])?.focus();
  }
}
