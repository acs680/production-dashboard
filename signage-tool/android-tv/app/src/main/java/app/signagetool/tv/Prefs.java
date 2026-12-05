package app.signagetool.tv;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;

/** What the TV remembers: the screen link and two switches. */
final class Prefs {
    private Prefs() {}

    private static SharedPreferences p(Context c) {
        return c.getSharedPreferences("signage", Context.MODE_PRIVATE);
    }

    static String url(Context c) { return p(c).getString("url", ""); }
    static boolean startOnBoot(Context c) { return p(c).getBoolean("boot", true); }
    static boolean returnOnWake(Context c) { return p(c).getBoolean("wake", true); }

    static void save(Context c, String url, boolean boot, boolean wake) {
        p(c).edit().putString("url", url).putBoolean("boot", boot).putBoolean("wake", wake).apply();
    }

    /**
     * What was typed with the remote, made into a screen link:
     * "10.0.0.5" -> http://10.0.0.5:8090/signage, "10.0.0.5/signage?p=lobby" -> http://10.0.0.5/signage?p=lobby.
     * Returns "" when it isn't a usable address.
     */
    static String normalize(String typed) {
        String s = typed == null ? "" : typed.trim().replace(" ", "");
        if (s.isEmpty()) return "";
        if (!s.matches("(?i)^https?://.*")) s = "http://" + s;
        Uri u = Uri.parse(s);
        if (u.getHost() == null || u.getHost().isEmpty()) return "";
        String path = u.getEncodedPath();
        if ((path == null || path.isEmpty() || path.equals("/")) && u.getEncodedQuery() == null) {
            String port = u.getPort() == -1 ? ":8090" : "";
            s = s.replaceAll("/+$", "") + port + "/signage";
        }
        return s;
    }
}
