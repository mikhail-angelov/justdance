package com.bconf.move.tv;

// Each Activity owns one load attempt. Only the first terminal event may change its UI.
final class Startup {
    static final String CHECK = "document.documentElement.dataset.moveReady === 'true'";
    private final Runnable ready;
    private final Runnable failed;
    private boolean pending = true;

    Startup(Runnable ready, Runnable failed) {
        this.ready = ready;
        this.failed = failed;
    }

    boolean pending() { return pending; }

    void checked(String result) {
        if (!pending) return;
        pending = false;
        if ("true".equals(result)) ready.run();
        else failed.run();
    }

    void fail() { checked(null); }
    void cancel() { pending = false; }
}
