# DrawnUi.React TODO

- Flaky check: `check-image-fling-lock` failed once on 2026-12-20 with `FAIL notches 120 ms apart: no load starts between them from the second notch on (10 starts)`; passed 2/2 with and 2/2 without feature/image-retry right after. Timing-dependent (real timers in Node); make it deterministic.
