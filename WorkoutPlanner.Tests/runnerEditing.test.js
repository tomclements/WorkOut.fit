const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const runnerPath = path.join(__dirname, '..', 'WorkoutPlanner.Api', 'wwwroot', 'js', 'workoutRunner.js');
const runnerSource = fs.readFileSync(runnerPath, 'utf8');
const workoutHtml = fs.readFileSync(path.join(__dirname, '..', 'WorkoutPlanner.Api', 'wwwroot', 'workout.html'), 'utf8');
const workoutCss = fs.readFileSync(path.join(__dirname, '..', 'WorkoutPlanner.Api', 'wwwroot', 'css', 'workoutRunner.css'), 'utf8');

function makeClassList(initial = []) {
  const values = new Set(initial);
  return {
    add(...names) { names.forEach(name => values.add(name)); },
    remove(...names) { names.forEach(name => values.delete(name)); },
    contains(name) { return values.has(name); },
    toggle(name, force) {
      const enabled = force === undefined ? !values.has(name) : !!force;
      if (enabled) values.add(name); else values.delete(name);
      return enabled;
    }
  };
}

function loadRunner() {
  const elements = {};
  const byId = (id) => {
    if (!elements[id]) {
      elements[id] = {
        id,
        classList: makeClassList(id === 'analyzeModal' || id.includes('Picker') ? ['hidden'] : []),
        textContent: '',
        innerHTML: '',
        value: '',
        style: {},
        dataset: {},
        disabled: false,
        addEventListener() {},
        setAttribute() {},
        removeAttribute() {},
        getAttribute(name) { return this.dataset[name] || null; },
        querySelector() { return null; },
        querySelectorAll() { return []; },
        appendChild() {},
        remove() {},
        contains() { return false; },
        focus() {},
        dispatchEvent() { return true; }
      };
    }
    return elements[id];
  };
  const document = {
    getElementById: byId,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
    body: { classList: makeClassList(), style: {}, appendChild() {} },
    createElement: tag => byId(tag + '-' + Math.random()),
    documentElement: { style: { setProperty() {} }, classList: makeClassList() },
    visibilityState: 'visible'
  };
  const values = new Map();
  const localStorage = {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); }
  };
  const navigator = { vibrate() {}, wakeLock: { request: async () => ({ addEventListener() {}, release: async () => {} }) } };
  const window = {
    document,
    location: { search: '', pathname: '/workout.html', href: 'https://example.com/workout.html', replace() {} },
    history: { replaceState() {}, pushState() {}, back() {} },
    localStorage,
    navigator,
    addEventListener() {},
    removeEventListener() {},
    AudioContext: function () { this.state = 'running'; this.resume = async () => {}; this.close = async () => {}; },
    webkitAudioContext: function () { this.state = 'running'; this.resume = async () => {}; this.close = async () => {}; },
    escapeHtml: value => value ? String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char])) : '',
    RunnerEngine: require(path.join(__dirname, '..', 'WorkoutPlanner.Api', 'wwwroot', 'js', 'runnerEngine.js')),
    OverflowSettings: null,
    StartWeightGate: null,
    StayAwake: null,
    AudioCoexistence: null,
    QuitWorkout: null,
    speechSynthesis: null,
    scrollTo() {}
  };
  window.window = window;
  const context = {
    document,
    window,
    localStorage,
    navigator,
    history: window.history,
    console: { log() {}, error() {}, warn() {} },
    Date,
    Math,
    Number,
    String,
    RegExp,
    Array,
    Object,
    JSON,
    parseInt,
    parseFloat,
    isNaN,
    Set,
    Map,
    Promise,
    Error,
    TypeError,
    URLSearchParams,
    Event: function () {},
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: () => 1,
    clearTimeout() {},
    undefined
  };
  vm.createContext(context);
  vm.runInContext(runnerSource, context, { filename: runnerPath });
  context.storageValues = values;
  return context;
}

function exercise(id, overrides = {}) {
  return {
    id,
    name: id.toUpperCase(),
    slot: 'legs',
    primary: ['quadriceps'],
    secondary: ['glutes'],
    equipment: ['bodyweight'],
    level: 'beginner',
    sets: 3,
    repsDisplay: '8-12',
    workDuration: 40,
    rest: 60,
    phase: 'work',
    completedSets: [],
    ...overrides
  };
}

function catalogExercise(id, overrides = {}) {
  return {
    ...exercise(id),
    baseSets: 3,
    repsMin: 8,
    repsMax: 12,
    restSec: 60,
    isTimeBased: false,
    demoUrl: 'https://example.com/demo',
    ...overrides
  };
}

function planWith(exercises) {
  return {
    generatedAt: '2026-01-01T00:00:00Z',
    criteria: {
      weeks: 1,
      goal: 'strength',
      level: 'beginner',
      equipment: ['bodyweight'],
      restrictions: [],
      rehab: []
    },
    plan: [{ week: 1, days: [{ day: 'Monday', dayIndex: 0, type: 'workout', sessionStyle: 'strength', exercises }] }]
  };
}

function seedPlan(runner, plan, catalog) {
  vm.runInContext(`
    currentPlan = ${JSON.stringify(plan)};
    selectedDay = currentPlan.plan[0].days[0];
    selectedWeek = 1;
    selectedDayIndex = 0;
    previewCache = ${JSON.stringify(catalog)};
  `, runner);
  runner.document.getElementById('daySelect').value = JSON.stringify({ week: 1, dayIndex: 0, arrayIndex: 0 });
}

function selectedIds(runner) {
  return JSON.parse(vm.runInContext('JSON.stringify(previewSelectedDay().exercises.map(ex => ex.id))', runner));
}

test('setup preview exposes large edit controls only for working exercises', async () => {
  const runner = loadRunner();
  const plan = planWith([
    exercise('warm', { phase: 'warmup' }),
    exercise('a'),
    exercise('b'),
    exercise('cool', { phase: 'cooldown' })
  ]);
  seedPlan(runner, plan, {
    a: catalogExercise('a'),
    b: catalogExercise('b'),
    alt: catalogExercise('alt')
  });

  await runner.renderDayPreview();
  const html = runner.document.getElementById('previewMoves').innerHTML;
  assert.equal((html.match(/>Swap<\/button>/g) || []).length, 2);
  assert.equal((html.match(/>Remove<\/button>/g) || []).length, 2);
  assert.ok(html.includes("openSwapPicker(1, 'previewSwapPicker')"));
  assert.ok(html.includes("openSwapPicker(2, 'previewSwapPicker')"));
  assert.ok(!html.includes("openSwapPicker(0, 'previewSwapPicker')"));
  assert.ok(!html.includes("openSwapPicker(3, 'previewSwapPicker')"));
  assert.ok(html.includes('min-h-[2.75rem]'));
  assert.match(workoutCss, /#previewMoves \.day-exercise-edit \{\s*min-height: 2\.75rem;/);
  assert.match(workoutCss, /#previewMoves \.day-exercise-move \{\s*min-width: 2\.75rem;/);
  assert.match(html, /moveDayExercise\(1, -1\)" disabled/);
  assert.match(html, /moveDayExercise\(2, 1\)" disabled/);

  runner.openSwapPicker(1, 'previewSwapPicker');
  const picker = runner.document.getElementById('previewSwapPicker-1');
  assert.equal(picker.classList.contains('hidden'), false);
  assert.ok(picker.innerHTML.includes('ALT'));
  assert.ok(!picker.innerHTML.includes("swapDayExercise(1, 'b')"));
});

test('setup swap, reorder, and remove persist and Start uses the edited day', async () => {
  const runner = loadRunner();
  const plan = planWith([
    exercise('warm', { phase: 'warmup' }),
    exercise('a'),
    exercise('b'),
    exercise('c'),
    exercise('cool', { phase: 'cooldown' })
  ]);
  seedPlan(runner, plan, {
    a: catalogExercise('a'),
    b: catalogExercise('b'),
    c: catalogExercise('c'),
    alt: catalogExercise('alt')
  });

  assert.equal(runner.swapDayExercise(2, 'alt'), true);
  assert.equal(runner.moveDayExercise(2, 1), true);
  assert.equal(runner.removeDayExercise(1), true);
  assert.deepEqual(selectedIds(runner), ['warm', 'c', 'alt', 'cool']);

  const persisted = JSON.parse(runner.localStorage.getItem('workoutPlan'));
  assert.deepEqual(persisted.plan[0].days[0].exercises.map(ex => ex.id), ['warm', 'c', 'alt', 'cool']);

  vm.runInContext(`
    ensureAudioRunning = async () => null;
    getAudioCoexistence = () => null;
    beginWorkoutFromMapped = mapped => { capturedMapped = mapped; };
  `, runner);
  await runner.startWorkout();
  const started = JSON.parse(JSON.stringify(runner.capturedMapped));
  assert.deepEqual(started.map(ex => ex.id), ['warm', 'c', 'alt', 'cool']);
});

test('setup edits cannot remove the last working exercise or move across mobility', () => {
  const runner = loadRunner();
  seedPlan(runner, planWith([
    exercise('warm', { phase: 'warmup' }),
    exercise('a'),
    exercise('cool', { phase: 'cooldown' })
  ]), { a: catalogExercise('a'), alt: catalogExercise('alt') });

  assert.equal(runner.removeDayExercise(1), false);
  assert.equal(runner.moveDayExercise(1, -1), false);
  assert.equal(runner.moveDayExercise(1, 1), false);
  assert.equal(runner.swapDayExercise(0, 'alt'), false);
  assert.deepEqual(selectedIds(runner), ['warm', 'a', 'cool']);
  assert.equal(runner.localStorage.getItem('workoutPlan'), null);
});

test('paused swap uses existing alternatives, resets work timer, and persists session and plan', () => {
  const runner = loadRunner();
  const session = [exercise('a'), exercise('b'), exercise('c')];
  const plan = planWith(session.map(ex => ({ ...ex, completedSets: [] })));
  seedPlan(runner, plan, {
    a: catalogExercise('a'),
    b: catalogExercise('b'),
    c: catalogExercise('c'),
    alt: catalogExercise('alt', {
      workDuration: 35,
      restSec: 50,
      isTimeBased: true,
      repsMin: 20,
      repsMax: 30
    })
  });
  vm.runInContext(`
    sessionExercises = ${JSON.stringify(session)};
    currentExerciseIndex = 1;
    currentSetIndex = 1;
    phase = 'work';
    startTime = 10000;
    phaseStartTime = 15000;
    phaseDurationSeconds = 40;
    isPaused = true;
    autoPaused = false;
    pauseStartTime = 20000;
    pauseAccumulatedMs = 3000;
  `, runner);

  runner.updatePauseUI();
  runner.openPausedSwapPicker();
  const alternatives = runner.document.getElementById('pausedSwapAlternatives').innerHTML;
  assert.ok(alternatives.includes('ALT'));
  assert.ok(!alternatives.includes('>C<'));
  assert.equal(runner.document.getElementById('pausedSwapPicker').classList.contains('hidden'), false);

  assert.equal(runner.swapPausedExercise('alt'), true);
  const state = JSON.parse(vm.runInContext(`JSON.stringify({
    ids: sessionExercises.map(ex => ex.id),
    currentExerciseIndex,
    currentSetIndex,
    phase,
    isPaused,
    startTime,
    phaseStartTime,
    phaseDurationSeconds,
    pauseStartTime,
    pauseAccumulatedMs,
    current: sessionExercises[currentExerciseIndex]
  })`, runner));
  assert.deepEqual(state.ids, ['a', 'alt', 'c']);
  assert.equal(state.currentExerciseIndex, 1);
  assert.equal(state.currentSetIndex, 1);
  assert.equal(state.phase, 'work');
  assert.equal(state.isPaused, true);
  assert.equal(state.startTime, 10000);
  assert.equal(state.phaseStartTime, 20000);
  assert.equal(state.pauseStartTime, 20000);
  assert.equal(state.pauseAccumulatedMs, 0);
  assert.equal(state.phaseDurationSeconds, 35);
  assert.equal(state.current.workDuration, 35);
  assert.equal(state.current.rest, 50);
  assert.equal(state.current.repsDisplay, '35s');
  assert.equal(state.current.completedSets.length, 1);
  assert.equal(state.current.completedSets[0].durationSeconds, 0);

  assert.equal(runner.document.getElementById('exerciseName').textContent, 'ALT');
  assert.equal(runner.document.getElementById('pausedExerciseName').textContent, 'ALT');
  assert.equal(runner.document.getElementById('timerDisplay').textContent, '00:35');
  assert.equal(runner.document.getElementById('pausedSwapPicker').classList.contains('hidden'), true);
  assert.equal(runner.document.getElementById('pausedSwapExerciseBtn').classList.contains('hidden'), false);

  const savedPlan = JSON.parse(runner.localStorage.getItem('workoutPlan'));
  assert.equal(savedPlan.plan[0].days[0].exercises[1].id, 'alt');
  assert.equal(savedPlan.plan[0].days[0].exercises[1].workDuration, 35);
  const savedSession = JSON.parse(runner.localStorage.getItem('workoutSession'));
  assert.equal(savedSession.sessionExercises[1].id, 'alt');
  assert.equal(savedSession.phaseDurationSeconds, 35);
  assert.equal(savedSession.currentSetIndex, 1);
  assert.equal(savedSession.isPaused, true);
  assert.equal(savedSession.pauseStartedAt, 20000);
});

test('paused rest swap updates the upcoming move without restarting rest', () => {
  const runner = loadRunner();
  const session = [exercise('a'), exercise('b')];
  seedPlan(runner, planWith(session), {
    a: catalogExercise('a'),
    b: catalogExercise('b'),
    alt: catalogExercise('alt', { workDuration: 35 })
  });
  vm.runInContext(`
    sessionExercises = ${JSON.stringify(session)};
    currentExerciseIndex = 1;
    currentSetIndex = 0;
    phase = 'rest';
    phaseStartTime = 15000;
    phaseDurationSeconds = 45;
    isPaused = true;
    autoPaused = false;
    pauseStartTime = 20000;
    pauseAccumulatedMs = 0;
  `, runner);

  assert.equal(runner.swapPausedExercise('alt'), true);
  const state = JSON.parse(vm.runInContext(`JSON.stringify({
    id: sessionExercises[1].id,
    phase,
    phaseStartTime,
    phaseDurationSeconds,
    isPaused
  })`, runner));
  assert.equal(state.id, 'alt');
  assert.equal(state.phase, 'rest');
  assert.equal(state.phaseStartTime, 15000);
  assert.equal(state.phaseDurationSeconds, 45);
  assert.equal(state.isPaused, true);
  assert.equal(runner.document.getElementById('nextExerciseName').textContent, 'ALT');
  assert.equal(runner.document.getElementById('restPausedExerciseName').textContent, 'ALT');
});

test('warm-up and cool-down cannot be swapped from paused overlays', () => {
  const runner = loadRunner();
  seedPlan(runner, planWith([exercise('warm', { phase: 'warmup' }), exercise('a')]), {
    warm: catalogExercise('warm'),
    a: catalogExercise('a'),
    alt: catalogExercise('alt')
  });
  vm.runInContext(`
    sessionExercises = [${JSON.stringify(exercise('warm', { phase: 'warmup' }))}];
    currentExerciseIndex = 0;
    phase = 'work';
    isPaused = true;
  `, runner);

  runner.updatePauseUI();
  assert.equal(runner.document.getElementById('pausedSwapExerciseBtn').classList.contains('hidden'), true);
  assert.equal(runner.swapPausedExercise('alt'), false);
  runner.openPausedSwapPicker();
  assert.equal(runner.document.getElementById('pausedSwapPicker').classList.contains('hidden'), true);
});

test('paused markup offers swap and cancellation on work and rest overlays', () => {
  for (const prefix of ['paused', 'restPaused']) {
    assert.ok(workoutHtml.includes(`id="${prefix}SwapExerciseBtn"`));
    assert.ok(workoutHtml.includes(`id="${prefix}SwapAlternatives"`));
    assert.ok(workoutHtml.includes('>Swap exercise</button>'));
  }
  assert.equal((workoutHtml.match(/onclick="closePausedSwapPicker\(\)"/g) || []).length, 2);
});
