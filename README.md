# zetamac-arithmetic-game-solved
A high-performance Tampermonkey arithmetic solver for Zetamac, featuring buffered DOM execution, direct event-handler invocation, configurable throughput up to 50,000 answers/sec, adaptive scheduling, and a modern real-time performance dashboard.

# Solver V2

**An ultra-high-throughput arithmetic automation engine for Zetamac.**

HyperSolver is a performance-oriented Tampermonkey userscript designed to solve arithmetic problems at computational speeds far beyond human capabilities while maintaining browser responsiveness.

Rather than relying on conventional input simulation, fixed intervals, or continuous DOM polling, HyperSolver employs buffered execution, direct event-handler invocation, and cooperative task scheduling to minimize the overhead of each question-answer cycle.

## Features

- **Extreme throughput** — Configurable target of up to 50,000 answers per second.
- **Buffered execution** — Consolidates DOM writes to minimize rendering overhead.
- **Direct handler invocation** — Bypasses conventional event propagation when compatible.
- **Hybrid scheduling** — Uses MessageChannel and timers instead of refresh-rate-dependent execution.
- **Score verification** — Tracks actual accepted answers rather than attempted submissions.
- **Resource management** — Bounded execution batches prevent prolonged main-thread monopolization.
- **Performance telemetry** — Real-time throughput, submission latency, execution load, and total solved.
- **Modern settings interface** — Adjustable execution parameters through an isolated graphical control panel.
- **Persistent configuration** — Retains user preferences between sessions.
- **Automatic suspension** — Pauses execution when the browser tab becomes inactive.
- **Compatibility fallback** — Reverts to native DOM events when optimized execution paths are unavailable.

## Architecture

HyperSolver V2 is built around a low-overhead execution pipeline:

1. Retrieve the current arithmetic problem.
2. Evaluate the expression using native JavaScript arithmetic.
3. Submit the calculated answer through the fastest compatible execution path.
4. Verify acceptance against the game's score.
5. Repeat within a bounded execution batch.
6. Synchronize buffered display updates and yield control to the browser.

This architecture reduces unnecessary DOM operations, event allocation, layout calculations, and scheduling overhead.

Unlike score manipulation scripts, HyperSolver calculates and submits individual arithmetic answers through the game's validation logic.

## Installation

1. Install the Tampermonkey browser extension.
2. Create a new userscript.
3. Paste the HyperSolver source code into the editor.
4. Save the script.
5. Navigate to [Zetamac](https://arithmetic.zetamac.com/).
6. Configure the solver and arm it before starting a session.

Disable any previous HyperSolver installations to prevent conflicting execution engines.

## Performance Configuration

| Profile | Target throughput | Batch budget |
|---|---:|---:|
| Conservative | 250/s | 1 ms |
| Balanced | 1,000/s | 3 ms |
| High Performance | 5,000/s | 4 ms |
| Extreme | 12,000/s | 6 ms |
| Experimental | 50,000/s | 8 ms |

Actual throughput depends on hardware, browser implementation, game internals, and execution-path compatibility. Configured targets are not guaranteed benchmarks.

## Technical Design

HyperSolver is implemented entirely in native JavaScript, with no additional external dependencies.

Its design prioritizes:

- Minimal memory allocation
- Reduced main-thread contention
- Cached DOM references
- Bounded execution workloads
- Efficient event handling
- Low-frequency telemetry
- Graceful degradation
- Browser responsiveness

## Project Philosophy

HyperSolver is an experiment in browser automation, computational throughput, and JavaScript performance engineering.

The objective is not simply to automate arithmetic, but to investigate how efficiently a browser-based application can process sequential operations when conventional interaction overhead is minimized.

## Disclaimer

HyperSolver is intended for educational purposes, private benchmarking, and performance experimentation. Automated scores should not be represented as legitimate human performance.

Compatibility and performance may change as Zetamac updates its implementation. Use at your own discretion.
