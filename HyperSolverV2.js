// ==UserScript==
// @name         Zetamac HyperSolver V2
// @namespace    zetamac.hypersolver
// @version      2.1.0
// @description  Bounded high-throughput arithmetic solver
// @match        https://arithmetic.zetamac.com/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(() => {
    'use strict';

    if (window.HyperSolverV2) return;

    // ──────────────────────────────────────────
    // CONFIGURATION
    // ──────────────────────────────────────────

    const KEY = 'hypersolver.v2.1';
    const clamp = (n, min, max) =>
        Math.min(max, Math.max(min, n));

    const now = performance.now.bind(performance);

    const defaults = {
        armed: false,
        rate: 12000,
        budget: 6,
        buffered: true,
        direct: true,
        collapsed: false
    };

    let saved = {};

    try {
        saved = JSON.parse(
            localStorage.getItem(KEY) || '{}'
        ) || {};
    } catch {}

    const cfg = {
        armed: saved.armed === true,
        rate: clamp(
            Number(saved.rate) || defaults.rate,
            1, 50000
        ),
        budget: clamp(
            Number(saved.budget) || defaults.budget,
            1, 8
        ),
        buffered: saved.buffered !== false,
        direct: saved.direct !== false,
        collapsed: saved.collapsed === true
    };

    const save = () => {
        try {
            localStorage.setItem(
                KEY,
                JSON.stringify(cfg)
            );
        } catch {}
    };

    // ──────────────────────────────────────────
    // NATIVE REFERENCES
    // ──────────────────────────────────────────

    const native = {
        text: Object.getOwnPropertyDescriptor(
            Node.prototype, 'textContent'
        ),
        html: Object.getOwnPropertyDescriptor(
            Element.prototype, 'innerHTML'
        ),
        inner: Object.getOwnPropertyDescriptor(
            HTMLElement.prototype, 'innerText'
        ),
        value: Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype, 'value'
        ),
        dispatch: EventTarget.prototype.dispatchEvent
    };

    // ──────────────────────────────────────────
    // ARITHMETIC ENGINE
    // ──────────────────────────────────────────

    const expression =
        /^\s*(-?\d+)\s*([+\-−–×xX*÷/])\s*(-?\d+)\s*=?\s*$/;

    const scorePattern = /Score:\s*([\d,]+)/i;

    const scoreOf = s => {
        const m = scorePattern.exec(s);

        return m
            ? Number(m[1].replace(/,/g, ''))
            : NaN;
    };

    function solve(s) {
        const m = expression.exec(s);

        if (!m) return null;

        const a = +m[1];
        const b = +m[3];

        let n;

        switch (m[2]) {
            case '+':
                n = a + b;
                break;

            case '-':
            case '−':
            case '–':
                n = a - b;
                break;

            case '×':
            case 'x':
            case 'X':
            case '*':
                n = a * b;
                break;

            default:
                n = b ? a / b : NaN;
        }

        return Number.isSafeInteger(n)
            ? String(n)
            : null;
    }

    // ──────────────────────────────────────────
    // EXECUTION STATE
    // ──────────────────────────────────────────

    let game = null;
    let pending = null;
    let credit = 0;
    let last = 0;

    let ticket = 0;
    let burstTasks = 0;

    const channel =
        typeof MessageChannel === 'function'
            ? new MessageChannel()
            : null;

    let mode = null;
    let handler = null;
    let bufferFault = false;

    let status = 'Paused';
    let path = 'Not calibrated';

    let total = 0;
    let rate = 0;
    let cost = 0;
    let batchSize = 0;

    let sampleTime = now();
    let sampleTotal = 0;

    const types = [
        'input',
        'keyup',
        'keydown',
        'keypress',
        'change'
    ];

    // ──────────────────────────────────────────
    // GAME INTEGRATION
    // ──────────────────────────────────────────

    function locate() {
        const root = document.querySelector('#game');
        const question = root?.querySelector('.problem');
        const input = root?.querySelector('input.answer');

        const scores = root
            ? [...root.querySelectorAll('.correct')]
            : [];

        const start = root?.querySelector('.start');

        if (
            !question ||
            !input ||
            !scores.length ||
            input.disabled ||
            input.readOnly ||
            start?.style.display === 'none' ||
            !Number.isFinite(
                scoreOf(scores[0].textContent)
            )
        ) return null;

        if (
            !game ||
            game.input !== input ||
            game.question !== question
        ) {
            mode = handler = null;
            bufferFault = false;
        }

        return {
            root,
            question,
            input,
            scores,
            start,
            $: window.jQuery
        };
    }

    function active() {
        return (
            game &&
            game.question.isConnected &&
            game.input.isConnected &&
            game.scores[0].isConnected &&
            !game.input.disabled &&
            !game.input.readOnly &&
            game.start?.style.display !== 'none'
        );
    }

    // ──────────────────────────────────────────
    // TRANSACTIONAL DOM VIRTUALIZATION
    //
    // Only selected game elements are shadowed,
    // and only during a synchronous batch.
    //
    // The real DOM is synchronized and restored
    // before execution returns to the browser.
    // ──────────────────────────────────────────

    function openBuffer(g) {
        const undo = [];
        const records = new Map();

        let value = native.value.get.call(g.input);
        const originalValue = value;

        let conflict = false;

        const $ = g.$;

        const asText = v =>
            v == null ? '' : String(v);

        const escapeHTML = s =>
            s.replace(/&/g, '&amp;')
             .replace(/</g, '&lt;')
             .replace(/>/g, '&gt;');

        const rollback = () => {
            for (let k = undo.length - 1; k >= 0; k--) {
                undo[k]();
            }
        };

        function shadow(node, name, get, set) {
            if (Object.hasOwn(node, name)) {
                throw Error(
                    'Existing accessor: ' + name
                );
            }

            Object.defineProperty(node, name, {
                configurable: true,
                get,
                set
            });

            undo.push(() => {
                delete node[name];
            });
        }

        function patch(name, fn) {
            const old = $.fn[name];

            if (typeof old !== 'function') return;

            $.fn[name] = fn(old);

            undo.push(() => {
                $.fn[name] = old;
            });
        }

        function put(r, v) {
            r.text = asText(v);
            r.dirty = true;
        }

        function flushRecord(r) {
            const actual =
                native.text.get.call(r.node);

            if (actual !== r.base) {
                conflict = true;
                r.text = actual;
            } else if (
                r.dirty &&
                r.text !== actual
            ) {
                native.text.set.call(
                    r.node,
                    r.text
                );
            }

            r.base = r.text;
            r.dirty = false;
        }

        function tracked(collection) {
            if (!collection.length) return false;

            for (
                let i = 0;
                i < collection.length;
                i++
            ) {
                if (!records.has(collection[i])) {
                    return false;
                }
            }

            return true;
        }

        const scalar = v =>
            typeof v === 'string' ||
            typeof v === 'number';

        try {
            for (
                const node of [
                    g.question,
                    ...g.scores
                ]
            ) {
                const text =
                    native.text.get.call(node);

                const r = {
                    node,
                    text,
                    base: text,
                    dirty: false
                };

                records.set(node, r);

                shadow(
                    node,
                    'textContent',
                    () => r.text,
                    v => put(r, v)
                );

                if (
                    native.inner?.get &&
                    native.inner?.set
                ) {
                    shadow(
                        node,
                        'innerText',
                        () => r.text,
                        v => put(r, v)
                    );
                }

                shadow(
                    node,
                    'innerHTML',

                    () => r.dirty
                        ? escapeHTML(r.text)
                        : native.html.get.call(node),

                    v => {
                        const s = asText(v);

                        if (!/[<&]/.test(s)) {
                            put(r, s);
                        } else {
                            flushRecord(r);

                            native.html.set.call(
                                node,
                                s
                            );

                            r.base = r.text =
                                native.text.get.call(node);
                        }
                    }
                );
            }

            shadow(
                g.input,
                'value',
                () => value,
                v => {
                    value = asText(v);
                }
            );

            // Fast paths for jQuery's expensive
            // text, HTML and input operations.

            if ($?.fn) {
                patch('text', old => function(v) {
                    if (!tracked(this)) {
                        return old.apply(
                            this,
                            arguments
                        );
                    }

                    if (!arguments.length) {
                        let s = '';

                        for (
                            let i = 0;
                            i < this.length;
                            i++
                        ) {
                            s += records.get(
                                this[i]
                            ).text;
                        }

                        return s;
                    }

                    if (scalar(v)) {
                        for (
                            let i = 0;
                            i < this.length;
                            i++
                        ) {
                            put(
                                records.get(this[i]),
                                v
                            );
                        }

                        return this;
                    }

                    return old.apply(
                        this,
                        arguments
                    );
                });

                patch('html', old => function(v) {
                    if (!tracked(this)) {
                        return old.apply(
                            this,
                            arguments
                        );
                    }

                    if (!arguments.length) {
                        return this[0].innerHTML;
                    }

                    if (
                        scalar(v) &&
                        !/[<&]/.test(String(v))
                    ) {
                        for (
                            let i = 0;
                            i < this.length;
                            i++
                        ) {
                            put(
                                records.get(this[i]),
                                v
                            );
                        }

                        return this;
                    }

                    return old.apply(
                        this,
                        arguments
                    );
                });

                patch('val', old => function(v) {
                    if (
                        this.length === 1 &&
                        this[0] === g.input
                    ) {
                        if (!arguments.length) {
                            return value;
                        }

                        if (
                            scalar(v) ||
                            v === null
                        ) {
                            value = asText(v);
                            return this;
                        }
                    }

                    return old.apply(
                        this,
                        arguments
                    );
                });
            }
        } catch (e) {
            rollback();
            throw e;
        }

        return {
            close() {
                try {
                    for (const r of records.values()) {
                        flushRecord(r);
                    }

                    const realValue =
                        native.value.get.call(g.input);

                    if (realValue !== originalValue) {
                        conflict = true;
                    } else if (realValue !== value) {
                        native.value.set.call(
                            g.input,
                            value
                        );
                    }
                } finally {
                    rollback();
                }

                return !conflict;
            }
        };
    }

    // ──────────────────────────────────────────
    // DIRECT EVENT HANDLER DISCOVERY
    // ──────────────────────────────────────────

    function findHandler(type) {
        if (
            !cfg.direct ||
            !game.$?._data ||
            !type
        ) return null;

        const entries =
            game.$._data(
                game.input,
                'events'
            )?.[type];

        if (
            !entries ||
            entries.length !== 1 ||
            entries.delegateCount
        ) return null;

        const h = entries[0];

        return (
            typeof h.handler === 'function' &&
            !h.selector &&
            !h.namespace
        ) ? h : null;
    }

    function eventProps(answer) {
        const key = answer.slice(-1);
        const code = key.charCodeAt(0);

        return {
            key,
            which: code,
            keyCode: code
        };
    }

    function nativeSend(type, answer) {
        const props = eventProps(answer);

        const e = /^(keydown|keyup|keypress)$/.test(type)
            ? new KeyboardEvent(type, {
                bubbles: true,
                cancelable: true,
                ...props
            })
            : new Event(type, {
                bubbles: true,
                cancelable: true
            });

        native.dispatch.call(game.input, e);
    }

    function directSend(type, answer) {
        const e = game.$.Event(type, {
            ...eventProps(answer),
            target: game.input,
            currentTarget: game.input,
            delegateTarget: game.input,
            handleObj: handler,
            data: handler.data
        });

        handler.handler.call(
            game.input,
            e
        );
    }

    function score() {
        return scoreOf(
            game.scores[0].textContent
        );
    }

    // ──────────────────────────────────────────
    // VERIFIED ANSWER SUBMISSION
    // ──────────────────────────────────────────

    function attempt(answer, before, question) {
        // Only the game's actual score increment
        // qualifies as an accepted answer.

        const check = () => {
            const n = score();

            if (n === before + 1) {
                return true;
            }

            if (
                n !== before ||
                game.question.textContent !== question ||
                !game.input.isConnected
            ) {
                throw Error(
                    'Unexpected game state; stopped ' +
                    'to avoid duplicate answers.'
                );
            }

            return false;
        };

        if (mode) {
            game.input.value = answer;

            if (handler) {
                directSend(mode, answer);

                if (check()) return true;

                // Fall back to native events when
                // direct invocation is incompatible.

                handler = null;
                game.input.value = answer;
            }

            nativeSend(mode, answer);

            return check();
        }

        // Initial event calibration.
        // Executed outside a virtualized batch.

        const registered =
            game.$?._data?.(
                game.input,
                'events'
            ) || {};

        const order = [
            ...types.filter(t => registered[t]),
            ...types.filter(t => !registered[t])
        ];

        for (const type of order) {
            game.input.value = answer;

            nativeSend(type, answer);

            if (check()) {
                mode = type;
                handler = findHandler(type);

                return true;
            }
        }

        return false;
    }

    // ──────────────────────────────────────────
    // HYBRID TASK SCHEDULER
    //
    // MessageChannel handles productive backlogs.
    // Timers provide pacing and mandatory yields.
    // No requestAnimationFrame dependency.
    // No recursive microtasks.
    // ──────────────────────────────────────────

    if (channel) {
        channel.port1.onmessage = e => {
            if (pending?.ticket !== e.data) {
                return;
            }

            pending = null;
            tick();
        };
    }

    function schedule(ms = 0, fast = false) {
        if (
            pending ||
            !cfg.armed ||
            document.hidden ||
            !location.pathname.startsWith('/game')
        ) return;

        const id = ++ticket;

        if (
            channel &&
            fast &&
            burstTasks < 2
        ) {
            burstTasks++;

            pending = {
                ticket: id,
                timer: null
            };

            channel.port2.postMessage(id);
        } else {
            burstTasks = 0;

            pending = {
                ticket: id,

                timer: setTimeout(() => {
                    if (pending?.ticket !== id) {
                        return;
                    }

                    pending = null;
                    tick();
                }, ms)
            };
        }
    }

    function stopTimer() {
        if (pending?.timer != null) {
            clearTimeout(pending.timer);
        }

        pending = null;
        burstTasks = 0;
        credit = last = 0;
    }

    function setArmed(armed, message) {
        cfg.armed = armed;

        stopTimer();

        status = message || (
            armed
                ? 'Waiting for round'
                : 'Paused'
        );

        if (armed) schedule();

        save();
        syncUI();
    }

    function tick() {
        if (
            !cfg.armed ||
            document.hidden
        ) return;

        if (!active()) {
            game = locate();

            if (!game) {
                credit = last = 0;

                const end = document.querySelector(
                    '#game .end'
                );

                const answer = document.querySelector(
                    '#game input.answer'
                );

                if (
                    end &&
                    answer?.disabled &&
                    end.style.display !== 'none'
                ) {
                    status = 'Round complete';
                    return;
                }

                status = 'Waiting for round';

                schedule(200);
                return;
            }
        }

        const began = now();

        const dt = last
            ? began - last
            : 0;

        last = began;

        // Token bucket preserves the target rate
        // across variable browser task intervals.

        const maxCredit = Math.max(
            1,
            Math.min(
                2048,
                Math.ceil(cfg.rate * 0.035)
            )
        );

        credit = Math.min(
            maxCredit,
            credit + dt * cfg.rate / 1000
        );

        if (credit < 1) {
            schedule(
                Math.max(
                    1,
                    Math.ceil(
                        (1 - credit) * 1000 / cfg.rate
                    )
                )
            );

            return;
        }

        const before = score();

        let expected = before;
        let completed = 0;
        let tx = null;
        let error = null;

        const limit = Math.min(
            Math.floor(credit),
            2048
        );

        status = 'Running';

        try {
            if (!Number.isFinite(before)) {
                throw Error('Score is unavailable.');
            }

            if (
                mode &&
                cfg.buffered &&
                !bufferFault
            ) {
                try {
                    tx = openBuffer(game);
                } catch (e) {
                    bufferFault = true;

                    console.warn(
                        '[HyperSolver] Buffered ' +
                        'mode unavailable:',
                        e
                    );
                }
            }

            // Main execution loop.
            // Avoid per-answer layout queries,
            // telemetry writes and clock sampling.

            while (completed < limit) {
                if ((completed & 3) === 0) {
                    if (
                        completed &&
                        now() - began >= cfg.budget
                    ) {
                        break;
                    }

                    if (!active()) break;
                }

                const question =
                    game.question.textContent;

                const answer = solve(question);

                if (answer === null) {
                    throw Error(
                        'Unrecognized arithmetic: ' +
                        question
                    );
                }

                if (
                    !attempt(
                        answer,
                        expected,
                        question
                    )
                ) {
                    if (tx) {
                        bufferFault = true;
                        break;
                    }

                    throw Error(
                        'No synchronous score increment. ' +
                        'Check event compatibility.'
                    );
                }

                expected++;
                completed++;

                // Complete initial native calibration
                // before beginning buffered execution.

                if (
                    !tx &&
                    completed === 1 &&
                    cfg.buffered &&
                    !bufferFault
                ) {
                    break;
                }
            }
        } catch (e) {
            error = e;
        } finally {
            if (tx) {
                try {
                    if (!tx.close()) {
                        throw Error(
                            'Concurrent DOM write detected.'
                        );
                    }
                } catch (e) {
                    error ||= e;
                }
            }
        }

        // Verify the real, synchronized score
        // before committing performance metrics.

        const actual = score();

        if (actual === expected) {
            total += completed;

            credit = Math.max(
                0,
                credit - completed
            );
        } else {
            error ||= Error(
                'Displayed score disagrees ' +
                'with accepted answers.'
            );
        }

        batchSize = completed;
        cost = now() - began;

        path =
            (tx ? 'Buffered' : 'Native DOM') +
            ' · ' +
            (handler ? 'direct ' : 'event ') +
            (mode || 'calibration');

        if (error) {
            console.error('[HyperSolver]', error);

            setArmed(false, error.message);
            return;
        }

        // Return control to the browser after
        // every batch. High-speed tasks are
        // interrupted by mandatory timer yields.

        const due = credit >= 1
            ? 1
            : Math.ceil(
                (1 - credit) * 1000 / cfg.rate
            );

        const fast =
            credit >= 1 &&
            completed > 0 &&
            cost >= cfg.budget * 0.75;

        schedule(
            Math.max(
                1,
                Math.min(1000, due)
            ),
            fast
        );
    }

    // ──────────────────────────────────────────
    // SHADOW DOM SETTINGS INTERFACE
    // ──────────────────────────────────────────

    const host = document.createElement('div');

    host.style.cssText = `
        position: fixed;
        right: 16px;
        bottom: 16px;
        z-index: 2147483647;
    `;

    const shadow = host.attachShadow({
        mode: 'open'
    });

    shadow.innerHTML = `
        <style>
            :host {
                color-scheme: dark;
                font: 12px/1.45 system-ui, sans-serif;
                color: #e9edec;
            }

            * {
                box-sizing: border-box;
            }

            .panel {
                width: min(310px, calc(100vw - 32px));
                background: #171c20;
                border: 1px solid #39434a;
                border-radius: 13px;
                box-shadow: 0 12px 36px #0005;
                overflow: hidden;
            }

            header {
                display: flex;
                align-items: center;
                gap: 9px;
                padding: 12px 14px;
                border-bottom: 1px solid #303940;
            }

            .mark {
                width: 9px;
                height: 9px;
                border-radius: 50%;
                background: #718087;
            }

            .mark.on {
                background: #69dfb4;
            }

            header strong {
                font-size: 13px;
                flex: 1;
            }

            button, input {
                font: inherit;
            }

            button {
                cursor: pointer;
                color: #d7e0df;
                background: #242d32;
                border: 1px solid #3a474d;
                border-radius: 7px;
                padding: 6px 9px;
            }

            button:hover {
                border-color: #69dfb4;
            }

            button:focus-visible,
            input:focus-visible {
                outline: 2px solid #69dfb4;
                outline-offset: 2px;
            }

            #collapse {
                padding: 3px 8px;
            }

            main {
                padding: 14px;
            }

            .closed main {
                display: none;
            }

            .closed header {
                border-bottom: 0;
            }

            .metrics {
                display: grid;
                grid-template-columns: 1fr 1fr;
                gap: 9px;
                margin-bottom: 13px;
            }

            .metric {
                padding: 10px;
                background: #20282d;
                border: 1px solid #303d44;
                border-radius: 8px;
                min-width: 0;
            }

            small, .muted {
                color: #a6b5ba;
                font-size: 11px;
            }

            .number {
                font: 600 22px/1.4
                    ui-monospace, Consolas, monospace;
                letter-spacing: -.6px;
                color: #9ce9cd;
            }

            .row {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 10px;
                margin: 10px 0;
            }

            input[type=number] {
                width: 82px;
                text-align: right;
                color: #f1f3f3;
                background: #20282d;
                border: 1px solid #455259;
                border-radius: 6px;
                padding: 5px;
            }

            input[type=range] {
                width: 100%;
                margin: 0;
                accent-color: #69dfb4;
            }

            input[type=checkbox] {
                accent-color: #69dfb4;
            }

            .presets {
                display: grid;
                grid-template-columns: repeat(4, 1fr);
                gap: 5px;
                margin: 8px 0 12px;
            }

            .selected {
                border-color: #69dfb4;
                color: #9ce9cd;
            }

            .line {
                border-top: 1px solid #303940;
                margin-top: 12px;
                padding-top: 3px;
            }

            #toggle {
                width: 100%;
                background: #25463d;
                border-color: #417c68;
                color: #b1f4dc;
                font-weight: 650;
                padding: 10px;
                margin-top: 10px;
            }

            #status {
                overflow-wrap: anywhere;
                min-height: 17px;
                margin-top: 8px;
            }

            #path {
                overflow-wrap: anywhere;
            }

            .foot {
                display: flex;
                justify-content: space-between;
                gap: 8px;
                margin-top: 8px;
                font-size: 10px;
                color: #a6b5ba;
            }
        </style>

        <section class="panel" id="panel">
            <header>
                <span class="mark" id="mark"></span>

                <strong>HyperSolver V2</strong>

                <span id="mini" class="muted">
                    0/s
                </span>

                <button id="collapse"
                        aria-label="Collapse panel">
                    −
                </button>
            </header>

            <main>
                <div class="metrics">
                    <div class="metric">
                        <small>Accepted / sec</small>

                        <div class="number" id="rate">
                            0
                        </div>
                    </div>

                    <div class="metric">
                        <small>Verified answers</small>

                        <div class="number" id="total">
                            0
                        </div>
                    </div>
                </div>

                <div class="row">
                    <label for="target">
                        Target answers/sec
                    </label>

                    <input id="target"
                           type="number"
                           min="1"
                           max="50000"
                           step="1">
                </div>

                <input id="range"
                       type="range"
                       min="100"
                       max="50000"
                       step="100"
                       aria-label="Target answers per second">

                <div class="presets">
                    <button data-rate="5000">5k</button>
                    <button data-rate="10000">10k</button>
                    <button data-rate="20000">20k</button>
                    <button data-rate="50000">50k</button>
                </div>

                <div class="line">
                    <div class="row">
                        <label for="budget">
                            Batch time budget
                        </label>

                        <span id="budgetDisplay"
                              class="muted"></span>
                    </div>

                    <input id="budget"
                           type="range"
                           min="1"
                           max="8"
                           step="0.5"
                           aria-label="Batch time budget">

                    <div class="row">
                        <label for="buffered">
                            Buffer display writes
                        </label>

                        <input id="buffered"
                               type="checkbox">
                    </div>

                    <div class="row">
                        <label for="direct">
                            Direct jQuery handler
                        </label>

                        <input id="direct"
                               type="checkbox">
                    </div>
                </div>

                <div class="line">
                    <div class="row">
                        <span class="muted">
                            Last batch
                        </span>

                        <span id="batch">
                            0 · 0 ms
                        </span>
                    </div>

                    <div id="path"
                         class="muted"></div>

                    <div id="status"
                         aria-live="polite"></div>
                </div>

                <button id="toggle">
                    Arm solver
                </button>

                <div class="foot">
                    <span>Alt+S to pause/resume</span>

                    <button id="reset">
                        Reset stats
                    </button>
                </div>
            </main>
        </section>
    `;

    document.body.appendChild(host);

    const $id = id =>
        shadow.getElementById(id);

    const buttons = [
        ...shadow.querySelectorAll('[data-rate]')
    ];

    function syncUI() {
        $id('target').value = cfg.rate;
        $id('range').value = cfg.rate;
        $id('budget').value = cfg.budget;

        $id('budgetDisplay').textContent =
            cfg.budget.toFixed(1) + ' ms';

        $id('buffered').checked = cfg.buffered;
        $id('direct').checked = cfg.direct;

        $id('toggle').textContent = cfg.armed
            ? 'Pause solver'
            : 'Arm solver';

        $id('panel').classList.toggle(
            'closed',
            cfg.collapsed
        );

        $id('collapse').textContent = cfg.collapsed
            ? '+'
            : '−';

        $id('collapse').setAttribute(
            'aria-expanded',
            String(!cfg.collapsed)
        );

        $id('mark').classList.toggle(
            'on',
            cfg.armed
        );

        $id('status').textContent = status;

        for (const b of buttons) {
            b.classList.toggle(
                'selected',
                +b.dataset.rate === cfg.rate
            );
        }
    }

    function setRate(v) {
        const n = Number(v);

        if (Number.isFinite(n)) {
            cfg.rate = clamp(
                Math.round(n),
                1,
                50000
            );
        }

        credit = last = 0;

        save();
        syncUI();
    }

    function resetStats() {
        total = rate = cost = batchSize =
            sampleTotal = 0;

        sampleTime = now();

        render();
    }

    // Telemetry is completely outside the
    // answer-processing hot loop.

    function render() {
        const t = now();
        const dt = t - sampleTime;

        if (dt > 0) {
            rate =
                (total - sampleTotal) *
                1000 / dt;
        }

        sampleTime = t;
        sampleTotal = total;

        if (document.hidden) return;

        $id('mini').textContent =
            Math.round(rate).toLocaleString() + '/s';

        if (cfg.collapsed) return;

        $id('rate').textContent =
            Math.round(rate).toLocaleString();

        $id('total').textContent =
            total.toLocaleString();

        $id('batch').textContent =
            batchSize + ' · ' +
            cost.toFixed(2) + ' ms';

        $id('path').textContent =
            path + (
                bufferFault
                    ? ' · Buffer disabled for round'
                    : ''
            );

        $id('status').textContent = status;
    }

    // ──────────────────────────────────────────
    // UI EVENT HANDLERS
    // ──────────────────────────────────────────

    $id('target').onchange = e =>
        setRate(e.target.value);

    $id('range').oninput = e =>
        setRate(e.target.value);

    buttons.forEach(b => {
        b.onclick = () =>
            setRate(b.dataset.rate);
    });

    $id('budget').oninput = e => {
        cfg.budget = +e.target.value;

        save();
        syncUI();
    };

    $id('buffered').onchange = e => {
        cfg.buffered = e.target.checked;
        bufferFault = false;

        save();
        syncUI();
    };

    $id('direct').onchange = e => {
        cfg.direct = e.target.checked;

        handler = mode && game
            ? findHandler(mode)
            : null;

        save();
        syncUI();
    };

    $id('toggle').onclick = () =>
        setArmed(!cfg.armed);

    $id('collapse').onclick = () => {
        cfg.collapsed = !cfg.collapsed;

        save();
        syncUI();
    };

    $id('reset').onclick = resetStats;

    // ──────────────────────────────────────────
    // LIFECYCLE MANAGEMENT
    // ──────────────────────────────────────────

    window.addEventListener('keydown', e => {
        if (
            e.altKey &&
            e.code === 'KeyS' &&
            !e.repeat
        ) {
            e.preventDefault();

            setArmed(!cfg.armed);
        }
    });

    document.addEventListener(
        'visibilitychange',
        () => {
            stopTimer();

            if (document.hidden) {
                status = 'Background paused';
            } else if (cfg.armed) {
                status = 'Waiting for round';
                schedule();
            }

            render();
        }
    );

    const telemetry = setInterval(
        render,
        500
    );

    window.addEventListener(
        'pagehide',
        stopTimer
    );

    window.addEventListener(
        'pageshow',
        () => schedule()
    );

    // ──────────────────────────────────────────
    // CONSOLE API
    // ──────────────────────────────────────────

    window.HyperSolverV2 = {
        start: () => setArmed(true),

        stop: () => setArmed(false),

        setRate,

        stats: () => ({
            armed: cfg.armed,
            target: cfg.rate,
            acceptedPerSecond: rate,
            verifiedAnswers: total,
            batchSize,
            batchMs: cost,
            mode,
            path,
            status
        }),

        reset: resetStats
    };

    syncUI();

    if (cfg.armed) {
        status = 'Waiting for round';
        schedule();
    }

})();