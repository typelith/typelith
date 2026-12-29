package lith.lapis;

import android.content.Context;
import android.content.Intent;
import java.util.ArrayList;
import java.util.List;

/** Run by ../../../../android-service.test.mjs: Android destroys a service some time after its end; the program may have started the next by then. */
final class ServiceMain {
    static final List<String> first = new ArrayList<>(), second = new ArrayList<>();

    static int start(LapisService.Listener l) {
        try {
            int token = LapisService.reserve(l);
            if (token != 0) LapisService.start(new Context(), 1, "Stop", "run", "title", "body", null, -1, new String[0], null, token);
            return token;
        } catch (java.io.IOException e) { throw new AssertionError(e); }
    }

    public static void main(String[] args) throws Exception {
        LapisService one = new LapisService(), two = new LapisService();
        int preparing = LapisService.reserve(first::add);
        if (preparing == 0 || LapisService.reserve(second::add) != 0) throw new AssertionError("overlap during preparation");
        LapisService.cancelReservation(preparing);
        int token = start(state -> {
            first.add(state);
            if (state.equals("app")) start(second::add);
        });
        if (start(second::add) != 0) throw new AssertionError("overlap");
        one.onStartCommand(null, 0, 1);
        LapisService.stop(token);
        one.onDestroy();
        two.onStartCommand(null, 0, 1);
        LapisService.stop(token);
        LapisService.update(new Context(), token, "Stop", "old", "old", "old", null, -1, new String[0], null);
        if (LapisReceiver.builds != 2) throw new AssertionError("stale icon");
        System.out.println("first " + first + " second " + second);
        LapisService three = new LapisService();
        three.onStartCommand(new Intent(null, null).setAction("lith.service.stop").putExtra("lith.service.stop", token), 0, 7);
        System.out.println("an old stop " + second + " start " + three.stopped);
        two.onDestroy();
        System.out.println("destroyed by the system " + second);
    }
}
