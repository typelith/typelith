package lith.lapis;

import android.content.Intent;

/** Run by ../../../../../android-intents.test.mjs: a sign-in session and a router of launches in one application; prints who got which link. */
final class IntentsMain {
    static LapisIntents.Listener say(String who) {
        return (id, intent) -> System.out.println(who + " " + intent.getDataString());
    }

    static void open(String link) { LapisIntents.onNewIntent(new Intent(Intent.ACTION_VIEW, link)); }

    public static void main(String[] args) {
        int notified = 0;
        final int[] count = { 0 };
        int launchToken = LapisIntents.addLaunchListener(() -> { count[0]++; });
        int session = LapisIntents.addRedirectListener("myapp://Callback/done", "2", say("sign-in"));
        open("MyApp://Callback/done?code=1&state=2");
        open("MyApp://callback/done?code=1&state=2");
        open("myapp://callback/doneNot");
        open("myapp://elsewhere/done");
        int web = LapisIntents.addRedirectListener("https://Example.com:443", "one", say("web"));
        System.out.println("duplicate " + LapisIntents.addRedirectListener("HTTPS://example.com/?state=other", "other", say("other")));
        open("https://example.com/?state=one");
        LapisIntents.removeListener(web);
        LapisIntents.addRedirectListener("https://example.com/a/../callback", "s", say("normalized"));
        System.out.println("same path " + LapisIntents.addRedirectListener("https://example.com/callback", "s", say("other")));
        open("https://example.com/callback?state=s");
        open("https://example.com/./x/%2E./callback#reply");
        System.out.println("notified " + count[0]);
        for (Intent pending; (pending = LapisIntents.takeNext()) != null; ) {
            notified++;
            System.out.println("router " + pending.getDataString());
        }
        System.out.println("kept for a later router " + notified);
        LapisIntents.removeListener(session);
        open("myapp://Callback/done?again");
        System.out.println("router " + LapisIntents.takeNext().getDataString());
        LapisIntents.addRedirectListener("lithauth://callback", "s", say("fixed"));
        open("lithauth://callback?code=1&state=s");
        open("lithauth://other?code=1");
        System.out.println("router " + LapisIntents.takeNext().getDataString());
        LapisIntents.removeListener(launchToken);
        // The Worker of a sign-in ends; the next one gets the redirect, but not the late answer to the first
        LapisIntents.Listener worker = say("worker");
        System.out.println("worker " + (LapisIntents.addRedirectListener("late://callback", "w", worker) != 0));
        LapisIntents.forget(l -> l == worker);
        System.out.println("free " + (LapisIntents.addRedirectListener("late://callback", "n", say("next")) != 0));
        open("late://callback?code=1&state=w");
        open("late://callback?code=1&state=n");
        open("late://callback?code=2&state=w"); // answered once: a second one is for whoever waits
        System.out.println("text " + LapisIntents.intentText(new Intent(Intent.ACTION_SEND, new StringBuilder("spanned"))) + " " + LapisIntents.intentText(new Intent(Intent.ACTION_SEND, "")));
    }
}
