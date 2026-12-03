// Overridden by `screensweep demo` (which serves window.DEMO_FIXED = true with --fixed).
window.DEMO_FIXED = window.DEMO_FIXED || /[?&]fixed=1\b/.test(location.search);
