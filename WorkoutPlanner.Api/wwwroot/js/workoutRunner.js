let currentPlan = null;
let currentUser = null;
let selectedDay = null;
let selectedWeek = null;
let selectedDayIndex = null;
let sessionExercises = [];
let currentExerciseIndex = 0;
let currentSetIndex = 0;
let phase = 'setup'; // setup | work | rest | finish
let startTime = null;
let phaseStartTime = null;
let elapsedPhaseSeconds = 0;
let phaseDurationSeconds = 30;
let timerInterval = null;
let demoFlipInterval = null;
// PREVIEW_SECONDS removed (demo shown during rest)
let musicEngine = null;
let sessionSaved = false;
let wakeLock = null;
let sessionPlanName = 'Plan4Strength';
let currentSavedPlanId = null;
let currentSavedPlanName = null;
let userPickedDay = false;
// Last /api/runner/sessions payload, so a rerun's synchronous pick never downgrades a server-refined day.
let cachedRunnerSessions = null;
let capturedUrlWeek = null;
let capturedUrlDayIndex = null;
let capturedUrlReady = false;
let daySelectMatchWarned = false;
let isPaused = false;
let autoPaused = false;
let pauseStartTime = 0;
let pauseAccumulatedMs = 0;
let ignoreVisibilityUntil = 0;
let phaseBusy = false;
let demoViewOpen = false;
let editWorkoutOpen = false;
let editWorkoutOpener = null;
let Engine = window.RunnerEngine || null;
let OverflowSettings = window.OverflowSettings || null;
let StartWeightGate = window.StartWeightGate || null;
let StayAwake = window.StayAwake || null;
let AudioCoexistence = window.AudioCoexistence || null;
let QuitWorkout = window.QuitWorkout || null;

// mirrors LongevityLegsCatalog.LongevityOnlyExerciseIds on the server; B6/B7 opt-in
const LONGEVITY_ONLY_EXERCISE_IDS = new Set([
  "bodyweight-box-squat",
  "assisted-step-up",
  "bodyweight-split-squat-supported",
  "bodyweight-reverse-lunge",
  "standing-calf-raise-bodyweight",
  "seated-calf-raise-bodyweight",
  "goblet-step-up",
  "goblet-reverse-lunge",
  "hip-hinge-dowel",
  "single-leg-rdl-supported",
  "banded-rdl",
  "belt-squat"
]);

if (!QuitWorkout) {
  // Minimal inline fallback in case the helper script fails to load.
  QuitWorkout = {
    isDoneSet: (s) => !!s && Number(s.durationSeconds) > 0,
    countDoneSets: (exs) => {
      let done = 0, total = 0;
      (exs || []).forEach(ex => {
        const sets = Math.max(1, ex && ex.sets ? Number(ex.sets) : 1);
        total += sets;
        (ex.completedSets || []).forEach(s => { if (Number(s.durationSeconds) > 0) done++; });
      });
      return { done, total };
    },
    quitOptions: (exs) => {
      const { done, total } = QuitWorkout.countDoneSets(exs);
      return { canSave: done > 0, done, total };
    },
    activeDurationSeconds: ({ startTime, now, isPaused, pauseStartTime }) => {
      const start = startTime == null ? NaN : Number(startTime);
      const end = now == null ? NaN : Number(now);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 0;
      let ms = end - start;
      if (isPaused) {
        const pausedAt = pauseStartTime == null ? NaN : Number(pauseStartTime);
        if (Number.isFinite(pausedAt)) ms = Math.max(0, pausedAt - start);
      }
      return Math.max(0, Math.floor(ms / 1000));
    },
    buildPartialSessionPayload: ({ sessionExercises, planName, savedPlanId, week, dayIndex, startTime, now, isPaused, pauseStartTime }) => {
      const opts = QuitWorkout.quitOptions(sessionExercises);
      if (opts.done <= 0) return null;
      const exercises = (sessionExercises || []).map(ex => {
        const done = (ex.completedSets || []).filter(s => Number(s.durationSeconds) > 0);
        if (!done.length) return null;
        return {
          exerciseId: String(ex.id || ''),
          exerciseName: String(ex.name || ''),
          targetSets: Math.max(1, ex.sets || 1),
          weightKg: ex.workingWeightKg == null ? null : ex.workingWeightKg,
          sets: done.map(s => ({ reps: s.reps == null ? 0 : Number(s.reps), durationSeconds: Number(s.durationSeconds) }))
        };
      }).filter(Boolean);
      if (!exercises.length) return null;
      let name = String(planName || '').trim();
      if (!name) name = 'Plan4Strength';
      if (name.length > 200) name = name.slice(0, 200);
      return {
        planName: name,
        savedPlanId: savedPlanId == null ? null : savedPlanId,
        week: Number(week) || 1,
        dayIndex: dayIndex == null ? 0 : Number(dayIndex),
        startedAt: new Date(startTime).toISOString(),
        completedAt: new Date(now).toISOString(),
        durationSeconds: QuitWorkout.activeDurationSeconds({ startTime, now, isPaused, pauseStartTime }),
        exercises
      };
    },
    quitDecision: (choice, exs) => {
      const { done } = QuitWorkout.countDoneSets(exs);
      if (choice === 'keep') return { post: false, markComplete: false, teardown: false };
      if (choice === 'discard') return { post: false, markComplete: false, teardown: true };
      if (choice === 'save') return done > 0
        ? { post: true, markComplete: true, teardown: true }
        : { post: false, markComplete: false, teardown: true };
      return { post: false, markComplete: false, teardown: false };
    }
  };
}

// Quit-workout sheet state
let quitSheetOpen = false;
let quitAutoPaused = false;
let quitInitModalCleanup = null;
let quitOpener = null;
let previewCache = null;      // cached exercise catalog (id -> exercise) for previews/analyze
let previewCachePromise = null;
let lastLoads = null;         // { exerciseId: kg } from most recent session
let lastLoadsFetchPromise = null;  // dedup: track in-flight fetch
let previewRenderInFlight = false; // guard: avoid concurrent preview renders
let planEditSaveQueue = Promise.resolve();
let planEditRetry = null;
let lastPlanEditTimestampMs = 0;
let overflowWeightRowSync = null;
let sessionSourceDaySignature = null;

const setupScreen = document.getElementById('setupScreen');
const editWorkoutScreen = document.getElementById('editWorkoutScreen');
const activeScreen = document.getElementById('activeScreen');
const restScreen = document.getElementById('restScreen');
const finishScreen = document.getElementById('finishScreen');

const daySelect = document.getElementById('daySelect');
const startBtn = document.getElementById('startBtn');
const testSoundBtn = document.getElementById('testSoundBtn');
const loadError = document.getElementById('loadError');
const noPlanState = document.getElementById('noPlanState');
const resumeBanner = document.getElementById('resumeBanner');
const resumeBtn = document.getElementById('resumeBtn');
const discardBtn = document.getElementById('discardBtn');
const musicToggle = document.getElementById('musicToggle');
const musicStyleSelect = document.getElementById('musicStyle');
const musicStyleActive = document.getElementById('musicStyleActive');
const musicStyleHint = document.getElementById('musicStyleHint');
const deviceMusicHint = document.getElementById('deviceMusicHint');
const deviceMusicHintActive = document.getElementById('deviceMusicHintActive');
const deviceVoiceHint = document.getElementById('deviceVoiceHint');
const deviceVoiceHintActive = document.getElementById('deviceVoiceHintActive');
const nowPlayingEl = document.getElementById('nowPlaying');

const exerciseNameEl = document.getElementById('exerciseName');
const longevityCueEl = document.getElementById('longevityCue');
const exerciseMetaEl = document.getElementById('exerciseMeta');
const setBadgeEl = document.getElementById('setBadge');
const restSetBadgeEl = document.getElementById('restSetBadge');
const demoLinkEl = document.getElementById('demoLink');
const timerDisplayEl = document.getElementById('timerDisplay');
const workCueEl = document.getElementById('workCue');
const workProgressBar = document.getElementById('workProgressBar');
const workStatMoveEl = document.getElementById('workStatMove');
const workStatSessionEl = document.getElementById('workStatSession');
const completeSetBtn = document.getElementById('completeSetBtn');
const musicBtn = document.getElementById('musicBtn');
const fullscreenBtn = document.getElementById('fullscreenBtn');
const contrastBtn = document.getElementById('contrastBtn');
const progressBar = document.getElementById('progressBar');
const progressText = document.getElementById('progressText');

const restTimerEl = document.getElementById('restTimer');
const restProgressBar = document.getElementById('restProgressBar');
const nextExerciseNameEl = document.getElementById('nextExerciseName');
const nextExerciseMetaEl = document.getElementById('nextExerciseMeta');
const restLongevityCueEl = document.getElementById('restLongevityCue');
const restNextNameEl = document.getElementById('restNextName');
const workNextNameEl = document.getElementById('workNextName');
const skipRestBtn = document.getElementById('skipRestBtn');
const movesListModal = document.getElementById('movesListModal');
const movesList = document.getElementById('movesList');
const closeMovesListBtn = document.getElementById('closeMovesList');
const workTimerBlock = document.getElementById('workTimerBlock');
const previewBlock = null; // removed dead preview UI
const previewCountdownEl = document.getElementById('previewCountdown');
const startSetBtn = document.getElementById('startSetBtn');

const finishSummaryEl = document.getElementById('finishSummary');
const saveSessionArea = document.getElementById('saveSessionArea');
const saveSessionBtn = document.getElementById('saveSessionBtn');
const saveSessionStatus = document.getElementById('saveSessionStatus');
const signInToSaveLink = document.getElementById('signInToSaveLink');
const userLabel = document.getElementById('userLabel');
const tonesToggle = document.getElementById('tonesToggle');
const tonesToggleActive = document.getElementById('tonesToggleActive');
const voiceCuesToggle = document.getElementById('voiceCuesToggle');
const voiceCuesToggleActive = document.getElementById('voiceCuesToggleActive');
const tvModeBtn = document.getElementById('tvModeBtn');
const castModal = document.getElementById('castModal');

// Shared beep AudioContext (reuse to reduce latency / garbage)
let sharedAudioCtx = null;
let lastSpokenSecondKey = '';

// -------------------------- Init --------------------------

document.addEventListener('DOMContentLoaded', () => {
  if (!Engine && window.RunnerEngine) Engine = window.RunnerEngine;
  // ------------------------------------------------------------------
  // 1. Kick off async setup FIRST so the workout-day dropdown populates
  //    immediately from localStorage. This must never be gated behind a
  //    network/auth call, and must never be blocked by listener wiring.
  // ------------------------------------------------------------------
  try { initAsyncSetup(); } catch (e) { /* keep the UI alive */ }

  // Music engine (non-blocking). Preferences load once the catalog is ready.
  musicEngine = new PlaylistMusicEngine();
  try {
    musicEngine.loadCatalog().finally(() => {
      try { loadUserPreferences(); } catch (e) { /* ignore */ }
    });
  } catch (e) { /* ignore */ }

  // ------------------------------------------------------------------
  // 2. Wire up ALL button/event listeners. Each is individually guarded
  //    so a single failure cannot prevent the rest, nor block setup above.
  //    This guarantees the controls always work even if a network fetch
  //    (plan, preferences, music catalog, auth) hangs on a slow iPhone.
  // ------------------------------------------------------------------
  const wire = (el, type, fn) => {
    try { if (el) el.addEventListener(type, fn); } catch (e) { /* noop */ }
  };
  const byId = (id) => document.getElementById(id);

  wire(startBtn, 'click', startWorkout);
  wire(resumeBtn, 'click', () => resumeSession(true));
  wire(discardBtn, 'click', discardSession);
  wire(testSoundBtn, 'click', testSound);
  wire(completeSetBtn, 'click', () => completeSet(true));
  wire(skipRestBtn, 'click', endRest);
  wire(byId('startNextBtn'), 'click', endRest);
  wire(startSetBtn, 'click', beginSetFromPreview);
  wire(musicBtn, 'click', toggleMusic);
  wire(musicStyleSelect, 'change', onMusicStyleChange);
  wire(musicStyleActive, 'change', onMusicStyleActiveChange);
  wire(musicStyleActive, 'input', onMusicStyleActiveChange);
  wire(fullscreenBtn, 'click', toggleFullscreen);
  wire(contrastBtn, 'click', toggleHighContrast);
  wire(tvModeBtn, 'click', openCastModal);
  wire(saveSessionBtn, 'click', () => saveSession({ manual: true }));
  wire(byId('pauseBtn'), 'click', () => pauseWorkout(false));
  wire(byId('resumeWorkoutBtn'), 'click', resumeWorkout);
  wire(byId('restResumeWorkoutBtn'), 'click', resumeWorkout);
  wire(byId('pausedSwapExerciseBtn'), 'click', openPausedSwapPicker);
  wire(byId('restPausedSwapExerciseBtn'), 'click', openPausedSwapPicker);
  wire(byId('pausedSwapCancelBtn'), 'click', closePausedSwapPicker);
  wire(byId('restPausedSwapCancelBtn'), 'click', closePausedSwapPicker);
  wire(byId('volumeSlider'), 'input', onVolumeChange);
  wire(byId('volumeSlider'), 'change', onVolumeChange);
  wire(window, 'beforeunload', handleBeforeUnload);
  wire(window, 'pagehide', persistSessionSnapshot);
  wire(window, 'online', () => { retryUnsyncedPlanEdit(); });

  // Global auth: update local currentUser when auth state changes
  wire(window, 'auth-changed', (e) => {
    const { user } = e.detail;
    currentUser = user;
    if (userLabel) userLabel.textContent = user || '';
    if (user) {
      retryUnsyncedPlanEdit();
      fetchLastLoadsIfSignedIn();
    }
  });

  // Session options overflow (⋯)
  const overflowModal = byId('overflowModal');
  let overflowWasPaused = false;
  const openOverflow = () => {
    closeDemoView({ restoreFocus: false });
    if (!overflowModal) return;
    overflowModal.classList.remove('hidden');
    // Auto-pause when opening session options (unless already paused)
    if (!isPaused && (phase === 'work' || phase === 'rest')) {
      overflowWasPaused = false;
      pauseWorkout(true);
    } else {
      overflowWasPaused = true;
    }
    syncOverflowControls();
    syncOverflowWeightRow();
  };
  const closeOverflow = () => {
    if (!overflowModal) return;
    overflowModal.classList.add('hidden');
    // Auto-resume if we auto-paused
    if (autoPaused && !overflowWasPaused) {
      resumeWorkout();
    }
  };

  // Working-weight row in overflow panel
  const overflowWeightRow = byId('overflowWeightRow');
  const overflowWeightInput = byId('overflowWorkingWeight');
  const overflowWeightUnit = byId('overflowWeightUnit');
  const overflowWeightHint = byId('overflowWeightHint');

  function syncOverflowWeightRow() {
    if (!overflowWeightRow) return;
    const ex = sessionExercises[currentExerciseIndex];
    if (!ex || phase === 'setup' || phase === 'finish') {
      overflowWeightRow.classList.add('hidden');
      return;
    }
    const cat = previewCache && previewCache[ex.id];
    const merged = { ...ex, equipment: (ex.equipment && ex.equipment.length) ? ex.equipment : (cat && cat.equipment) || [] };
    const needsWeight = Engine && typeof Engine.requiresWorkingWeight === 'function'
      ? Engine.requiresWorkingWeight(merged)
      : false;
    if (!needsWeight) {
      overflowWeightRow.classList.add('hidden');
      return;
    }
    overflowWeightRow.classList.remove('hidden');
    const unit = getRunnerWeightUnit();
    if (overflowWeightUnit) overflowWeightUnit.textContent = unit;
    const currentKg = ex.workingWeightKg;
    if (currentKg != null && currentKg > 0) {
      const display = unit === 'lb' ? Math.round(currentKg * 2.20462 * 10) / 10 : currentKg;
      const decimals = unit === 'lb' ? 1 : (Number.isInteger(display) ? 0 : 2);
      overflowWeightInput.value = display.toFixed(decimals).replace(/\.0+$/, '').replace(/(\.\d)0+$/, '$1');
    } else {
      overflowWeightInput.value = '';
    }
    // Progressive overload hint
    if (overflowWeightHint && lastLoads && typeof lastLoads === 'object') {
      const lastKg = lastLoads[ex.id];
      if (lastKg && lastKg > 0) {
        const suggestionKg = lastKg >= 20 ? lastKg + 2.5 : lastKg + 1;
        const suggestDisplay = unit === 'lb' ? Math.round(suggestionKg * 2.20462 * 10) / 10 : suggestionKg;
        const lastDisplay = unit === 'lb' ? Math.round(lastKg * 2.20462 * 10) / 10 : lastKg;
        const sugDecimals = unit === 'lb' ? 1 : (Number.isInteger(suggestDisplay) ? 0 : 2);
        const lastDecimals = unit === 'lb' ? 1 : (Number.isInteger(lastDisplay) ? 0 : 2);
        const lastStr = lastDisplay.toFixed(lastDecimals).replace(/\.0+$/, '').replace(/(\.\d)0+$/, '$1');
        const sugStr = suggestDisplay.toFixed(sugDecimals).replace(/\.0+$/, '').replace(/(\.\d)0+$/, '$1');
        overflowWeightHint.innerHTML = `<span>Last: ${lastStr} ${unit}</span> <button type="button" id="overflowTryWeight" class="underline font-medium hover:text-blue-800">Try ${sugStr} ${unit}</button>`;
        overflowWeightHint.classList.remove('hidden');
        const tryBtn = overflowWeightHint.querySelector('#overflowTryWeight');
        if (tryBtn) {
          wire(tryBtn, 'click', () => {
            if (!overflowWeightInput) return;
            const tryKg = suggestionKg;
            const tryDisplayVal = unit === 'lb' ? Math.round(tryKg * 2.20462 * 10) / 10 : tryKg;
            const td = unit === 'lb' ? 1 : (Number.isInteger(tryDisplayVal) ? 0 : 2);
            overflowWeightInput.value = tryDisplayVal.toFixed(td).replace(/\.0+$/, '').replace(/(\.\d)0+$/, '$1');
            overflowWeightInput.dispatchEvent(new Event('input', { bubbles: true }));
          });
        }
      } else {
        overflowWeightHint.classList.add('hidden');
      }
    }
  }
  overflowWeightRowSync = syncOverflowWeightRow;

  if (overflowWeightInput) {
    wire(overflowWeightInput, 'input', () => {
      const ex = sessionExercises[currentExerciseIndex];
      if (!ex) return;
      const unit = getRunnerWeightUnit();
      const raw = overflowWeightInput.value.trim();
      if (!raw) {
        ex.workingWeightKg = undefined;
      } else {
        ex.workingWeightKg = displayWeightToKg(raw, unit);
      }
      if (exerciseMetaEl) exerciseMetaEl.textContent = phaseContextLabel(ex);
    });
  }
  wire(byId('workOverflowBtn'), 'click', openOverflow);
  wire(byId('restOverflowBtn'), 'click', openOverflow);
  wire(byId('closeOverflow'), 'click', closeOverflow);
  wire(byId('overflowViewAllBtn'), 'click', () => {
    closeOverflow();
    openMovesList();
  });
  const overflowPanel = byId('overflowPanel') || (overflowModal && overflowModal.querySelector(':scope > div'));
  const Overflow = OverflowSettings || window.OverflowSettings;
  // Panel click may stopPropagation so overlay click-outside does not fire.
  // Do NOT stop pointerdown/touchstart/mousedown (iOS native widgets).
  // Do NOT attach stopPropagation on select/input/label/button/a/span.
  if (overflowPanel) {
    wire(overflowPanel, 'click', (e) => {
      const policy = Overflow && Overflow.overflowEventPolicy('panel', 'click');
      if (!policy || policy.stopPropagation) e.stopPropagation();
    });
  }
  let ignoreOverlayCloseUntil = 0;
  const bumpOverlayIgnore = () => { ignoreOverlayCloseUntil = Date.now() + 800; };
  ['pointerdown', 'touchstart', 'focus', 'blur', 'change', 'input'].forEach((ev) => {
    wire(musicStyleActive, ev, bumpOverlayIgnore);
    wire(byId('volumeSlider'), ev, bumpOverlayIgnore);
    wire(tonesToggleActive, ev, bumpOverlayIgnore);
    wire(voiceCuesToggleActive, ev, bumpOverlayIgnore);
  });
  wire(overflowPanel, 'focusin', bumpOverlayIgnore);
  wire(overflowModal, 'click', (e) => {
    if (Date.now() < ignoreOverlayCloseUntil) return;
    if (Overflow && overflowPanel) {
      if (!Overflow.shouldCloseOverflow(e.target, overflowPanel)) return;
    } else if (overflowPanel && overflowPanel.contains(e.target)) return;
    if (e.target === overflowModal) closeOverflow();
  });

  // TV / cast modal
  const closeCast = () => closeCastModal();
  wire(byId('closeCastModal'), 'click', closeCast);
  wire(byId('dismissCastModal'), 'click', closeCast);
  wire(byId('enableTvModeBtn'), 'click', () => {
    setTvMode(true);
    closeCastModal();
    if (typeof showToast === 'function') {
      showToast('TV mode on \u2014 mirror this screen with AirPlay or Cast tab.', 'info', 4500);
    }
  });
  wire(castModal, 'click', (e) => {
    if (e.target === castModal) closeCastModal();
  });

  // Skip / previous exercise buttons (overflow)
  wire(byId('overflowSkipBtn'), 'click', () => { closeOverflow(); skipCurrentExercise(); });
  wire(byId('overflowPrevBtn'), 'click', () => { closeOverflow(); goBackExercise(); });

  // Quit workout sheet
  const quitWorkoutModal = byId('quitWorkoutModal');
  const quitWorkoutPanel = byId('quitWorkoutPanel');
  const quitWorkoutDesc = byId('quitWorkoutDesc');
  const quitSaveBtn = byId('quitSaveBtn');
  const quitSaveSub = byId('quitSaveSub');
  const quitDiscardBtn = byId('quitDiscardBtn');
  const quitKeepGoingBtn = byId('quitKeepGoingBtn');
  const quitWorkoutStatus = byId('quitWorkoutStatus');
  const closeQuitWorkout = byId('closeQuitWorkout');

  function setQuitButtonsDisabled(disabled) {
    if (quitSaveBtn) {
      quitSaveBtn.disabled = disabled || !QuitWorkout.quitOptions(sessionExercises).canSave;
      quitSaveBtn.setAttribute('aria-disabled', String(quitSaveBtn.disabled));
    }
    if (quitDiscardBtn) quitDiscardBtn.disabled = disabled;
    if (quitKeepGoingBtn) quitKeepGoingBtn.disabled = disabled;
  }

  function syncQuitSheet() {
    if (!quitWorkoutDesc) return;
    const { done, total } = QuitWorkout.quitOptions(sessionExercises);
    if (done === 0) {
      quitWorkoutDesc.textContent = "You haven't finished any sets yet.";
    } else {
      quitWorkoutDesc.textContent = `You've finished ${done} of ${total} sets.`;
    }
    const canSave = done > 0;
    if (quitSaveSub) {
      if (canSave) {
        quitSaveSub.textContent = currentUser
          ? `Saves ${done} set${done === 1 ? '' : 's'} to History and marks this day done.`
          : 'Marks this day done on this device. Sign in to save to History.';
      } else {
        quitSaveSub.textContent = 'No sets finished yet';
      }
    }
    if (quitSaveBtn) {
      quitSaveBtn.disabled = !canSave;
      quitSaveBtn.setAttribute('aria-disabled', String(!canSave));
    }
    if (quitWorkoutStatus) quitWorkoutStatus.classList.add('hidden');
  }

  function openQuitSheet(fromOverflow) {
    closeDemoView({ restoreFocus: false });
    if (!quitWorkoutModal) return;
    if (phase !== 'work' && phase !== 'rest') return;

    stopSpeech();

    // Track whether we auto-pause; carry over overflow's auto-pause state.
    quitAutoPaused = false;
    if (!isPaused && (phase === 'work' || phase === 'rest')) {
      quitAutoPaused = true;
      pauseWorkout(true);
    }
    if (fromOverflow && autoPaused && overflowWasPaused === false) {
      // overflow already auto-paused for us; keep going should resume.
      quitAutoPaused = true;
    }

    quitSheetOpen = true;
    document.body.classList.add('quit-sheet-open');
    quitOpener = document.activeElement;
    syncQuitSheet();
    quitWorkoutModal.classList.remove('hidden');

    if (typeof initModal === 'function') {
      if (quitInitModalCleanup) { try { quitInitModalCleanup(); } catch { /* ignore */ } }
      quitWorkoutModal._onClose = keepGoing;
      quitInitModalCleanup = initModal(quitWorkoutModal);
    }
    if (quitKeepGoingBtn) {
      try { quitKeepGoingBtn.focus(); } catch { /* ignore */ }
    }
  }

  function closeQuitSheet() {
    quitSheetOpen = false;
    document.body.classList.remove('quit-sheet-open');
    if (quitWorkoutModal) quitWorkoutModal.classList.add('hidden');
    if (typeof quitInitModalCleanup === 'function') {
      try { quitInitModalCleanup(); } catch { /* ignore */ }
      quitInitModalCleanup = null;
    }
    const opener = quitOpener;
    quitOpener = null;
    return opener;
  }

  function keepGoing() {
    const opener = closeQuitSheet();
    if (quitAutoPaused) {
      resumeWorkout();
    }
    if (opener && typeof opener.focus === 'function') {
      try { opener.focus(); } catch { /* ignore */ }
    }
  }

  async function onQuitSave() {
    const opts = QuitWorkout.quitOptions(sessionExercises);
    if (!opts.canSave) return;
    const decision = QuitWorkout.quitDecision('save', sessionExercises);
    if (!decision.post && !decision.markComplete) {
      // 0-done treated as discard
      onQuitDiscard();
      return;
    }

    let savedToServer = false;
    if (decision.post && currentUser) {
      setQuitButtonsDisabled(true);
      if (quitWorkoutStatus) {
        quitWorkoutStatus.textContent = 'Saving…';
        quitWorkoutStatus.className = 'text-sm text-gray-600 mt-3';
        quitWorkoutStatus.classList.remove('hidden');
      }
      const payload = QuitWorkout.buildPartialSessionPayload({
        sessionExercises,
        planName: sessionPlanName,
        savedPlanId: resolveSavedPlanId(),
        week: selectedWeek,
        dayIndex: selectedDayIndex,
        startTime,
        now: Date.now(),
        isPaused,
        pauseStartTime
      });
      if (!payload) {
        setQuitButtonsDisabled(false);
        if (quitWorkoutStatus) {
          quitWorkoutStatus.textContent = "Couldn't save — no finished sets.";
          quitWorkoutStatus.className = 'text-sm text-red-600 mt-3';
          quitWorkoutStatus.classList.remove('hidden');
        }
        return;
      }
      try {
        await postSessionPayload(payload);
        sessionSaved = true;
        savedToServer = true;
      } catch (err) {
        setQuitButtonsDisabled(false);
        if (quitWorkoutStatus) {
          quitWorkoutStatus.textContent = `Couldn't save to History (${err.message}). Try again, discard, or keep going.`;
          quitWorkoutStatus.className = 'text-sm text-red-600 mt-3';
          quitWorkoutStatus.classList.remove('hidden');
        }
        return;
      }
    }

    if (decision.markComplete) {
      markDayCompleted();
    }
    await teardownSession();
    const msg = savedToServer
      ? `Workout saved: ${opts.done} set${opts.done === 1 ? '' : 's'}.`
      : 'Marked done on this device. Sign in to keep History.';
    if (typeof showToast === 'function') showToast(msg, savedToServer ? 'success' : 'info');
  }

  async function onQuitDiscard() {
    await teardownSession();
    if (typeof showToast === 'function') showToast('Workout discarded.', 'info');
    try { window.location.href = '/'; } catch { /* ignore */ }
  }

  wire(byId('workQuitBtn'), 'click', () => openQuitSheet(false));
  wire(byId('restQuitBtn'), 'click', () => openQuitSheet(false));
  wire(byId('overflowQuitBtn'), 'click', () => {
    if (overflowModal) overflowModal.classList.add('hidden');
    openQuitSheet(true);
  });
  wire(closeQuitWorkout, 'click', keepGoing);
  wire(quitKeepGoingBtn, 'click', keepGoing);
  wire(quitSaveBtn, 'click', onQuitSave);
  wire(quitDiscardBtn, 'click', onQuitDiscard);
  if (quitWorkoutModal) {
    wire(quitWorkoutModal, 'click', (e) => {
      if (e.target === quitWorkoutModal) keepGoing();
    });
  }
  if (quitWorkoutPanel) {
    wire(quitWorkoutPanel, 'click', (e) => {
      const Overflow = OverflowSettings || window.OverflowSettings;
      const policy = Overflow && Overflow.overflowEventPolicy('panel', 'click');
      if (!policy || policy.stopPropagation) e.stopPropagation();
    });
  }

  wire(closeMovesListBtn, 'click', closeMovesList);
  wire(movesListModal, 'click', (e) => {
    if (e.target === movesListModal) closeMovesList();
  });
  wire(byId('analyzeBtn'), 'click', openAnalyze);
  wire(byId('editWorkoutBtn'), 'click', openEditWorkout);
  wire(byId('editWorkoutDoneBtn'), 'click', () => closeEditWorkout());
  wire(byId('closeAnalyze'), 'click', closeAnalyzeModal);
  wire(byId('analyzeModal'), 'click', (e) => {
    if (e.target === byId('analyzeModal')) closeAnalyzeModal();
  });
  wire(daySelect, 'change', (e) => {
    userPickedDay = true;
    renderDayPreview(e);
  });
  wire(byId('seeDemoBtn'), 'click', openDemoView);
  wire(byId('demoBackBtn'), 'click', () => closeDemoView());
  wire(byId('demoCloseBtn'), 'click', () => closeDemoView());

  // Full-screen demo and workout editor history navigation
  wire(window, 'popstate', handleRunnerPopstate);

  // Space / Enter: skip work/rest
  wire(document, 'keydown', (e) => {
    if (e.code !== 'Space' && e.code !== 'Enter') return;
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (demoViewOpen) return;
    if (overflowModal && !overflowModal.classList.contains('hidden')) return;
    if (byId('weightSheetModal') && !byId('weightSheetModal').classList.contains('hidden')) return;
    if (quitWorkoutModal && !quitWorkoutModal.classList.contains('hidden')) return;
    if (phase === 'work') {
      e.preventDefault();
      completeSet(true);
    } else if (phase === 'rest') {
      e.preventDefault();
      endRest();
    }
  });

  // Escape closes the overflow modal, quit sheet, or demo view
  wire(document, 'keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (editWorkoutOpen) {
      closeEditWorkout();
      return;
    }
    if (demoViewOpen) {
      closeDemoView();
      return;
    }
    if (overflowModal && !overflowModal.classList.contains('hidden')) closeOverflow();
    if (quitWorkoutModal && !quitWorkoutModal.classList.contains('hidden')) keepGoing();
  });

  // Working-weight sheet on Start
  const weightSheetModal = byId('weightSheetModal');
  wire(byId('weightSheetClose'), 'click', () => closeWeightSheet(true));
  wire(byId('weightSheetSkip'), 'click', () => proceedAfterWeightSheet(true));
  wire(byId('weightSheetContinue'), 'click', () => proceedAfterWeightSheet(false));
  wire(weightSheetModal, 'click', (e) => {
    if (e.target === weightSheetModal) closeWeightSheet(true); // close without starting
  });
  wire(document, 'keydown', (e) => {
    if (e.key === 'Escape' && weightSheetModal && !weightSheetModal.classList.contains('hidden')) {
      closeWeightSheet(true);
    }
  });

  // Restore dark-mode from storage
  if (localStorage.getItem('runnerHighContrast') === '1') {
    try {
      document.body.classList.add('high-contrast');
      if (contrastBtn) {
        contrastBtn.classList.add('bg-blue-100');
        contrastBtn.setAttribute('aria-pressed', 'true');
        contrastBtn.title = 'Dark mode on (tap for light)';
      }
      const themeMeta = document.querySelector('meta[name="theme-color"]');
      if (themeMeta) themeMeta.setAttribute('content', '#0b0f14');
    } catch (e) { /* ignore */ }
  }
  if (typeof window.syncContrastLabel === 'function') window.syncContrastLabel();

  // Tone / voice cue toggles — no async dependency, init synchronously
  try { initTonesToggle(); } catch (e) { /* ignore */ }
  try { initVoiceCuesToggle(); } catch (e) { /* ignore */ }

  // Measure the fixed bottom control bar so work/rest screens can pad exactly.
  try {
    const setRunnerBarHeight = () => {
      const restControls = document.getElementById('restControls');
      const workControls = document.querySelector('.runner-work-controls');
      const h = Math.max(
        restControls ? restControls.offsetHeight : 0,
        workControls ? workControls.offsetHeight : 0,
        76
      );
      document.documentElement.style.setProperty('--runner-bar-h', h + 'px');
    };
    setRunnerBarHeight();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(setRunnerBarHeight);
      const restControls = document.getElementById('restControls');
      const workControls = document.querySelector('.runner-work-controls');
      if (restControls) ro.observe(restControls);
      if (workControls) ro.observe(workControls);
    }
    window.addEventListener('resize', setRunnerBarHeight);
  } catch { /* ignore */ }
});

async function initAsyncSetup() {
  // Load the plan FIRST. A plan from localStorage is read synchronously and
  // populates the day dropdown immediately — this must NOT wait on any
  // network call. Previously this ran after await initGlobalAuth(), so a
  // hanging /api/auth/me fetch (slow iPhone) left the dropdown empty.
  try {
    await loadPlan();
  } catch (e) { /* keep UI alive; loadPlan shows its own error UI */ }

  try {
    await initGlobalAuth();
  } catch { /* ignore */ }
  currentUser = window.currentUser;
  if (userLabel && currentUser) userLabel.textContent = currentUser;
  if (currentUser) retryUnsyncedPlanEdit();

  // Prefill working weights from last session now that auth is known
  fetchLastLoadsIfSignedIn();

  // With auth known, re-run day selection so saved plans can merge server
  // completion history (cross-device). populateDaySelect already ran above.
  try {
    await defaultToNextWorkoutDay();
  } catch { /* ignore */ }

  checkForResumableSession();
  // Warm speech voices (Chrome loads async)
  if (window.speechSynthesis) {
    window.speechSynthesis.getVoices();
    window.speechSynthesis.onvoiceschanged = () => window.speechSynthesis.getVoices();
  }

  // Initialize focus traps on runner modals (quit sheet manages its own trap on open)
  document.querySelectorAll('[role="dialog"][aria-modal="true"]').forEach(modal => {
    if (modal.id === 'quitWorkoutModal') return;
    modal._onClose = function() { modal.classList.add('hidden'); };
    if (typeof initModal === 'function') initModal(modal);
  });
}

async function loadUserPreferences() {
  try {
    let style = localStorage.getItem('runnerMusicStyle') || '';
    let volume = parseInt(localStorage.getItem('runnerMusicVolume') || '', 10);

    try {
      const res = await fetch('/api/user/preferences', { credentials: 'include' });
      if (res.ok) {
        const prefs = await res.json();
        if (prefs.defaultMusicStyle) style = prefs.defaultMusicStyle;
        else if (prefs.defaultMusic) style = 'drive';
        else if (!style) style = 'off';
        if (Number.isFinite(prefs.defaultVolume)) volume = prefs.defaultVolume;
      }
    } catch { /* offline / signed out */ }

    if (!style) style = 'drive';
    if (!Number.isFinite(volume)) volume = 35;

    setMusicStyleUI(style);
    lastAppliedMusicStyle = style || 'off';
    document.getElementById('volumeSlider').value = volume;
    document.getElementById('volumeValue').textContent = volume + '%';
    musicEngine.setBaseVolume(volume / 100);
    musicEngine.setStyle(style);
    const Coexist = getAudioCoexistence();
    const desired = Coexist && typeof Coexist.desiredAudioSessionType === 'function'
      ? Coexist.desiredAudioSessionType(style)
      : (style === 'device' || style === 'off' ? 'ambient' : null);
    if (desired && Coexist && typeof Coexist.probeAndApplyAudioSession === 'function') {
      Coexist.probeAndApplyAudioSession(desired);
    }
  } catch {
    // ignore
  }
}

function setMusicStyleUI(style) {
  const s = style || 'off';
  if (musicStyleSelect) musicStyleSelect.value = s;
  if (musicStyleActive) musicStyleActive.value = s;
  if (musicToggle) musicToggle.checked = s !== 'off' && s !== 'device';
  if (deviceMusicHint) deviceMusicHint.classList.toggle('hidden', s !== 'device');
  if (deviceMusicHintActive) deviceMusicHintActive.classList.toggle('hidden', s !== 'device');
  if (deviceVoiceHint) deviceVoiceHint.classList.toggle('hidden', s !== 'device');
  if (deviceVoiceHintActive) deviceVoiceHintActive.classList.toggle('hidden', s !== 'device');
  const ringerLine = 'Beeps follow your ringer switch.';
  if (musicStyleHint) {
    let base = s === 'device'
      ? 'Beeps may briefly interrupt/duck Spotify; voice more likely to pause — leave Voice off for best coexistence.'
      : s === 'off'
        ? 'Music off. You can turn a style on during the session.'
        : 'Built-in playlist will start when you begin the workout.';
    if (s === 'off') base += ' ' + ringerLine;
    musicStyleHint.textContent = base;
  }
  [deviceMusicHint, deviceMusicHintActive].forEach(el => {
    if (!el) return;
    let ringerSpan = el.querySelector('.device-ringer-hint');
    if (s === 'device' && !ringerSpan) {
      ringerSpan = document.createElement('span');
      ringerSpan.className = 'device-ringer-hint';
      ringerSpan.textContent = ' ' + ringerLine;
      el.appendChild(ringerSpan);
    } else if (s !== 'device' && ringerSpan) {
      ringerSpan.remove();
    }
  });
}

function onMusicStyleChange() {
  const prev = lastAppliedMusicStyle;
  const style = musicStyleSelect?.value || 'off';
  setMusicStyleUI(style);
  applyMusicStyleCoexistence(prev, style);
  const Overflow = OverflowSettings || window.OverflowSettings;
  if (Overflow) {
    Overflow.persistMusicStyle(style, localStorage, (s) => {
      if (musicEngine) musicEngine.setStyle(s);
    });
  } else {
    if (musicEngine) musicEngine.setStyle(style);
    try { localStorage.setItem('runnerMusicStyle', style); } catch { /* ignore */ }
  }
}

function onMusicStyleActiveChange() {
  const prev = lastAppliedMusicStyle;
  const style = musicStyleActive?.value || 'off';
  setMusicStyleUI(style);
  applyMusicStyleCoexistence(prev, style);
  const Overflow = OverflowSettings || window.OverflowSettings;
  const applyStyle = (s) => {
    if (musicEngine) {
      musicEngine.setStyle(s);
      if (s === 'off' || s === 'device') {
        musicEngine.stop();
      } else if (phase === 'work' || phase === 'rest') {
        musicEngine.start();
      }
    }
  };
  if (Overflow) Overflow.persistMusicStyle(style, localStorage, applyStyle);
  else {
    applyStyle(style);
    try { localStorage.setItem('runnerMusicStyle', style); } catch { /* ignore */ }
  }
  updateMusicButton();
}

function currentMusicStyle() {
  return musicStyleActive?.value || musicStyleSelect?.value || 'off';
}

function shouldAutoStartMusic() {
  const s = currentMusicStyle();
  return s !== 'off' && s !== 'device';
}

/** Last style applied via UI/change handlers (for device transition detection). */
let lastAppliedMusicStyle = 'off';

function getAudioCoexistence() {
  return AudioCoexistence || window.AudioCoexistence || null;
}

function shouldArmSilentKeepAlive() {
  const Coexist = getAudioCoexistence();
  if (!Coexist || typeof Coexist.shouldUseSilentKeepAlive !== 'function') return true;
  return Coexist.shouldUseSilentKeepAlive({
    musicStyle: currentMusicStyle(),
    tonesEnabled: tonesEnabled()
  });
}

function preferVoiceOffForDevice() {
  const Overflow = OverflowSettings || window.OverflowSettings;
  const pair = { setup: voiceCuesToggle, overflow: voiceCuesToggleActive };
  if (Overflow && typeof Overflow.persistVoiceCues === 'function') {
    Overflow.persistVoiceCues(false, localStorage, pair, stopSpeech);
  } else {
    try { localStorage.setItem('runnerVoiceCues', '0'); } catch { /* ignore */ }
    if (voiceCuesToggle) voiceCuesToggle.checked = false;
    if (voiceCuesToggleActive) voiceCuesToggleActive.checked = false;
    stopSpeech();
  }
  syncCueToggles();
}

/**
 * On enter device or off: prefer ambient audioSession, turn voice off once when
 * entering device, stop silent oscillator for non-built-in styles. Leaving device
 * does not force voice back on.
 */
function applyMusicStyleCoexistence(prevStyle, nextStyle) {
  const Coexist = getAudioCoexistence();
  const prev = prevStyle || 'off';
  const next = nextStyle || 'off';
  lastAppliedMusicStyle = next;
  const desired = Coexist && typeof Coexist.desiredAudioSessionType === 'function'
    ? Coexist.desiredAudioSessionType(next)
    : (next === 'device' || next === 'off' ? 'ambient' : null);
  if (desired && Coexist && typeof Coexist.probeAndApplyAudioSession === 'function') {
    Coexist.probeAndApplyAudioSession(desired);
  }
  if (next === 'device') {
    if (Coexist && typeof Coexist.shouldPreferVoiceOffOnDeviceTransition === 'function'
        ? Coexist.shouldPreferVoiceOffOnDeviceTransition(prev, next)
        : (next === 'device' && prev !== 'device')) {
      preferVoiceOffForDevice();
    }
  }
  if (!shouldArmSilentKeepAlive()) stopSilentAudioKeepAlive();
}

function readLocalWorkoutPlan() {
  try {
    const raw = localStorage.getItem('workoutPlan');
    if (!raw) return null;
    const plan = JSON.parse(raw);
    return plan && typeof plan === 'object' ? plan : null;
  } catch {
    return null;
  }
}

function planJsonForServer(plan) {
  const clean = { ...plan };
  delete clean.unsynced;
  delete clean.unsyncedAt;
  delete clean.unsyncedPlanId;
  return JSON.stringify(clean);
}

function unsyncedLocalPlanFor(savedPlanId) {
  const local = readLocalWorkoutPlan();
  if (!local || local.unsynced !== true || !local.unsyncedAt || savedPlanId == null) return null;
  let pendingId = local.unsyncedPlanId;
  if (pendingId == null) {
    try { pendingId = localStorage.getItem('workoutPlanSavedId'); } catch { /* ignore */ }
  }
  // A pending edit is newer than the last server copy confirmed by this device.
  return String(pendingId) === String(savedPlanId) ? local : null;
}

function nextPlanEditTimestamp() {
  lastPlanEditTimestampMs = Math.max(Date.now(), lastPlanEditTimestampMs + 1);
  return new Date(lastPlanEditTimestampMs).toISOString();
}

function storeUnsyncedLocalPlan(planJson, savedPlanId, editedAt) {
  const local = JSON.parse(planJson);
  local.unsynced = true;
  local.unsyncedAt = editedAt;
  local.unsyncedPlanId = savedPlanId;
  localStorage.setItem('workoutPlan', JSON.stringify(local));
  if (currentPlan) {
    currentPlan.unsynced = true;
    currentPlan.unsyncedAt = editedAt;
    currentPlan.unsyncedPlanId = savedPlanId;
  }
}

function clearUnsyncedLocalPlan(savedPlanId, editedAt) {
  const local = unsyncedLocalPlanFor(savedPlanId);
  if (!local || local.unsyncedAt !== editedAt) return;
  delete local.unsynced;
  delete local.unsyncedAt;
  delete local.unsyncedPlanId;
  try { localStorage.setItem('workoutPlan', JSON.stringify(local)); } catch { /* ignore */ }
  if (currentPlan?.unsyncedAt === editedAt && String(currentPlan.unsyncedPlanId) === String(savedPlanId)) {
    delete currentPlan.unsynced;
    delete currentPlan.unsyncedAt;
    delete currentPlan.unsyncedPlanId;
  }
}

async function loadPlan() {
  const params = new URLSearchParams(window.location.search);
  const planId = params.get('planId');

  if (planId) {
    currentSavedPlanId = parseInt(planId, 10);
    try {
      const res = await fetch(`/api/plans/${planId}`, { credentials: 'include' });
      if (!res.ok) throw new Error('Could not load saved plan. Make sure you are signed in.');
      const serverPlan = await res.json();
      currentPlan = unsyncedLocalPlanFor(currentSavedPlanId) || serverPlan;
      try {
        localStorage.setItem('workoutPlanSavedId', String(currentSavedPlanId));
      } catch { /* ignore */ }
    } catch (err) {
      currentPlan = unsyncedLocalPlanFor(currentSavedPlanId);
      if (!currentPlan) {
        showLoadError(err.message);
        return;
      }
    }
  } else {
    // Check for a saved plan ID in localStorage (set by runPlan or saveCurrentPlan)
    const savedId = localStorage.getItem('workoutPlanSavedId');
    if (savedId) {
      try {
        const res = await fetch(`/api/plans/${savedId}`, { credentials: 'include' });
        if (!res.ok) throw new Error('Could not load saved plan.');
        const serverPlan = await res.json();
        currentSavedPlanId = parseInt(savedId, 10);
        currentPlan = unsyncedLocalPlanFor(currentSavedPlanId) || serverPlan;
      } catch {
        // Fall through to a pending edit or the regular localStorage plan.
        currentPlan = unsyncedLocalPlanFor(parseInt(savedId, 10)) || currentPlan;
      }
    }
    if (!currentPlan) {
      const saved = localStorage.getItem('workoutPlan');
      if (saved) {
        try {
          currentPlan = JSON.parse(saved);
        } catch {
          showNoPlanState();
          return;
        }
      } else {
        showNoPlanState();
        return;
      }
    }
    // Bare URL / API fail: still bind saved plan id from store so migrate, dual-write,
    // and History session merge work (home card already uses workoutPlanSavedId).
    if (currentSavedPlanId == null) {
      const fromStore = resolveSavedPlanId();
      if (fromStore != null) currentSavedPlanId = fromStore;
    }
  }

  // Inject warm-up / cool-down if this plan was saved without them
  if (typeof WorkoutMobility !== 'undefined' && currentPlan) {
    if (WorkoutMobility.ensurePlanMobility(currentPlan)) {
      try {
        if (!planId) localStorage.setItem('workoutPlan', JSON.stringify(currentPlan));
      } catch { /* ignore */ }
    }
  }

  populateDaySelect();
  // Migrate gen→saved completions before daySelect default (same as app.js on save).
  // Prefer gen+saved union via loadCompletedSetForPlan inside defaultToNextWorkoutDay.
  if (currentSavedPlanId && typeof NextWorkout !== 'undefined' && NextWorkout.migrateGenCompletionsToSaved) {
    const generatedAt = resolvePlanGeneratedAt();
    if (generatedAt && currentPlan && !currentPlan.generatedAt) {
      currentPlan.generatedAt = generatedAt;
    }
    // Always migrate with real timestamp source (plan JSON and/or localStorage workoutPlan).
    NextWorkout.migrateGenCompletionsToSaved({ generatedAt, savedPlanId: currentSavedPlanId }, localStorage);
  }
  await defaultToNextWorkoutDay();

  renderDayPreview();
  if (currentUser) retryUnsyncedPlanEdit();
}

function showLoadError(message) {
  loadError.textContent = message;
  loadError.classList.remove('hidden');
  startBtn.disabled = true;
  startBtn.classList.add('opacity-50', 'cursor-not-allowed');
}

function showNoPlanState() {
  noPlanState.classList.remove('hidden');
  startBtn.classList.add('hidden');
  document.getElementById('daySelect').closest('div.mb-4').classList.add('hidden');
  document.getElementById('dayPreview').classList.add('hidden');
  document.getElementById('setupHeading').classList.add('hidden');
  document.getElementById('setupIntro').classList.add('hidden');
  document.getElementById('setupMusic').classList.add('hidden');
}

function populateDaySelect() {
  daySelect.innerHTML = '';
  let hasWorkout = false;

  currentPlan.plan.forEach(week => {
    week.days.forEach((day, idx) => {
      if (day.type !== 'workout') return;
      hasWorkout = true;
      const option = document.createElement('option');
      option.value = JSON.stringify({ week: week.week, dayIndex: (typeof NextWorkout !== 'undefined' ? NextWorkout.canonicalDayIndex(day, idx) : (day.dayIndex ?? day.DayIndex ?? idx)), arrayIndex: idx });
      const summary = typeof WorkoutMobility !== 'undefined'
        ? WorkoutMobility.dayMobilitySummary(day)
        : '';
      const styleTag = day.sessionStyle === 'hiit' ? 'HIIT · ' : (day.sessionStyle === 'strength' ? 'Strength · ' : '');
      option.textContent = `Week ${week.week} - ${day.day} (${styleTag}${day.focus || 'Training'})${summary ? ' · ' + summary : ''}`;
      daySelect.appendChild(option);
    });
  });

  if (!hasWorkout) {
    showLoadError('This plan has no workout days to run.');
  }
}


/** Prefer in-memory currentSavedPlanId; else localStorage.workoutPlanSavedId (bare PWA Run). */
function resolveSavedPlanId() {
  if (currentSavedPlanId != null && currentSavedPlanId !== '') {
    const n = Number(currentSavedPlanId);
    if (Number.isFinite(n)) return n;
  }
  try {
    const raw = localStorage.getItem('workoutPlanSavedId');
    if (raw == null || raw === '') return null;
    const n = parseInt(raw, 10);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

function completedDaysKey() {
  if (typeof NextWorkout !== 'undefined') {
    return NextWorkout.completedStorageKey({
      savedPlanId: currentSavedPlanId,
      generatedAt: currentPlan?.generatedAt
    });
  }
  const id = currentSavedPlanId ? 'saved-' + currentSavedPlanId : 'gen-' + (currentPlan?.generatedAt || 'unknown');
  return 'runnerCompleted_' + id;
}

function resolvePlanGeneratedAt() {
  if (typeof NextWorkout !== 'undefined' && NextWorkout.resolveGeneratedAt) {
    return NextWorkout.resolveGeneratedAt(currentPlan, localStorage);
  }
  if (currentPlan?.generatedAt) return currentPlan.generatedAt;
  try {
    const raw = localStorage.getItem('workoutPlan');
    return raw ? JSON.parse(raw).generatedAt : null;
  } catch { return null; }
}

function getCompletedDayKeys() {
  if (typeof NextWorkout !== 'undefined') {
    const generatedAt = resolvePlanGeneratedAt();
    if (generatedAt && currentPlan && !currentPlan.generatedAt) {
      currentPlan.generatedAt = generatedAt;
    }
    let storeSavedId = null;
    try { storeSavedId = localStorage.getItem('workoutPlanSavedId'); } catch { /* ignore */ }
    // Prefer loadCompletedSetForPlan (gen+saved union) when storage id matches runner plan.
    if (NextWorkout.loadCompletedSetForPlan && currentPlan
        && (currentSavedPlanId == null || storeSavedId == null
          || String(storeSavedId) === String(currentSavedPlanId))) {
      const set = NextWorkout.loadCompletedSetForPlan(currentPlan, localStorage);
      // Also merge currentSavedPlanId key when store id was null but runner has one
      if (currentSavedPlanId != null && NextWorkout.readCompletedKeys) {
        for (const k of NextWorkout.readCompletedKeys({
          savedPlanId: currentSavedPlanId,
          generatedAt
        }, localStorage)) set.add(k);
      }
      return set;
    }
    if (NextWorkout.readCompletedKeys) {
      return NextWorkout.readCompletedKeys({
        savedPlanId: currentSavedPlanId,
        generatedAt
      }, localStorage);
    }
  }
  try {
    return new Set(JSON.parse(localStorage.getItem(completedDaysKey()) || '[]'));
  } catch {
    return new Set();
  }
}

function markDayCompleted() {
  if (selectedWeek == null || selectedDayIndex == null) return;
  const key = selectedWeek + ':' + selectedDayIndex;
  const set = getCompletedDayKeys();
  set.add(key);
  const generatedAt = resolvePlanGeneratedAt();
  if (generatedAt && currentPlan && !currentPlan.generatedAt) {
    try { currentPlan.generatedAt = generatedAt; } catch { /* ignore */ }
  }
  // Dual-write: saved-<id> when known, keep gen-<ts> in sync when timestamp known.
  if (typeof NextWorkout !== 'undefined' && NextWorkout.writeCompletedKeys) {
    NextWorkout.writeCompletedKeys(set, {
      savedPlanId: resolveSavedPlanId(),
      generatedAt
    }, localStorage);
  } else {
    try {
      localStorage.setItem(completedDaysKey(), JSON.stringify([...set]));
    } catch { /* ignore */ }
  }
}

async function defaultToNextWorkoutDay() {
  // Never override a real user choice in #daySelect.
  if (userPickedDay) return;
  if (!currentPlan || !currentPlan.plan) return;

  const NW = typeof NextWorkout !== 'undefined' ? NextWorkout : null;

  // Capture URL deep-link once before anything strips it, then reuse on the
  // post-auth second run so both calls resolve the same target.
  if (!capturedUrlReady) {
    const params = new URLSearchParams(window.location.search);
    capturedUrlWeek = params.get('week');
    capturedUrlDayIndex = params.get('dayIndex');
    capturedUrlReady = true;
  }

  const planIdForSessions = resolveSavedPlanId();

  function pick(sessions) {
    if (!NW || !NW.resolveNextWorkoutDay) return null;
    return NW.resolveNextWorkoutDay({
      plan: currentPlan,
      planId: planIdForSessions,
      sessions,
      urlWeek: capturedUrlWeek,
      urlDayIndex: capturedUrlDayIndex,
      storage: localStorage
    });
  }

  function apply(found) {
    if (!found) return false;
    const optionValues = [...daySelect.options].map(o => o.value);
    let matched = null;
    if (NW && NW.matchDaySelectOption) {
      matched = NW.matchDaySelectOption(optionValues, found);
    } else {
      const encoded = JSON.stringify(found);
      if (optionValues.includes(encoded)) matched = encoded;
    }
    if (matched) {
      daySelect.value = matched;
      return true;
    }
    if (!daySelectMatchWarned) {
      console.warn('defaultToNextWorkoutDay: could not match daySelect option for', found, 'optionCount=', daySelect.options.length);
      daySelectMatchWarned = true;
    }
    return false;
  }

  // Synchronous local selection BEFORE any await so Start never reads options[0]
  // while a network fetch is in flight.
  const localFound = pick(cachedRunnerSessions);
  if (localFound) {
    apply(localFound);
    stripWeekDayIndexFromLocation();
  } else if (!daySelect.value && daySelect.options.length) {
    daySelect.value = daySelect.options[0].value;
  }

  // Merge server history for saved plans (cross-device) and refine the default
  // if it changed. The synchronous selection above is already correct for local
  // data, so the UI is never left on Monday while this fetch runs.
  if (currentUser && planIdForSessions != null) {
    try {
      const res = await fetch('/api/runner/sessions', { credentials: 'include' });
      if (res.ok) {
        const sessions = await res.json();
        cachedRunnerSessions = sessions;
        if (!userPickedDay) {
          const refined = pick(sessions);
          if (refined && (!localFound || refined.week !== localFound.week || refined.dayIndex !== localFound.dayIndex)) {
            apply(refined);
            stripWeekDayIndexFromLocation();
          }
        }
      }
    } catch { /* ignore */ }
  }
}

/** After daySelect default applied once, drop week/dayIndex so reopen does not stick. Keep planId. */
function stripWeekDayIndexFromLocation() {
  try {
    const params = new URLSearchParams(window.location.search);
    if (!params.has('week') && !params.has('dayIndex')) return;
    let qs;
    if (typeof NextWorkout !== 'undefined' && NextWorkout.stripWeekDayIndexFromSearch) {
      qs = NextWorkout.stripWeekDayIndexFromSearch(window.location.search);
    } else {
      params.delete('week');
      params.delete('dayIndex');
      qs = params.toString();
    }
    window.history.replaceState({}, '', qs ? `${window.location.pathname}?${qs}` : window.location.pathname);
  } catch { /* ignore */ }
}

function checkForResumableSession() {
  const params = new URLSearchParams(window.location.search);
  const setupMode = params.get('setup') === '1';
  // Strip only setup flag so a later refresh can still auto-resume; keep planId etc.
  if (setupMode) {
    params.delete('setup');
    const qs = params.toString();
    window.history.replaceState({}, '', qs ? `${window.location.pathname}?${qs}` : window.location.pathname);
  }

  const saved = localStorage.getItem('workoutSession');
  if (!saved) return;
  let raw;
  try { raw = JSON.parse(saved); } catch {
    if (resumeBanner) resumeBanner.classList.remove('hidden');
    return;
  }
  const inProgress = (raw.phase === 'work' || raw.phase === 'rest')
    && Array.isArray(raw.sessionExercises) && raw.sessionExercises.length;
  if (inProgress) {
    if (setupMode) {
      // From planner/dashboard/saved-plan: show resume banner, do not auto-resume
      if (resumeBanner) resumeBanner.classList.remove('hidden');
    } else {
      // Refresh mid-workout, PWA, bottom-nav: auto-resume
      resumeSession();
    }
    return;
  }
  if (resumeBanner) resumeBanner.classList.remove('hidden');
}

// -------------------------- Working weight (kg canonical, UI follows body-weight unit) --------------------------

const WEIGHT_UNIT_KEY = 'workoutWeightUnit';

function getRunnerWeightUnit() {
  try {
    return localStorage.getItem(WEIGHT_UNIT_KEY) === 'lb' ? 'lb' : 'kg';
  } catch {
    return 'kg';
  }
}

function displayWeightToKg(raw, unit) {
  const parse = (Engine && typeof Engine.parseWorkingWeightKg === 'function')
    ? Engine.parseWorkingWeightKg
    : (v) => {
        const n = parseFloat(v);
        return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
      };
  const n = parse(raw);
  if (n == null) return null;
  if ((unit || getRunnerWeightUnit()) === 'lb') {
    return Math.round(n * 0.45359237 * 100) / 100;
  }
  return n;
}

function formatWorkingWeightLabel(kg) {
  if (kg == null || !(kg > 0)) return '';
  const unit = getRunnerWeightUnit();
  const value = unit === 'lb' ? Math.round(kg * 2.20462 * 10) / 10 : Math.round(kg * 10) / 10;
  const decimals = Number.isInteger(value) ? 0 : 1;
  return `${value.toFixed(decimals)} ${unit}`;
}

function catalogEquipmentFor(ex) {
  const cat = previewCache && ex && previewCache[ex.id];
  if (ex && ex.equipment && ex.equipment.length) return ex.equipment;
  return (cat && cat.equipment) || [];
}

function readPreviewWorkingWeights() {
  const unit = getRunnerWeightUnit();
  const byIndex = {};
  document.querySelectorAll('[data-working-weight-index]').forEach(input => {
    const idx = parseInt(input.getAttribute('data-working-weight-index'), 10);
    if (!Number.isFinite(idx)) return;
    byIndex[idx] = displayWeightToKg(input.value, unit);
  });
  return byIndex;
}

// -------------------------- Day preview + analyze --------------------------

function previewSelectedDay() {
  if (!daySelect.value || !currentPlan) return null;
  let selection;
  try { selection = JSON.parse(daySelect.value); } catch { return null; }
  const week = currentPlan.plan.find(w => w.week === selection.week);
  if (!week) return null;
  return (selection.arrayIndex != null ? week.days[selection.arrayIndex] : null)
    || week.days.find(d => d.dayIndex === selection.dayIndex)
    || week.days[selection.dayIndex];
}

function dayEquipmentNames(day) {
  const used = new Set();
  (day.exercises || []).forEach(ex => {
    const cat = previewCache && previewCache[ex.id];
    (cat?.equipment || ex.equipment || []).forEach(e => used.add(e));
  });
  const names = { bodyweight: 'Bodyweight', barbell: 'Barbell', dumbbells: 'Dumbbells', kettlebell: 'Kettlebell', bench: 'Bench', cable: 'Cable machine', 'ez-bar': 'EZ bar', 'foam-roller': 'Foam roller', 'pull-up-bar': 'Pull-up bar', bands: 'Bands', machine: 'Machine', 'medicine-ball': 'Medicine ball', 'suspension-trainer': 'Suspension trainer', 'resistance-band': 'Resistance band' };
  if (used.size === 0) return ['Bodyweight'];
  return [...used].map(id => names[id] || id);
}

function estimateDayMinutes(day) {
  const transition = 15;
  const secs = (day.exercises || []).reduce((sum, ex) => {
    const sets = Math.max(1, ex.sets || 1);
    return sum + sets * ((ex.workDuration || 30) + (ex.rest || 0)) + transition;
  }, 0);
  return Math.max(1, Math.round(secs / 60));
}

function dayExerciseEditControls(day, index, workingCount) {
  const ex = day.exercises[index];
  if (!ex || isMobilityExercise(ex)) return '';
  const canMoveUp = index > 0 && !isMobilityExercise(day.exercises[index - 1]);
  const canMoveDown = index + 1 < day.exercises.length && !isMobilityExercise(day.exercises[index + 1]);
  const canRemove = workingCount > 1;
  const moveClass = 'edit-workout-action edit-workout-move min-h-[3rem] min-w-[3rem] px-3 py-2 rounded-md border border-gray-300 bg-white hover:bg-gray-50 text-gray-700 font-semibold touch-manipulation';
  return `<div class="edit-workout-controls mt-3 flex flex-wrap items-center gap-2">
    <button type="button" id="editSwapBtn-${index}" data-edit-action="swap" data-exercise-index="${index}" class="edit-workout-action min-h-[3rem] px-4 py-2 rounded-md bg-blue-600 hover:bg-blue-700 text-white font-semibold touch-manipulation">Swap</button>
    <button type="button" id="editMoveUpBtn-${index}" data-edit-action="move" data-exercise-index="${index}" data-direction="-1" ${canMoveUp ? '' : 'disabled'} aria-label="Move ${escapeHtmlRunner(ex.name)} up" class="${moveClass} ${canMoveUp ? '' : 'opacity-40 cursor-not-allowed'}">&uarr;</button>
    <button type="button" id="editMoveDownBtn-${index}" data-edit-action="move" data-exercise-index="${index}" data-direction="1" ${canMoveDown ? '' : 'disabled'} aria-label="Move ${escapeHtmlRunner(ex.name)} down" class="${moveClass} ${canMoveDown ? '' : 'opacity-40 cursor-not-allowed'}">&darr;</button>
    <button type="button" id="editRemoveBtn-${index}" data-edit-action="remove" data-exercise-index="${index}" ${canRemove ? '' : 'disabled'} class="edit-workout-action min-h-[3rem] px-4 py-2 rounded-md border border-red-200 bg-white hover:bg-red-50 text-red-700 font-semibold touch-manipulation ${canRemove ? '' : 'opacity-40 cursor-not-allowed'}">Remove</button>
  </div>
  <div id="editSwapPicker-${index}" class="hidden mt-2 space-y-2"></div>`;
}

function renderEditWorkoutMoves() {
  const day = previewSelectedDay();
  const moves = document.getElementById('editWorkoutMoves');
  const dayLabel = document.getElementById('editWorkoutDay');
  if (!day || day.type !== 'workout' || !moves) return;
  if (dayLabel) dayLabel.textContent = `${day.day}${day.focus ? ` · ${day.focus}` : ''}`;
  const workingCount = (day.exercises || []).filter(ex => !isMobilityExercise(ex)).length;
  moves.innerHTML = (day.exercises || []).map((ex, index) => {
    const phase = exercisePhase(ex);
    const mobility = isMobilityExercise(ex);
    const tag = mobility
      ? `<span class="text-[10px] font-semibold uppercase tracking-wide ${phase === 'warmup' ? 'bg-amber-100 text-amber-900' : 'bg-teal-100 text-teal-900'} px-1.5 py-0.5 rounded">${phase === 'warmup' ? 'Warm-up' : 'Cool-down'}</span>`
      : '<span class="text-[10px] font-semibold uppercase tracking-wide bg-blue-100 text-blue-900 px-1.5 py-0.5 rounded">Work</span>';
    const detail = mobility
      ? `${ex.workDuration || 30}s`
      : `${ex.sets} ${day.sessionStyle === 'hiit' ? 'rounds' : 'sets'} × ${ex.repsDisplay || 'target reps'} · ${ex.rest}s rest`;
    const controls = mobility
      ? '<div class="edit-workout-locked text-sm text-gray-500 mt-3">Locked</div>'
      : dayExerciseEditControls(day, index, workingCount);
    return `<div class="edit-workout-move-card bg-white border border-gray-200 rounded-lg p-3" data-edit-exercise-index="${index}">
      <div class="edit-workout-move-card__heading">
        <div class="min-w-0">${tag}<div class="font-semibold mt-1">${escapeHtmlRunner(ex.name)}</div></div>
        <span class="text-sm text-gray-600 edit-workout-move-card__detail">${escapeHtmlRunner(detail)}</span>
      </div>
      ${controls}
    </div>`;
  }).join('') || '<p class="text-sm text-gray-500">No moves in this day.</p>';
  wireEditWorkoutControls(moves);
}

function wireEditWorkoutControls(moves) {
  if (!moves || moves._editControlsWired) return;
  moves._editControlsWired = true;
  moves.addEventListener('click', event => {
    const button = event.target.closest('[data-edit-action]');
    if (!button || button.disabled) return;
    const index = parseInt(button.getAttribute('data-exercise-index'), 10);
    if (!Number.isFinite(index)) return;
    const action = button.getAttribute('data-edit-action');
    if (action === 'swap') openSwapPicker(index, 'editSwapPicker');
    if (action === 'move') moveDayExercise(index, parseInt(button.getAttribute('data-direction'), 10));
    if (action === 'remove') removeDayExercise(index);
  });
}

function openEditWorkout() {
  const day = previewSelectedDay();
  if (editWorkoutOpen || !editWorkoutScreen || !day || day.type !== 'workout') return;
  capturePreviewWorkingWeights(day);
  editWorkoutOpener = document.activeElement || document.getElementById('editWorkoutBtn');
  editWorkoutOpen = true;
  renderEditWorkoutMoves();
  showScreen(editWorkoutScreen);
  if (!(history.state && history.state.runnerWorkoutEdit)) {
    try { history.pushState({ runnerWorkoutEdit: true }, ''); } catch { /* ignore */ }
  }
  const doneBtn = document.getElementById('editWorkoutDoneBtn');
  if (doneBtn && typeof doneBtn.focus === 'function') {
    try { doneBtn.focus(); } catch { /* ignore */ }
  }
}

function closeEditWorkout({ restoreFocus = true, fromPopstate = false } = {}) {
  if (!editWorkoutOpen) return;
  editWorkoutOpen = false;
  showScreen(setupScreen);
  renderDayPreview();
  if (!fromPopstate && history.state && history.state.runnerWorkoutEdit) {
    try { history.back(); } catch { /* ignore */ }
  }
  if (restoreFocus) {
    const opener = editWorkoutOpener || document.getElementById('editWorkoutBtn');
    if (opener && typeof opener.focus === 'function') {
      try { opener.focus(); } catch { /* ignore */ }
    }
  }
  editWorkoutOpener = null;
}

function handleRunnerPopstate() {
  if (demoViewOpen) closeDemoView({ fromPopstate: true });
  if (editWorkoutOpen) closeEditWorkout({ fromPopstate: true });
}

async function ensurePreviewCache() {
  if (previewCache) return previewCache;
  if (previewCachePromise) return previewCachePromise;
  previewCachePromise = (async () => {
    const map = {};
    try {
      const res = await fetch('/api/exercises', { credentials: 'include' });
      if (res.ok) {
        (await res.json()).forEach(ex => { map[ex.id] = ex; });
      }
    } catch { /* offline */ }
    previewCache = map;
    return map;
  })();
  return previewCachePromise;
}

async function renderDayPreview() {
  if (previewRenderInFlight) return;
  previewRenderInFlight = true;
  try { await _renderDayPreviewInner(); } finally { previewRenderInFlight = false; }
}

async function _renderDayPreviewInner() {
  const day = previewSelectedDay();
  const preview = document.getElementById('dayPreview');
  if (!day || day.type !== 'workout') {
    if (preview) preview.classList.add('hidden');
    return;
  }
  const title = document.getElementById('previewTitle');
  const meta = document.getElementById('previewMeta');
  const moves = document.getElementById('previewMoves');
  const equip = document.getElementById('previewEquipment');
  const style = day.sessionStyle === 'hiit' ? 'HIIT' : 'Strength';
  const focus = day.focus ? ` · ${day.focus}` : '';
  const summary = typeof WorkoutMobility !== 'undefined'
    ? WorkoutMobility.dayMobilitySummary(day)
    : '';
  title.textContent = `${day.day}${focus}`;
  meta.textContent = `~${estimateDayMinutes(day)} min · ${style}${summary ? ' · ' + summary : ''}`;

  const eqNames = await ensurePreviewCache().then(() => dayEquipmentNames(day));
  equip.textContent = 'Equipment: ' + eqNames.join(' · ');

  const unit = getRunnerWeightUnit();
  let anyWeightField = false;
  const rows = (day.exercises || []).map((ex, i) => {
    const phase = (ex.phase || 'work').toLowerCase();
    const isWarmCool = phase === 'warmup' || phase === 'cooldown';
    const tag = isWarmCool
      ? `<span class="text-[10px] font-semibold uppercase tracking-wide ${phase === 'warmup' ? 'bg-amber-100 text-amber-900' : 'bg-teal-100 text-teal-900'} px-1.5 py-0.5 rounded">${phase === 'warmup' ? 'Warm-up' : 'Cool-down'}</span>`
      : `<span class="text-[10px] font-semibold uppercase tracking-wide bg-blue-100 text-blue-900 px-1.5 py-0.5 rounded">Work</span>`;
    let detail;
    if (isWarmCool) {
      detail = `${ex.workDuration || 30}s`;
    } else if (day.sessionStyle === 'hiit') {
      detail = `${ex.sets} rounds × ${ex.repsDisplay || (ex.workDuration + 's')} <span class="text-gray-500">(${ex.rest}s rest)</span>`;
    } else {
      detail = `${ex.sets} sets × ${ex.repsDisplay || 'target reps'} <span class="text-gray-500">(${ex.rest}s rest)</span>`;
    }
    const cat = previewCache && previewCache[ex.id];
    const merged = {
      ...ex,
      equipment: (ex.equipment && ex.equipment.length) ? ex.equipment : (cat && cat.equipment) || []
    };
    const showWeight = Engine && typeof Engine.requiresWorkingWeight === 'function'
      ? Engine.requiresWorkingWeight(merged)
      : false;
    if (showWeight) anyWeightField = true;
    const weightRow = showWeight
      ? (() => {
          const hasSavedWeight = Object.prototype.hasOwnProperty.call(ex, 'workingWeightKg');
          const initialKg = hasSavedWeight ? ex.workingWeightKg : lastLoads?.[ex.id];
          const initialValue = formatWorkingWeightInput(initialKg, unit);
          let hint = '';
          if (lastLoads && typeof lastLoads === 'object') {
            const lastKg = lastLoads[ex.id];
            if (lastKg && lastKg > 0) {
              const suggestionKg = lastKg >= 20 ? lastKg + 2.5 : lastKg + 1;
              const lastDisplay = unit === 'lb' ? Math.round(lastKg * 2.20462 * 10) / 10 : lastKg;
              const sugDisplay = unit === 'lb' ? Math.round(suggestionKg * 2.20462 * 10) / 10 : suggestionKg;
              const ld = unit === 'lb' ? 1 : (Number.isInteger(lastDisplay) ? 0 : 2);
              const sd = unit === 'lb' ? 1 : (Number.isInteger(sugDisplay) ? 0 : 2);
              const lastStr = lastDisplay.toFixed(ld).replace(/\.0+$/, '').replace(/(\.\d)0+$/, '$1');
              const sugStr = sugDisplay.toFixed(sd).replace(/\.0+$/, '').replace(/(\.\d)0+$/, '$1');
              hint = `<div class="text-xs text-blue-600 mt-0.5 flex items-center gap-1">
                <span>Last: ${lastStr} ${unit}</span>
                <button type="button" data-try-weight="${i}" data-try-kg="${suggestionKg}" class="underline font-medium hover:text-blue-800">Try ${sugStr} ${unit}</button>
              </div>`;
            }
          }
          return `<div class="mt-1.5">
          <div class="flex items-center gap-2">
            <label class="text-xs text-gray-500" for="workingWeight-${i}">Weight</label>
            <input id="workingWeight-${i}" type="number" inputmode="decimal" min="0" step="0.5"
              data-working-weight-index="${i}"
              data-exercise-id="${escapeHtmlRunner(ex.id)}"
              data-working-weight-explicit="${hasSavedWeight}"
              value="${escapeHtmlRunner(initialValue)}"
              class="runner-weight-input border border-gray-300 rounded-md px-2 py-1.5 text-sm"
              placeholder="\u2014" aria-label="Working weight for ${escapeHtmlRunner(ex.name)}" />
            <span class="text-xs text-gray-500">${escapeHtmlRunner(unit)}</span>
          </div>
          ${hint}
        </div>`;
        })()
      : '';
    return `<div class="border-b border-gray-100 pb-3 mb-2 last:border-0">
      <div class="flex items-start justify-between gap-2">
        <span class="min-w-0">${tag} ${escapeHtmlRunner(ex.name)}</span>
        <span class="text-gray-600 shrink-0 whitespace-nowrap">${detail}</span>
      </div>
      ${weightRow}
    </div>`;
  }).join('');
  const hint = anyWeightField
    ? `<p class="text-xs text-gray-500 mt-2">Working weight is optional. Blank means unknown — it will not be saved as zero.</p>`
    : '';
  const unitToggle = anyWeightField
    ? `<div class="flex items-center gap-2 mt-2">
        <span class="text-xs text-gray-500">Unit:</span>
        <div class="inline-flex rounded-md border border-gray-300 overflow-hidden text-xs">
          <button type="button" data-runner-unit="kg" class="px-2 py-1 ${unit === 'kg' ? 'bg-blue-600 text-white' : 'bg-white text-gray-700 hover:bg-gray-50'} transition">kg</button>
          <button type="button" data-runner-unit="lb" class="px-2 py-1 ${unit === 'lb' ? 'bg-blue-600 text-white' : 'bg-white text-gray-700 hover:bg-gray-50'} transition border-l border-gray-300">lb</button>
        </div>
      </div>`
    : '';
  moves.innerHTML = (rows || '<p class="text-sm text-gray-500">No moves in this day.</p>') + hint + unitToggle;

  if (anyWeightField) {
    moves.querySelectorAll('[data-runner-unit]').forEach(btn => {
      btn.addEventListener('click', () => {
        const newUnit = btn.getAttribute('data-runner-unit');
        const oldUnit = getRunnerWeightUnit();
        if (newUnit === oldUnit) return;
        // Read edited values while their displays still use the old unit. Untouched
        // last-session suggestions remain non-explicit and are converted on render.
        capturePreviewWorkingWeights(previewSelectedDay(), oldUnit);
        try { localStorage.setItem(WEIGHT_UNIT_KEY, newUnit); } catch { /* ignore */ }
        // Update unit toggle button styles
        document.querySelectorAll('[data-runner-unit]').forEach(b => {
          const isSelected = b.getAttribute('data-runner-unit') === newUnit;
          const isLb = b.getAttribute('data-runner-unit') === 'lb';
          b.className = `px-2 py-1 ${isSelected ? 'bg-blue-600 text-white' : 'bg-white text-gray-700 hover:bg-gray-50'} transition${isLb ? ' border-l border-gray-300' : ''}`;
        });
        // The old-unit values are already captured; do not read the displays again
        // after the unit changes. Re-render only to refresh values and Try Y labels.
        renderDayPreview();
        // If overflow is open, re-sync its weight row for the new unit.
        const openOverflowModal = document.getElementById('overflowModal');
        if (openOverflowModal && !openOverflowModal.classList.contains('hidden')
            && typeof overflowWeightRowSync === 'function') overflowWeightRowSync();
      });
    });
  }

  moves.querySelectorAll('[data-working-weight-index]').forEach(input => {
    const captureEditedInput = () => {
      input.style.boxShadow = '';
      input.removeAttribute('aria-invalid');
      input.setAttribute('data-working-weight-explicit', 'true');
      const day = previewSelectedDay();
      const index = parseInt(input.getAttribute('data-working-weight-index'), 10);
      const ex = day?.exercises?.[index];
      if (ex && input.getAttribute('data-exercise-id') === ex.id) {
        ex.workingWeightKg = displayWeightToKg(input.value, getRunnerWeightUnit());
      }
    };
    input.addEventListener('input', captureEditedInput);
    input.addEventListener('change', captureEditedInput);
  });

  // Try Y button: fills the weight input with the suggested value
  moves.querySelectorAll('[data-try-weight]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = btn.getAttribute('data-try-weight');
      const kg = parseFloat(btn.getAttribute('data-try-kg'));
      if (!Number.isFinite(kg) || kg <= 0) return;
      const input = moves.querySelector(`[data-working-weight-index="${idx}"]`);
      if (!input) return;
      const unit = getRunnerWeightUnit();
      const display = unit === 'lb' ? Math.round(kg * 2.20462 * 10) / 10 : kg;
      const decimals = unit === 'lb' ? 1 : (Number.isInteger(display) ? 0 : 2);
      input.value = display.toFixed(decimals).replace(/\.0+$/, '').replace(/(\.\d)0+$/, '$1');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  });

  // Prefill blank working-weight fields from last session loads
  applyLastLoads();

  if (preview) preview.classList.remove('hidden');
}

function formatWorkingWeightInput(kg, unit = getRunnerWeightUnit()) {
  if (kg == null || !(Number(kg) > 0)) return '';
  const display = unit === 'lb' ? Math.round(Number(kg) * 2.20462 * 10) / 10 : Number(kg);
  const decimals = unit === 'lb' ? 1 : (Number.isInteger(display) ? 0 : 2);
  return display.toFixed(decimals).replace(/\.0+$/, '').replace(/(\.\d)0+$/, '$1');
}

function applyLastLoads() {
  if (!lastLoads || typeof lastLoads !== 'object') return;
  const unit = getRunnerWeightUnit();
  document.querySelectorAll('[data-working-weight-index]').forEach(input => {
    if (input.value.trim() || input.getAttribute('data-working-weight-explicit') === 'true') return;
    const eid = input.getAttribute('data-exercise-id');
    const kg = lastLoads[eid];
    input.value = formatWorkingWeightInput(kg, unit);
  });
}

async function refreshPreviewHints() {
  // Canonical kg values preserve both entered weights and intentional blanks on re-render/unit changes.
  capturePreviewWorkingWeights(previewSelectedDay());
  await renderDayPreview();
}

async function fetchLastLoadsIfSignedIn() {
  // Already fetched — just apply prefills
  if (lastLoads && typeof lastLoads === 'object') {
    applyLastLoads();
    return;
  }
  // Fetch in flight — piggyback on it
  if (lastLoadsFetchPromise) return lastLoadsFetchPromise;

  const user = currentUser || window.currentUser;
  if (!user) return;
  if (noPlanState && !noPlanState.classList.contains('hidden')) return;

  lastLoadsFetchPromise = fetch('/api/runner/last-loads', { credentials: 'include' })
    .then(res => {
      if (res.ok) return res.json();
      return null;
    })
    .then(data => {
      if (data && typeof data === 'object') lastLoads = data;
      // Re-render so Try Y buttons appear (applyLastLoads fills blank inputs after render)
      return refreshPreviewHints();
    })
    .catch(() => { /* ignore; fields stay blank */ })
    .finally(() => { lastLoadsFetchPromise = null; });

  return lastLoadsFetchPromise;
}

function analyzeMuscleSets(day) {
  const primary = [];
  const secondary = [];
  (day.exercises || []).forEach(ex => {
    (ex.primary || []).forEach(p => { if (!primary.includes(p)) primary.push(p); });
    (ex.secondary || []).forEach(s => { if (!secondary.includes(s)) secondary.push(s); });
  });
  return { primary, secondary };
}

function openAnalyze() {
  const day = previewSelectedDay();
  if (!day || day.type !== 'workout') return;
  const modal = document.getElementById('analyzeModal');
  const body = document.getElementById('analyzeBody');
  const { primary, secondary } = analyzeMuscleSets(day);
  const isHiit = day.sessionStyle === 'hiit';
  const unit = isHiit ? 'rounds' : 'sets';

  let html = '';

  // 1) Muscle coverage diagram
  if (typeof MuscleDiagram !== 'undefined') {
    html += `<div>
      <h3 class="text-sm font-semibold text-blue-900 mb-2">Muscles worked</h3>
      <div class="bg-gray-50 border border-gray-200 rounded-lg p-2 flex justify-center">
        ${MuscleDiagram.render(primary, secondary)}
      </div>
      <div class="text-xs text-gray-500 mt-1 text-center">
        <span class="swatch swatch-worked"></span>Primary&nbsp;&nbsp;
        <span class="swatch swatch-secondary"></span>Supporting
      </div>
    </div>`;
  }

  // 2) Muscle list
  const muscleChips = (list, cls) => list.length
    ? list.map(m => `<span class="inline-block text-xs font-medium px-2 py-1 rounded-full ${cls}">${escapeHtmlRunner(m)}</span>`).join(' ')
    : '<span class="text-xs text-gray-400">—</span>';
  html += `<div>
    <h3 class="text-sm font-semibold text-blue-900 mb-2">Coverage</h3>
    <div class="space-y-1.5">
      <div><span class="text-xs font-semibold text-gray-500 uppercase tracking-wide">Primary</span><div class="mt-1 flex flex-wrap gap-1">${muscleChips(primary, 'bg-red-50 text-red-800')}</div></div>
      <div><span class="text-xs font-semibold text-gray-500 uppercase tracking-wide">Supporting</span><div class="mt-1 flex flex-wrap gap-1">${muscleChips(secondary, 'bg-pink-50 text-pink-800')}</div></div>
    </div>
  </div>`;

  // 3) Per-move tweak (swap)
  html += `<div>
    <h3 class="text-sm font-semibold text-blue-900 mb-2">Tweak a move</h3>
    <div class="space-y-2" id="analyzeSwapList">
      ${(day.exercises || []).map((ex, i) => swapCardHtml(ex, i, unit)).join('')}
    </div>
  </div>`;

  body.innerHTML = html;
  if (!body._swapControlsWired) {
    body._swapControlsWired = true;
    body.addEventListener('click', event => {
      const button = event.target.closest('[data-analyze-swap-index]');
      if (!button) return;
      openSwapPicker(parseInt(button.getAttribute('data-analyze-swap-index'), 10));
    });
  }
  modal.classList.remove('hidden');
}

function swapCardHtml(ex, index, unit) {
  const phase = (ex.phase || 'work').toLowerCase();
  const isWarmCool = phase === 'warmup' || phase === 'cooldown';
  const detail = isWarmCool
    ? `${ex.workDuration || 30}s`
    : `${ex.sets} ${unit} × ${ex.repsDisplay || 'target'} · ${ex.rest}s rest`;
  const muscles = (ex.primary || []).join(', ');
  return `<div class="border border-gray-200 rounded-lg p-3">
    <div class="flex items-center justify-between gap-2">
      <div class="min-w-0">
        <div class="font-medium text-sm">${escapeHtmlRunner(ex.name)}</div>
        <div class="text-xs text-gray-500 truncate">${escapeHtmlRunner(detail)}${muscles ? ' · ' + escapeHtmlRunner(muscles) : ''}</div>
      </div>
      ${isWarmCool ? '' : `<button type="button" id="analyzeSwapBtn-${index}" data-analyze-swap-index="${index}" class="shrink-0 text-xs bg-blue-600 hover:bg-blue-700 text-white font-semibold py-1.5 px-3 rounded-md touch-manipulation">Swap</button>`}
    </div>
    <div id="swapPicker-${index}" class="hidden mt-2 space-y-1"></div>
  </div>`;
}

const MUSCLE_OVERLAP_GROUPS = [
  ['legs', 'lower body', 'quadriceps', 'quads', 'hamstrings', 'glutes', 'calves', 'hip flexors', 'adductors', 'abductors'],
  ['arms', 'biceps', 'triceps', 'forearms'],
  ['back', 'lats', 'upper back', 'lower back', 'traps', 'rhomboids'],
  ['shoulders', 'delts', 'deltoids', 'rotator cuff'],
  ['core', 'abs', 'abdominals', 'obliques'],
  ['chest', 'pectorals', 'pecs']
];

function normalizedMuscle(value) {
  return String(value || '').toLowerCase().replace(/[_-]+/g, ' ').trim();
}

function muscleOverlapScore(oldPrimary, candidatePrimary) {
  const oldMuscles = (oldPrimary || []).map(normalizedMuscle);
  const candidateMuscles = (candidatePrimary || []).map(normalizedMuscle);
  if (oldMuscles.some(m => candidateMuscles.includes(m))) return 6;
  const related = MUSCLE_OVERLAP_GROUPS.some(group =>
    oldMuscles.some(m => group.includes(m)) && candidateMuscles.some(m => group.includes(m)));
  return related ? 4 : 0;
}

function requiredEquipment(ex) {
  return ((ex.equipment && ex.equipment.length) ? ex.equipment : ['bodyweight']).map(e => e.toLowerCase());
}

function swapAlternatives(ex, exercises) {
  if (!previewCache) return [];
  const criteria = currentPlan?.criteria || {};
  const equipment = (criteria.equipment || []).map(e => e.toLowerCase());
  const restrictions = (criteria.restrictions || []).map(r => r.toLowerCase());
  const rehabAreas = (criteria.rehab || []).map(r => r.toLowerCase());
  const levelNum = { beginner: 1, intermediate: 2, advanced: 3 }[criteria.level] || 1;
  const usedIds = new Set((exercises || previewSelectedDay()?.exercises || []).map(e => e.id));
  const oldEquipment = requiredEquipment(ex);
  // Rehab-to-mechanics mapping (mirrors InjuryRules.RehabToMechanics on the server)
  const rehabToMechanics = { shoulder: ['rotator-cuff'], knee: ['patellar'], 'rotator-cuff': ['rotator-cuff'], patellar: ['patellar'] };
  function matchesRehab(c) {
    if (!rehabAreas.length || !c.mechanics?.rehab) return false;
    const mr = c.mechanics.rehab.toLowerCase();
    return rehabAreas.some(a => (rehabToMechanics[a] || []).some(v => v === mr));
  }
  function relevance(c) {
    let score = matchesRehab(c) ? 100 : 0;
    if (String(c.slot).toLowerCase() === String(ex.slot).toLowerCase()) score += 10;
    if (ex.longevityPattern && ex.longevityPattern === c.longevityPattern) score += 8;
    if (ex.mechanics?.hip && ex.mechanics.hip === c.mechanics?.hip) score += 5;
    score += muscleOverlapScore(ex.primary, c.primary);
    const required = requiredEquipment(c);
    if (required.length === oldEquipment.length && required.every(eq => oldEquipment.includes(eq))) score += 4;
    else if (required.every(eq => oldEquipment.includes(eq))) score += 2;
    score += Math.max(0, 2 - required.length);
    return score;
  }
  return Object.values(previewCache).filter(c => {
    if (c.id === ex.id || usedIds.has(c.id)) return false;
    if (LONGEVITY_ONLY_EXERCISE_IDS.has(c.id)) return false;
    if (String(c.slot).toLowerCase() !== String(ex.slot).toLowerCase()) return false;
    if (levelNum < ({ beginner: 1, intermediate: 2, advanced: 3 }[c.level] || 1)) return false;
    if (!muscleOverlapScore(ex.primary, c.primary)) return false;
    if (!requiredEquipment(c).every(eq => equipment.includes(eq))) return false;
    // Injury restrictions: no overlap with avoidFor — unless rehab matches
    if (!matchesRehab(c) && (c.avoidFor || []).some(t => restrictions.includes(t.toLowerCase()))) return false;
    return true;
  }).sort((a, b) => relevance(b) - relevance(a) || a.name.localeCompare(b.name));
}

function swapChoiceButtonsHtml(alternatives, listId) {
  return alternatives.map((a, i) => `
    <button type="button" id="${escapeHtmlRunner(listId)}-choice-${i}" data-swap-choice="${escapeHtmlRunner(a.id)}" class="swap-alternative w-full text-left text-sm bg-gray-50 hover:bg-blue-50 border border-gray-200 rounded-md px-3 py-3 min-h-[2.75rem] touch-manipulation">
      <span class="block font-semibold text-gray-900">${escapeHtmlRunner(a.name)}</span>
      <span class="block text-xs text-gray-500">${workSeconds(a)}s work · ${a.restSec || 45}s rest</span>
    </button>`).join('');
}

function renderSwapPickerContents(container, alternatives, listId, onSelect) {
  if (!alternatives.length) {
    container.innerHTML = '<p class="text-xs text-gray-500">No compatible alternatives found.</p>';
    return;
  }
  const filterId = listId + '-filter';
  container.innerHTML = `
    <label class="sr-only" for="${escapeHtmlRunner(filterId)}">Filter swap alternatives</label>
    <input id="${escapeHtmlRunner(filterId)}" type="search" placeholder="Filter alternatives" class="swap-alternative-filter w-full border border-gray-300 rounded-md px-3 py-2 text-sm mb-2" />
    <div id="${escapeHtmlRunner(listId)}" class="space-y-2">${swapChoiceButtonsHtml(alternatives.slice(0, 15), listId)}</div>`;
  container._swapSelect = onSelect;
  if (!container._swapClickWired) {
    container._swapClickWired = true;
    container.addEventListener('click', event => {
      const button = event.target.closest('[data-swap-choice]');
      if (button && container.contains(button)) container._swapSelect(button.getAttribute('data-swap-choice'));
    });
  }
  const filter = document.getElementById(filterId);
  const list = document.getElementById(listId);
  if (filter && list) {
    filter.addEventListener('input', () => {
      const query = filter.value.trim().toLowerCase();
      const filtered = alternatives.filter(a => a.name.toLowerCase().includes(query) ||
        (a.primary || []).some(p => p.toLowerCase().includes(query))).slice(0, 15);
      list.innerHTML = swapChoiceButtonsHtml(filtered, listId) ||
        '<p class="text-xs text-gray-500">No alternatives match that filter.</p>';
    });
  }
}

async function openSwapPicker(index, pickerPrefix = 'swapPicker') {
  const day = previewSelectedDay();
  const ex = day?.exercises?.[index];
  const picker = document.getElementById(pickerPrefix + '-' + index);
  if (!ex || isMobilityExercise(ex) || !picker) return;
  if (!picker.classList.contains('hidden')) {
    picker.classList.add('hidden');
    return;
  }
  if (!previewCache) await ensurePreviewCache();
  renderSwapPickerContents(
    picker,
    swapAlternatives(ex),
    `${pickerPrefix}-${index}-alternatives`,
    newId => swapDayExercise(index, newId));
  picker.classList.remove('hidden');
}

function capturePreviewWorkingWeights(day, displayUnit = getRunnerWeightUnit()) {
  if (!day) return;
  document.querySelectorAll('[data-working-weight-index]').forEach(input => {
    if (input.getAttribute('data-working-weight-explicit') !== 'true') return;
    const index = parseInt(input.getAttribute('data-working-weight-index'), 10);
    const ex = day.exercises[index];
    if (!ex || input.getAttribute('data-exercise-id') !== ex.id) return;
    ex.workingWeightKg = displayWeightToKg(input.value, displayUnit);
  });
}

function swappedExercise(old, cat, useNewPrescription = false) {
  const isTimeBased = cat.isTimeBased ?? old.isTimeBased ?? false;
  const workDuration = useNewPrescription
    ? (cat.workDuration || 30)
    : (old.workDuration || cat.workDuration || 30);
  const newReps = isTimeBased
    ? (cat.repsMin && cat.repsMax ? `${cat.repsMin}-${cat.repsMax} sec` : `${workDuration}s`)
    : (cat.repsMin ? `${cat.repsMin}-${cat.repsMax || cat.repsMin}` : '');
  const lastKg = lastLoads && typeof lastLoads === 'object' ? lastLoads[cat.id] : null;
  return {
    ...old,
    id: cat.id,
    name: cat.name,
    equipment: cat.equipment || old.equipment || [],
    slot: cat.slot || old.slot,
    primary: cat.primary || old.primary,
    secondary: cat.secondary || old.secondary,
    isTimeBased,
    mechanics: cat.mechanics || old.mechanics,
    demoUrl: cat.demoUrl,
    imageUrl: cat.imageUrl,
    demoAnimUrl: `/demos/${cat.id}.webp`,
    sets: useNewPrescription ? (cat.baseSets || old.sets || 3) : old.sets,
    rest: useNewPrescription ? (cat.restSec || 60) : (old.rest || cat.restSec || 60),
    workDuration,
    repsDisplay: useNewPrescription ? newReps : (old.repsDisplay || newReps),
    workingWeightKg: lastKg > 0 ? lastKg : null,
    completedSets: []
  };
}

function queuePlanEditSave(savedPlanId, planJson, editedAt) {
  // Serialize writes so rapid edits cannot finish out of order on the server.
  planEditSaveQueue = planEditSaveQueue.catch(() => {}).then(async () => {
    const res = await fetch(`/api/plans/${savedPlanId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ planJson })
    });
    if (!res.ok) throw new Error(`Server error ${res.status}`);
    // An older request must not clear a newer edit's pending marker.
    clearUnsyncedLocalPlan(savedPlanId, editedAt);
  }).catch(err => {
    console.warn('Could not sync plan edit; local copy retained.', err);
    if (typeof showToast === 'function') {
      showToast('Edit saved on this device, but could not sync to your account.', 'error');
    }
  });
  return planEditSaveQueue;
}

function retryUnsyncedPlanEdit() {
  const signedIn = currentUser || window.currentUser;
  if (!signedIn || typeof fetch !== 'function') return Promise.resolve();
  const local = readLocalWorkoutPlan();
  if (!local || local.unsynced !== true || !local.unsyncedAt) return Promise.resolve();
  const savedPlanId = Number(local.unsyncedPlanId ?? resolveSavedPlanId());
  if (!Number.isFinite(savedPlanId)) return Promise.resolve();

  const key = `${savedPlanId}:${local.unsyncedAt}`;
  if (planEditRetry?.key === key) return planEditRetry.promise;
  const promise = queuePlanEditSave(savedPlanId, planJsonForServer(local), local.unsyncedAt);
  const retry = { key, promise };
  planEditRetry = retry;
  promise.then(() => {
    if (planEditRetry === retry) planEditRetry = null;
  });
  return promise;
}

function persistDayExerciseEdit(day) {
  day.estimatedMinutes = estimateDayMinutes(day);
  const savedPlanId = resolveSavedPlanId();
  const planJson = planJsonForServer(currentPlan);
  const editedAt = savedPlanId == null ? null : nextPlanEditTimestamp();
  try {
    if (savedPlanId == null) localStorage.setItem('workoutPlan', planJson);
    else storeUnsyncedLocalPlan(planJson, savedPlanId, editedAt);
  } catch { /* ignore */ }

  const signedIn = currentUser || window.currentUser;
  if (!signedIn || savedPlanId == null || typeof fetch !== 'function') return Promise.resolve();
  return queuePlanEditSave(savedPlanId, planJson, editedAt);
}

function refreshDayExerciseEdit() {
  const analyzeModal = document.getElementById('analyzeModal');
  const analyzeWasOpen = analyzeModal && !analyzeModal.classList.contains('hidden');
  renderDayPreview();
  if (editWorkoutOpen) renderEditWorkoutMoves();
  if (analyzeWasOpen) openAnalyze();
}

function swapDayExercise(index, newId) {
  const day = previewSelectedDay();
  const cat = previewCache && previewCache[newId];
  const old = day?.exercises?.[index];
  if (!day || !cat || !old || isMobilityExercise(old)) return false;
  capturePreviewWorkingWeights(day);
  day.exercises[index] = swappedExercise(old, cat, true);
  persistDayExerciseEdit(day);
  if (typeof showToast === 'function') showToast(`Swapped to ${cat.name}`, 'success');
  refreshDayExerciseEdit();
  return true;
}

function showRemoveUndoToast(day, index, removed) {
  if (typeof showToast !== 'function') return;
  showToast(`${removed.name} removed`, 'info', 6000);
  const host = document.getElementById('siteToast');
  if (!host) return;
  const undo = document.createElement('button');
  undo.type = 'button';
  undo.id = 'previewRemoveUndoBtn';
  undo.textContent = 'Undo';
  undo.className = 'underline font-bold ml-3 px-2 py-1';
  undo.addEventListener('click', () => {
    if (day.exercises.includes(removed)) return;
    capturePreviewWorkingWeights(day);
    day.exercises.splice(Math.min(index, day.exercises.length), 0, removed);
    persistDayExerciseEdit(day);
    refreshDayExerciseEdit();
    showToast(`${removed.name} restored`, 'success');
  }, { once: true });
  host.appendChild(undo);
}

function removeDayExercise(index) {
  const day = previewSelectedDay();
  const old = day?.exercises?.[index];
  if (!day || !old || isMobilityExercise(old)) return false;
  if (day.exercises.filter(ex => !isMobilityExercise(ex)).length <= 1) {
    if (typeof showToast === 'function') showToast('Keep at least one working exercise.', 'info');
    return false;
  }
  capturePreviewWorkingWeights(day);
  day.exercises.splice(index, 1);
  persistDayExerciseEdit(day);
  refreshDayExerciseEdit();
  showRemoveUndoToast(day, index, old);
  return true;
}

function moveDayExercise(index, direction) {
  const day = previewSelectedDay();
  const target = index + direction;
  const old = day?.exercises?.[index];
  const other = day?.exercises?.[target];
  if (!day || !old || !other || (direction !== -1 && direction !== 1)
      || isMobilityExercise(old) || isMobilityExercise(other)) return false;
  capturePreviewWorkingWeights(day);
  day.exercises[index] = other;
  day.exercises[target] = old;
  persistDayExerciseEdit(day);
  refreshDayExerciseEdit();
  return true;
}

function closeAnalyzeModal() {
  const modal = document.getElementById('analyzeModal');
  if (modal) modal.classList.add('hidden');
}

function clockSnapshot() {
  return {
    phaseStartTime,
    phaseDurationSeconds,
    isPaused,
    pauseStartedAt: pauseStartTime,
    pauseAccumulatedMs
  };
}

function persistSessionSnapshot() {
  saveSessionState();
}

function planDayAt(weekNumber, dayIndex) {
  if (!currentPlan || weekNumber == null || dayIndex == null) return null;
  const week = (currentPlan.plan || []).find(w => w.week === weekNumber);
  return week?.days?.find(d => (d.dayIndex ?? d.DayIndex) === dayIndex) || null;
}

function planDaySignature(day) {
  if (!day || !Array.isArray(day.exercises)) return null;
  return JSON.stringify(day.exercises.map(ex => ({
    id: ex.id,
    sets: ex.sets,
    repsDisplay: ex.repsDisplay,
    workDuration: ex.workDuration,
    rest: ex.rest,
    workingWeightKg: ex.workingWeightKg ?? null
  })));
}

function notifyIfSessionPredatesPreviewEdits(raw) {
  const day = planDayAt(raw.selectedWeek, raw.selectedDayIndex);
  const currentSignature = planDaySignature(day);
  if (!currentSignature) return;
  let savedSignature = raw.sourceDaySignature;
  if (!savedSignature && Array.isArray(raw.sessionExercises)) {
    savedSignature = planDaySignature({ exercises: raw.sessionExercises.filter(ex => !ex.isSwapHistory) });
  }
  if (savedSignature && savedSignature !== currentSignature && typeof showToast === 'function') {
    showToast('Preview edits changed after this session was saved. Resuming the saved session.', 'info', 5000);
  }
}

function saveSessionState() {
  if (phase !== 'work' && phase !== 'rest') return;
  const userPaused = isPaused && !autoPaused;
  const state = {
    phase,
    currentExerciseIndex,
    currentSetIndex,
    startTime,
    phaseStartTime,
    phaseDurationSeconds,
    sessionExercises,
    selectedWeek,
    selectedDayIndex,
    sourceDaySignature: sessionSourceDaySignature || planDaySignature(runningPlanDay()),
    planName: currentPlan?.criteria
      ? `${currentPlan.criteria.weeks}-week ${currentPlan.criteria.goal} plan`
      : 'Plan4Strength',
    musicStyle: currentMusicStyle(),
    musicWasPlaying: !!musicEngine?.isPlaying,
    isPaused: userPaused,
    autoPaused: false,
    pauseAccumulatedMs: pauseAccumulatedMs || 0,
    pauseStartedAt: userPaused ? (pauseStartTime || 0) : 0
  };
  try { localStorage.setItem('workoutSession', JSON.stringify(state)); } catch { /* ignore */ }
}

function clearSessionState() {
  localStorage.removeItem('workoutSession');
}

function discardSession() {
  clearSessionState();
  if (resumeBanner) resumeBanner.classList.add('hidden');
}

function applyEngineState(state) {
  if (!state) return;
  sessionExercises = state.sessionExercises;
  currentExerciseIndex = state.currentExerciseIndex;
  currentSetIndex = state.currentSetIndex;
  phase = state.phase;
  startTime = state.startTime;
  phaseStartTime = state.phaseStartTime;
  phaseDurationSeconds = state.phaseDurationSeconds;
  isPaused = !!state.isPaused;
  autoPaused = !!state.autoPaused;
  pauseStartTime = state.pauseStartedAt || 0;
  pauseAccumulatedMs = state.pauseAccumulatedMs || 0;
  ignoreVisibilityUntil = state.ignoreVisibilityUntil || (Date.now() + 800);
}

async function resumeSession(fromGesture = false) {
  const saved = localStorage.getItem('workoutSession');
  if (!saved) return;

  try {
    const raw = JSON.parse(saved);
    sessionSourceDaySignature = raw.sourceDaySignature || null;
    notifyIfSessionPredatesPreviewEdits(raw);
    const restored = Engine ? Engine.restoreSession(raw, Date.now()) : null;
    if (restored) {
      applyEngineState(restored);
      sessionPlanName = restored.planName || raw.planName || 'Plan4Strength';
    } else {
      sessionExercises = (raw.sessionExercises || []).map(ex => ({
        ...ex,
        completedSets: Array.isArray(ex.completedSets) ? ex.completedSets : []
      }));
      currentExerciseIndex = raw.currentExerciseIndex || 0;
      currentSetIndex = raw.currentSetIndex || 0;
      phase = raw.phase === 'rest' ? 'rest' : 'work';
      startTime = raw.startTime || Date.now();
      phaseDurationSeconds = raw.phaseDurationSeconds || 30;
      isPaused = !!raw.isPaused;
      autoPaused = false;
      pauseStartTime = raw.pauseStartedAt || 0;
      pauseAccumulatedMs = raw.pauseAccumulatedMs || 0;
      const savedStart = raw.phaseStartTime;
      phaseStartTime = savedStart || Date.now();
      const tNow = (isPaused && pauseStartTime) ? pauseStartTime : Date.now();
      const remain = Math.max(0, phaseDurationSeconds - Math.floor(Math.max(0, tNow - phaseStartTime - pauseAccumulatedMs) / 1000));
      if (!savedStart || remain <= 0) {
        phaseStartTime = Date.now();
        pauseAccumulatedMs = 0;
        if (isPaused) pauseStartTime = Date.now();
      }
      sessionPlanName = raw.planName || 'Plan4Strength';
    }
    selectedWeek = raw.selectedWeek ?? null;
    selectedDayIndex = raw.selectedDayIndex ?? null;
    sessionSaved = false;
    ignoreVisibilityUntil = Date.now() + 800;

    if (!currentExercise()) {
      showLoadError('Could not restore that session. Start the day again.');
      clearSessionState();
      return;
    }

    document.addEventListener('visibilitychange', handleVisibilityChange);
    startAudioKeepAlive();
    const Coexist = getAudioCoexistence();
    const restoredStyle = raw.musicStyle || 'off';
    const desired = Coexist && typeof Coexist.desiredAudioSessionType === 'function'
      ? Coexist.desiredAudioSessionType(restoredStyle)
      : (restoredStyle === 'device' || restoredStyle === 'off' ? 'ambient' : null);
    if (desired && Coexist && typeof Coexist.probeAndApplyAudioSession === 'function') {
      Coexist.probeAndApplyAudioSession(desired);
    }
    requestWakeLock({ allowNoSleepVideo: fromGesture }).catch(() => {});

    if (raw.musicStyle) {
      if (musicStyleSelect) musicStyleSelect.value = raw.musicStyle;
      if (musicStyleActive) musicStyleActive.value = raw.musicStyle;
      setMusicStyleUI(raw.musicStyle);
      lastAppliedMusicStyle = raw.musicStyle || 'off';
      musicEngine.setStyle(raw.musicStyle);
    }
    if (raw.musicWasPlaying && shouldAutoStartMusic()) {
      musicEngine.start();
      updateMusicButton();
    }

    if (resumeBanner) resumeBanner.classList.add('hidden');
    saveSessionState();

    if (phase === 'rest') {
      showScreen(restScreen);
      updateRestHeading();
      const nextEx = currentExercise();
      if (nextExerciseNameEl) nextExerciseNameEl.textContent = nextEx.name;
      fillRestCoaching(nextEx);
      fillUpNext(restNextNameEl);
      fillRestLongevityCue(nextEx);
      const remain = Engine
        ? Engine.remainingSeconds(clockSnapshot(), Date.now())
        : Math.max(0, phaseDurationSeconds - Math.floor((Date.now() - phaseStartTime) / 1000));
      if (restTimerEl) restTimerEl.textContent = formatTime(remain);
      const demoViewTimer = document.getElementById('demoViewTimer');
      if (demoViewTimer) demoViewTimer.textContent = formatTime(remain);
      startTimer();
      updatePauseUI();
    } else {
      showScreen(activeScreen);
      enterWork(true);
    }
  } catch {
    if (resumeBanner) resumeBanner.classList.remove('hidden');
  }
}

// -------------------------- Session control --------------------------

function workSeconds(ex) {
  const d = parseInt(ex.workDuration, 10);
  return Number.isFinite(d) && d > 0 ? d : 30;
}

function restSeconds(ex) {
  const d = parseInt(ex.rest, 10);
  return Number.isFinite(d) && d > 0 ? d : 45;
}

function setWorkLabel(ex) {
  const phase = (ex.phase || 'work').toLowerCase();
  if (phase === 'warmup' || phase === 'cooldown') {
    const muscles = (ex.primary || []).filter(Boolean).join(', ');
    return muscles ? `Targets: ${muscles}` : (phase === 'warmup' ? 'Prep movement' : 'Recovery stretch');
  }
  const load = formatWorkingWeightLabel(ex.workingWeightKg);
  const loadSuffix = load ? ` · ${load}` : '';
  if (selectedDay?.sessionStyle === 'hiit' && phase === 'work') {
    return `${ex.sets} rounds · ${ex.repsDisplay || workSeconds(ex) + 's'} work · ${restSeconds(ex)}s rest${loadSuffix}`;
  }
  const reps = ex.repsDisplay || 'your target reps';
  return `${ex.sets} sets · aim for ${reps} each set · ${restSeconds(ex)}s rest${loadSuffix}`;
}

function exercisePhase(ex) {
  return (ex?.phase || 'work').toLowerCase();
}

function isMobilityExercise(ex) {
  const p = exercisePhase(ex);
  return p === 'warmup' || p === 'cooldown';
}

let pendingWeightSheet = null; // { mapped, missingIndexes } while sheet is open

function closeWeightSheet(clearPending) {
  const modal = document.getElementById('weightSheetModal');
  if (modal) modal.classList.add('hidden');
  if (clearPending !== false) pendingWeightSheet = null;
}

function syncSheetInputToPreview(index, displayValue) {
  const preview = document.querySelector('[data-working-weight-index="' + index + '"]')
    || document.getElementById('workingWeight-' + index);
  if (preview) {
    preview.value = displayValue;
    preview.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

function formatSheetDisplayFromKg(kg) {
  if (kg == null || !(kg > 0)) return '';
  const unit = getRunnerWeightUnit();
  const value = unit === 'lb' ? Math.round(kg * 2.20462 * 10) / 10 : kg;
  const decimals = unit === 'lb' ? 1 : (Number.isInteger(value) ? 0 : 2);
  return value.toFixed(decimals).replace(/\.0+$/, '').replace(/(\.\d)0+$/, '$1');
}

function updateWeightSheetContinueEnabled() {
  const btn = document.getElementById('weightSheetContinue');
  const list = document.getElementById('weightSheetList');
  if (!btn || !list) return;
  const inputs = list.querySelectorAll('[data-sheet-weight-index]');
  let allFilled = inputs.length > 0;
  const parseKg = (Engine && typeof Engine.parseWorkingWeightKg === 'function')
    ? Engine.parseWorkingWeightKg
    : null;
  inputs.forEach(input => {
    const unit = getRunnerWeightUnit();
    const kg = displayWeightToKg(input.value, unit);
    if (parseKg ? parseKg(kg) == null : !(kg > 0)) allFilled = false;
  });
  btn.disabled = !allFilled;
}

function renderWeightSheetList(indexes, exercises) {
  const list = document.getElementById('weightSheetList');
  if (!list) return;
  const unit = getRunnerWeightUnit();
  const rows = (indexes || []).map(i => {
    const ex = exercises[i] || {};
    const name = escapeHtmlRunner(ex.name || ('Move ' + (i + 1)));
    let hint = '';
    if (lastLoads && typeof lastLoads === 'object' && ex.id) {
      const lastKg = lastLoads[ex.id];
      if (lastKg && lastKg > 0) {
        const suggestionKg = lastKg >= 20 ? lastKg + 2.5 : lastKg + 1;
        const lastDisplay = unit === 'lb' ? Math.round(lastKg * 2.20462 * 10) / 10 : lastKg;
        const sugDisplay = unit === 'lb' ? Math.round(suggestionKg * 2.20462 * 10) / 10 : suggestionKg;
        const ld = unit === 'lb' ? 1 : (Number.isInteger(lastDisplay) ? 0 : 2);
        const sd = unit === 'lb' ? 1 : (Number.isInteger(sugDisplay) ? 0 : 2);
        const lastStr = lastDisplay.toFixed(ld).replace(/\.0+$/, '').replace(/(\.\d)0+$/, '$1');
        const sugStr = sugDisplay.toFixed(sd).replace(/\.0+$/, '').replace(/(\.\d)0+$/, '$1');
        hint = `<div class="text-xs text-blue-600 mt-0.5 flex items-center gap-1">
          <span>Last: ${lastStr} ${escapeHtmlRunner(unit)}</span>
          <button type="button" data-sheet-try-weight="${i}" data-sheet-try-kg="${suggestionKg}" class="underline font-medium hover:text-blue-800">Try ${sugStr} ${escapeHtmlRunner(unit)}</button>
        </div>`;
      }
    }
    const preview = document.querySelector('[data-working-weight-index="' + i + '"]');
    const existing = preview && preview.value ? preview.value : '';
    return `<div class="border border-gray-200 rounded-lg p-3" data-sheet-row="${i}">
      <div class="text-sm font-medium text-gray-900 mb-1.5">${name}</div>
      <div class="flex items-center gap-2">
        <label class="text-xs text-gray-500" for="sheetWeight-${i}">Weight</label>
        <input id="sheetWeight-${i}" type="number" inputmode="decimal" min="0" step="0.5"
          data-sheet-weight-index="${i}"
          class="runner-weight-input border border-gray-300 rounded-md px-2 py-1.5 text-sm"
          placeholder="—" aria-label="Working weight for ${name}" value="${escapeHtmlRunner(existing)}" />
        <span class="text-xs text-gray-500">${escapeHtmlRunner(unit)}</span>
      </div>
      ${hint}
    </div>`;
  }).join('');
  list.innerHTML = rows || '<p class="text-sm text-gray-500">No loaded moves need a weight.</p>';

  list.querySelectorAll('[data-sheet-weight-index]').forEach(input => {
    input.addEventListener('input', () => {
      const idx = parseInt(input.getAttribute('data-sheet-weight-index'), 10);
      syncSheetInputToPreview(idx, input.value);
      updateWeightSheetContinueEnabled();
    });
  });
  list.querySelectorAll('[data-sheet-try-weight]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.getAttribute('data-sheet-try-weight'), 10);
      const kg = parseFloat(btn.getAttribute('data-sheet-try-kg'));
      const display = formatSheetDisplayFromKg(kg);
      const input = list.querySelector('[data-sheet-weight-index="' + idx + '"]');
      if (input) {
        input.value = display;
        syncSheetInputToPreview(idx, display);
        updateWeightSheetContinueEnabled();
      }
    });
  });
  updateWeightSheetContinueEnabled();
}

function openWeightSheet(mapped, missingIndexes) {
  pendingWeightSheet = { mapped, missingIndexes: (missingIndexes || []).slice() };
  renderWeightSheetList(pendingWeightSheet.missingIndexes, mapped);
  const modal = document.getElementById('weightSheetModal');
  if (modal) modal.classList.remove('hidden');
  const first = document.querySelector('#weightSheetList [data-sheet-weight-index]');
  try { if (first) first.focus(); } catch { /* ignore */ }
}

function applySheetWeightsIntoMapped(mapped) {
  const unit = getRunnerWeightUnit();
  document.querySelectorAll('#weightSheetList [data-sheet-weight-index]').forEach(input => {
    const idx = parseInt(input.getAttribute('data-sheet-weight-index'), 10);
    if (!Number.isFinite(idx) || !mapped[idx]) return;
    syncSheetInputToPreview(idx, input.value);
    mapped[idx].workingWeightKg = displayWeightToKg(input.value, unit);
  });
  return mapped;
}

function proceedAfterWeightSheet(skip) {
  if (!pendingWeightSheet || !pendingWeightSheet.mapped) {
    closeWeightSheet(true);
    return;
  }
  let mapped = pendingWeightSheet.mapped;
  mapped = applySheetWeightsIntoMapped(mapped);
  if (!skip) {
    const enteredKg = readPreviewWorkingWeights();
    const requires = Engine && typeof Engine.requiresWorkingWeight === 'function'
      ? Engine.requiresWorkingWeight
      : null;
    const parseKg = Engine && typeof Engine.parseWorkingWeightKg === 'function'
      ? Engine.parseWorkingWeightKg
      : null;
    if (StartWeightGate && requires && parseKg) {
      const decision = StartWeightGate.startDecision(mapped, enteredKg, requires, parseKg);
      if (!decision.canBegin) {
        renderWeightSheetList(decision.missing || pendingWeightSheet.missingIndexes, mapped);
        return;
      }
    }
  }
  closeWeightSheet(true);
  beginWorkoutFromMapped(mapped);
}

function beginWorkoutFromMapped(mapped) {
  if (!mapped || !mapped.length) {
    showLoadError('This day has no exercises to run. Generate the plan again.');
    return;
  }
  sessionSourceDaySignature = planDaySignature(selectedDay);
  if (Engine) {
    applyEngineState(Engine.createSession(mapped, Date.now()));
  } else {
    sessionExercises = mapped;
    currentExerciseIndex = 0;
    currentSetIndex = 0;
    phase = 'work';
    startTime = Date.now();
    isPaused = false;
    autoPaused = false;
  }
  ignoreVisibilityUntil = Date.now() + 800;
  sessionSaved = false;
  if (resumeBanner) resumeBanner.classList.add('hidden');
  sessionPlanName = currentSavedPlanName
    || (currentPlan.criteria ? `${currentPlan.criteria.weeks}-week ${currentPlan.criteria.goal} plan` : 'Plan4Strength');

  document.addEventListener('visibilitychange', handleVisibilityChange);
  startAudioKeepAlive();
  requestWakeLock({ allowNoSleepVideo: true }).catch(() => {});

  if (shouldAutoStartMusic()) {
    musicEngine.start();
    updateMusicButton();
  }

  try {
    enterRest(true);
  } catch (err) {
    console.error(err);
    showLoadError('Could not start the workout.');
  }
}

async function startWorkout() {
  if (!currentPlan) return;

  // Unlock audio / speech on the Start user gesture so rest 3-2-1 beeps can fire on iOS
  try {
    const Coexist = getAudioCoexistence();
    const desired = Coexist && typeof Coexist.desiredAudioSessionType === 'function'
      ? Coexist.desiredAudioSessionType(currentMusicStyle())
      : (currentMusicStyle() === 'device' || currentMusicStyle() === 'off' ? 'ambient' : null);
    if (desired && Coexist && typeof Coexist.probeAndApplyAudioSession === 'function') {
      Coexist.probeAndApplyAudioSession(desired);
    }
    const ctx = await ensureAudioRunning();
    if (ctx) {
      await ctx.resume();
      const buf = ctx.createBuffer(1, 1, 22050);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.start(0);
      // Gate silent keep-alive: device+tones skips it to reduce Spotify interruptions.
      // Residual: without it, beeps may fail after long screen-off until a gesture resumes ctx.
      if (shouldArmSilentKeepAlive()) startSilentAudioKeepAlive(ctx);
      else stopSilentAudioKeepAlive();
    }
  } catch { /* ignore */ }
  if (window.speechSynthesis) window.speechSynthesis.getVoices();

  if (!daySelect.value) { showLoadError('No workout day selected.'); return; }
  const selection = JSON.parse(daySelect.value);
  const weekObj = currentPlan.plan.find(w => w.week === selection.week);
  if (!weekObj) { showLoadError('Selected day not found in plan.'); return; }
  selectedDay = (selection.arrayIndex != null ? weekObj.days[selection.arrayIndex] : null)
    || weekObj.days.find(d => d.dayIndex === selection.dayIndex)
    || weekObj.days[selection.dayIndex];
  selectedWeek = selection.week;
  selectedDayIndex = selection.dayIndex;
  if (!selectedDay || selectedDay.type !== 'workout') { showLoadError('Selected day is not a workout day.'); return; }
  if (typeof WorkoutMobility !== 'undefined') {
    WorkoutMobility.ensureDayMobility(selectedDay, currentPlan.criteria || {});
  }
  const enteredKg = readPreviewWorkingWeights();
  const enriched = (selectedDay.exercises || []).map((ex, i) => ({
    ...ex,
    equipment: catalogEquipmentFor(ex),
    workingWeightKg: Object.prototype.hasOwnProperty.call(enteredKg, i) ? enteredKg[i] : (ex.workingWeightKg ?? null)
  }));
  const mapped = Engine
    ? Engine.normalizeExercises(enriched)
    : enriched.map(ex => {
        const p = (ex.phase || (ex.slot === 'warmup' || ex.slot === 'cooldown' ? ex.slot : 'work'));
        const id = ex.id || '';
        return {
          ...ex,
          phase: p,
          demoAnimUrl: ex.demoAnimUrl || (id ? `/demos/${id}.webp` : null),
          completedSets: []
        };
      });
  if (!mapped.length) {
    showLoadError('This day has no exercises to run. Generate the plan again.');
    return;
  }
  const requires = Engine && typeof Engine.requiresWorkingWeight === 'function'
    ? Engine.requiresWorkingWeight
    : null;
  const parseKg = Engine && typeof Engine.parseWorkingWeightKg === 'function'
    ? Engine.parseWorkingWeightKg
    : null;
  const decision = (StartWeightGate && typeof StartWeightGate.startDecision === 'function' && requires && parseKg)
    ? StartWeightGate.startDecision(enriched, enteredKg, requires, parseKg)
    : { canBegin: true, missing: [], next: 'enterRest' };
  if (!decision.canBegin || decision.next === 'showWeightSheet') {
    openWeightSheet(mapped, decision.missing || []);
    return;
  }
  beginWorkoutFromMapped(mapped);
}

let wakeLockWanted = false;
let noSleepVideo = null;

function ensureNoSleepVideo() {
  if (noSleepVideo) return noSleepVideo;
  const v = document.createElement('video');
  v.setAttribute('playsinline', '');
  v.setAttribute('webkit-playsinline', '');
  v.setAttribute('muted', '');
  v.muted = true;
  v.defaultMuted = true;
  v.loop = true;
  v.playsInline = true;
  v.autoplay = true;
  v.setAttribute('aria-hidden', 'true');
  v.tabIndex = -1;
  v.style.cssText = 'position:fixed;width:2px;height:2px;opacity:0.01;pointer-events:none;bottom:0;left:0;z-index:0;';
  v.src = '/nosleep.mp4';
  document.body.appendChild(v);
  noSleepVideo = v;
  return v;
}

function pauseNoSleepVideo() {
  if (noSleepVideo) {
    try { noSleepVideo.pause(); } catch { /* ignore */ }
  }
}

function startNoSleepVideo() {
  const v = ensureNoSleepVideo();
  const play = () => v.play().catch(() => {});
  play();
  setTimeout(play, 50);
}

function stopNoSleepVideo() {
  if (!noSleepVideo) return;
  try { noSleepVideo.pause(); } catch { /* ignore */ }
  try { noSleepVideo.remove(); } catch { /* ignore */ }
  noSleepVideo = null;
}

async function requestWakeLock(opts = {}) {
  wakeLockWanted = true;
  let gotLock = false;
  if ('wakeLock' in navigator) {
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      gotLock = !!wakeLock;
      if (wakeLock && typeof wakeLock.addEventListener === 'function') {
        wakeLock.addEventListener('release', () => {
          if (wakeLockWanted && document.visibilityState === 'visible' && phase !== 'setup' && phase !== 'finish') {
            requestWakeLock({ allowNoSleepVideo: false }).catch(() => {});
          }
        });
      }
    } catch {
      // denied — iOS Safari typically has no Screen Wake Lock
    }
  }
  if (gotLock) {
    pauseNoSleepVideo();
    return;
  }
  // Only fall back to the noSleep video when the wakeLock API is absent and
  // the caller explicitly allows it (user-gesture paths only).
  if (opts.allowNoSleepVideo && !('wakeLock' in navigator)) {
    startNoSleepVideo();
  }
}

function releaseWakeLock() {
  wakeLockWanted = false;
  if (wakeLock) {
    wakeLock.release().catch(() => {});
    wakeLock = null;
  }
  stopNoSleepVideo();
}

function handleBeforeUnload(e) {
  persistSessionSnapshot();
  if (phase === 'work' || phase === 'rest') {
    e.preventDefault();
    e.returnValue = '';
  }
}

function pauseWorkout(auto = false) {
  if (isPaused || (phase !== 'work' && phase !== 'rest')) return;
  isPaused = true;
  autoPaused = auto;
  pauseStartTime = Date.now();
  clearInterval(timerInterval);
  stopSpeech();
  if (musicEngine && musicEngine.isPlaying) musicEngine.setVolume(0.05);
  updatePauseUI();
  saveSessionState();
}

function resumeWorkout(opts = {}) {
  if (!isPaused) return;
  const pauseDuration = Date.now() - (pauseStartTime || Date.now());
  phaseStartTime += pauseDuration;
  if (startTime) startTime += pauseDuration;
  isPaused = false;
  autoPaused = false;
  const targetVol = phase === 'rest' ? 0.35 : 1.0;
  const Coexist = getAudioCoexistence();
  const shouldPlay = Coexist && typeof Coexist.shouldPlayMusicOnResume === 'function'
    ? Coexist.shouldPlayMusicOnResume({ musicStyle: currentMusicStyle(), isPlaying: musicEngine.isPlaying, fromVisibility: !!opts.fromVisibility })
    : (!!opts.fromVisibility ? false : (musicEngine.isPlaying || shouldAutoStartMusic()));
  if (shouldPlay) {
    if (musicEngine.isPlaying) {
      musicEngine.setVolume(targetVol);
      // iOS may have suspended the audio element while the phone was locked
      musicEngine.audio.play().catch(() => {});
    } else if (shouldAutoStartMusic() && (phase === 'work' || phase === 'rest')) {
      musicEngine.start();
      musicEngine.setVolume(targetVol);
    }
  }
  startTimer();
  updatePauseUI();
  saveSessionState();
  requestWakeLock({ allowNoSleepVideo: !opts.fromVisibility }).catch(() => {});
}

function runningPlanDay() {
  if (currentPlan && selectedWeek != null && selectedDayIndex != null) {
    const week = (currentPlan.plan || []).find(w => w.week === selectedWeek);
    const day = week?.days?.find(d => (d.dayIndex ?? d.DayIndex) === selectedDayIndex)
      || week?.days?.[selectedDayIndex];
    if (day) return day;
  }
  // Fallback for legacy sessions without saved coordinates; never prefer a changed preview selection.
  if (selectedDay && Array.isArray(selectedDay.exercises)) return selectedDay;
  return previewSelectedDay();
}

function pausedSwapElements() {
  const prefix = phase === 'rest' ? 'restPaused' : 'paused';
  return {
    button: document.getElementById(prefix + 'SwapExerciseBtn'),
    picker: document.getElementById(prefix + 'SwapPicker'),
    alternatives: document.getElementById(prefix + 'SwapAlternatives'),
    keep: document.getElementById(prefix + 'KeepSwap')
  };
}

async function openPausedSwapPicker() {
  const ex = currentExercise();
  if (!isPaused || (phase !== 'work' && phase !== 'rest') || !ex || isMobilityExercise(ex)) return;
  const { button, picker, alternatives, keep } = pausedSwapElements();
  if (!picker || !alternatives) return;
  picker.classList.remove('hidden');
  if (button) button.classList.add('hidden');
  if (keep) keep.checked = false; // Session-only is the default for every paused swap.
  if (!previewCache) {
    alternatives.innerHTML = '<p class="text-sm text-gray-500">Loading alternatives…</p>';
    await ensurePreviewCache();
    if (!isPaused || currentExercise() !== ex) return;
  }
  renderSwapPickerContents(
    alternatives,
    swapAlternatives(ex, sessionExercises),
    alternatives.id + '-list',
    newId => swapPausedExercise(newId));
}

function closePausedSwapPicker() {
  const { button, picker } = pausedSwapElements();
  const ex = currentExercise();
  if (picker) picker.classList.add('hidden');
  if (button && isPaused && ex && !isMobilityExercise(ex)) button.classList.remove('hidden');
}

function swapPausedExercise(newId) {
  const old = currentExercise();
  const cat = previewCache && previewCache[newId];
  if (!isPaused || (phase !== 'work' && phase !== 'rest') || !old || !cat || isMobilityExercise(old)) return false;
  if (!swapAlternatives(old, sessionExercises).some(a => a.id === newId)) return false;

  const { keep } = pausedSwapElements();
  const planExerciseIndex = currentExerciseIndex -
    sessionExercises.slice(0, currentExerciseIndex).filter(ex => ex.isSwapHistory).length;
  const replacement = swappedExercise(old, cat, true);
  // A session-only swap changes the running id but not the plan id. Preserve the
  // plan identity across any number of swaps so a later opt-in can find its move.
  replacement.runnerPlanExerciseIndex = Number.isInteger(old.runnerPlanExerciseIndex)
    ? old.runnerPlanExerciseIndex
    : planExerciseIndex;
  replacement.runnerPlanExerciseId = old.runnerPlanExerciseId || old.id;
  const oldSets = Math.max(1, parseInt(old.sets, 10) || 1);
  const elapsedSets = Math.max(0, Math.min(currentSetIndex, oldSets));
  const completedSets = (old.completedSets || []).slice(0, elapsedSets);
  replacement.completedSets = [];
  replacement.sets = Math.max(1, oldSets - elapsedSets);

  if (elapsedSets > 0) {
    // Keep the original exercise and its real sets in the saved session/history.
    const originalHistory = { ...old, sets: elapsedSets, completedSets, isSwapHistory: true };
    sessionExercises.splice(currentExerciseIndex, 1, originalHistory, replacement);
    currentExerciseIndex += 1;
  } else {
    replacement.sets = oldSets;
    sessionExercises[currentExerciseIndex] = replacement;
  }
  currentSetIndex = 0;

  // Paused swaps are session-only unless the user explicitly opts into a saved-plan edit.
  let keepSaveFailed = false;
  if (keep?.checked) {
    const day = runningPlanDay();
    let targetIndex = replacement.runnerPlanExerciseIndex;
    let planExercise = day?.exercises?.[targetIndex];
    if (!planExercise || (planExercise.id !== old.id && planExercise.id !== replacement.runnerPlanExerciseId)) {
      targetIndex = day?.exercises?.findIndex(ex =>
        ex.id === old.id || ex.id === replacement.runnerPlanExerciseId) ?? -1;
      planExercise = targetIndex >= 0 ? day.exercises[targetIndex] : null;
    }
    if (planExercise) {
      day.exercises[targetIndex] = swappedExercise(planExercise, cat, true);
      replacement.runnerPlanExerciseIndex = targetIndex;
      sessionSourceDaySignature = planDaySignature(day);
      persistDayExerciseEdit(day);
    } else {
      keepSaveFailed = true;
      if (typeof showToast === 'function') {
        showToast('Swapped for this session, but the saved plan could not be updated.', 'error');
      }
    }
  }

  if (phase === 'work') {
    phaseDurationSeconds = workSeconds(replacement);
    phaseStartTime = pauseStartTime || Date.now();
    pauseAccumulatedMs = 0;
    elapsedPhaseSeconds = 0;
    fillExerciseHeader(replacement);
    if (timerDisplayEl) timerDisplayEl.textContent = formatTime(phaseDurationSeconds);
    updatePhaseProgressBar(workProgressBar, phaseDurationSeconds, phaseDurationSeconds);
    fillUpNext(workNextNameEl);
    updateProgress();
  } else {
    if (nextExerciseNameEl) nextExerciseNameEl.textContent = replacement.name;
    fillRestCoaching(replacement);
    fillRoundBadges(replacement);
    fillRestLongevityCue(replacement);
    fillUpNext(restNextNameEl);
  }

  updatePauseUI();
  saveSessionState();
  if (!keepSaveFailed && typeof showToast === 'function') showToast(`Swapped to ${cat.name}`, 'success');
  return true;
}

function updatePauseUI() {
  const pausedOverlay = document.getElementById('pausedOverlay');
  const restPausedOverlay = document.getElementById('restPausedOverlay');
  const pauseBtn = document.getElementById('pauseBtn');
  const ex = currentExercise();

  if (pausedOverlay) pausedOverlay.classList.toggle('hidden', !isPaused);
  if (restPausedOverlay) restPausedOverlay.classList.toggle('hidden', !isPaused);
  if (pauseBtn) pauseBtn.classList.toggle('hidden', isPaused);

  ['paused', 'restPaused'].forEach(prefix => {
    const name = document.getElementById(prefix + 'ExerciseName');
    const button = document.getElementById(prefix + 'SwapExerciseBtn');
    const picker = document.getElementById(prefix + 'SwapPicker');
    if (name) name.textContent = ex ? ex.name : '';
    if (button) button.classList.toggle('hidden', !isPaused || !ex || isMobilityExercise(ex));
    if (picker) picker.classList.add('hidden');
  });

  const demoViewTimerLabel = document.getElementById('demoViewTimerLabel');
  if (demoViewTimerLabel) {
    if (isPaused) {
      demoViewTimerLabel.textContent = 'PAUSED';
    } else if (phase === 'rest') {
      demoViewTimerLabel.textContent = noSetsCompletedYet() ? 'GET READY' : 'REST';
    }
  }
}

function onVolumeChange(e) {
  const value = parseInt(e.target.value, 10);
  document.getElementById('volumeValue').textContent = value + '%';
  if (musicEngine) musicEngine.setBaseVolume(value / 100);
  const Overflow = OverflowSettings || window.OverflowSettings;
  if (Overflow) Overflow.persistMusicVolume(value, localStorage);
  else try { localStorage.setItem('runnerMusicVolume', String(value)); } catch { /* ignore */ }
}

async function handleVisibilityChange() {
  if (Date.now() < ignoreVisibilityUntil) return;
  if (document.visibilityState === 'hidden') {
    persistSessionSnapshot();
    if (!isPaused && phase !== 'setup' && phase !== 'finish') {
      pauseWorkout(true);
    }
    musicWasPlayingWhenHidden = shouldAutoStartMusic() && !!(musicEngine && musicEngine.isPlaying);
    // Keep nosleep armed while mid-session; pausing here kills the iOS fallback.
    const pauseVideo = (StayAwake && typeof StayAwake.shouldPauseNoSleepOnHidden === 'function')
      ? StayAwake.shouldPauseNoSleepOnHidden(phase, wakeLockWanted)
      : !(wakeLockWanted && (phase === 'work' || phase === 'rest'));
    if (pauseVideo) pauseNoSleepVideo();
  } else {
    // Visible branch must not start/resume any media without a gesture.
    if (phase !== 'setup' && phase !== 'finish') {
      await requestWakeLock({ allowNoSleepVideo: false });
    }
    if (autoPaused && !quitSheetOpen) {
      resumeWorkout({ fromVisibility: true });
    }
    if (demoViewOpen) startDemoFlip(document.getElementById('demoViewMedia'));
  }
}

function showScreen(screen) {
  if (screen !== restScreen) closeDemoView({ restoreFocus: false });
  [setupScreen, editWorkoutScreen, activeScreen, restScreen, finishScreen].forEach(s => s.classList.remove('active'));
  screen.classList.add('active');
  document.body.classList.toggle('rest-phase', screen === restScreen);
  document.body.classList.toggle('edit-workout-open', screen === editWorkoutScreen);

  const inSession = screen === activeScreen || screen === restScreen;
  const editing = screen === editWorkoutScreen;
  // Keep demo flip alive when returning to a screen that has media
  if (typeof setWorkoutChromeVisible === 'function') {
    setWorkoutChromeVisible(!inSession && !editing);
  } else {
    document.body.classList.toggle('workout-active', inSession || editing);
  }
}

function openDemoView() {
  if (phase !== 'rest') return;
  const ex = currentExercise();
  if (!ex) return;
  const demoView = document.getElementById('demoView');
  const demoViewTitle = document.getElementById('demoViewTitle');
  const demoViewMedia = document.getElementById('demoViewMedia');
  const demoViewTimer = document.getElementById('demoViewTimer');
  if (!demoView || !demoViewMedia) return;
  if (demoViewTitle) demoViewTitle.textContent = ex.name || '';
  const demoViewForm = document.getElementById('demoViewForm');
  if (demoViewForm) demoViewForm.textContent = formCueForExercise(ex) || '';
  demoViewMedia.innerHTML = exerciseMediaHtml(ex);
  startDemoFlip(demoViewMedia);
  if (demoViewTimer) demoViewTimer.textContent = restTimerEl ? restTimerEl.textContent : formatTime(phaseDurationSeconds);
  const demoViewTimerLabel = document.getElementById('demoViewTimerLabel');
  const restHeadingEl = document.getElementById('restHeading');
  if (demoViewTimerLabel) demoViewTimerLabel.textContent = isPaused ? 'PAUSED' : ((restHeadingEl && restHeadingEl.textContent.trim()) || 'REST');
  demoView.classList.remove('hidden');
  document.body.classList.add('demo-view-open');
  demoViewOpen = true;
  if (!(history.state && history.state.runnerDemo)) {
    try { history.pushState({ runnerDemo: true }, ''); } catch { /* ignore */ }
  }
  const backBtn = document.getElementById('demoBackBtn');
  if (backBtn && typeof backBtn.focus === 'function') {
    try { backBtn.focus(); } catch { /* ignore */ }
  }
}

function closeDemoView({ restoreFocus = true, fromPopstate = false } = {}) {
  if (!demoViewOpen) return;
  const demoView = document.getElementById('demoView');
  const demoViewMedia = document.getElementById('demoViewMedia');
  demoViewOpen = false;
  if (demoView) demoView.classList.add('hidden');
  stopDemoFlip();
  if (demoViewMedia) demoViewMedia.innerHTML = '';
  document.body.classList.remove('demo-view-open');
  if (!fromPopstate && history.state && history.state.runnerDemo) {
    try { history.back(); } catch { /* ignore */ }
  }
  if (restoreFocus) {
    const seeBtn = document.getElementById('seeDemoBtn');
    if (seeBtn && typeof seeBtn.focus === 'function') {
      try { seeBtn.focus(); } catch { /* ignore */ }
    }
  }
}

function currentExercise() {
  if (Engine) {
    return Engine.currentExercise({ sessionExercises, currentExerciseIndex });
  }
  return (sessionExercises || [])[currentExerciseIndex] || null;
}

/** free-exercise-db often has 0.jpg + 1.jpg — flip them as a JS fallback. */
function demoImageUrls(ex) {
  const primary = ex?.imageUrl || '';
  if (!primary) return [];
  const urls = [primary];
  if (/\/0\.(jpe?g|png|webp)(\?|$)/i.test(primary)) {
    urls.push(primary.replace(/\/0\.(jpe?g|png|webp)/i, '/1.$1'));
  } else if (/\/1\.(jpe?g|png|webp)(\?|$)/i.test(primary)) {
    urls.push(primary.replace(/\/1\.(jpe?g|png|webp)/i, '/0.$1'));
  }
  return urls;
}

/** Keep in sync with EXPECTED_IDS in scripts/install-grok-demos.py. */
const GROK_DEMO_IDS = new Set([
  "ab-wheel-rollout",
  "band-row",
  "barbell-back-squat",
  "barbell-bench-press",
  "barbell-row",
  "burpees",
  "db-bent-over-row",
  "db-chest-fly",
  "db-curl",
  "db-lunge",
  "db-overhead-press",
  "db-step-up",
  "db-triceps-extension",
  "farmers-carry",
  "hammer-curl",
  "hanging-knee-raise",
  "kettlebell-goblet-squat",
  "kettlebell-swing",
  "lateral-raise",
  "pull-up",
  "push-up",
  "renegade-row",
  "side-plank",
  "suitcase-carry",
  "wu-bw-squat",
  "wu-glute-bridge",
  "wu-calf-raise",
  "wu-band-disloc",
  "cd-ham-hinge",
  "wu-march",
  "wu-jacks",
  "wu-high-knees",
  "wu-dead-bug",
  "wu-arm-circles",
  "wu-scap-pushup",
  "wu-cat-cow",
  "wu-bird-dog",
  "wu-hip-circles",
  "wu-leg-swings",
  "wu-wrist-circles",
  "wu-shoulder-rolls",
  "wu-torso-twist",
  "cd-chest-door",
  "cd-tricep-oh",
  "cd-cross-body",
  "cd-child-pose",
  "cd-thread-needle",
  "cd-quad-stand",
  "cd-fig4",
  "cd-calf-wall",
  "cd-hip-flexor",
  "cd-cobra",
  "cd-knees-chest",
  "cd-forearm-stretch",
  "cd-neck-side",
  "cd-breathe",
  "db-romanian-deadlift",
  "dumbbell-romanian-deadlift"
]);

/** Bump with sw.js CACHE_NAME plan4strength-vN. */
const DEMO_WEBP_V = "10";

/** Prebuilt animated WebP under /demos (Grok batch + any other demos). */
function demoWebpUrl(ex) {
  if (!ex) return null;
  if (ex.demoAnimUrl) {
    const u = ex.demoAnimUrl;
    return u.includes("?") ? u : `${u}?v=${DEMO_WEBP_V}`;
  }
  if (!ex.id) return null;
  // Always try /demos/{id}.webp — onerror falls back to still flip / placeholder
  return `/demos/${encodeURIComponent(ex.id)}.webp?v=${DEMO_WEBP_V}`;
}

function exerciseMediaHtml(ex, options = {}) {
  const compact = !!options.compact;
  const urls = demoImageUrls(ex);
  const webp = demoWebpUrl(ex);

  const setAspectOnload = `onload="const f=this.closest('.demo-frame'); if(f && this.naturalWidth && this.naturalHeight && Math.abs(this.naturalWidth/this.naturalHeight - 1) > 0.02) { f.style.aspectRatio = this.naturalWidth + '/' + this.naturalHeight; f.style.setProperty('--demo-ar', String(this.naturalWidth / this.naturalHeight)); }"`;

  let frame;
  if (webp) {
    // Prefer animated WebP; on error fall back to still flip via onDemoWebpError
    const stills = urls.map(u => encodeURIComponent(u)).join('|');
    frame = `<div class="demo-frame demo-frame--anim" data-demo-flip="0" data-stills="${stills}">
      <img src="${webp}" alt="${escapeHtmlRunner(ex.name || 'Exercise demo')}" loading="eager"
        class="demo-frame__visible demo-frame__anim"
        onerror="if (window.onDemoWebpError) window.onDemoWebpError(this);"
        ${setAspectOnload} />
    </div>`;
  } else if (urls.length) {
    const imgs = urls.map((src, i) =>
      `<img src="${src}" alt="${escapeHtmlRunner(ex.name || 'Exercise demo')}" loading="eager" class="${i === 0 ? 'demo-frame__visible' : ''}" data-demo-idx="${i}" onerror="this.dataset.broken='1'; if (window.onDemoImgError) window.onDemoImgError(this);" ${setAspectOnload} />`
    ).join('');
    frame = `<div class="demo-frame" data-demo-flip="${urls.length > 1 ? '1' : '0'}">${imgs}</div>`;
  } else {
    frame = `<div class="demo-frame demo-frame--placeholder" aria-hidden="true">ðŸ‹ï¸</div>`;
  }

  const actions = [];
  const demo = ex.demoUrl || '';
  const isExRx = /exrx\.net/i.test(demo);
  if (demo) {
    actions.push(
      isExRx
        ? `<a href="${demo}" target="_blank" rel="noopener">ExRx form page</a>`
        : `<a href="${demo}" target="_blank" rel="noopener">Video search</a>`
    );
  }
  if (ex.name) {
    const q = encodeURIComponent(ex.name + ' exercise form');
    const yt = `https://www.youtube.com/results?search_query=${q}`;
    if (!demo || isExRx) {
      actions.push(`<a href="${yt}" target="_blank" rel="noopener">YouTube</a>`);
    }
  }

  const attribution = webp && ex.id && GROK_DEMO_IDS.has(ex.id)
    ? `<span class="demo-attribution">Demo art: Grok</span>`
    : '';

  // Corner attribution overlay goes inside the frame; skip the separate caption under rest.
  const frameWithAttribution = frame.replace('</div>', `${attribution}</div>`);

  return `
    <div class="demo-panel${compact ? ' demo-panel--rest' : ''}">
      ${frameWithAttribution}
      ${actions.length ? `<div class="demo-actions">${actions.join('')}</div>` : ''}
    </div>`;
}

function escapeHtmlRunner(str) {
  return window.escapeHtml ? window.escapeHtml(str) : (str ? String(str).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])) : '');
}

window.onDemoImgError = function onDemoImgError(img) {
  const frame = img.closest('.demo-frame');
  if (!frame) return;
  const imgs = [...frame.querySelectorAll('img')].filter(el => el.dataset.broken !== '1');
  if (!imgs.length) {
    frame.classList.add('demo-frame--placeholder');
    frame.innerHTML = 'ðŸ‹ï¸';
    return;
  }
  // Keep flipping only valid frames
  imgs[0].classList.add('demo-frame__visible');
  startDemoFlip(frame);
};

/** Animated WebP missing — fall back to free-exercise-db still flip. */
window.onDemoWebpError = function onDemoWebpError(img) {
  const frame = img.closest('.demo-frame');
  if (!frame) return;
  const raw = frame.getAttribute('data-stills') || '';
  const stills = raw.split('|').map(s => {
    try { return decodeURIComponent(s); } catch { return s; }
  }).filter(Boolean);
  if (!stills.length) {
    frame.classList.add('demo-frame--placeholder');
    frame.innerHTML = 'ðŸ‹ï¸';
    return;
  }
  frame.classList.remove('demo-frame--anim');
  frame.dataset.demoFlip = stills.length > 1 ? '1' : '0';
  frame.innerHTML = stills.map((src, i) =>
    `<img src="${src}" alt="" loading="eager" class="${i === 0 ? 'demo-frame__visible' : ''}" data-demo-idx="${i}" onerror="this.dataset.broken='1'; if (window.onDemoImgError) window.onDemoImgError(this);" />`
  ).join('');
  startDemoFlip(frame);
};

function stopDemoFlip() {
  if (demoFlipInterval) {
    clearInterval(demoFlipInterval);
    demoFlipInterval = null;
  }
}

function startDemoFlip(root) {
  stopDemoFlip();
  const frames = root
    ? (root.classList && root.classList.contains('demo-frame')
      ? [root]
      : [...root.querySelectorAll('.demo-frame')])
    : [...document.querySelectorAll('.demo-frame[data-demo-flip="1"]')];
  const flippers = frames.filter(f => f && f.dataset.demoFlip === '1');
  if (!flippers.length) return;

  demoFlipInterval = setInterval(() => {
    flippers.forEach(frame => {
      const imgs = [...frame.querySelectorAll('img')].filter(el => el.dataset.broken !== '1');
      if (imgs.length < 2) return;
      const active = imgs.findIndex(el => el.classList.contains('demo-frame__visible'));
      const next = (active + 1) % imgs.length;
      imgs.forEach((el, i) => el.classList.toggle('demo-frame__visible', i === next));
    });
  }, 900);
}

function setWorkChromeMode() {
  if (workTimerBlock) workTimerBlock.classList.remove('hidden');
  if (previewBlock) previewBlock.classList.add('hidden');
  if (completeSetBtn) completeSetBtn.classList.remove('hidden');
  if (document.getElementById('pauseBtn')) {
    document.getElementById('pauseBtn').classList.remove('hidden');
  }
  document.body.classList.add('work-phase');
}

/** Estimate target reps for logging (midpoint of range when possible). */
function estimateTargetReps(ex) {
  const m = String(ex.repsDisplay || '').match(/(\d+)\s*-\s*(\d+)/);
  if (m) return Math.round((parseInt(m[1], 10) + parseInt(m[2], 10)) / 2);
  const n = String(ex.repsDisplay || '').match(/(\d+)/);
  return n ? parseInt(n[1], 10) : 0;
}

function phaseContextLabel(ex) {
  if (!ex) return '';
  const p = exercisePhase(ex);
  const peers = sessionExercises.filter(e => exercisePhase(e) === p);
  const idx = Math.max(1, peers.indexOf(ex) + 1);
  const total = Math.max(peers.length, 1);
  const title = p === 'warmup' ? 'WARM-UP' : (p === 'cooldown' ? 'COOL-DOWN' : 'WORK');
  return `${title} ${idx}/${total}`;
}

function formCueForExercise(ex) {
  if (!ex) return '';
  if (isMobilityExercise(ex)) {
    const p = exercisePhase(ex);
    return ex.progression || (p === 'warmup' ? 'Move easily — prepare the muscles' : 'Breathe and ease tension');
  }
  return `Aim for ${ex.repsDisplay || 'your target'} reps this set`;
}

function fillRestCoaching(ex) {
  const formEl = document.getElementById('restCoachingForm');
  const form = formCueForExercise(ex);
  if (formEl) formEl.textContent = form;
  if (nextExerciseMetaEl) nextExerciseMetaEl.textContent = form || '';
}

function roundBadgeLabel(ex) {
  if (!ex) return '';
  if (isMobilityExercise(ex)) {
    const p = exercisePhase(ex);
    return p === 'warmup' ? 'Warm-up' : 'Cool-down';
  }
  const total = Math.max(1, ex.sets || 1);
  return `Round ${currentSetIndex + 1} / ${total}`;
}

function fillRoundBadges(ex) {
  const label = roundBadgeLabel(ex);
  if (setBadgeEl) setBadgeEl.textContent = label;
  if (restSetBadgeEl) restSetBadgeEl.textContent = label;
}

function fillExerciseHeader(ex) {
  if (!ex) return;
  if (exerciseNameEl) exerciseNameEl.textContent = ex.name || 'Exercise';
  const cueHtml = (window.LongevityLegs && typeof window.LongevityLegs.runnerCueHtml === 'function')
    ? window.LongevityLegs.runnerCueHtml(ex)
    : '';
  if (longevityCueEl) {
    longevityCueEl.innerHTML = cueHtml;
    longevityCueEl.classList.toggle('hidden', !cueHtml);
  }
  if (exerciseMetaEl) exerciseMetaEl.textContent = phaseContextLabel(ex);
  fillRoundBadges(ex);
  // Form / scale / coaching cues render on Rest only
  if (workCueEl) workCueEl.textContent = formCueForExercise(ex);
  if (completeSetBtn) completeSetBtn.textContent = 'DONE';
  updateWorkStats();
}

// Preview phase removed — functions kept as no-ops for call-site compatibility
function shouldPreviewMove() { return false; }
function showMovePreview() { }
function beginSetFromPreview() { }

function enterWork(resuming = false, fromGesture = false) {
  closeDemoView({ restoreFocus: false });
  const ex = currentExercise();
  if (!ex) {
    showLoadError('No exercise to run.');
    showScreen(setupScreen);
    return;
  }

  if (Engine) {
    const snapshot = {
      sessionExercises,
      currentExerciseIndex,
      currentSetIndex,
      phase,
      startTime,
      phaseStartTime,
      phaseDurationSeconds,
      isPaused,
      autoPaused,
      pauseStartedAt: pauseStartTime,
      pauseAccumulatedMs,
      ignoreVisibilityUntil
    };
    const snap = Engine.beginWork(snapshot, Date.now(), resuming);
    if (!snap.ok) {
      showLoadError('No exercise to run.');
      showScreen(setupScreen);
      return;
    }
    applyEngineState(snapshot);
    phase = 'work';
    phaseDurationSeconds = Engine.workSeconds(ex);
  } else {
    phase = 'work';
    phaseDurationSeconds = workSeconds(ex);
    if (!resuming) {
      phaseStartTime = Date.now();
      isPaused = false;
      autoPaused = false;
      pauseAccumulatedMs = 0;
    }
  }

  requestWakeLock({ allowNoSleepVideo: fromGesture }).catch(() => {});
  setWorkChromeMode();
  lastSpokenSecondKey = '';

  if (!resuming) {
    elapsedPhaseSeconds = 0;
    announcePhase('work');
  } else {
    const remain = Engine
      ? Engine.remainingSeconds(clockSnapshot(), Date.now())
      : Math.max(0, phaseDurationSeconds - Math.floor((Date.now() - phaseStartTime) / 1000));
    if (remain <= 0) {
      phaseStartTime = Date.now();
      pauseAccumulatedMs = 0;
    }
    elapsedPhaseSeconds = Math.max(0, phaseDurationSeconds - Math.max(0, remain <= 0 ? phaseDurationSeconds : remain));
  }

  fillExerciseHeader(ex);

  const remaining = Engine
    ? Engine.remainingSeconds(clockSnapshot(), Date.now())
    : Math.max(0, phaseDurationSeconds - elapsedPhaseSeconds);
  if (timerDisplayEl) timerDisplayEl.textContent = formatTime(remaining);
  updatePhaseProgressBar(workProgressBar, remaining, phaseDurationSeconds);

  updateProgress();
  startTimer();
  updatePauseUI();
  saveSessionState();
}

function startTimer() {
  clearInterval(timerInterval);
  timerInterval = setInterval(tick, 250);
}

function updatePhaseProgressBar(bar, remaining, total) {
  if (!bar || !total) return;
  const pct = Math.max(0, Math.min(100, (remaining / total) * 100));
  bar.style.width = `${pct}%`;
}

function tick() {
  if (isPaused || phaseBusy) return;
  const snap = clockSnapshot();
  const remaining = Engine
    ? Engine.remainingSeconds(snap, Date.now())
    : Math.max(0, phaseDurationSeconds - Math.floor((Date.now() - phaseStartTime) / 1000));
  elapsedPhaseSeconds = Math.max(0, (phaseDurationSeconds || 0) - remaining);

  if (phase === 'work') {
    if (timerDisplayEl) timerDisplayEl.textContent = formatTime(remaining);
    updatePhaseProgressBar(workProgressBar, remaining, phaseDurationSeconds);
    updateWorkStats();
    maybeCountdownCue('work', remaining);
    if (remaining === 0) {
      if (navigator.vibrate) navigator.vibrate([40, 40, 40]);
      completeSet(false);
    }
  } else if (phase === 'rest') {
    if (restTimerEl) restTimerEl.textContent = formatTime(remaining);
    const demoViewTimer = document.getElementById('demoViewTimer');
    if (demoViewOpen && demoViewTimer) demoViewTimer.textContent = formatTime(remaining);
    updatePhaseProgressBar(restProgressBar, remaining, phaseDurationSeconds);
    updateSessionClocks();
    maybeCountdownCue('rest', remaining);
    if (remaining === 0) {
      if (navigator.vibrate) navigator.vibrate(50);
      endRest();
    }
  }
}

/**
 * @param {boolean} early - user finished before the timer
 */
function completeSet(early = false) {
  if (isPaused || phase !== 'work' || phaseBusy) return;
  const ex = currentExercise();
  if (!ex) return;
  phaseBusy = true;
  stopDemoFlip();
  clearInterval(timerInterval);
  if (navigator.vibrate) navigator.vibrate(40);

  if (Engine) {
    const snapshot = {
      sessionExercises,
      currentExerciseIndex,
      currentSetIndex,
      phase,
      startTime,
      phaseStartTime,
      phaseDurationSeconds,
      isPaused
    };
    const result = Engine.completeSet(snapshot, Date.now());
    if (!result.ok) {
      phaseBusy = false;
      startTimer();
      return;
    }
    currentExerciseIndex = snapshot.currentExerciseIndex;
    currentSetIndex = snapshot.currentSetIndex;
    phase = snapshot.phase;
    phaseBusy = false;
    if (result.action === 'finish') {
      finishWorkout();
      return;
    }
    enterRest(false);
    return;
  }

  if (!Array.isArray(ex.completedSets)) ex.completedSets = [];
  const duration = Math.min(elapsedPhaseSeconds, phaseDurationSeconds);
  ex.completedSets.push({
    reps: estimateTargetReps(ex),
    durationSeconds: Math.max(1, duration || phaseDurationSeconds)
  });
  saveSessionState();

  const isLastSet = currentSetIndex + 1 >= (ex.sets || 1);
  const isLastExercise = currentExerciseIndex + 1 >= sessionExercises.length;

  if (isLastSet && isLastExercise) {
    phaseBusy = false;
    finishWorkout();
    return;
  }

  if (isLastSet) {
    currentExerciseIndex++;
    currentSetIndex = 0;
  } else {
    currentSetIndex++;
  }

  phaseBusy = false;
  enterRest(false);
}

function enterRest(fromGesture = false) {
  document.body.classList.remove('work-phase');
  closeDemoView({ restoreFocus: false });
  const nextEx = currentExercise();
  if (!nextEx) {
    finishWorkout();
    return;
  }
  phase = 'rest';
  phaseStartTime = Date.now();
  elapsedPhaseSeconds = 0;
  isPaused = false;
  autoPaused = false;
  lastSpokenSecondKey = '';
  stopDemoFlip();
  announcePhase('rest');

  const prevIdx = currentSetIndex === 0 ? currentExerciseIndex - 1 : currentExerciseIndex;
  const restSource = sessionExercises[Math.max(0, prevIdx)] || nextEx;
  phaseDurationSeconds = Engine ? Engine.restSeconds(restSource) : restSeconds(restSource);

  if (nextExerciseNameEl) nextExerciseNameEl.textContent = nextEx.name;
  fillRestCoaching(nextEx);
  fillRoundBadges(nextEx);
  fillUpNext(restNextNameEl);
  fillRestLongevityCue(nextEx);
  updateRestHeading();
  updateSessionClocks();
  restTimerEl.textContent = formatTime(phaseDurationSeconds);
  const demoViewTimer = document.getElementById('demoViewTimer');
  if (demoViewTimer) demoViewTimer.textContent = formatTime(phaseDurationSeconds);
  updatePhaseProgressBar(restProgressBar, phaseDurationSeconds, phaseDurationSeconds);

  if (musicEngine.isPlaying) musicEngine.setVolume(0.35);
  showScreen(restScreen);
  requestWakeLock({ allowNoSleepVideo: fromGesture }).catch(() => {});
  startTimer();
  saveSessionState();
}

function endRest() {
  if (isPaused) return;
  clearInterval(timerInterval);
  if (musicEngine.isPlaying) musicEngine.setVolume(1.0);
  if (navigator.vibrate) navigator.vibrate(30);
  showScreen(activeScreen);
  enterWork(false, true);
}

function movesListHtml() {
  if (!sessionExercises.length) return '<p class="text-sm text-gray-600">No moves in this session.</p>';
  const isHiit = selectedDay?.sessionStyle === 'hiit';
  return sessionExercises.map((ex, i) => {
    const movePhase = exercisePhase(ex);
    const isCurrent = i === currentExerciseIndex;
    const isDone = (ex.completedSets?.length || 0) >= (ex.sets || 1);
    const isWarmCool = movePhase === 'warmup' || movePhase === 'cooldown';
    let meta;
    if (isWarmCool) {
      meta = `${workSeconds(ex)}s`;
    } else if (isHiit) {
      meta = `${ex.sets} rounds · ${ex.repsDisplay || workSeconds(ex) + 's'} · ${restSeconds(ex)}s rest`;
    } else {
      meta = `${ex.sets} sets · ${ex.repsDisplay || 'target reps'} · ${restSeconds(ex)}s rest`;
    }
    const load = formatWorkingWeightLabel(ex.workingWeightKg);
    if (load) meta += ` · ${load}`;
    const tag = isWarmCool
      ? (movePhase === 'warmup' ? 'Warm-up' : 'Cool-down')
      : (isHiit ? 'HIIT' : 'Work');
    const tagClass = isWarmCool ? 'moves-item__tag--warmup' : 'moves-item__tag--work';
    return `<div class="moves-item ${isCurrent ? 'moves-item--current' : ''} ${isDone ? 'moves-item--done' : ''}">
      <span class="moves-item__idx">${i + 1}</span>
      <div class="moves-item__body">
        <div class="moves-item__name">${escapeHtmlRunner(ex.name)}</div>
        <div class="moves-item__meta">${escapeHtmlRunner(meta)}</div>
      </div>
      <span class="moves-item__tag ${tagClass}">${tag}</span>
    </div>`;
  }).join('');
}

function openMovesList() {
  if (!movesList || !sessionExercises.length) return;
  movesList.innerHTML = movesListHtml();
  if (movesListModal) movesListModal.classList.remove('hidden');
}

function closeMovesList() {
  if (movesListModal) movesListModal.classList.add('hidden');
}

function skipCurrentExercise() {
  if (phase !== 'work' && phase !== 'rest') return;
  if (sessionExercises.length === 0) return;

  // Mark any incomplete sets as skipped (0 reps)
  const ex = currentExercise();
  if (ex && ex.completedSets.length < ex.sets) {
    const remaining = ex.sets - ex.completedSets.length;
    for (let i = 0; i < remaining; i++) {
      ex.completedSets.push({ reps: 0, durationSeconds: 0 });
    }
  }

  currentExerciseIndex++;
  currentSetIndex = 0;

  if (currentExerciseIndex >= sessionExercises.length) {
    finishWorkout();
    return;
  }

  // Show a brief toast
  if (typeof showToast === 'function') showToast('Skipped — next exercise', 'info');
  
  enterRest(true);
}

function goBackExercise() {
  if (phase !== 'work' && phase !== 'rest') return;
  if (currentExerciseIndex <= 0) return;

  // Clear completed sets on the current exercise so we can redo it
  const ex = currentExercise();
  if (ex) ex.completedSets = [];

  currentExerciseIndex--;
  currentSetIndex = 0;

  if (typeof showToast === 'function') showToast('Going back', 'info');
  
  // If we're in rest phase, restart rest for the previous exercise
  if (phase === 'rest') {
    clearInterval(timerInterval);
  }
  enterWork(false, true);
}

function stopSessionMedia() {
  try { clearInterval(timerInterval); } catch { /* ignore */ }
  timerInterval = null;
  try { stopDemoFlip(); } catch { /* ignore */ }
  try { stopSpeech(); } catch { /* ignore */ }
  try { if (musicEngine) { musicEngine.stop(); updateMusicButton(); } } catch { /* ignore */ }
  try { stopAudioKeepAlive(); } catch { /* ignore */ }
  try { releaseWakeLock(); } catch { /* ignore */ }
}

async function teardownSession() {
  stopSessionMedia();
  closeDemoView({ restoreFocus: false });
  phaseBusy = false;
  quitSheetOpen = false;
  document.body.classList.remove('quit-sheet-open');
  quitAutoPaused = false;
  quitOpener = null;

  try { document.removeEventListener('visibilitychange', handleVisibilityChange); } catch { /* ignore */ }

  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => {});
    }
  } catch { /* ignore */ }

  try { setTvMode(false); } catch { /* ignore */ }
  try { closeCastModal(); } catch { /* ignore */ }
  try { closeMovesList(); } catch { /* ignore */ }
  try {
    const overflowModal = document.getElementById('overflowModal');
    if (overflowModal) overflowModal.classList.add('hidden');
  } catch { /* ignore */ }
  try {
    const quitModal = document.getElementById('quitWorkoutModal');
    if (quitModal) quitModal.classList.add('hidden');
  } catch { /* ignore */ }
  try {
    const weightModal = document.getElementById('weightSheetModal');
    if (weightModal) weightModal.classList.add('hidden');
  } catch { /* ignore */ }
  if (typeof quitInitModalCleanup === 'function') {
    try { quitInitModalCleanup(); } catch { /* ignore */ }
    quitInitModalCleanup = null;
  }

  phase = 'setup';

  try { clearSessionState(); } catch { /* ignore */ }
  try { if (resumeBanner) resumeBanner.classList.add('hidden'); } catch { /* ignore */ }

  isPaused = false;
  autoPaused = false;
  pauseStartTime = 0;
  pauseAccumulatedMs = 0;
  sessionExercises = [];
  currentExerciseIndex = 0;
  currentSetIndex = 0;
  startTime = null;
  phaseStartTime = null;
  elapsedPhaseSeconds = 0;
  lastSpokenSecondKey = '';
  updatePauseUI();
  updateProgress();

  document.body.classList.remove('work-phase');
  document.body.classList.remove('rest-phase');
  showScreen(setupScreen);

  if (document.body.classList.contains('workout-active')) {
    document.body.classList.remove('workout-active');
  }

  try {
    if (currentPlan) {
      await defaultToNextWorkoutDay();
      await renderDayPreview();
    }
  } catch { /* ignore */ }

  try { window.scrollTo({ top: 0, behavior: 'auto' }); } catch { /* ignore */ }
}

function finishWorkout() {
  markDayCompleted();
  closeDemoView({ restoreFocus: false });
  document.body.classList.remove('work-phase');
  phase = 'finish';
  clearInterval(timerInterval);
  stopDemoFlip();
  stopAudioKeepAlive();
  musicEngine.stop();
  releaseWakeLock();
  document.removeEventListener('visibilitychange', handleVisibilityChange);
  clearSessionState();
  updateProgress();
  if (typeof setWorkoutChromeVisible === 'function') setWorkoutChromeVisible(true);
  setTvMode(false);

  beep(660, 0.15);
  setTimeout(() => beep(880, 0.2), 180);
  speakCue('Workout complete');

  const totalSeconds = Math.floor((Date.now() - startTime) / 1000);
  const totalSets = sessionExercises.reduce((sum, ex) => sum + ex.completedSets.length, 0);
  const workSecondsTotal = sessionExercises.reduce(
    (sum, ex) => sum + ex.completedSets.reduce((s, set) => s + (set.durationSeconds || 0), 0),
    0
  );

  finishSummaryEl.innerHTML = `
    Duration: <strong>${formatTime(totalSeconds)}</strong><br/>
    Sets completed: <strong>${totalSets}</strong><br/>
    Active work time: <strong>${formatTime(workSecondsTotal)}</strong>
  `;

  // Anatomical summary of the muscles worked this session
  const finishMusclesEl = document.getElementById('finishMuscles');
  if (finishMusclesEl && typeof MuscleDiagram !== 'undefined' && sessionExercises.length) {
    const primarySet = [...new Set(sessionExercises.flatMap(e => e.primary || []))];
    const secondarySet = [...new Set(sessionExercises.flatMap(e => e.secondary || []))];
    finishMusclesEl.innerHTML =
      '<h3 class="text-sm font-semibold text-blue-900 mb-3">Muscles worked</h3>' +
      MuscleDiagram.render(primarySet, secondarySet) +
      '<div class="text-xs text-gray-500 mt-2"><span class="swatch swatch-worked"></span>Primary&nbsp;&nbsp;' +
      '<span class="swatch swatch-secondary"></span>Supporting</div>';
  }

  // Auto-save when signed in; prompt sign-in otherwise
  if (saveSessionArea) saveSessionArea.classList.remove('hidden');
  if (saveSessionBtn) {
    saveSessionBtn.classList.add('hidden');
    saveSessionBtn.disabled = false;
    saveSessionBtn.textContent = 'Retry save';
  }
  if (signInToSaveLink) signInToSaveLink.classList.add('hidden');

  if (currentUser) {
    if (saveSessionStatus) {
      saveSessionStatus.textContent = 'Saving your session to history…';
      saveSessionStatus.className = 'text-sm mb-2 text-gray-600';
      saveSessionStatus.classList.remove('hidden');
    }
    // Fire-and-forget; UI updates when done
    saveSession({ auto: true });
  } else if (saveSessionStatus) {
    saveSessionStatus.textContent = 'Signed-out sessions aren’t stored in History. Sign in next time for auto-save.';
    saveSessionStatus.className = 'text-sm mb-2 text-amber-800';
    if (signInToSaveLink) signInToSaveLink.classList.remove('hidden');
  }

  showScreen(finishScreen);
}

async function postSessionPayload(payload) {
  const res = await fetch('/api/runner/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(payload)
  });
  if (!res.ok) throw new Error(`Server error ${res.status}`);
  return res;
}

async function saveSession(options = {}) {
  if (sessionSaved) return;
  if (!currentUser) {
    if (saveSessionStatus) {
      saveSessionStatus.textContent = 'Sign in to save this workout to History.';
      saveSessionStatus.className = 'text-sm mb-2 text-amber-800';
    }
    if (signInToSaveLink) signInToSaveLink.classList.remove('hidden');
    return;
  }

  if (saveSessionStatus) {
    saveSessionStatus.textContent = 'Saving your session to history…';
    saveSessionStatus.className = 'text-sm mb-2 text-gray-600';
  }
  if (saveSessionBtn) {
    saveSessionBtn.classList.add('hidden');
    saveSessionBtn.disabled = true;
  }

  const totalSeconds = Math.floor((Date.now() - startTime) / 1000);
  const payload = {
    planName: sessionPlanName,
    savedPlanId: resolveSavedPlanId(),
    week: selectedWeek || 1,
    dayIndex: selectedDayIndex || 0,
    startedAt: new Date(startTime).toISOString(),
    completedAt: new Date().toISOString(),
    durationSeconds: totalSeconds,
    exercises: sessionExercises.map(ex => ({
      exerciseId: ex.id,
      exerciseName: ex.name,
      targetSets: ex.sets,
      weightKg: ex.workingWeightKg == null ? null : ex.workingWeightKg,
      sets: ex.completedSets.map(s => ({
        reps: s.reps,
        durationSeconds: s.durationSeconds
      }))
    }))
  };

  try {
    await postSessionPayload(payload);
    sessionSaved = true;
    if (saveSessionBtn) {
      saveSessionBtn.classList.add('hidden');
      saveSessionBtn.disabled = true;
    }
    if (saveSessionStatus) {
      saveSessionStatus.textContent = 'Saved to your history automatically.';
      saveSessionStatus.className = 'text-sm mb-2 text-green-700 font-medium';
    }
    if (typeof showToast === 'function') showToast('Session saved to your history.', 'success');
  } catch (err) {
    if (saveSessionStatus) {
      saveSessionStatus.textContent = `Could not auto-save: ${err.message}. Tap Retry.`;
      saveSessionStatus.className = 'text-sm mb-2 text-red-600';
    }
    if (saveSessionBtn) {
      saveSessionBtn.classList.remove('hidden');
      saveSessionBtn.disabled = false;
      saveSessionBtn.textContent = 'Retry save';
    }
    if (typeof showToast === 'function') showToast(`Could not save session: ${err.message}`, 'error');
  }
}

// -------------------------- Music --------------------------

function toggleMusic() {
  if (musicEngine.isPlaying) {
    musicEngine.stop();
  } else if (shouldAutoStartMusic()) {
    musicEngine.start();
  }
  updateMusicButton();
}

function updateMusicButton() {
  if (nowPlayingEl) {
    if (currentMusicStyle() === 'device') {
      nowPlayingEl.textContent = 'Using your own music app';
    } else if (musicEngine.isPlaying) {
      nowPlayingEl.textContent = musicEngine.nowPlayingLabel() || 'Playing…';
    } else {
      nowPlayingEl.textContent = currentMusicStyle() === 'off' ? 'Music off' : 'Music paused';
    }
  }
}

function toggleFullscreen() {
  const docEl = document.documentElement;
  if (!document.fullscreenElement) {
    docEl.requestFullscreen().catch(() => {});
  } else {
    document.exitFullscreen().catch(() => {});
  }
}

function toggleHighContrast() {
  document.body.classList.toggle('high-contrast');
  const on = document.body.classList.contains('high-contrast');
  localStorage.setItem('runnerHighContrast', on ? '1' : '0');
  if (contrastBtn) {
    contrastBtn.classList.toggle('bg-blue-100', on);
    contrastBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    contrastBtn.title = on ? 'Dark mode on (tap for light)' : 'Dark / high-contrast mode';
  }
  // Keep browser chrome in sync when possible
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta) themeMeta.setAttribute('content', on ? '#0b0f14' : '#1e3a8a');
  if (typeof showToast === 'function') {
    showToast(on ? 'Dark mode on' : 'Dark mode off', 'info', 1600);
  }
  if (typeof window.syncContrastLabel === 'function') window.syncContrastLabel();
}

function updateProgress() {
  if (!sessionExercises.length) {
    progressBar.style.width = '0%';
    progressText.textContent = '0%';
    return;
  }
  const totalSets = sessionExercises.reduce((sum, ex) => sum + ex.sets, 0);
  const completedSets = sessionExercises.reduce((sum, ex) => sum + ex.completedSets.length, 0);
  const percent = Math.min(100, Math.round((completedSets / totalSets) * 100));
  progressBar.style.width = `${percent}%`;
  const moveNum = currentExerciseIndex + 1;
  const totalMoves = sessionExercises.length;
  progressText.textContent = totalMoves > 1
    ? `${percent}% \u00B7 move ${moveNum} of ${totalMoves}`
    : `${percent}%`;
}

function estimateRemainingSeconds() {
  let secs = 0;
  for (let i = currentExerciseIndex; i < sessionExercises.length; i++) {
    const ex = sessionExercises[i];
    const setsLeft = i === currentExerciseIndex
      ? ex.sets - (ex.completedSets?.length || 0)
      : ex.sets;
    if (setsLeft <= 0) continue;
    const work = ex.workDuration || 30;
    const rest = ex.rest || 0;
    for (let s = 0; s < setsLeft; s++) {
      secs += work;
      if (s < setsLeft - 1) secs += rest;
    }
  }
  return secs;
}

/** Current phase remaining seconds (respects pause via Engine / pauseAccumulatedMs). */
function phaseRemainingSeconds() {
  if (phase !== 'work' && phase !== 'rest') return 0;
  if (Engine) {
    try { return Math.max(0, Engine.remainingSeconds(clockSnapshot(), Date.now())); } catch { /* fall through */ }
  }
  if (!phaseStartTime) return Math.max(0, phaseDurationSeconds || 0);
  const elapsedMs = Math.max(0, Date.now() - phaseStartTime - (pauseAccumulatedMs || 0));
  return Math.max(0, (phaseDurationSeconds || 0) - Math.floor(elapsedMs / 1000));
}

/**
 * Live session remaining: sum of remaining work/rest intervals,
 * with the in-progress phase using its live countdown (not full duration).
 */
function liveSessionRemainingSeconds() {
  let secs = estimateRemainingSeconds();
  const remain = phaseRemainingSeconds();
  if (phase === 'work') {
    const ex = currentExercise();
    const fullWork = (ex && (ex.workDuration || 30)) || phaseDurationSeconds || 0;
    secs = secs - fullWork + remain;
  } else if (phase === 'rest') {
    // estimateRemainingSeconds excludes the in-progress rest after a completed set
    secs += remain;
  }
  return Math.max(0, Math.floor(secs));
}

function formatRemainingTime(secs) {
  return formatTime(Math.max(0, secs));
}

function updateSessionClocks() {
  const clock = formatRemainingTime(liveSessionRemainingSeconds());
  if (workStatSessionEl) workStatSessionEl.textContent = clock;
  const restStat = document.getElementById('restStatSession');
  if (restStat) restStat.textContent = clock;
}

function fillUpNext(nameEl) {
  if (!nameEl) return;
  const nextIdx = currentExerciseIndex + 1;
  if (nextIdx < sessionExercises.length) {
    const next = sessionExercises[nextIdx];
    nameEl.textContent = next ? (next.name || '') : '';
  } else {
    nameEl.textContent = 'Last move';
  }
}

function fillRestLongevityCue(ex) {
  if (!restLongevityCueEl) return;
  const cueHtml = (window.LongevityLegs && typeof window.LongevityLegs.runnerCueHtml === 'function')
    ? window.LongevityLegs.runnerCueHtml(ex)
    : '';
  restLongevityCueEl.innerHTML = cueHtml;
  restLongevityCueEl.classList.toggle('hidden', !cueHtml);
}

function updateWorkStats() {
  const ex = currentExercise();
  if (!ex) return;
  if (workStatMoveEl) {
    if (isMobilityExercise(ex)) {
      const p = exercisePhase(ex);
      workStatMoveEl.textContent = p === 'warmup' ? 'Warm-up move' : 'Cool-down move';
    } else {
      workStatMoveEl.textContent = `Set ${currentSetIndex + 1} of ${ex.sets}`;
    }
  }
  updateSessionClocks();
  fillUpNext(workNextNameEl);
}

function noSetsCompletedYet() {
  return !sessionExercises.some(ex => (ex.completedSets && ex.completedSets.length > 0));
}

function updateRestHeading() {
  const el = document.getElementById('restHeading');
  if (!el) return;
  el.textContent = noSetsCompletedYet() ? 'GET READY' : 'REST';
}

function syncOverflowControls() {
  let stored = null;
  try { stored = localStorage.getItem('runnerMusicStyle'); } catch { /* ignore */ }
  const Overflow = OverflowSettings || window.OverflowSettings;
  const applied = lastAppliedMusicStyle || currentMusicStyle();
  const style = Overflow && typeof Overflow.resolveDisplayedMusicStyle === 'function'
    ? Overflow.resolveDisplayedMusicStyle({ applied, stored })
    : (applied || stored || 'off');
  if (musicStyleActive) musicStyleActive.value = style;
  if (musicStyleSelect && style) musicStyleSelect.value = style;
  syncCueToggles();
  const volEl = document.getElementById('volumeSlider');
  const volVal = document.getElementById('volumeValue');
  let vol = volEl ? volEl.value : null;
  try {
    const stored = localStorage.getItem('runnerMusicVolume');
    if (stored != null && stored !== '') vol = stored;
  } catch { /* ignore */ }
  if (volEl && vol != null) {
    volEl.value = vol;
    if (volVal) volVal.textContent = vol + '%';
  }
}

// -------------------------- Helpers --------------------------

function formatTime(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

// -------------------------- Voice + beeps --------------------------

function initTonesToggle() {
  const Overflow = OverflowSettings || window.OverflowSettings;
  const pair = () => ({ setup: tonesToggle, overflow: tonesToggleActive });
  // Setup screen toggle
  if (tonesToggle) {
    const stored = localStorage.getItem('runnerTones');
    // Default ON if never set
    tonesToggle.checked = stored !== '0';
    tonesToggle.addEventListener('change', () => {
      if (Overflow) Overflow.persistTones(tonesToggle.checked, localStorage, pair());
      else localStorage.setItem('runnerTones', tonesToggle.checked ? '1' : '0');
      syncCueToggles();
      if (currentMusicStyle() === 'device' && tonesToggle.checked) stopSilentAudioKeepAlive();
    });
  }
  // Active session toggle (overflow modal)
  if (tonesToggleActive) {
    tonesToggleActive.checked = tonesEnabled();
    const persistTonesActive = () => {
      if (Overflow) Overflow.persistTones(tonesToggleActive.checked, localStorage, pair());
      else localStorage.setItem('runnerTones', tonesToggleActive.checked ? '1' : '0');
      syncCueToggles();
      if (currentMusicStyle() === 'device' && tonesToggleActive.checked) stopSilentAudioKeepAlive();
    };
    tonesToggleActive.addEventListener('change', persistTonesActive);
    tonesToggleActive.addEventListener('input', persistTonesActive);
  }
}

function tonesEnabled() {
  if (tonesToggle) return !!tonesToggle.checked;
  try { return localStorage.getItem('runnerTones') !== '0'; } catch { return true; }
}

function voiceCuesEnabled() {
  if (voiceCuesToggle) return !!voiceCuesToggle.checked;
  if (voiceCuesToggleActive) return !!voiceCuesToggleActive.checked;
  try { return localStorage.getItem('runnerVoiceCues') === '1'; } catch { return false; }
}

function initVoiceCuesToggle() {
  const Overflow = OverflowSettings || window.OverflowSettings;
  const pair = () => ({ setup: voiceCuesToggle, overflow: voiceCuesToggleActive });
  // Setup screen toggle
  if (voiceCuesToggle) {
    const stored = localStorage.getItem('runnerVoiceCues');
    voiceCuesToggle.checked = stored === '1';
    voiceCuesToggle.addEventListener('change', () => {
      if (Overflow) Overflow.persistVoiceCues(voiceCuesToggle.checked, localStorage, pair(), stopSpeech);
      else {
        localStorage.setItem('runnerVoiceCues', voiceCuesToggle.checked ? '1' : '0');
        if (!voiceCuesToggle.checked) stopSpeech();
      }
      syncCueToggles();
    });
  }
  // Active session toggle (overflow modal)
  if (voiceCuesToggleActive) {
    voiceCuesToggleActive.checked = voiceCuesEnabled();
    const persistVoiceActive = () => {
      if (Overflow) Overflow.persistVoiceCues(voiceCuesToggleActive.checked, localStorage, pair(), stopSpeech);
      else {
        localStorage.setItem('runnerVoiceCues', voiceCuesToggleActive.checked ? '1' : '0');
        if (!voiceCuesToggleActive.checked) stopSpeech();
      }
      syncCueToggles();
    };
    voiceCuesToggleActive.addEventListener('change', persistVoiceActive);
    voiceCuesToggleActive.addEventListener('input', persistVoiceActive);
  }
}

function syncCueToggles() {
  const tones = tonesEnabled();
  const voice = voiceCuesEnabled();
  if (tonesToggle) tonesToggle.checked = tones;
  if (tonesToggleActive) tonesToggleActive.checked = tones;
  if (voiceCuesToggle) voiceCuesToggle.checked = voice;
  if (voiceCuesToggleActive) voiceCuesToggleActive.checked = voice;
}

function stopSpeech() {
  try {
    if (window.speechSynthesis) window.speechSynthesis.cancel();
  } catch { /* ignore */ }
}

/**
 * Short spoken cue. Cancels prior utterance so countdown stays crisp.
 */
function speakCue(text) {
  try {
    if (!voiceCuesEnabled() || !text) return;
    if (!window.speechSynthesis) return;
    const Coexist = getAudioCoexistence();
    // Brief speech in device mode may use transient; never transient-solo/playback.
    if (currentMusicStyle() === 'device' && Coexist && typeof Coexist.probeAndApplyAudioSession === 'function') {
      Coexist.probeAndApplyAudioSession('transient');
    }
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(String(text));
    u.rate = 1.08;
    u.pitch = 1.0;
    u.volume = 1.0;
    const voices = window.speechSynthesis.getVoices() || [];
    const en = voices.find(v => /^en(-|_)/i.test(v.lang)) || voices.find(v => /en/i.test(v.lang));
    if (en) u.voice = en;
    const restoreAmbient = () => {
      if (currentMusicStyle() === 'device' && Coexist && typeof Coexist.probeAndApplyAudioSession === 'function') {
        Coexist.probeAndApplyAudioSession('ambient');
      }
    };
    u.onend = restoreAmbient;
    u.onerror = restoreAmbient;
    window.speechSynthesis.speak(u);
  } catch {
    // ignore speech errors
  }
}

/**
 * Countdown in last 3 seconds of preview / work / rest: rising beeps + spoken 3, 2, 1.
 */
function maybeCountdownCue(phaseName, remaining) {
  if (remaining < 1 || remaining > 3) return;
  const key = `${phaseName}:${remaining}`;
  if (key === lastSpokenSecondKey) return;
  lastSpokenSecondKey = key;

  if (tonesEnabled()) {
    const freq = remaining === 3 ? 560 : remaining === 2 ? 700 : 880;
    beep(freq, remaining === 1 ? 0.2 : 0.12, 0.7);
  }
  speakCue(String(remaining));
}

/** Distinct start cue for work vs rest phases. */
function announcePhase(kind) {
  lastSpokenSecondKey = '';
  if (kind === 'work') {
    if (tonesEnabled()) {
      beep(1245, 0.28, 0.7);
      setTimeout(() => beep(1568, 0.16, 0.6), 150);
    }
    speakCue('Work');
  } else if (kind === 'rest') {
    if (tonesEnabled()) {
      beep(784, 0.28, 0.7);
      setTimeout(() => beep(587, 0.24, 0.6), 160);
    }
    speakCue('Rest');
  }
}

function getAudioContext() {
  const Coexist = getAudioCoexistence();
  const desired = Coexist && typeof Coexist.desiredAudioSessionType === 'function'
    ? Coexist.desiredAudioSessionType(currentMusicStyle())
    : (currentMusicStyle() === 'device' || currentMusicStyle() === 'off' ? 'ambient' : null);
  if (desired && Coexist && typeof Coexist.probeAndApplyAudioSession === 'function') {
    Coexist.probeAndApplyAudioSession(desired);
  }
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
  }
  // Never auto-resume outside a gesture; let unlockAudioOnGesture and Start do it.
  return sharedAudioCtx;
}

let silentKeepAliveNode = null;
let audioNeedsGesture = false;
let audioGestureToastShown = false;
let musicWasPlayingWhenHidden = false;

const gestureAudioRecovery = (() => {
  const Coexist = getAudioCoexistence();
  if (!Coexist || typeof Coexist.createGestureAudioRecovery !== 'function') return null;
  return Coexist.createGestureAudioRecovery({
    getCtx: () => sharedAudioCtx,
    setCtx: (c) => { sharedAudioCtx = c; },
    makeCtx: () => new (window.AudioContext || window.webkitAudioContext)(),
    onRecreated: (ctx) => {
      stopSilentAudioKeepAlive();
      if (musicEngine && musicEngine.isPlaying && shouldArmSilentKeepAlive()) {
        startSilentAudioKeepAlive(ctx);
      }
    }
  });
})();

function startSilentAudioKeepAlive(ctx) {
  // Policy gate: device + tones must not hold a long-lived destination graph (Spotify).
  if (!shouldArmSilentKeepAlive()) return;
  if (!ctx || silentKeepAliveNode || ctx.state !== 'running') return;
  try {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    gain.gain.value = 0.00001;
    osc.frequency.value = 20;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    silentKeepAliveNode = osc;
  } catch { /* ignore */ }
}

/** Stop and disconnect the silent oscillator; clears keep-alive node ref. */
function stopSilentAudioKeepAlive() {
  try {
    if (silentKeepAliveNode) {
      try { silentKeepAliveNode.stop(); } catch { /* ignore */ }
      try { silentKeepAliveNode.disconnect(); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  silentKeepAliveNode = null;
}

async function ensureAudioRunning() {
  const ctx = getAudioContext();
  if (!ctx) return null;
  if (ctx.state !== 'running') {
    try { await ctx.resume(); } catch { /* ignore */ }
  }
  // Do not re-arm silent keep-alive in device+tones (Spotify coexistence).
  if (ctx.state === 'running' && shouldArmSilentKeepAlive()) startSilentAudioKeepAlive(ctx);
  return ctx;
}

/**
 * Gesture recovery for iOS app-switch / interruption. Only pointerup/touchend/click
 * are activation-triggering on iOS; pointerdown is harmless extra.
 */
async function unlockAudioOnGesture(evType) {
  try {
    const Coexist = getAudioCoexistence();
    const desired = Coexist && typeof Coexist.desiredAudioSessionType === 'function'
      ? Coexist.desiredAudioSessionType(currentMusicStyle())
      : (currentMusicStyle() === 'device' || currentMusicStyle() === 'off' ? 'ambient' : null);
    if (desired && Coexist && typeof Coexist.probeAndApplyAudioSession === 'function') {
      Coexist.probeAndApplyAudioSession(desired);
    }

    const ctx = gestureAudioRecovery
      ? await gestureAudioRecovery(evType)
      : sharedAudioCtx;
    if (ctx && ctx.state === 'running') {
      audioNeedsGesture = false;
      audioGestureToastShown = false;
    }

    // Resume built-in music on a real recovery tap (not pointerdown).
    // While still auto-paused, keep the flag: the Resume tap restarts music via resumeWorkout.
    if (musicWasPlayingWhenHidden && (evType === 'pointerup' || evType === 'touchend' || evType === 'click')) {
      const stillWanted = shouldAutoStartMusic() && (phase === 'work' || phase === 'rest') && musicEngine && musicEngine.isPlaying && musicEngine.audio;
      if (!stillWanted) {
        musicWasPlayingWhenHidden = false;
      } else if (!isPaused) {
        if (musicEngine.audio.paused) musicEngine.audio.play().catch(() => {});
        musicWasPlayingWhenHidden = false;
      }
    }
  } catch {
    // ignore
  }
}
['pointerup', 'touchend', 'click'].forEach(ev => document.addEventListener(ev, (e) => unlockAudioOnGesture(e.type), { capture: true, passive: true }));
document.addEventListener('pointerdown', (e) => unlockAudioOnGesture(e.type), { capture: true, passive: true });

let audioKeepAliveInterval = null;
function startAudioKeepAlive() {
  clearInterval(audioKeepAliveInterval);
  audioKeepAliveInterval = setInterval(() => {
    // Never resume AudioContext from a timer; wait for the next gesture.
    const keep = (StayAwake && typeof StayAwake.shouldKeepAwake === 'function')
      ? StayAwake.shouldKeepAwake(phase, wakeLockWanted)
      : (wakeLockWanted && (phase === 'work' || phase === 'rest'));
    if (keep && document.visibilityState === 'visible') {
      requestWakeLock({ allowNoSleepVideo: false }).catch(() => {});
    }
  }, 4000);
}
function stopAudioKeepAlive() {
  clearInterval(audioKeepAliveInterval);
  audioKeepAliveInterval = null;
  stopSilentAudioKeepAlive();
}

function maybeShowAudioGestureToast() {
  if (!audioNeedsGesture || audioGestureToastShown) return;
  if (phase !== 'work' && phase !== 'rest') return;
  audioGestureToastShown = true;
  if (typeof showToast === 'function') {
    showToast('Tap to re-enable beeps', 'info', 3500);
  }
}

async function beep(frequency = 880, duration = 0.15, volume = 0.7) {
  try {
    const ctx = getAudioContext();
    if (!ctx || ctx.state !== 'running') {
      audioNeedsGesture = true;
      maybeShowAudioGestureToast();
      return;
    }
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.value = frequency;
    osc.connect(gain);
    gain.connect(ctx.destination);
    const t = ctx.currentTime;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(volume, t + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);
    osc.start(t);
    osc.stop(t + duration + 0.03);
  } catch {
    // ignore audio errors
  }
}

/**
 * Verify audio before a session: unlocks the AudioContext on the button tap
 * and plays the same cue sounds the timers use.
 */
async function testSound() {
  await ensureAudioRunning();
  await beep(1245, 0.25, 0.7);
  setTimeout(() => beep(880, 0.2, 0.7), 300);
  setTimeout(() => beep(660, 0.3, 0.7), 600);
  setTimeout(() => speakCue('Test'), 150);
}

// -------------------------- TV / cast mode --------------------------

function openCastModal() {
  // Second tap on TV while already in TV mode turns it off
  if (document.body.classList.contains('tv-mode')) {
    setTvMode(false);
    if (typeof showToast === 'function') showToast('TV mode off', 'info');
    return;
  }
  if (!castModal) {
    setTvMode(true);
    return;
  }
  castModal.classList.remove('hidden');
}

function closeCastModal() {
  castModal?.classList.add('hidden');
}

function setTvMode(on) {
  document.body.classList.toggle('tv-mode', !!on);
  if (tvModeBtn) {
    tvModeBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    tvModeBtn.classList.toggle('bg-blue-100', !!on);
    tvModeBtn.title = on ? 'TV mode on (tap for cast tips / off)' : 'TV mode & cast tips';
  }
  if (on && typeof setWorkoutChromeVisible === 'function') {
    // Hide bottom nav while training in TV mode
    if (phase !== 'setup' && phase !== 'finish') setWorkoutChromeVisible(false);
  }
}

// -------------------------- Music engine (playlist) --------------------------

class PlaylistMusicEngine {
  constructor() {
    this.audio = new Audio();
    this.audio.preload = 'auto';
    this.audio.loop = false;
    this.isPlaying = false;
    this.baseVolume = 0.35;
    this.currentVolume = 1.0;
    this.style = 'drive';
    this.catalog = { styles: [] };
    this.queue = [];
    this.trackIndex = 0;
    this._usingFallback = false;

    this.audio.addEventListener('ended', () => this.nextTrack());
    this.audio.addEventListener('error', () => this._onError());
  }

  async loadCatalog() {
    try {
      const res = await fetch('/music/catalog.json');
      if (res.ok) this.catalog = await res.json();
    } catch {
      this.catalog = { styles: [] };
    }
  }

  setStyle(style) {
    const next = (style || 'off').toLowerCase();
    const changed = next !== this.style;
    this.style = next;
    this._buildQueue();
    if (changed && this.isPlaying) {
      this.stop();
      if (this._canPlayBuiltIn()) this.start();
    }
  }

  _canPlayBuiltIn() {
    return this.style !== 'off' && this.style !== 'device' && this.queue.length > 0;
  }

  _buildQueue() {
    const style = (this.catalog.styles || []).find(s => s.id === this.style);
    this.queue = style?.tracks ? style.tracks.slice() : [];
    // light shuffle
    for (let i = this.queue.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [this.queue[i], this.queue[j]] = [this.queue[j], this.queue[i]];
    }
    this.trackIndex = 0;
    this._usingFallback = false;
  }

  start() {
    if (!this._canPlayBuiltIn()) {
      this.isPlaying = false;
      return;
    }
    if (this.queue.length === 0) this._buildQueue();
    this._playCurrent();
  }

  _playCurrent() {
    if (!this.queue.length) {
      this.isPlaying = false;
      return;
    }
    const track = this.queue[this.trackIndex % this.queue.length];
    const src = this._usingFallback && track.fallback ? track.fallback : track.src;
    this.audio.src = src;
    this.audio.volume = Math.max(0, Math.min(1, this.baseVolume * this.currentVolume));
    this.audio.play().then(() => {
      this.isPlaying = true;
      updateMusicButton();
    }).catch(() => {
      // Autoplay blocked or file missing — try fallback once
      if (!this._usingFallback && track.fallback) {
        this._usingFallback = true;
        this._playCurrent();
      } else {
        this.isPlaying = false;
        updateMusicButton();
      }
    });
  }

  _onError() {
    const track = this.queue[this.trackIndex % this.queue.length];
    if (!this._usingFallback && track?.fallback) {
      this._usingFallback = true;
      this._playCurrent();
      return;
    }
    this.nextTrack();
  }

  nextTrack() {
    if (!this.queue.length) return;
    this.trackIndex = (this.trackIndex + 1) % this.queue.length;
    this._usingFallback = false;
    if (this.isPlaying || !this.audio.paused) this._playCurrent();
  }

  stop() {
    try {
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.audio.load();
    } catch { /* ignore */ }
    this.isPlaying = false;
    updateMusicButton();
  }

  setVolume(scale) {
    this.currentVolume = Math.max(0, Math.min(1, scale));
    this.audio.volume = Math.max(0, Math.min(1, this.baseVolume * this.currentVolume));
  }

  setBaseVolume(vol) {
    this.baseVolume = Math.max(0, Math.min(1, vol));
    this.audio.volume = Math.max(0, Math.min(1, this.baseVolume * this.currentVolume));
  }

  nowPlayingLabel() {
    if (!this.queue.length) return '';
    const track = this.queue[this.trackIndex % this.queue.length];
    const style = (this.catalog.styles || []).find(s => s.id === this.style);
    return `${style?.name || this.style}: ${track.title || track.id}`;
  }
}
