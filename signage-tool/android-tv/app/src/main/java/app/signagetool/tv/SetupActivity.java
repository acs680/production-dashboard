package app.signagetool.tv;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.net.HttpURLConnection;
import java.net.URL;

/** Set up with the remote: the screen link, and whether the signage opens by itself. */
public class SetupActivity extends Activity {
    private EditText link;
    private CheckBox boot, wake;
    private TextView status, allowHelp;
    private Button allow;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        int pad = dp(48);
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(pad, dp(32), pad, dp(32));
        col.setBackgroundColor(Color.rgb(15, 23, 42));

        TextView title = text("Signage Player", 30);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        col.addView(title);
        col.addView(text("Type this screen’s signage link: the signage tool’s address, and the screen’s playlist if it has one. "
                + "Just the computer’s address works too (e.g. 10.0.0.5 becomes http://10.0.0.5:8090/signage).", 17));

        link = new EditText(this);
        link.setSingleLine(true);
        link.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        link.setImeOptions(EditorInfo.IME_ACTION_DONE);
        link.setHint("http://10.0.0.5:8090/signage?p=lobby");
        link.setTextColor(Color.WHITE);
        link.setHintTextColor(Color.rgb(100, 116, 139));
        link.setTextSize(22);
        String saved0 = Prefs.url(this);
        link.setText(saved0);
        link.setSelection(link.getText().length());
        col.addView(link, wide(dp(16)));

        boot = check("Open the signage when the TV is switched on", Prefs.startOnBoot(this));
        wake = check("Come back to the signage when the TV wakes from standby", Prefs.returnOnWake(this));
        col.addView(boot, wide(dp(12)));
        col.addView(wake, wide(0));

        allow = button("Allow opening by itself (needed on Android 10 and newer)");
        allow.setOnClickListener(v -> askOverlay());
        col.addView(allow, wide(dp(12)));
        allowHelp = text("", 15);
        allowHelp.setTextColor(Color.rgb(253, 224, 71));
        col.addView(allowHelp);

        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        Button test = button("Test the link");
        test.setOnClickListener(v -> test());
        Button start = button("Start signage");
        start.setOnClickListener(v -> start());
        row.addView(start);
        row.addView(test);
        col.addView(row, wide(dp(20)));

        status = text("", 17);
        col.addView(status, wide(dp(8)));

        col.addView(text("On the signage: press BACK twice (or MENU) to come back here.", 15), wide(dp(20)));

        ScrollView sv = new ScrollView(this);
        sv.setBackgroundColor(Color.rgb(15, 23, 42));
        sv.addView(col);
        setContentView(sv);

        link.setOnEditorActionListener((v, id, e) -> { if (id == EditorInfo.IME_ACTION_DONE) { start.requestFocus(); } return false; });
        if (saved0.isEmpty()) link.requestFocus(); else start.requestFocus();
    }

    @Override
    protected void onResume() {
        super.onResume();
        boolean need = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && !Settings.canDrawOverlays(this);
        allow.setVisibility(need ? View.VISIBLE : View.GONE);
        if (!need) allowHelp.setText("");
    }

    private void askOverlay() {
        try {
            startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName())));
        } catch (ActivityNotFoundException e) {
            try {
                startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION));
            } catch (ActivityNotFoundException e2) {
                // Google TV often hides this setting: it can be given once from a computer (see the README)
                allowHelp.setText("This TV doesn’t show that setting. From a computer on the same network, with the TV’s "
                        + "Developer options → USB/Network debugging on, run:\n"
                        + "adb connect <TV address>\nadb shell appops set " + getPackageName() + " SYSTEM_ALERT_WINDOW allow\n"
                        + "Without it the signage still works; it just won’t open by itself.");
            }
        }
    }

    private void test() {
        final String u = Prefs.normalize(link.getText().toString());
        if (u.isEmpty()) { status.setText("That isn’t an address."); return; }
        status.setText("Trying " + u + " …");
        new Thread(() -> {
            String r;
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(u).openConnection();
                c.setConnectTimeout(8000);
                c.setReadTimeout(8000);
                int code = c.getResponseCode();
                c.disconnect();
                r = code == 200 ? "Works: the signage tool answered." : "The server answered " + code + ". Check the address.";
            } catch (Exception e) {
                r = "Can’t reach it (" + e.getClass().getSimpleName() + ": " + e.getMessage() + "). Is the signage tool running, and is the TV on the same network?";
            }
            final String msg = r;
            runOnUiThread(() -> status.setText(msg));
        }).start();
    }

    private void start() {
        String u = Prefs.normalize(link.getText().toString());
        if (u.isEmpty()) { status.setText("Type the signage link first."); link.requestFocus(); return; }
        Prefs.save(this, u, boot.isChecked(), wake.isChecked());
        WakeService.sync(this);
        Intent i = new Intent(this, MainActivity.class);
        i.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_NEW_TASK);
        startActivity(i);
        finish();
    }

    private TextView text(String s, int sp) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(sp);
        t.setTextColor(Color.rgb(226, 232, 240));
        t.setPadding(0, dp(6), 0, dp(6));
        return t;
    }

    private CheckBox check(String s, boolean on) {
        CheckBox c = new CheckBox(this);
        c.setText(s);
        c.setTextSize(18);
        c.setTextColor(Color.WHITE);
        c.setChecked(on);
        return c;
    }

    private Button button(String s) {
        Button b = new Button(this);
        b.setText(s);
        b.setTextSize(18);
        b.setAllCaps(false);
        return b;
    }

    private LinearLayout.LayoutParams wide(int top) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        p.topMargin = top;
        p.gravity = Gravity.START;
        return p;
    }

    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }
}
