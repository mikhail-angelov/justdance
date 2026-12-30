package com.bconf.move.tv;

public final class StartupTest {
    public static void main(String[] args) {
        StringBuilder events = new StringBuilder();
        Runnable show = () -> events.append("ready ");
        Runnable retry = () -> events.append("retry ");

        Startup timeout = new Startup(show, retry);
        timeout.fail();
        timeout.checked("true");
        Startup scriptError = new Startup(show, retry);
        scriptError.checked("false");
        scriptError.fail();
        Startup destroyed = new Startup(show, retry);
        destroyed.cancel();
        destroyed.checked("true");
        Startup restarted = new Startup(show, retry);
        restarted.checked("true");
        restarted.fail();
        if (!"retry retry ready ".contentEquals(events)) throw new AssertionError(events);
    }
}
