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
        checked: false,
        listeners: {},
        addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); },
        setAttribute(name, value) { this.dataset[name] = String(value); },
        removeAttribute(name) { delete this.dataset[name]; },
        getAttribute(name) { return this.dataset[name] ?? null; },
        querySelector() { return null; },
        querySelectorAll() { return []; },
        appendChild(child) { this.lastAppended = child; },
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
  const fetchCalls = [];
  const toastCalls = [];
  const historyCalls = [];
  const localStorage = {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); }
  };
  const navigator = { vibrate() {}, wakeLock: { request: async () => ({ addEventListener() {}, release: async () => {} }) } };
  const window = {
    document,
    location: { search: '', pathname: '/workout.html', href: 'https://example.com/workout.html', replace() {} },
    history: {
      state: null,
      replaceState(state) { this.state = state; historyCalls.push({ type: 'replace', state }); },
      pushState(state) { this.state = state; historyCalls.push({ type: 'push', state }); },
      back() { this.state = null; historyCalls.push({ type: 'back' }); }
    },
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
    fetch: async (url, options = {}) => {
      fetchCalls.push({ url, options });
      return { ok: true, status: 200, json: async () => [] };
    },
    showToast: (...args) => { toastCalls.push(args); },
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
  context.fetchCalls = fetchCalls;
  context.toastCalls = toastCalls;
  context.historyCalls = historyCalls;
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

function weightInputTag(html, index) {
  const idAt = html.indexOf(`id="workingWeight-${index}"`);
  const start = html.lastIndexOf('<input', idAt);
  const end = html.indexOf('/>', idAt);
  return html.slice(start, end + 2);
}

function previewWeightInput(index, exerciseId, value = '', explicit = false) {
  const attributes = {
    'data-working-weight-index': String(index),
    'data-exercise-id': exerciseId,
    'data-working-weight-explicit': String(explicit)
  };
  return {
    value,
    style: {},
    listeners: {},
    addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); },
    setAttribute(name, next) { attributes[name] = String(next); },
    removeAttribute(name) { delete attributes[name]; },
    getAttribute(name) { return attributes[name] ?? null; }
  };
}

function installPreviewWeightDom(runner, inputs) {
  const unitButtons = ['kg', 'lb'].map(unit => ({
    unit,
    className: '',
    listeners: {},
    addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); },
    getAttribute(name) { return name === 'data-runner-unit' ? this.unit : null; }
  }));
  const query = selector => {
    if (selector === '[data-working-weight-index]') return inputs;
    if (selector === '[data-runner-unit]') return unitButtons;
    return [];
  };
  runner.document.querySelectorAll = query;
  runner.document.getElementById('previewMoves').querySelectorAll = query;
  return unitButtons;
}

function flushPreviewRender() {
  return new Promise(resolve => setImmediate(resolve));
}

test('setup preview is read-only and Edit exposes large controls only for working exercises', async () => {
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
  const previewHtml = runner.document.getElementById('previewMoves').innerHTML;
  assert.ok(!previewHtml.includes('>Swap</button>'));
  assert.ok(!previewHtml.includes('>Remove</button>'));
  assert.ok(!previewHtml.includes('data-edit-action='));
  assert.ok(!previewHtml.includes('data-preview-action='));
  assert.ok(workoutHtml.includes('id="editWorkoutBtn"'));
  assert.match(workoutHtml, /<section id="editWorkoutScreen" class="runner-screen edit-workout-screen/);
  assert.ok(workoutHtml.includes('id="editWorkoutDoneBtn"'));
  assert.ok(workoutHtml.includes('id="editWorkoutMoves"'));

  runner.openEditWorkout();
  assert.equal(vm.runInContext('editWorkoutOpen', runner), true);
  assert.equal(runner.document.getElementById('editWorkoutScreen').classList.contains('active'), true);
  assert.equal(runner.document.getElementById('setupScreen').classList.contains('active'), false);
  assert.equal(runner.historyCalls.at(-1).state.runnerWorkoutEdit, true);

  const html = runner.document.getElementById('editWorkoutMoves').innerHTML;
  assert.equal((html.match(/>Swap<\/button>/g) || []).length, 2);
  assert.equal((html.match(/>Remove<\/button>/g) || []).length, 2);
  assert.ok(html.includes('id="editSwapBtn-1" data-edit-action="swap" data-exercise-index="1"'));
  assert.ok(html.includes('id="editSwapBtn-2" data-edit-action="swap" data-exercise-index="2"'));
  assert.ok(!html.includes('id="editSwapBtn-0"'));
  assert.ok(!html.includes('id="editSwapBtn-3"'));
  assert.equal((html.match(/>Locked<\/div>/g) || []).length, 2);
  assert.ok(!html.includes('onclick='));
  assert.ok(html.includes('min-h-[3rem]'));
  assert.match(workoutCss, /#editWorkoutMoves \.edit-workout-action \{\s*min-height: 48px;/);
  assert.match(workoutCss, /#editWorkoutMoves \.edit-workout-move \{\s*min-width: 48px;/);
  assert.match(html, /data-direction="-1" disabled/);
  assert.match(html, /data-direction="1" disabled/);

  await runner.openSwapPicker(1, 'editSwapPicker');
  const picker = runner.document.getElementById('editSwapPicker-1');
  assert.equal(picker.classList.contains('hidden'), false);
  assert.ok(picker.innerHTML.includes('ALT'));
  assert.ok(picker.innerHTML.includes('data-swap-choice="alt"'));
  assert.ok(!picker.innerHTML.includes('data-swap-choice="b"'));
  assert.ok(picker.innerHTML.includes('type="search"'));
  assert.ok(picker.innerHTML.includes('class="swap-alternative-filter'));
  assert.ok(!picker.innerHTML.includes('onclick='));

  runner.closeEditWorkout({ fromPopstate: true });
  assert.equal(vm.runInContext('editWorkoutOpen', runner), false);
  assert.equal(runner.document.getElementById('editWorkoutScreen').classList.contains('active'), false);
  assert.equal(runner.document.getElementById('setupScreen').classList.contains('active'), true);
});

test('Edit Done and browser back both return to the workout preview', async () => {
  const runner = loadRunner();
  seedPlan(runner, planWith([exercise('a'), exercise('b')]), {
    a: catalogExercise('a'),
    b: catalogExercise('b')
  });

  runner.openEditWorkout();
  runner.closeEditWorkout();
  assert.equal(runner.historyCalls.at(-1).type, 'back');
  assert.equal(runner.document.getElementById('setupScreen').classList.contains('active'), true);

  runner.openEditWorkout();
  runner.window.history.state = null;
  runner.handleRunnerPopstate();
  assert.equal(vm.runInContext('editWorkoutOpen', runner), false);
  assert.equal(runner.document.getElementById('setupScreen').classList.contains('active'), true);
  assert.equal(runner.document.getElementById('editWorkoutScreen').classList.contains('active'), false);
  await flushPreviewRender();
});

test('Edit screen swap, reorder, and remove persist, show in preview, and Start uses the edited day', async () => {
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

  runner.openEditWorkout();
  assert.equal(runner.swapDayExercise(2, 'alt'), true);
  assert.equal(runner.moveDayExercise(2, 1), true);
  assert.equal(runner.removeDayExercise(1), true);
  assert.deepEqual(selectedIds(runner), ['warm', 'c', 'alt', 'cool']);

  runner.closeEditWorkout({ fromPopstate: true });
  await flushPreviewRender();
  const previewHtml = runner.document.getElementById('previewMoves').innerHTML;
  assert.ok(previewHtml.indexOf('C</span>') >= 0);
  assert.ok(previewHtml.indexOf('ALT</span>') >= 0);
  assert.ok(previewHtml.indexOf('C</span>') < previewHtml.indexOf('ALT</span>'));
  assert.ok(!previewHtml.includes('B</span>'));
  assert.ok(!previewHtml.includes('data-edit-action='));

  const persisted = JSON.parse(runner.localStorage.getItem('workoutPlan'));
  assert.deepEqual(persisted.plan[0].days[0].exercises.map(ex => ex.id), ['warm', 'c', 'alt', 'cool']);
  assert.equal(runner.fetchCalls.length, 0, 'signed-out edits stay local');

  vm.runInContext(`
    ensureAudioRunning = async () => null;
    getAudioCoexistence = () => null;
    beginWorkoutFromMapped = mapped => { capturedMapped = mapped; };
  `, runner);
  await runner.startWorkout();
  const started = JSON.parse(JSON.stringify(runner.capturedMapped));
  assert.deepEqual(started.map(ex => ex.id), ['warm', 'c', 'alt', 'cool']);
});

test('Edit screen locks mobility and cannot remove the last working exercise or move across mobility', () => {
  const runner = loadRunner();
  seedPlan(runner, planWith([
    exercise('warm', { phase: 'warmup' }),
    exercise('a'),
    exercise('cool', { phase: 'cooldown' })
  ]), { a: catalogExercise('a'), alt: catalogExercise('alt') });

  runner.openEditWorkout();
  const html = runner.document.getElementById('editWorkoutMoves').innerHTML;
  assert.match(html, /id="editRemoveBtn-1" data-edit-action="remove" data-exercise-index="1" disabled/);
  assert.ok(!html.includes('id="editSwapBtn-0"'));
  assert.ok(!html.includes('id="editSwapBtn-2"'));
  assert.equal(runner.removeDayExercise(1), false);
  assert.equal(runner.moveDayExercise(1, -1), false);
  assert.equal(runner.moveDayExercise(1, 1), false);
  assert.equal(runner.swapDayExercise(0, 'alt'), false);
  assert.deepEqual(selectedIds(runner), ['warm', 'a', 'cool']);
  assert.equal(runner.localStorage.getItem('workoutPlan'), null);
});

test('paused swap is session-only, preserves original sets, and resets the remaining prescription', async () => {
  const runner = loadRunner();
  const session = [
    exercise('a'),
    exercise('b', { workingWeightKg: 50, completedSets: [{ reps: 10, durationSeconds: 32 }] }),
    exercise('c')
  ];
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
      repsMax: 30,
      baseSets: 4
    })
  });
  vm.runInContext(`
    sessionExercises = ${JSON.stringify(session)};
    lastLoads = { alt: 22 };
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
  await runner.openPausedSwapPicker();
  const alternatives = runner.document.getElementById('pausedSwapAlternatives').innerHTML;
  assert.ok(alternatives.includes('ALT'));
  assert.ok(!alternatives.includes('data-swap-choice="c"'));
  assert.ok(!alternatives.includes('onclick='));
  assert.equal(runner.document.getElementById('pausedSwapPicker').classList.contains('hidden'), false);
  assert.equal(runner.document.getElementById('pausedKeepSwap').checked, false);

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
    original: sessionExercises[1],
    current: sessionExercises[currentExerciseIndex]
  })`, runner));
  assert.deepEqual(state.ids, ['a', 'b', 'alt', 'c']);
  assert.equal(state.currentExerciseIndex, 2);
  assert.equal(state.currentSetIndex, 0);
  assert.equal(state.phase, 'work');
  assert.equal(state.isPaused, true);
  assert.equal(state.startTime, 10000);
  assert.equal(state.phaseStartTime, 20000);
  assert.equal(state.pauseStartTime, 20000);
  assert.equal(state.pauseAccumulatedMs, 0);
  assert.equal(state.phaseDurationSeconds, 35);
  assert.equal(state.original.isSwapHistory, true);
  assert.deepEqual(state.original.completedSets, [{ reps: 10, durationSeconds: 32 }]);
  assert.equal(state.original.workingWeightKg, 50);
  assert.equal(state.current.sets, 2);
  assert.equal(state.current.workDuration, 35);
  assert.equal(state.current.rest, 50);
  assert.equal(state.current.repsDisplay, '20-30 sec');
  assert.equal(state.current.workingWeightKg, 22);
  assert.deepEqual(state.current.completedSets, []);

  assert.equal(runner.document.getElementById('exerciseName').textContent, 'ALT');
  assert.equal(runner.document.getElementById('pausedExerciseName').textContent, 'ALT');
  assert.equal(runner.document.getElementById('timerDisplay').textContent, '00:35');
  assert.equal(runner.document.getElementById('pausedSwapPicker').classList.contains('hidden'), true);
  assert.equal(runner.document.getElementById('pausedSwapExerciseBtn').classList.contains('hidden'), false);

  assert.equal(runner.localStorage.getItem('workoutPlan'), null);
  assert.equal(selectedIds(runner)[1], 'b');
  const savedSession = JSON.parse(runner.localStorage.getItem('workoutSession'));
  assert.deepEqual(savedSession.sessionExercises.map(ex => ex.id), ['a', 'b', 'alt', 'c']);
  assert.equal(savedSession.sessionExercises[1].completedSets[0].durationSeconds, 32);
  assert.equal(savedSession.phaseDurationSeconds, 35);
  assert.equal(savedSession.currentExerciseIndex, 2);
  assert.equal(savedSession.currentSetIndex, 0);
  assert.equal(savedSession.isPaused, true);
  assert.equal(savedSession.pauseStartedAt, 20000);

  vm.runInContext("currentUser = 'user@example.com'; sessionSaved = false;", runner);
  await runner.saveSession();
  const historyPayload = JSON.parse(runner.fetchCalls[0].options.body);
  assert.deepEqual(historyPayload.exercises.map(ex => ex.exerciseId), ['a', 'b', 'alt', 'c']);
  assert.deepEqual(historyPayload.exercises[1].sets, [{ reps: 10, durationSeconds: 32 }]);
  assert.deepEqual(historyPayload.exercises[2].sets, []);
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
  assert.ok(workoutHtml.includes('id="pausedSwapCancelBtn"'));
  assert.ok(workoutHtml.includes('id="restPausedSwapCancelBtn"'));
  assert.ok(workoutHtml.includes('id="pausedKeepSwap"'));
  assert.ok(workoutHtml.includes('id="restPausedKeepSwap"'));
  assert.ok(!workoutHtml.includes('onclick="openPausedSwapPicker()"'));
  assert.ok(!workoutHtml.includes('onclick="closePausedSwapPicker()"'));
  assert.match(workoutCss, /#pausedSwapPicker \.swap-alternative,[\s\S]*?font-size: 1\.125rem !important;/);
});

test('QA Bug 44: paused and Edit swap filters have readable text and placeholders in light and dark modes', () => {
  const lightRule = workoutCss.match(/\.swap-alternative-filter\s*\{([^}]*)\}/);
  assert.ok(lightRule, 'shared filter rule exists');
  assert.match(lightRule[1], /background:\s*#ffffff\s*!important/);
  assert.match(lightRule[1], /color:\s*#111827\s*!important/);
  assert.match(lightRule[1], /min-height:\s*44px/);
  const lightPlaceholder = workoutCss.match(/\.swap-alternative-filter::placeholder\s*\{([^}]*)\}/);
  assert.ok(lightPlaceholder);
  assert.match(lightPlaceholder[1], /color:\s*#4b5563\s*!important/);
  assert.match(lightPlaceholder[1], /opacity:\s*1/);

  const darkRule = workoutCss.match(/body\.high-contrast input\.swap-alternative-filter\s*\{([^}]*)\}/);
  assert.ok(darkRule, 'dark filter rule exists');
  assert.match(darkRule[1], /background:\s*#1c2430\s*!important/);
  assert.match(darkRule[1], /color:\s*#f3f4f6\s*!important/);
  const darkPlaceholder = workoutCss.match(/body\.high-contrast input\.swap-alternative-filter::placeholder\s*\{([^}]*)\}/);
  assert.ok(darkPlaceholder);
  assert.match(darkPlaceholder[1], /color:\s*#c5ccd6\s*!important/);

  const runner = loadRunner();
  const paused = runner.document.getElementById('pausedSwapAlternatives');
  runner.renderSwapPickerContents(paused, [catalogExercise('alt')], 'pausedSwapAlternatives-list', () => {});
  assert.ok(paused.innerHTML.includes('placeholder="Filter alternatives"'));
  assert.ok(paused.innerHTML.includes('class="swap-alternative-filter'));
});

test('preview renders saved weights first, last loads second, and preserves intentional blanks', async () => {
  const runner = loadRunner();
  seedPlan(runner, planWith([
    exercise('saved', { equipment: ['dumbbells'], workingWeightKg: 18 }),
    exercise('fallback', { equipment: ['dumbbells'] }),
    exercise('cleared', { equipment: ['dumbbells'], workingWeightKg: null })
  ]), {
    saved: catalogExercise('saved', { equipment: ['dumbbells'] }),
    fallback: catalogExercise('fallback', { equipment: ['dumbbells'] }),
    cleared: catalogExercise('cleared', { equipment: ['dumbbells'] })
  });
  vm.runInContext("lastLoads = { saved: 30, fallback: 22, cleared: 25 };", runner);

  await runner.renderDayPreview();
  const html = runner.document.getElementById('previewMoves').innerHTML;
  assert.match(weightInputTag(html, 0), /value="18"/);
  assert.match(weightInputTag(html, 0), /data-working-weight-explicit="true"/);
  assert.match(weightInputTag(html, 1), /value="22"/);
  assert.match(weightInputTag(html, 1), /data-working-weight-explicit="false"/);
  assert.match(weightInputTag(html, 2), /value=""/);
  assert.match(weightInputTag(html, 2), /data-working-weight-explicit="true"/);
  assert.doesNotMatch(weightInputTag(html, 2), /value="25"/);
});

test('late last-session loads fill untouched fields and survive a reorder without explicit nulls', async () => {
  const runner = loadRunner();
  seedPlan(runner, planWith([
    exercise('a', { equipment: ['dumbbells'] }),
    exercise('b', { equipment: ['dumbbells'] }),
    exercise('cleared', { equipment: ['dumbbells'], workingWeightKg: 15 })
  ]), {
    a: catalogExercise('a', { equipment: ['dumbbells'] }),
    b: catalogExercise('b', { equipment: ['dumbbells'] }),
    cleared: catalogExercise('cleared', { equipment: ['dumbbells'] })
  });
  const inputs = [
    previewWeightInput(0, 'a'),
    previewWeightInput(1, 'b'),
    previewWeightInput(2, 'cleared', '15', true)
  ];
  installPreviewWeightDom(runner, inputs);
  await runner.renderDayPreview();

  // A change-only clear is still an explicit user edit.
  inputs[2].value = '';
  inputs[2].listeners.change[0]();
  runner.document.getElementById('noPlanState').classList.add('hidden');
  vm.runInContext("currentUser = 'user@example.com';", runner);
  let finishLoads;
  runner.fetch = url => {
    assert.equal(url, '/api/runner/last-loads');
    return new Promise(resolve => {
      finishLoads = () => resolve({
        ok: true,
        json: async () => ({ a: 20, b: 30, cleared: 40 })
      });
    });
  };
  const loading = runner.fetchLastLoadsIfSignedIn();
  finishLoads();
  await loading;

  let html = runner.document.getElementById('previewMoves').innerHTML;
  assert.match(weightInputTag(html, 0), /value="20"/);
  assert.match(weightInputTag(html, 0), /data-working-weight-explicit="false"/);
  assert.match(weightInputTag(html, 1), /value="30"/);
  assert.match(weightInputTag(html, 2), /value=""/);
  assert.match(weightInputTag(html, 2), /data-working-weight-explicit="true"/);

  assert.equal(runner.moveDayExercise(0, 1), true);
  await flushPreviewRender();
  const persisted = JSON.parse(runner.localStorage.getItem('workoutPlan')).plan[0].days[0].exercises;
  assert.deepEqual(persisted.map(ex => ex.id), ['b', 'a', 'cleared']);
  assert.equal(Object.prototype.hasOwnProperty.call(persisted[0], 'workingWeightKg'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(persisted[1], 'workingWeightKg'), false);
  assert.equal(persisted[2].workingWeightKg, null);

  html = runner.document.getElementById('previewMoves').innerHTML;
  assert.match(weightInputTag(html, 0), /data-exercise-id="b"/);
  assert.match(weightInputTag(html, 0), /value="30"/);
  assert.match(weightInputTag(html, 1), /data-exercise-id="a"/);
  assert.match(weightInputTag(html, 1), /value="20"/);
});

test('unit switch captures edited weights in the old unit and leaves last-load fields untouched', async () => {
  const runner = loadRunner();
  seedPlan(runner, planWith([
    exercise('edited', { equipment: ['dumbbells'], workingWeightKg: 20 }),
    exercise('suggested', { equipment: ['dumbbells'] })
  ]), {
    edited: catalogExercise('edited', { equipment: ['dumbbells'] }),
    suggested: catalogExercise('suggested', { equipment: ['dumbbells'] })
  });
  vm.runInContext('lastLoads = { suggested: 10 };', runner);
  const inputs = [
    previewWeightInput(0, 'edited', '20', true),
    previewWeightInput(1, 'suggested', '10', false)
  ];
  const unitButtons = installPreviewWeightDom(runner, inputs);
  await runner.renderDayPreview();

  unitButtons.find(button => button.unit === 'lb').listeners.click[0]();
  await flushPreviewRender();

  const exercises = JSON.parse(vm.runInContext('JSON.stringify(previewSelectedDay().exercises)', runner));
  assert.equal(exercises[0].workingWeightKg, 20);
  assert.equal(Object.prototype.hasOwnProperty.call(exercises[1], 'workingWeightKg'), false);
  const html = runner.document.getElementById('previewMoves').innerHTML;
  assert.match(weightInputTag(html, 0), /value="44.1"/);
  assert.match(weightInputTag(html, 0), /data-working-weight-explicit="true"/);
  assert.match(weightInputTag(html, 1), /value="22"/);
  assert.match(weightInputTag(html, 1), /data-working-weight-explicit="false"/);
});

test('pre-start swaps use the replacement prescription and never inherit the old load', () => {
  const runner = loadRunner();
  seedPlan(runner, planWith([
    exercise('reps', { sets: 5, repsDisplay: '8-12', rest: 90, workingWeightKg: 50 })
  ]), {
    reps: catalogExercise('reps'),
    timed: catalogExercise('timed', {
      baseSets: 2,
      workDuration: 25,
      restSec: 45,
      isTimeBased: true,
      repsMin: 20,
      repsMax: 30
    }),
    'replacement-reps': catalogExercise('replacement-reps', {
      baseSets: 4,
      restSec: 70,
      isTimeBased: false,
      repsMin: 6,
      repsMax: 8
    })
  });
  vm.runInContext("lastLoads = { timed: 18, 'replacement-reps': null };", runner);

  assert.equal(runner.swapDayExercise(0, 'timed'), true);
  let current = JSON.parse(vm.runInContext('JSON.stringify(previewSelectedDay().exercises[0])', runner));
  assert.equal(current.sets, 2);
  assert.equal(current.workDuration, 25);
  assert.equal(current.rest, 45);
  assert.equal(current.repsDisplay, '20-30 sec');
  assert.equal(current.workingWeightKg, 18);

  assert.equal(runner.swapDayExercise(0, 'replacement-reps'), true);
  current = JSON.parse(vm.runInContext('JSON.stringify(previewSelectedDay().exercises[0])', runner));
  assert.equal(current.sets, 4);
  assert.equal(current.rest, 70);
  assert.equal(current.repsDisplay, '6-8');
  assert.equal(current.workingWeightKg, null);
});

test('signed-in preview edits update the saved server plan and retain a local fallback', async () => {
  const runner = loadRunner();
  seedPlan(runner, planWith([exercise('a'), exercise('b')]), {
    a: catalogExercise('a'),
    b: catalogExercise('b'),
    alt: catalogExercise('alt'),
    fallback: catalogExercise('fallback')
  });
  vm.runInContext("currentUser = 'user@example.com'; currentSavedPlanId = 42;", runner);

  assert.equal(runner.swapDayExercise(0, 'alt'), true);
  await vm.runInContext('planEditSaveQueue', runner);
  assert.equal(runner.fetchCalls.length, 1);
  const request = runner.fetchCalls[0];
  assert.equal(request.url, '/api/plans/42');
  assert.equal(request.options.method, 'PUT');
  assert.equal(request.options.credentials, 'include');
  assert.equal(JSON.parse(JSON.parse(request.options.body).planJson).plan[0].days[0].exercises[0].id, 'alt');

  runner.fetch = async () => { throw new Error('offline'); };
  assert.equal(runner.swapDayExercise(1, 'fallback'), true);
  await vm.runInContext('planEditSaveQueue', runner);
  const local = JSON.parse(runner.localStorage.getItem('workoutPlan'));
  assert.deepEqual(local.plan[0].days[0].exercises.map(ex => ex.id), ['alt', 'fallback']);
  assert.match(runner.toastCalls.at(-1)[0], /saved on this device/);
});

test('failed plan sync stays pending and loadPlan prefers and retries the newer local edit', async () => {
  const runner = loadRunner();
  seedPlan(runner, planWith([exercise('server-old'), exercise('b')]), {
    'server-old': catalogExercise('server-old'),
    b: catalogExercise('b'),
    'local-new': catalogExercise('local-new')
  });
  vm.runInContext("currentUser = 'user@example.com'; currentSavedPlanId = 42;", runner);
  runner.fetch = async (url, options = {}) => {
    runner.fetchCalls.push({ url, options });
    throw new Error('offline');
  };

  assert.equal(runner.swapDayExercise(0, 'local-new'), true);
  await vm.runInContext('planEditSaveQueue', runner);
  const pending = JSON.parse(runner.localStorage.getItem('workoutPlan'));
  assert.equal(pending.unsynced, true);
  assert.equal(pending.unsyncedPlanId, 42);
  assert.ok(Number.isFinite(Date.parse(pending.unsyncedAt)));

  const serverPlan = planWith([exercise('server-old'), exercise('b')]);
  runner.window.location.search = '?planId=42';
  runner.fetchCalls.length = 0;
  runner.fetch = async (url, options = {}) => {
    runner.fetchCalls.push({ url, options });
    if (options.method === 'PUT') return { ok: true, status: 204 };
    if (url === '/api/plans/42') return { ok: true, status: 200, json: async () => serverPlan };
    if (url === '/api/runner/sessions') return { ok: true, status: 200, json: async () => [] };
    throw new Error('Unexpected request: ' + url);
  };

  await runner.loadPlan();
  await vm.runInContext('planEditSaveQueue', runner);

  const puts = runner.fetchCalls.filter(call => call.options.method === 'PUT');
  assert.equal(puts.length, 1);
  assert.equal(puts[0].url, '/api/plans/42');
  const sentPlan = JSON.parse(JSON.parse(puts[0].options.body).planJson);
  assert.equal(sentPlan.plan[0].days[0].exercises[0].id, 'local-new');
  assert.equal(Object.prototype.hasOwnProperty.call(sentPlan, 'unsynced'), false);
  assert.equal(vm.runInContext('previewSelectedDay().exercises[0].id', runner), 'local-new');

  const synced = JSON.parse(runner.localStorage.getItem('workoutPlan'));
  assert.equal(Object.prototype.hasOwnProperty.call(synced, 'unsynced'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(synced, 'unsyncedAt'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(synced, 'unsyncedPlanId'), false);
});

test('alternatives include Wall Sit, expand umbrella muscles, rank relevance, and cap at 15 with a filter', async () => {
  const runner = loadRunner();
  const original = exercise('original', {
    primary: ['legs'],
    mechanics: { hip: 'squat' }
  });
  const catalog = { original: catalogExercise('original') };
  for (let i = 0; i < 17; i++) {
    const id = `candidate-${String(i).padStart(2, '0')}`;
    catalog[id] = catalogExercise(id, { primary: ['quadriceps'], mechanics: { hip: 'hinge' } });
  }
  catalog['z-match'] = catalogExercise('z-match', {
    name: 'A matching pattern',
    primary: ['quadriceps'],
    mechanics: { hip: 'squat' }
  });
  catalog['wall-sit'] = catalogExercise('wall-sit', {
    name: 'Wall Sit',
    primary: ['quadriceps'],
    isTimeBased: true,
    avoidFor: ['knee', 'patellar'],
    mechanics: { hip: 'squat' }
  });
  catalog['zz-late-match'] = catalogExercise('zz-late-match', {
    name: 'Needle beyond cap',
    primary: ['quadriceps'],
    mechanics: { hip: 'hinge' }
  });
  seedPlan(runner, planWith([original]), catalog);

  const alternatives = JSON.parse(vm.runInContext(
    'JSON.stringify(swapAlternatives(previewSelectedDay().exercises[0]).map(ex => ex.id))', runner));
  assert.equal(alternatives.length, 20);
  assert.equal(alternatives[0], 'z-match');
  assert.ok(alternatives.includes('wall-sit'));
  assert.equal(alternatives.at(-1), 'zz-late-match');

  runner.openEditWorkout();
  await runner.openSwapPicker(0, 'editSwapPicker');
  const html = runner.document.getElementById('editSwapPicker-0').innerHTML;
  assert.equal((html.match(/data-swap-choice=/g) || []).length, 15);
  assert.ok(html.includes('placeholder="Filter alternatives"'));
  assert.ok(html.includes('data-swap-choice="wall-sit"'));
  assert.ok(!html.includes('data-swap-choice="zz-late-match"'));

  const listId = 'editSwapPicker-0-alternatives';
  const filter = runner.document.getElementById(listId + '-filter');
  filter.value = 'beyond cap';
  filter.listeners.input[0]();
  const filteredHtml = runner.document.getElementById(listId).innerHTML;
  assert.ok(filteredHtml.includes('data-swap-choice="zz-late-match"'));
  assert.equal((filteredHtml.match(/data-swap-choice=/g) || []).length, 1);

  const appSource = fs.readFileSync(path.join(__dirname, '..', 'WorkoutPlanner.Api', 'wwwroot', 'js', 'app.js'), 'utf8');
  const longevityIds = appSource.match(/LONGEVITY_ONLY_EXERCISE_IDS\s*=\s*new Set\(\[[\s\S]*?\]\)/)[0];
  assert.ok(!longevityIds.includes('wall-sit'), 'planner search must not exclude Wall Sit');
});

test('opt-in paused swap updates the session saved week/day instead of the selected preview day', () => {
  const runner = loadRunner();
  const session = [exercise('a'), exercise('b', { completedSets: [{ reps: 8, durationSeconds: 30 }] })];
  seedPlan(runner, planWith(session), {
    a: catalogExercise('a'),
    b: catalogExercise('b'),
    alt: catalogExercise('alt')
  });
  vm.runInContext(`
    currentPlan.plan[0].days.push({ day: 'Tuesday', dayIndex: 1, type: 'workout', sessionStyle: 'strength', exercises: [{ id: 'other', name: 'OTHER', sets: 1 }] });
    selectedDay = currentPlan.plan[0].days[1];
    daySelect.value = JSON.stringify({ week: 1, dayIndex: 1, arrayIndex: 1 });
    sessionExercises = ${JSON.stringify(session)};
    currentExerciseIndex = 1;
    currentSetIndex = 1;
    phase = 'work';
    isPaused = true;
    pauseStartTime = 20000;
  `, runner);
  assert.equal(vm.runInContext('runningPlanDay().dayIndex', runner), 0);
  runner.document.getElementById('pausedKeepSwap').checked = true;

  assert.equal(runner.swapPausedExercise('alt'), true);
  const days = JSON.parse(vm.runInContext('JSON.stringify(currentPlan.plan[0].days)', runner));
  assert.equal(days[0].exercises[1].id, 'alt');
  assert.equal(days[1].exercises[0].id, 'other');
  assert.ok(runner.localStorage.getItem('workoutPlan').includes('alt'));
});

test('a session-only swap followed by Keep for future workouts updates the original plan move', () => {
  const runner = loadRunner();
  const session = [exercise('a'), exercise('b'), exercise('c')];
  seedPlan(runner, planWith(session), {
    a: catalogExercise('a'),
    b: catalogExercise('b'),
    c: catalogExercise('c'),
    first: catalogExercise('first'),
    second: catalogExercise('second')
  });
  vm.runInContext(`
    sessionExercises = ${JSON.stringify(session)};
    currentExerciseIndex = 1;
    currentSetIndex = 0;
    phase = 'work';
    isPaused = true;
    pauseStartTime = 20000;
  `, runner);

  assert.equal(runner.swapPausedExercise('first'), true);
  assert.equal(vm.runInContext('previewSelectedDay().exercises[1].id', runner), 'b');
  runner.document.getElementById('pausedKeepSwap').checked = true;
  assert.equal(runner.swapPausedExercise('second'), true);

  const state = JSON.parse(vm.runInContext(`JSON.stringify({
    running: sessionExercises[currentExerciseIndex],
    plan: previewSelectedDay().exercises[1]
  })`, runner));
  assert.equal(state.running.id, 'second');
  assert.equal(state.running.runnerPlanExerciseId, 'b');
  assert.equal(state.running.runnerPlanExerciseIndex, 1);
  assert.equal(state.plan.id, 'second');
  assert.equal(JSON.parse(runner.localStorage.getItem('workoutPlan')).plan[0].days[0].exercises[1].id, 'second');
});

test('paused opt-in swap warns when the original plan move can no longer be found', () => {
  const runner = loadRunner();
  const session = [exercise('a'), exercise('b')];
  seedPlan(runner, planWith(session), {
    a: catalogExercise('a'),
    b: catalogExercise('b'),
    first: catalogExercise('first'),
    second: catalogExercise('second')
  });
  vm.runInContext(`
    sessionExercises = ${JSON.stringify(session)};
    currentExerciseIndex = 1;
    currentSetIndex = 0;
    phase = 'work';
    isPaused = true;
    pauseStartTime = 20000;
  `, runner);

  assert.equal(runner.swapPausedExercise('first'), true);
  vm.runInContext("previewSelectedDay().exercises[1].id = 'changed-elsewhere';", runner);
  runner.document.getElementById('pausedKeepSwap').checked = true;
  assert.equal(runner.swapPausedExercise('second'), true);
  assert.equal(vm.runInContext('previewSelectedDay().exercises[1].id', runner), 'changed-elsewhere');
  assert.match(runner.toastCalls.at(-1)[0], /saved plan could not be updated/);
  assert.equal(runner.toastCalls.at(-1)[1], 'error');
});

test('paused picker loads an unloaded catalog on demand', async () => {
  const runner = loadRunner();
  const session = [exercise('a')];
  seedPlan(runner, planWith(session), { a: catalogExercise('a') });
  vm.runInContext(`
    previewCache = null;
    sessionExercises = ${JSON.stringify(session)};
    currentExerciseIndex = 0;
    currentSetIndex = 0;
    phase = 'work';
    isPaused = true;
  `, runner);
  const requests = [];
  runner.fetch = async (url) => {
    requests.push(url);
    return { ok: true, json: async () => [catalogExercise('a'), catalogExercise('alt')] };
  };

  await runner.openPausedSwapPicker();
  assert.deepEqual(requests, ['/api/exercises']);
  assert.ok(runner.document.getElementById('pausedSwapAlternatives').innerHTML.includes('ALT'));
});

test('Edit screen Remove offers an Undo action that restores and persists the exercise', () => {
  const runner = loadRunner();
  seedPlan(runner, planWith([exercise('a'), exercise('b')]), {
    a: catalogExercise('a'),
    b: catalogExercise('b')
  });

  runner.openEditWorkout();
  assert.equal(runner.removeDayExercise(0), true);
  assert.deepEqual(selectedIds(runner), ['b']);
  const undo = runner.document.getElementById('siteToast').lastAppended;
  assert.equal(undo.id, 'previewRemoveUndoBtn');
  assert.equal(undo.textContent, 'Undo');
  undo.listeners.click[0]();
  assert.deepEqual(selectedIds(runner), ['a', 'b']);
  assert.deepEqual(JSON.parse(runner.localStorage.getItem('workoutPlan')).plan[0].days[0].exercises.map(ex => ex.id), ['a', 'b']);
});

test('resume notice appears only when the saved session predates preview edits', () => {
  const runner = loadRunner();
  const current = planWith([exercise('new')]);
  seedPlan(runner, current, { new: catalogExercise('new') });
  const oldDay = planWith([exercise('old')]).plan[0].days[0];
  const raw = {
    selectedWeek: 1,
    selectedDayIndex: 0,
    sourceDaySignature: runner.planDaySignature(oldDay),
    sessionExercises: [exercise('old')]
  };

  runner.notifyIfSessionPredatesPreviewEdits(raw);
  assert.equal(runner.toastCalls.length, 1);
  assert.match(runner.toastCalls[0][0], /Preview edits changed/);

  raw.sourceDaySignature = runner.planDaySignature(current.plan[0].days[0]);
  runner.notifyIfSessionPredatesPreviewEdits(raw);
  assert.equal(runner.toastCalls.length, 1);
});
